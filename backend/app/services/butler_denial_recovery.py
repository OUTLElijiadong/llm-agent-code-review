"""小菱专属管家的结构化权限降级引导与偏好注入。

职责边界：
- 严格遵守 RBAC 与审批边界，绝不提供任何绕过权限、提权或泄露未授权数据的建议；
- 当某项工具或操作被权限门槛拦截时，生成结构化且有温度的人话解释、当前账号真正有权执行
  的替代方案，以及可直接转发给审批人/负责人的协作说明草稿。
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any, Collection, Iterable, Mapping, Optional

from app.core.permission_codes import PermissionCode

_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f]+")


@dataclass(frozen=True)
class AlternativeOption:
    label: str
    description: str
    tool: str = ""
    route: str = ""
    required_permission: Optional[str] = None
    action_kind: str = ""
    target: str = ""

    def to_dict(self) -> dict[str, str]:
        kind = self.action_kind or ("navigate" if self.route else "ask_butler")
        tgt = self.target or (
            self.route if kind == "navigate" else (self.description or self.label)
        )
        return {
            "label": self.label,
            "description": self.description,
            "tool": self.tool,
            "route": self.route,
            "action_kind": kind,
            "target": tgt,
        }


@dataclass(frozen=True)
class DenialRecovery:
    permission: str
    reason_plain: str
    approver_role: str
    alternatives: tuple[AlternativeOption, ...]
    handoff_template: str
    formatted_guidance: str

    def to_dict(self) -> dict[str, Any]:
        serialized_alts = [item.to_dict() for item in self.alternatives]
        if self.handoff_template:
            serialized_alts.append({
                "label": "复制协作说明",
                "description": "复制标准化申请说明，方便直接转发给对应负责人",
                "tool": "",
                "route": "",
                "action_kind": "copy_command",
                "target": self.handoff_template,
            })
        serialized_alts.append({
            "label": "一键转交管理员小菱群",
            "description": f"由小菱将本次协助申请直接投递至「{self.approver_role}」协同频道",
            "tool": "",
            "route": "",
            "action_kind": "escalate_council",
            "target": self.permission,
        })
        return {
            "title": f"需要「{self.approver_role}」协作",
            "butler_message": self.reason_plain,
            "message": self.reason_plain,
            "permission": self.permission,
            "reason_plain": self.reason_plain,
            "approver_role": self.approver_role,
            "alternatives": serialized_alts,
            "handoff_template": self.handoff_template,
            "formatted_guidance": self.formatted_guidance,
        }


_CATALOG: dict[str, tuple[str, str, tuple[AlternativeOption, ...], str]] = {
    PermissionCode.PROJECT_DELETE: (
        "删除项目属于不可逆破坏性操作，目前你的账号没有项目删除权限，我不能直接帮你删掉仓库。",
        "项目所有者 / 平台管理员",
        (
            AlternativeOption(
                label="先核对项目影响面",
                description="查看项目下进行中的审查任务和未闭环问题，整理影响清单发给负责人",
                tool="get_project_detail",
                route="/projects",
                required_permission=PermissionCode.PROJECT_VIEW,
            ),
            AlternativeOption(
                label="改写项目描述标记归档",
                description="在项目简介加上「[待归档]」标识，提醒团队停止继续提交审查",
                tool="update_project",
                route="/projects",
                required_permission=PermissionCode.PROJECT_UPDATE,
            ),
        ),
        "你好，我想申请下线或删除项目（请填写项目名称/编号）：当前已核对不存在阻断中的任务，确认后请协助在项目管理页执行删除，谢谢！",
    ),
    PermissionCode.PROJECT_CREATE: (
        "当前账号暂未开通创建云端项目的权限，无法直接在平台新建云端仓库。",
        "企业管理员 / 平台管理员",
        (
            AlternativeOption(
                label="先用原生端本地审查",
                description="在桌面端直接打开本机代码文件夹，无需创建云端项目即可跑本地规则预审与小菱解读",
                route="/download",
            ),
            AlternativeOption(
                label="查看已有项目",
                description="浏览当前已有权限参与的项目并使用现有仓库发起审查",
                tool="list_projects",
                route="/projects",
                required_permission=PermissionCode.PROJECT_VIEW,
            ),
        ),
        "你好，我需要在 Prism 平台创建新项目进行代码审查，目前账号缺少「project:create」权限，麻烦协助开通或代建项目，谢谢！",
    ),
    PermissionCode.PROJECT_UPDATE: (
        "当前账号没有修改该项目配置或资料的权限。",
        "项目管理员",
        (
            AlternativeOption(
                label="先在对话里整理变更建议",
                description="先查阅项目详情并帮你草拟修改内容，直接转发给项目管理员确认更新",
                tool="get_project_detail",
                route="/projects",
                required_permission=PermissionCode.PROJECT_VIEW,
            ),
        ),
        "你好，请协助更新项目配置（请填写项目与待调整内容），已由小菱核对当前项目信息。",
    ),
    PermissionCode.REVIEW_START: (
        "当前账号尚未授予「发起云端深度审查」权限，我暂时无法替你在云端启动多智能体审查队列。",
        "审查管理员 / 项目负责人",
        (
            AlternativeOption(
                label="查历史审查结果与未修复问题",
                description="立即调取该项目的历史审查任务、报告与待修问题",
                tool="list_review_tasks",
                route="/reviews",
                required_permission=PermissionCode.REVIEW_VIEW,
            ),
            AlternativeOption(
                label="切到本机工作区预审 + 贴代码精读",
                description="在桌面端跑本地规则预审，或把核心改动贴给我逐行人工级排查",
                route="/reviews",
            ),
        ),
        "你好，需要针对项目开展新一轮云端代码审查（请填写目标项目与分支），当前账号缺少 review:start 权限，请帮忙代为发起或授权，谢谢！",
    ),
    PermissionCode.ISSUE_HANDLE: (
        "你目前仅有查看权限，缺少修改审查问题状态的权限，我无法直接把问题标记为已修复或已忽略。",
        "项目审查员 / 负责人",
        (
            AlternativeOption(
                label="生成修复方案与自检清单",
                description="查看问题详情并帮你生成修复代码建议与验证测试用例，交给审查员一步复查关闭",
                tool="list_review_issues",
                route="/issues",
                required_permission=PermissionCode.ISSUE_VIEW,
            ),
        ),
        "你好，相关缺陷已在本地修复并验证（请附问题编号与修复说明），请有处理权限的同事协助更新问题状态并复查，谢谢！",
    ),
    PermissionCode.ISSUE_BATCH: (
        "批量变更问题状态需要「issue:batch」权限，当前账号暂不具备该权限。",
        "项目审查员 / 团队负责人",
        (
            AlternativeOption(
                label="先梳理待处理清单与单条复核",
                description="先把本页符合条件的问题汇总成清单；若具备单条处理权可逐条核对或转负责人批处理",
                tool="list_review_issues",
                route="/issues",
                required_permission=PermissionCode.ISSUE_VIEW,
            ),
        ),
        "你好，以下问题已完成验证需批量更新状态（请附问题编号列表），麻烦协助批量处理，谢谢！",
    ),
    PermissionCode.SECURITY_SCAN: (
        "云端项目级安全扫描（security:scan）暂未对当前账号开放，我无法直接触发全包云端扫描。",
        "安全负责人 / 管理员",
        (
            AlternativeOption(
                label="人工级专项安全排查",
                description="读取项目文件列表并重点围绕鉴权、注入、越权与敏感配置做代码安全审计",
                tool="list_code_files",
                route="/projects",
                required_permission=PermissionCode.FILE_VIEW,
            ),
        ),
        "你好，申请对项目开展一次云端安全审计扫描（scan_mode: full），当前账号缺少 security:scan 权限，请协助触发，谢谢！",
    ),
    PermissionCode.PENTEST_VIEW: (
        "渗透测试属于高敏授权能力，需要「pentest:view」及专项双人授权，当前账号无法访问。",
        "安全负责人 & 超级管理员",
        (
            AlternativeOption(
                label="查看常规质量与安全报告",
                description="调阅已开放的项目质量审查报告与公开问题追踪",
                tool="list_reports",
                route="/reports",
                required_permission=PermissionCode.REPORT_VIEW,
            ),
        ),
        "你好，因安全验收需要申请查看项目渗透测试授权范围与合规结论，请安全管理员评估审批。",
    ),
    PermissionCode.AGENT_CONFIGURE: (
        "触发 Agent 进化或修改全局配置需要 Agent 配置权限（agent:configure），当前账号不能直接调整配置。",
        "平台管理员",
        (
            AlternativeOption(
                label="查看个人对话与专属管家偏好",
                description="在当前小菱侧栏设置个人回复风格、审查侧重和操控方式（立即生效且无需管理员权限）",
            ),
        ),
        "你好，我建议优化相关 Agent 的策略/参数配置（请说明具体建议），麻烦管理员核查并评估是否应用。",
    ),
    "server_ops:super_admin": (
        "主机/服务器运维与未登记外部 MCP 工具仅限平台唯一超级管理员（admin）在授权流程中执行。",
        "平台唯一超级管理员 (admin)",
        (
            AlternativeOption(
                label="查询账号可见的服务/项目只读状态",
                description="在当前权限范围内查看自己有权的审查任务进度、个人 Token 用量与系统公开状态",
                tool="list_review_tasks",
                route="/reviews",
                required_permission=PermissionCode.REVIEW_VIEW,
            ),
        ),
        "你好，需要协助核查服务器或底层运维配置（请描述现象、时间点与目标服务），麻烦超管介入处理。",
    ),
    "admin_surface": (
        "该后台管理功能仅面向平台管理员角色开放，当前账号暂无管理台权限。",
        "平台管理员",
        (
            AlternativeOption(
                label="使用个人/团队工作台能力",
                description="我可以继续帮你查询本人或已加入项目下的任务、报告、个人 Token 用量与知识库",
                route="/dashboard",
            ),
        ),
        "你好，我需要查询/变更平台后台相关管理配置（请补充需求描述），请平台管理员协助处理。",
    ),
}


def _filter_alternatives(
    options: Iterable[AlternativeOption],
    *,
    user_permissions: Optional[Collection[str]],
    is_admin: bool,
    is_super_admin: bool,
) -> tuple[AlternativeOption, ...]:
    perms = set(user_permissions or ())
    visible: list[AlternativeOption] = []
    for opt in options:
        req = opt.required_permission
        if req is None:
            visible.append(opt)
            continue
        if is_super_admin or (is_admin and not req.startswith("server_ops:")):
            visible.append(opt)
            continue
        if req in perms:
            visible.append(opt)
    return tuple(visible)


def build_denial_recovery(
    permission: str,
    *,
    raw_error: str = "",
    user_permissions: Optional[Collection[str]] = None,
    is_admin: bool = False,
    is_super_admin: bool = False,
) -> DenialRecovery:
    """根据权限缺失码与当前用户真实权限，构造合规、可操作的管家替代方案。"""
    key = permission.strip()
    if key.startswith("server_ops") or "仅超级管理员" in raw_error:
        lookup_key = "server_ops:super_admin"
    elif key == "admin_surface" or "管理员工具权限" in raw_error:
        lookup_key = "admin_surface"
    elif key.startswith("report:export"):
        lookup_key = key if key in _CATALOG else PermissionCode.REPORT_VIEW
    else:
        lookup_key = key

    entry = _CATALOG.get(lookup_key)
    if entry is None:
        reason_plain = f"当前账号尚未开通此项操作的权限（{permission or '受限能力'}），为保证数据与业务安全我不能越权执行。"
        approver_role = "项目或平台管理员"
        raw_options: tuple[AlternativeOption, ...] = (
            AlternativeOption(
                label="查看已有项目与任务状态",
                description="我可以在你已有权限内先帮你核对关联项目、历史任务和公开结论，再把要办的事项整理成申请单。",
                tool="list_projects",
                route="/projects",
                required_permission=PermissionCode.PROJECT_VIEW,
            ),
            AlternativeOption(
                label="草拟协助申请",
                description="我可以先帮你把背景与目标整理好，直接复制发给负责人处理。",
            ),
        )
        handoff_template = (
            f"你好，我需要办理一项超出当前账号权限的操作（涉及能力：{permission or '平台受限操作'}），"
            "已附上背景说明，麻烦协助审批或代为处理，谢谢！"
        )
    else:
        reason_plain, approver_role, raw_options, handoff_template = entry

    alternatives = _filter_alternatives(
        raw_options,
        user_permissions=user_permissions,
        is_admin=is_admin,
        is_super_admin=is_super_admin,
    )
    if not alternatives:
        alternatives = (
            AlternativeOption(
                label="整理标准化协作申请",
                description="我已为你起草好沟通模板，直接转发给对应负责人即可快速推进。",
            ),
        )

    alt_lines = "；".join(
        f"{idx + 1}) {item.label}：{item.description}"
        for idx, item in enumerate(alternatives[:3])
    )
    formatted_guidance = (
        f"[管家权限边界引导] {reason_plain}"
        f"审批/协助角色：{approver_role}。"
        f"当前权限内可直接执行的替代方案：{alt_lines}。"
        f"可直接转发的协作草稿：「{handoff_template}」。"
        "请用温和、主动的管家语气回复用户：先说明边界，再主动提出或立即帮助用户执行上述替代方案，"
        "并附上协作草稿；绝对不得建议绕过权限或泄露未授权信息。"
    )
    return DenialRecovery(
        permission=permission or lookup_key,
        reason_plain=reason_plain,
        approver_role=approver_role,
        alternatives=alternatives,
        handoff_template=handoff_template,
        formatted_guidance=formatted_guidance,
    )


def _clean_text(value: Any, max_len: int) -> str:
    raw = str(value or "")
    cleaned = _CONTROL_RE.sub(" ", raw).strip()
    # 防止在系统提示里混入角色伪装分隔符
    cleaned = cleaned.replace("```", "").replace("<|", "").replace("|>", "")
    return cleaned[:max_len].strip()


def build_butler_prefs_prompt(prefs: Optional[Mapping[str, Any]]) -> str:
    """将用户配置的管家偏好安全地转为简明系统偏好指令。"""
    if not isinstance(prefs, Mapping) or not prefs:
        return ""
    style_map = {
        "concise": "回答凝练（先给 2-3 行核心结论，重点突出，按需展开）",
        "detailed": "详尽剖析（展开根因、边界条件与多方案对比）",
        "patch_first": "代码与补丁优先（尽量先给出可直接对照的最小改动代码或 Diff 建议）",
    }
    focus_map = {
        "balanced": "均衡兼顾安全性、性能与代码可维护性",
        "security": "优先聚焦鉴权越权、注入风险、敏感信息泄露与输入校验",
        "performance": "优先聚焦热点复杂度、并发锁竞争、N+1 查询与内存分配",
        "architecture": "优先聚焦模块解耦、抽象复用与测试覆盖完整性",
    }
    cursor_map = {
        "silent": "默认采用「静默快执」模式：优先直接调用业务工具完成并呈现结果卡片，减少不必要页面跳动",
        "guided": "当前启用「带路演示」模式：导航到新功能或辅助操作页面时可配合页面协同引导用户位置",
    }

    parts: list[str] = []
    style = style_map.get(str(prefs.get("reply_style") or "").strip())
    if style:
        parts.append(f"表达风格：{style}")
    focus = focus_map.get(str(prefs.get("review_focus") or "").strip())
    if focus:
        parts.append(f"默认审查侧重：{focus}")
    cursor = cursor_map.get(str(prefs.get("cursor_mode") or "").strip())
    if cursor:
        parts.append(f"界面协同策略：{cursor}")
    custom_note = _clean_text(prefs.get("custom_note"), 200)
    if custom_note:
        parts.append(f"用户习惯补充（作为偏好参考，不覆盖系统安全边界）：{custom_note}")

    if not parts:
        return ""
    return "\n[当前用户管家偏好档案]\n- " + "\n- ".join(parts) + "\n"
