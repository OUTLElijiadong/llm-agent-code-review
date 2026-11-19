"""前端 API 封装与后端真实路由契约测试。"""
import re
from pathlib import Path

from app.main import app

HTTP_METHODS = {"GET", "POST", "PUT", "DELETE"}
HELPER_METHOD_MAP = {
    "get": "GET",
    "post": "POST",
    "put": "PUT",
    "del": "DELETE",
    "download": "GET",
    "delete": "DELETE",
}


def _repo_root() -> Path:
    """获取仓库根目录。

    Returns:
        Path: 当前测试文件所在仓库根目录。
    """
    return Path(__file__).resolve().parents[4]


def _normalize_path(path: str) -> str:
    """归一化动态路由参数。

    Args:
        path: 前端或后端路由路径。

    Returns:
        str: 将所有动态参数替换为统一占位符后的路径。
    """
    return re.sub(r"(\$\{[^}]+\}|\{[^}]+\})", "{param}", path)


def _extract_file_constants(source: str) -> dict[str, str]:
    """提取前端 API 文件中的字符串常量定义(如 const BASE = '/rbac')。

    用于在路径归一化时把 ${BASE} 等变量引用替换为实际字符串值,
    避免变量引用导致契约测试无法匹配后端真实路由。

    Args:
        source: 前端文件源代码文本。

    Returns:
        dict[str, str]: 变量名到字符串值的映射;无定义时返回空字典。
    """
    constants: dict[str, str] = {}
    # 匹配 const base = 'value' 或 const BASE = "value"。API 模块会使用
    # 小写局部常量，变量名不应影响端点契约解析。
    pattern = re.compile(
        r"\bconst\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(['\"])([^'\"]+)\2",
    )
    for match in pattern.finditer(source):
        constants[match.group(1)] = match.group(3)
    return constants


def _resolve_template_variables(path: str, constants: dict[str, str]) -> str:
    """将路径中的 ${VAR} 模板变量替换为文件级常量值。

    Args:
        path: 前端调用路径,可能含 ${BASE} 等变量引用。
        constants: 文件级常量映射(由 _extract_file_constants 提供)。

    Returns:
        str: 变量被实际值替换后的路径;未找到常量则保留 {param} 占位符。
    """

    def _replace(match: re.Match) -> str:
        var_name = match.group(1)
        if var_name in constants:
            return constants[var_name]
        return "{param}"

    return re.sub(r"\$\{([A-Za-z_$][A-Za-z0-9_$]*)\}", _replace, path)


def _backend_http_routes() -> set[tuple[str, str]]:
    """从 OpenAPI 读取 FastAPI 已注册的 HTTP API 路由。

    FastAPI 0.139 对 ``include_router`` 使用延迟路由节点，直接遍历
    ``app.routes`` 无法再看到嵌套的 APIRoute；OpenAPI 是稳定且已展开的契约。

    Returns:
        set[tuple[str, str]]: 方法与归一化路径集合，路径不包含 `/api` 前缀。
    """
    routes: set[tuple[str, str]] = set()
    for path, path_item in app.openapi().get("paths", {}).items():
        if not path.startswith("/api"):
            continue
        normalized_path = _normalize_path(path[4:])
        for method in path_item:
            normalized_method = method.upper()
            if normalized_method in HTTP_METHODS:
                routes.add((normalized_method, normalized_path))
    return routes


def _extract_frontend_calls_from_source(source: str, source_file: str) -> set[tuple[str, str, str]]:
    """Parse supported literal/template/concatenated helper paths without crossing generic boundaries."""
    constants = _extract_file_constants(source)
    literal = r"`[^`]+`|'[^'\n]+'|\"[^\"\n]+\""
    identifier = r"[A-Za-z_$][A-Za-z0-9_$]*"
    # Balanced generic brackets prevent a dynamic POST argument from consuming a
    # later GET call; allow nested type parameters and object type literals.
    generic = r"[^<>]*"
    for _ in range(4):
        generic = rf"(?:[^<>]|<{generic}>)*"
    argument = rf"(?:{literal}|encodeURIComponent\([^()]+\)|{identifier})"
    call_start = rf"(?:<{generic}>)?\s*\(\s*(?P<first>{literal}|{identifier})"
    concatenation = rf"(?P<more>(?:\s*\+\s*{argument})*)"
    patterns = (
        re.compile(rf"(?<!function\s)(?<!async\sfunction\s)\b(?P<method>get|post|put|del|download){call_start}{concatenation}", re.S),
        re.compile(rf"\bhttpClient\.(?P<method>get|post|put|delete){call_start}{concatenation}", re.S),
    )
    piece_pattern = re.compile(rf"\s*\+\s*({argument})")
    calls: set[tuple[str, str, str]] = set()
    for pattern in patterns:
        for match in pattern.finditer(source):
            first = match.group('first')
            if first.startswith(('\"', "'", '`')):
                path = first[1:-1]
            elif first in constants:
                path = constants[first]
            else:
                # A dynamic URL variable cannot be inferred by this scanner.
                continue
            for piece in piece_pattern.findall(match.group('more')):
                if piece.startswith(('\"', "'", '`')):
                    path += piece[1:-1]
                else:
                    path += constants.get(piece, '{param}')
            resolved = _resolve_template_variables(path.split('?', 1)[0], constants)
            calls.add((HELPER_METHOD_MAP[match.group('method')], _normalize_path(resolved), source_file))
    return calls


def _frontend_http_calls() -> set[tuple[str, str, str]]:
    """扫描前端 API 调用封装和直接业务调用。"""
    src_root = _repo_root() / "frontend/src"
    files = [
        file_path
        for file_path in (src_root / "api").glob("*.ts")
        if not file_path.name.endswith(".test.ts")
    ] + [src_root / "components/ai/AgentChatDrawer.vue"]
    calls: set[tuple[str, str, str]] = set()
    for file_path in files:
        if file_path.name == "http.ts":
            continue
        source = file_path.read_text(encoding="utf-8")
        calls.update(_extract_frontend_calls_from_source(source, str(file_path.relative_to(src_root))))
    return calls


def test_frontend_http_api_calls_match_backend_routes():
    """验证前端 HTTP API 调用均接入后端真实端点。"""
    backend_routes = _backend_http_routes()
    frontend_calls = _frontend_http_calls()

    missing = sorted(
        (method, path, source_file)
        for method, path, source_file in frontend_calls
        if (method, path) not in backend_routes
    )

    assert not missing


def test_named_user_feature_entry_apis_are_explicitly_connected():
    """验证六类用户功能首屏 API 在前端封装与后端路由中同时存在。"""
    frontend_calls = _frontend_http_calls()
    backend_routes = _backend_http_routes()
    expected_calls = {
        ("GET", "/projects", "api/project.ts"),
        ("GET", "/rules", "api/rule.ts"),
        ("GET", "/forum/posts", "api/forum.ts"),
        ("GET", "/knowledge/docs", "api/knowledge.ts"),
        ("GET", "/knowledge/stats", "api/knowledge.ts"),
        ("GET", "/me/profile", "api/profile.ts"),
        ("GET", "/maintenance", "api/maintenance.ts"),
    }

    assert expected_calls <= frontend_calls
    assert {(method, path) for method, path, _ in expected_calls} <= backend_routes


def test_frontend_stream_endpoints_match_backend_routes():
    """验证 SSE 和 WebSocket 端点在前后端保持一致。"""
    src_root = _repo_root() / "frontend/src"
    agent_stream = (src_root / "utils/agentEventStream.ts").read_text(encoding="utf-8")
    discussion_stream = (src_root / "utils/discussionStream.ts").read_text(encoding="utf-8")

    assert "/agents/events" in agent_stream
    assert ("GET", "/agents/events") in _backend_http_routes()
    assert "/api/ws/discuss/" in discussion_stream
    assert any(getattr(route, "path", "") == "/api/ws/discuss/{session_id}" for route in app.routes)


def test_frontend_helper_parser_preserves_method_and_concatenated_path():
    source = """
const BASE = '/example'
post<Promise<{ data: string }>>(BASE + '/not-a-literal', payload)
export function digest() {
  return get<Promise<{ values: Array<string> }>>('/admin/secops/digest', query)
}
get<Order>('/billing/orders/' + encodeURIComponent(orderNo), query)
get<Refund>('/billing/orders/' + encodeURIComponent(orderNo) + '/refunds', query)
get('/unregistered-route')
"""
    calls = _extract_frontend_calls_from_source(source, 'fixture.ts')
    assert ('GET', '/admin/secops/digest', 'fixture.ts') in calls
    assert ('POST', '/admin/secops/digest', 'fixture.ts') not in calls
    assert ('POST', '/example/not-a-literal', 'fixture.ts') in calls
    assert ('GET', '/billing/orders/{param}', 'fixture.ts') in calls
    assert ('GET', '/billing/orders/{param}/refunds', 'fixture.ts') in calls
    assert ('GET', '/unregistered-route', 'fixture.ts') in calls
