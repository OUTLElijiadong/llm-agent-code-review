"""
代码文件管理服务模块

v2 增强(2026-06-25):
- 压缩包上传通过 libarchive 自动解压 → 批量创建文件,带路径与解压倍率防护
- 二进制文件支持:is_binary=1 时 original_blob 存原始字节,content 存 base64(向后兼容)
- 编辑器不再展示 base64 字符串:API 层 is_binary=1 时 content 置空,前端走下载接口

T06 增强(2026-06-25):
- 上传流程串行集成:MIME 白名单 → MalwareScanner 双引擎扫描
- 压缩包解压后对每个内部文件递归执行恶意软件扫描
- CodeFile 入库时写入 raw_size 字段(用于项目总大小校验)
"""
from datetime import datetime, timezone
from pathlib import PurePosixPath
from typing import Callable, Optional, Tuple

from fastapi import UploadFile
from loguru import logger
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from app.ai.language_detector import detect_language
from app.core.config import settings
from app.core.exceptions import AuthError, ConflictError, ForbiddenError, NotFoundError, ValidationError
from app.models.agent_capability import SandboxEnvironment
from app.models.code_file import CodeFile
from app.models.code_version import CodeVersion
from app.models.project import Project
from app.models.project_source_archive import ProjectSourceArchive
from app.models.user import User
from app.schemas.code_file import CodeFileIn
from app.services.project_member_service import require_project_access
from app.utils.archive_extractor import ExtractedFile, extract_archive, is_archive
from app.utils.encoding_utils import BASE64_PREFIX, to_utf8
from app.utils.file_validator import (
    validate_filename,
    validate_mime,
)
from app.utils.malware_scanner import get_scanner
from app.utils.upload_reader import read_limited


def list_files(db: Session, user: User, project_id: int = None, language: str = "",
               keyword: str = "", exclude_binary: bool = False,
               page: int = 1, page_size: int = 20) -> dict:
    """查询代码文件列表

    Args:
        db: 数据库会话
        user: 当前用户
        project_id: 项目ID(必填)
        language: 语言过滤
        keyword: 文件名搜索
        exclude_binary: 排除图片/二进制等不可审查文件
        page: 页码
        page_size: 每页数量

    Returns:
        dict: 分页响应
    """
    from app.core.pagination import Pagination

    BINARY_LANGS = {"binary", "unknown", "image", "jpeg", "jpg", "png", "gif", "svg"}

    # 防御性编程: 必须限定项目,否则会跨用户返回全库文件。
    if not project_id:
        raise ValidationError("project_id 必填", code=40001)

    require_project_access(db, project_id, user, need_write=False)

    q = db.query(CodeFile).filter(
        CodeFile.status == "active", CodeFile.project_id == project_id)
    # v2: exclude_binary 同时按 is_binary 字段过滤,确保二进制文件被排除
    if exclude_binary:
        q = q.filter(~CodeFile.language.in_(BINARY_LANGS))
        q = q.filter(CodeFile.is_binary == 0)
    if language:
        q = q.filter(CodeFile.language == language)
    if keyword:
        q = q.filter(CodeFile.file_name.contains(keyword, autoescape=True))

    total = q.count()
    pagination = Pagination(page, page_size, total)
    items = q.order_by(CodeFile.create_time.desc()).offset(pagination.offset).limit(pagination.page_size).all()
    return pagination.to_dict(items)


def upload(db: Session, user: User, project_id: int, upload_file: UploadFile,
           file_path: Optional[str] = None, language: Optional[str] = None, *,
           before_commit: Callable[[], None] | None = None,
           after_rollback: Callable[[], None] | None = None) -> tuple:
    """上传代码文件(Multipart)

    v2 增强:
    - 常见源码归档由 libarchive 自动解压 → 批量创建文件
    - 二进制文件(图片/可执行文件等)单独存储 original_blob,content 存 base64(向后兼容)
    - 文本文件按原逻辑处理

    T06 增强:
    - 按配置的单文件容量上限分块读取，再执行 MIME、恶意软件和归档安全校验
    - 任一校验失败抛出 ValueError 并附带清晰错误信息

    Args:
        db: 数据库会话
        user: 当前用户
        project_id: 项目ID
        upload_file: 上传的文件对象
        file_path: 可选逻辑路径
        language: 可选语言标识,为空则自动识别

    Returns:
        tuple[int, str, int]: (首个文件ID, 首个文件语言, 首个文件版本号)
        - 压缩包:返回首个解压文件的标识
        - 单文件:返回该文件的标识

    Raises:
        NotFoundError: 项目不存在
        ForbiddenError: 无访问权限
        ValidationError: 解压失败/扩展名不支持
        ValueError: MIME 校验/恶意软件扫描失败
    """
    try:
        _check_project_access(db, user, project_id)

        filename = upload_file.filename or ""
        raw = read_limited(
            upload_file.file,
            max_bytes=settings.max_upload_size,
            filename=filename,
        )

        # 压缩包会在解包后逐成员扫描，避免 ClamAV INSTREAM 对外层大包的传输上限。
        _validate_upload_security(db, project_id, filename, raw)

        # v2: 压缩包自动解压
        if is_archive(filename):
            return _upload_archive(db, user, project_id, raw, filename, before_commit=before_commit)

        # 普通文件:校验扩展名
        safe_name = validate_filename(filename, settings.allowed_extensions)
        logical_path = normalize_source_path(file_path, safe_name)
        return _upload_single_file(db, user, project_id, safe_name, raw, logical_path, language,
                                   before_commit=before_commit)
    except MaliciousUploadError as exc:
        # 命中恶意内容:若项目干净(无已入库文件),自动转投隔离归档而非拒绝,
        # 让后续审计/测试/沙箱内部署可以安全进行;沙箱外绝不裸跑。
        db.rollback()
        if after_rollback is not None:
            after_rollback()
        quarantine = _try_auto_quarantine(db, user, project_id, raw, filename, exc.threat_name,
                                          before_commit=before_commit)
        if quarantine is not None:
            return quarantine
        raise
    except Exception:
        db.rollback()
        raise


def _try_auto_quarantine(
    db: Session,
    user: User,
    project_id: int,
    raw: bytes,
    filename: str,
    threat_name: str,
    *,
    before_commit: Callable[[], None] | None = None,
) -> Optional[tuple]:
    """把命中恶意的上传自动转投隔离归档链路。

    仅当项目当前完全干净(无可编辑文件、无活动归档、无活动部署)时执行,
    避免清空用户已有源码或破坏既有隔离语义。不符合条件时返回 None,
    由上层保持原拒绝语义。

    Args:
        db: 数据库会话。
        user: 当前用户。
        project_id: 项目ID。
        raw: 上传原始字节。
        filename: 原始文件名(应为归档)。
        threat_name: 命中的威胁名,写入归档摘要。

    Returns:
        Optional[tuple]: 隔离成功后返回 (0, "quarantined", 0),否则 None。
    """
    try:
        existing_files = db.query(CodeFile.id).filter(
            CodeFile.project_id == project_id,
            CodeFile.status == "active",
        ).count()
        if existing_files:
            return None
        if db.query(ProjectSourceArchive.id).filter(
            ProjectSourceArchive.project_id == project_id,
            ProjectSourceArchive.storage_status == "active",
        ).first():
            return None
        active_deployment = db.query(SandboxEnvironment.id).filter(
            SandboxEnvironment.project_id == project_id,
            SandboxEnvironment.purpose == "deploy",
            SandboxEnvironment.status.in_(("queued", "dispatching", "running", "ready", "stopping")),
        ).first()
        if active_deployment is not None:
            return None

        from app.services import project_source_service

        archive_data = project_source_service.ingest_source_archive_bytes(
            db,
            user,
            project_id,
            raw=raw,
            filename=filename,
            before_commit=before_commit,
        )
        logger.info(
            "[upload] 恶意上传已自动隔离 project=%s file=%s threat=%s status=%s",
            project_id,
            filename,
            threat_name,
            archive_data.get("malware_status"),
        )
        return (0, "quarantined", 0)
    except (AuthError, ForbiddenError, ConflictError):
        # Authorization failures and retryable lock conflicts are not scanner
        # outcomes; preserve their status after rolling back quarantine work.
        db.rollback()
        raise
    except Exception as exc:
        db.rollback()
        logger.warning("[upload] 自动隔离失败,保持拒绝 project=%s err=%s", project_id, str(exc))
        return None


def normalize_source_path(path: Optional[str], fallback_name: str) -> str:
    """把浏览器上传的相对路径收敛为可入库的 POSIX 项目路径。"""
    normalized = str(path or fallback_name).replace("\\", "/").strip()
    if (
        not normalized
        or normalized.startswith("/")
        or normalized.startswith("//")
        or len(normalized) > 500
        or any(ord(character) < 32 or ord(character) == 127 for character in normalized)
    ):
        raise ValidationError("文件相对路径不合法", code=40001)
    parts = PurePosixPath(normalized).parts
    if not parts or any(part in {"", ".", ".."} for part in parts):
        raise ValidationError("文件相对路径不合法", code=40001)
    return "/".join(parts)


def normalize_folder_upload_paths(paths: list[str]) -> list[str]:
    """保留文件夹子目录，并去掉浏览器附带的共同根目录。"""
    normalized = [normalize_source_path(path, PurePosixPath(path).name) for path in paths]
    parts = [PurePosixPath(path).parts for path in normalized]
    common_root = bool(parts) and all(len(item) > 1 and item[0] == parts[0][0] for item in parts)
    return ["/".join(item[1:] if common_root else item) for item in parts]


def _validate_upload_security(
    db: Session, project_id: int, filename: str, raw: bytes,
) -> None:
    """上传前执行类型校验；普通文件立即扫描，归档改为逐成员扫描。

    Args:
        db: 数据库会话(用于查询项目当前总大小)
        project_id: 项目ID
        filename: 上传文件名(含扩展名)
        raw: 文件原始字节

    Returns:
        None: 无返回值,校验通过即静默返回

    Raises:
        ValueError: MIME 不在白名单或检测到恶意软件
    """
    # 1. MIME 白名单校验(同时拦截可执行文件扩展名)
    if not validate_mime(filename):
        raise ValueError(f"不支持的文件类型: {filename}")

    if is_archive(filename):
        return

    # 普通文件继续走 ClamAV + YARA 双引擎；生产默认 fail-closed。
    scan_result = get_scanner().scan(raw, filename)
    _enforce_scan_result(scan_result, filename)


class MaliciousUploadError(ValueError):
    """扫描命中恶意内容。携带威胁名称供上层决定隔离或拒绝。"""

    def __init__(self, message: str, threat_name: str) -> None:
        super().__init__(message)
        self.threat_name = threat_name


def _enforce_scan_result(
    scan_result, filename: str, archive_member: bool = False,
) -> None:
    """根据扫描结论和环境策略决定是否允许文件继续入库。

    Args:
        scan_result: MalwareScanner 返回的 ScanResult。
        filename: 当前文件名，仅用于可操作的拒绝提示。
        archive_member: 是否为压缩包内部文件。

    Returns:
        None: 允许继续上传时静默返回。

    Raises:
        MaliciousUploadError: 检测到威胁，上层可转为隔离归档或拒绝。
        ValueError: 生产 fail-closed 下扫描能力不可信。
    """
    prefix = f"压缩包内文件 {filename} " if archive_member else ""
    if scan_result.result == "infected":
        raise MaliciousUploadError(
            f"{prefix}检测到恶意软件: {scan_result.threat_name}",
            threat_name=scan_result.threat_name or "unknown",
        )

    scan_untrusted = (
        scan_result.result in {"degraded", "error", "timeout"}
        or bool(scan_result.degraded)
        or scan_result.result != "clean"
    )
    if settings.malware_scan_fail_closed and scan_untrusted:
        logger.error(
            "[upload] 恶意软件扫描不可用，按 fail-closed 拒绝 "
            f"(file={filename}, engine={scan_result.engine}, result={scan_result.result})"
        )
        raise ValueError(
            f"{prefix}恶意软件扫描服务暂不可用,为保证安全已拒绝上传"
        )
    if scan_untrusted:
        logger.warning(
            "[upload] 恶意软件扫描降级，非生产策略允许继续 "
            f"(file={filename}, engine={scan_result.engine}, result={scan_result.result})"
        )


def _scan_extracted_file(filename: str, content_bytes: bytes) -> None:
    """对压缩包内解压出的单个文件执行恶意软件扫描

    压缩包整体扫描通过后,内部文件仍需逐个扫描,防止攻击者将恶意文件
    打包进压缩包绕过外层扫描。

    Args:
        filename: 内部文件名(用于扫描日志与启发式校验)
        content_bytes: 内部文件字节内容

    Returns:
        None: 无返回值,扫描通过即静默返回

    Raises:
        ValueError: 检测到恶意软件,文件已被拒绝
    """
    scan_result = get_scanner().scan(content_bytes, filename)
    _enforce_scan_result(scan_result, filename, archive_member=True)


def _upload_single_file(
    db: Session, user: User, project_id: int, safe_name: str, raw: bytes,
    file_path: Optional[str], language: Optional[str],
    *, before_commit: Callable[[], None] | None = None,
) -> tuple:
    """上传单个文件(文本或二进制)

    Args:
        db: 数据库会话
        user: 当前用户
        project_id: 项目ID
        safe_name: 已校验的文件名
        raw: 原始字节
        file_path: 逻辑路径
        language: 语言标识(为空则自动识别)

    Returns:
        tuple[int, str, int]: (文件ID, 语言, 版本号)
    """
    lang = language or detect_language(safe_name)
    is_bin = _is_binary_data(raw)

    if is_bin:
        # 二进制文件:content 存 base64(向后兼容),original_blob 存原始字节
        content_b64 = to_utf8(raw)
        return _create_file(
            db, user, project_id, safe_name, file_path, lang, content_b64, "初始上传",
            is_binary=1, original_blob=raw, before_commit=before_commit,
        )

    # 文本文件:UTF-8 文本
    text = to_utf8(raw)
    return _create_file(db, user, project_id, safe_name, file_path, lang, text, "初始上传",
                        before_commit=before_commit)


def _upload_archive(
    db: Session, user: User, project_id: int, raw: bytes, archive_name: str,
    *, before_commit: Callable[[], None] | None = None,
) -> tuple:
    """处理压缩包上传:解压 + 批量创建文件

    T06 增强:
    - 解压后对每个内部文件执行恶意软件扫描,任一命中即拒绝整批上传。
    - 解压失败(含 zip slip/超限/损坏)统一转为 ValueError 抛出,符合 T06 规范。

    Args:
        db: 数据库会话
        user: 当前用户
        project_id: 项目ID
        raw: 压缩包字节流
        archive_name: 压缩包文件名(用于判断格式与变更说明)

    Returns:
        tuple[int, str, int]: (首个解压文件ID, 语言, 版本号)

    Raises:
        ValueError: 解压失败/文件为空/路径不安全/压缩包内文件检测到恶意软件
    """
    try:
        extracted_files: list[ExtractedFile] = extract_archive(raw, archive_name)
    except ValidationError as e:
        # T06: 将 archive_extractor 的 ValidationError 统一转为 ValueError
        raise ValueError(f"压缩包解压失败: {e.message}") from e

    if not extracted_files:
        raise ValueError("压缩包解压失败: 压缩包内没有可用文件")

    # 在任何落库前完成全部成员扫描，确保恶意内容不会造成半包入库。
    for ef in extracted_files:
        scan_bytes = ef.raw_bytes if ef.is_binary else ef.content.encode("utf-8")
        _scan_extracted_file(ef.name, scan_bytes)

    first_id: Optional[int] = None
    first_lang: str = "plaintext"
    first_version: int = 1

    try:
        for ef in extracted_files:
            # 压缩包内文件已通过 archive_extractor 的安全过滤,跳过扩展名校验
            # (压缩包可能包含无扩展名的配置文件、Dockerfile 等)
            if ef.is_binary:
                content_b64 = to_utf8(ef.raw_bytes) if ef.raw_bytes else ""
                file_id, lang, version = _create_file(
                    db, user, project_id, ef.name, ef.path, ef.language, content_b64,
                    f"从压缩包 {archive_name} 解压",
                    is_binary=1, original_blob=ef.raw_bytes, commit=False,
                )
            else:
                file_id, lang, version = _create_file(
                    db, user, project_id, ef.name, ef.path, ef.language, ef.content,
                    f"从压缩包 {archive_name} 解压", commit=False,
                )
            if first_id is None:
                first_id, first_lang, first_version = file_id, lang, version
        if before_commit is not None:
            before_commit()
        db.commit()
    except Exception:
        db.rollback()
        raise

    logger.info(
        f"[upload] 压缩包 {archive_name} 解压完成,共创建 {len(extracted_files)} 个文件 "
        f"(project_id={project_id})",
    )
    return first_id or 0, first_lang, first_version


def _check_project_access(db: Session, user: User, project_id: int) -> Project:
    """锁定项目并校验统一成员写权限及源码互斥状态。

    Args:
        db: 数据库会话
        user: 当前用户
        project_id: 项目ID

    Returns:
        Project: 项目 ORM 对象

    Raises:
        NotFoundError: 项目不存在、已删除、已隔离或不可见
        ForbiddenError: 无访问权限
    """
    # 与隔离整包上传使用同一 Project 行锁。锁保持到文件提交，跨 worker
    # 阻止两条写路径同时通过互斥检查后形成混合源码项目。
    try:
        project = (
            db.query(Project)
            .filter(Project.id == project_id)
            .with_for_update(nowait=True)
            .populate_existing()
            .first()
        )
        if project is None:
            raise NotFoundError("项目不存在", code=40400)
        # All subsequent permission reads must also be current reads: a plain
        # RR snapshot can overwrite the freshly locked owner in the identity map.
        # NOWAIT prevents lock-order cycles with enterprise/member operations.
        require_project_access(db, project_id, user, need_write=True, lock=True, nowait=True)
        archive = db.query(ProjectSourceArchive.id).filter(
            ProjectSourceArchive.project_id == project_id,
            ProjectSourceArchive.storage_status == "active",
        ).with_for_update(nowait=True).first()
        if archive:
            raise ValidationError(
                "隔离整包审计项目不能混入可编辑源码文件",
                code=40901,
            )
        return project
    except OperationalError as exc:
        code = getattr(exc.orig, "args", (None,))[0]
        if db.get_bind().dialect.name == "mysql" and code in (1205, 1213, 3572):
            raise ConflictError("项目权限正在变更，请刷新后重试", code=40901) from exc
        raise


def _is_binary_data(data: bytes) -> bool:
    """判断字节流是否为二进制(含 null 字节则视为二进制)

    Args:
        data: 待判断字节

    Returns:
        bool: True 表示二进制
    """
    if not data:
        return False
    return b"\x00" in data[:8192]


def create_file(db: Session, user: User, payload: CodeFileIn) -> tuple:
    """在线新增代码文件

    Args:
        db: 数据库会话
        user: 当前用户
        payload: 文件创建请求体

    Returns:
        tuple[int, str, int]: (文件ID, 语言, 版本号)
    """
    try:
        _check_project_access(db, user, payload.project_id)
        safe_name = validate_filename(payload.file_name, settings.allowed_extensions)
        lang = payload.language or detect_language(safe_name)

        return _create_file(
            db,
            user,
            payload.project_id,
            safe_name,
            payload.file_path,
            lang,
            payload.content,
            "在线创建",
        )
    except Exception:
        db.rollback()
        raise


def _create_file(db: Session, user: User, project_id: int, file_name: str,
                 file_path: Optional[str], language: str, content: str, change_desc: str,
                 is_binary: int = 0, original_blob: Optional[bytes] = None,
                 commit: bool = True, before_commit: Callable[[], None] | None = None) -> tuple:
    """内部: 创建文件及其初始版本

    v2 增强:支持 is_binary/original_blob 参数,二进制文件单独存储原始字节。
    T06 增强:写入 raw_size 字段(用于项目总大小 500MB 校验)。

    Args:
        db: 数据库会话
        user: 当前用户
        project_id: 项目ID
        file_name: 已校验的文件名
        file_path: 逻辑路径(为空则用 file_name)
        language: 语言标识
        content: 文件内容(文本文件为 UTF-8,二进制文件为 base64 编码)
        change_desc: 变更说明
        is_binary: 是否二进制文件(0/1)
        original_blob: 二进制文件的原始字节(仅 is_binary=1 时使用)

    Returns:
        tuple[int, str, int]: (文件ID, 语言, 版本号)
    """
    # 二进制文件按原始字节计算大小,文本文件按 UTF-8 编码字节计算
    size_bytes = len(original_blob) if original_blob is not None else len(content.encode("utf-8"))
    # T06: raw_size 用于项目总大小校验(二进制文件用原始字节,文本用 UTF-8 编码字节)
    raw_size = len(original_blob) if original_blob is not None else len(content.encode("utf-8"))
    # 二进制文件不计行数
    line_count = 0 if is_binary else content.count("\n") + 1

    code_file = CodeFile(
        project_id=project_id,
        file_name=file_name,
        file_path=normalize_source_path(file_path, file_name),
        language=language,
        size_bytes=size_bytes,
        line_count=line_count,
        version_no=1,
        content=content,
        status="active",
        is_binary=is_binary,
        original_blob=original_blob,
        raw_size=raw_size,
    )
    db.add(code_file)
    db.flush()
    db.add(CodeVersion(
        file_id=code_file.id,
        version_no=1,
        content=content,
        change_desc=change_desc,
        operator_id=user.id,
        create_time=datetime.now(timezone.utc),
    ))
    if commit:
        if before_commit is not None:
            db.flush()
            before_commit()
        db.commit()
        db.refresh(code_file)
    else:
        db.flush()
    return code_file.id, language, 1


def _get_accessible_file(db: Session, user: User, file_id: int, *, need_write: bool = False) -> CodeFile:
    """先读取文件定位项目，再按项目行、文件行的顺序锁定并刷新写目标。"""
    code_file = db.get(CodeFile, file_id)
    if not code_file or code_file.status == "deleted":
        raise NotFoundError("文件不存在", code=40400)
    if need_write:
        try:
            project_id = code_file.project_id
            project = (
                db.query(Project)
                .filter(Project.id == project_id)
                .with_for_update(nowait=True)
                .populate_existing()
                .first()
            )
            if project is None:
                raise NotFoundError("项目不存在", code=40400)
            # 写目标和全部授权关系都必须使用当前读。只刷新文件和项目，
            # 随后用旧 RR 快照读取 owner/grant 仍会恢复已经撤销的权限。
            db.refresh(code_file, with_for_update={"nowait": True})
            if code_file.status == "deleted":
                raise NotFoundError("文件不存在", code=40400)
            if code_file.project_id != project.id:
                raise ConflictError("文件所属项目已变化，请刷新后重试", code=40904)
            require_project_access(db, project_id, user, need_write=True, lock=True, nowait=True)
        except OperationalError as exc:
            code = getattr(exc.orig, "args", (None,))[0]
            if db.get_bind().dialect.name == "mysql" and code in (1205, 1213, 3572):
                raise ConflictError("项目权限正在变更，请刷新后重试", code=40901) from exc
            raise
    else:
        require_project_access(db, code_file.project_id, user, need_write=False)
    return code_file


def get_file(db: Session, user: User, file_id: int) -> CodeFile:
    """获取代码文件详情(含内容)

    v2 增强:二进制文件不返回 base64 content(避免编辑器展示 base64),
    前端通过 is_binary=1 判断,改用下载接口获取原文件。

    Args:
        db: 数据库会话
        user: 当前用户
        file_id: 文件ID

    Returns:
        CodeFile: 文件ORM对象(is_binary=1 时 content 字段被置空)
    """
    code_file = _get_accessible_file(db, user, file_id)
    # v2: 二进制文件不返回 base64 content,前端通过下载接口获取
    if code_file.is_binary == 1:
        code_file.content = ""
    return code_file


def get_binary_content(db: Session, user: User, file_id: int) -> Tuple[bytes, str]:
    """获取二进制文件的原始字节(供下载接口使用)

    Args:
        db: 数据库会话
        user: 当前用户
        file_id: 文件ID

    Returns:
        Tuple[bytes, str]: (原始字节, 文件名)

    Raises:
        NotFoundError: 文件或项目不存在、项目不可见，或文件不是二进制文件
    """
    code_file = _get_accessible_file(db, user, file_id)
    if code_file.is_binary != 1:
        raise NotFoundError("该文件不是二进制文件", code=40400)
    # 优先从 original_blob 取,降级从 content(base64)还原
    if code_file.original_blob is not None:
        return code_file.original_blob, code_file.file_name
    # 兼容旧数据:从 base64 还原
    content = code_file.content or ""
    if content.startswith(BASE64_PREFIX):
        import base64
        return base64.b64decode(content[len(BASE64_PREFIX):]), code_file.file_name
    return b"", code_file.file_name


def get_file_meta(db: Session, user: User, file_id: int) -> dict:
    """获取代码文件元信息(不含内容,含实时计算的摘要)

    v3 新增:用于二进制文件展示提示卡片。返回文件元数据 + MIME 类型(按扩展名推断)
    + MD5/SHA-256 摘要(实时计算,不入库)。

    Args:
        db: 数据库会话
        user: 当前用户
        file_id: 文件ID

    Returns:
        dict: 元信息字典,字段对齐 CodeFileMetaOut schema

    Raises:
        NotFoundError: 文件不存在
        ForbiddenError: 无访问权限
    """
    import hashlib
    import mimetypes

    code_file = _get_accessible_file(db, user, file_id)

    # MIME 类型按文件名扩展名推断;mimetypes 未知时回退到 application/octet-stream
    mime_type, _ = mimetypes.guess_type(code_file.file_name)
    if not mime_type:
        mime_type = "application/octet-stream" if code_file.is_binary == 1 else "text/plain"

    # 实时计算摘要:二进制文件从 original_blob 计算,文本文件从 content 编码计算
    md5_hash = ""
    sha256_hash = ""
    try:
        if code_file.is_binary == 1:
            if code_file.original_blob is not None:
                raw_bytes = code_file.original_blob
            else:
                # 兼容旧数据:从 base64 还原
                import base64
                content_str = code_file.content or ""
                raw_bytes = (
                    base64.b64decode(content_str[len(BASE64_PREFIX):])
                    if content_str.startswith(BASE64_PREFIX)
                    else b""
                )
        else:
            raw_bytes = (code_file.content or "").encode("utf-8")
        md5_hash = hashlib.md5(raw_bytes).hexdigest()
        sha256_hash = hashlib.sha256(raw_bytes).hexdigest()
    except Exception as e:  # pragma: no cover - 摘要计算失败不应阻塞 meta 接口
        logger.warning(f"计算文件摘要失败 file_id={file_id}: {e}")

    return {
        "id": code_file.id,
        "project_id": code_file.project_id,
        "file_name": code_file.file_name,
        "file_path": code_file.file_path,
        "language": code_file.language,
        "size_bytes": code_file.size_bytes,
        "raw_size": code_file.raw_size or 0,
        "line_count": code_file.line_count,
        "version_no": code_file.version_no,
        "is_binary": code_file.is_binary,
        "mime_type": mime_type,
        "md5_hash": md5_hash or None,
        "sha256_hash": sha256_hash or None,
        "create_time": code_file.create_time,
        "update_time": code_file.update_time,
    }


def _store_new_content_version(
    db: Session,
    user: User,
    code_file: CodeFile,
    content: str,
    change_desc: Optional[str],
) -> int:
    """将已经锁定并校验权限的文件写入为新版本。"""
    if code_file.is_binary == 1:
        raise ValidationError("二进制文件不支持在线编辑", code=40001)
    code_file.content = content
    code_file.size_bytes = len(content.encode("utf-8"))
    # T06: 同步更新 raw_size,保持项目总大小校验准确性
    code_file.raw_size = len(content.encode("utf-8"))
    code_file.line_count = content.count("\n") + 1
    code_file.version_no += 1
    db.add(CodeVersion(
        file_id=code_file.id,
        version_no=code_file.version_no,
        content=content,
        change_desc=change_desc or "更新",
        operator_id=user.id,
        create_time=datetime.now(timezone.utc),
    ))
    db.commit()
    return code_file.version_no


def update_content(
    db: Session,
    user: User,
    file_id: int,
    content: str,
    change_desc: Optional[str] = None,
    *,
    expected_version: int,
) -> int:
    """更新文件内容并生成新版本

    Args:
        db: 数据库会话
        user: 当前用户
        file_id: 文件ID
        content: 新的代码内容
        change_desc: 修改说明
        expected_version: 编辑器打开时读到的版本号；必填，不一致时拒绝覆盖

    Returns:
        int: 新版本号

    Raises:
        ValidationError: 二进制文件不允许在线编辑
        ConflictError: expected_version 与当前文件版本不匹配
    """
    code_file = _get_accessible_file(db, user, file_id, need_write=True)
    if code_file.version_no != expected_version:
        raise ConflictError(
            f"文件已更新到 v{code_file.version_no}，当前草稿基于 v{expected_version}，未覆盖服务器内容",
            code=40904,
            next_action="本地草稿仍保留；复制草稿后刷新文件，与最新版本比较并合并后再保存",
        )
    return _store_new_content_version(db, user, code_file, content, change_desc)


def rename_file(db: Session, user: User, file_id: int, file_name: str, file_path: Optional[str] = None) -> None:
    """重命名文件

    Args:
        db: 数据库会话
        user: 当前用户
        file_id: 文件ID
        file_name: 新文件名
        file_path: 可选新逻辑路径
    """
    code_file = _get_accessible_file(db, user, file_id, need_write=True)
    validate_filename(file_name, settings.allowed_extensions)
    code_file.file_name = file_name
    if file_path is not None:
        code_file.file_path = file_path
    db.commit()


def delete_file(db: Session, user: User, file_id: int) -> None:
    """软删除文件

    Args:
        db: 数据库会话
        user: 当前用户
        file_id: 文件ID
    """
    code_file = _get_accessible_file(db, user, file_id, need_write=True)
    code_file.status = "deleted"
    db.commit()


def list_versions(db: Session, user: User, file_id: int, page: int = 1, page_size: int = 20) -> dict:
    """获取文件版本历史列表

    Args:
        db: 数据库会话
        user: 当前用户
        file_id: 文件ID
        page: 页码
        page_size: 每页数量

    Returns:
        dict: 分页响应
    """
    from app.core.pagination import Pagination

    _get_accessible_file(db, user, file_id)
    q = db.query(CodeVersion).filter(CodeVersion.file_id == file_id)
    total = q.count()
    pagination = Pagination(page, page_size, total)
    items = q.order_by(CodeVersion.version_no.desc()).offset(pagination.offset).limit(pagination.page_size).all()
    return pagination.to_dict(items)


def get_version(db: Session, user: User, file_id: int, version_no: int) -> CodeVersion:
    """获取指定版本的内容

    Args:
        db: 数据库会话
        user: 当前用户
        file_id: 文件ID
        version_no: 版本号

    Returns:
        CodeVersion: 版本ORM对象
    """
    _get_accessible_file(db, user, file_id)
    version = db.query(CodeVersion).filter(
        CodeVersion.file_id == file_id, CodeVersion.version_no == version_no).first()
    if not version:
        raise NotFoundError("版本不存在", code=40400)
    return version


def restore_version(db: Session, user: User, file_id: int, version_no: int) -> int:
    """回滚到指定历史版本(作为新版本写入)

    Args:
        db: 数据库会话
        user: 当前用户
        file_id: 文件ID
        version_no: 要回滚到的版本号

    Returns:
        int: 新版本号
    """
    version = get_version(db, user, file_id, version_no)
    # 历史恢复是用户显式选择的覆盖操作；先取得当前文件写锁，再从最新版本号递增，
    # 避免恢复动作绕过统一锁序或使用进入服务前缓存的旧 CodeFile。
    code_file = _get_accessible_file(db, user, file_id, need_write=True)
    return _store_new_content_version(
        db, user, code_file, version.content, f"回滚到版本v{version_no}",
    )
