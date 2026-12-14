"""
FastAPI应用核心配置模块
使用pydantic-settings从环境变量/.env文件加载所有配置项
"""

from pathlib import Path
from typing import List, Literal

from pydantic import Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy.engine import URL

_ENV_FILE = Path(__file__).resolve().parent.parent.parent.parent / ".env"

# 不安全的占位默认值 —— 生产环境若仍为这些值,直接拒绝启动
_INSECURE_JWT_SECRETS = {"", "code-review-platform-dev-secret-key"}
_INSECURE_API_KEYS = {"", "sk-xxxxx"}


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=str(_ENV_FILE) if _ENV_FILE.exists() else None,
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_env: str = "dev"
    log_level: str = "INFO"
    openapi_enabled: bool = True
    app_release: str = "dev"
    app_version: str = "4.1.79"
    # 小菱每日模型 Token 提醒阈值；仅告警，不阻断交互会话。0 表示关闭。
    assistant_daily_token_alert_threshold: int = Field(default=5_000_000, ge=0, le=100_000_000)
    # 注册验证码开关:生产默认开(dev/test 可关以便自动化测试)
    register_captcha_enabled: bool = True
    # 内测注册: 开启后注册必须携带管理员生成的一次性内测码。
    beta_registration_enabled: bool = False
    beta_code_pepper: str = ""

    # ── 恶意文件扫描 ──
    clamav_host: str = "clamav"
    clamav_port: int = 3310
    clamav_timeout: float = 5.0
    clamav_recheck_seconds: int = 30
    yara_rules_dir: str = "deploy/yara/rules"
    yara_match_timeout: int = Field(default=5, ge=1, le=60)
    malware_scan_fail_closed: bool = False
    source_archive_max_bytes: int = Field(default=20 * 1024 * 1024, ge=1, le=20 * 1024 * 1024)
    source_archive_clamav_timeout: float = Field(default=120.0, gt=0, le=300)
    source_archive_yara_total_timeout: float = Field(default=300.0, gt=0, le=600)

    db_host: str = "127.0.0.1"
    db_port: int = 3306
    db_user: str = "root"
    db_password: str = ""
    db_name: str = "code_review"

    jwt_secret: str = "code-review-platform-dev-secret-key"
    jwt_algorithm: str = "HS256"
    jwt_expire_seconds: int = 7 * 24 * 3600
    # 第一项用于新写入，后续项仅用于解密旧密文；生产必须配置独立于 JWT 的随机密钥。
    api_key_encryption_keys: List[str] = []

    # 支付渠道默认关闭。私钥和平台公钥以只读挂载文件提供，不写入代码仓库。
    billing_sales_enabled: bool = False
    billing_commercial_metering_ready: bool = False
    billing_entitlement_enforcement_ready: bool = False
    # 未进入可信计费账本的平台模型/远端服务调用默认拒绝；仅兼容旧部署时显式接受未计量成本才开启。
    billing_allow_unmetered_external_calls: bool = False
    # Use a separate Alipay sandbox app/key and isolated non-production database when selected.
    alipay_gateway_mode: Literal["production", "sandbox"] = "production"
    alipay_app_id: str = ""
    alipay_seller_id: str = ""
    alipay_private_key_path: str = ""
    alipay_public_key_path: str = ""
    alipay_notify_url: str = ""
    wechat_pay_app_id: str = ""
    wechat_pay_mchid: str = ""
    wechat_pay_merchant_serial: str = ""
    wechat_pay_merchant_private_key_path: str = ""
    wechat_pay_api_v3_key: str = ""
    wechat_pay_public_key_path: str = ""
    wechat_pay_public_key_serial: str = ""
    wechat_pay_notify_url: str = ""

    deepseek_api_key: str = "sk-xxxxx"
    deepseek_base_url: str = "https://api.deepseek.com"
    # 子 Agent 统一使用的默认模型;总调度者(Orchestrator)与小菱对话单独使用 pro。
    deepseek_model: str = "deepseek-v4-flash"
    # 总调度者与小菱(user/admin 两个 surface)默认使用 V4 Pro；计费按供应商当前 Pro 公布价格。
    deepseek_orchestrator_model: str = "deepseek-v4-pro"
    # 小菱消息含图片时临时切换的视觉模型(仅该次运行;结束后同会话回默认)。
    deepseek_vision_model: str = "deepseek-flash"
    # pro 模型返回“模型不可用”时,允许在同一轮自动回退到 flash;关闭则直接失败。
    deepseek_orchestrator_fallback_to_flash: bool = True
    deepseek_timeout: int = Field(default=60, ge=5, le=600)
    # 单轮从请求开始到首个可见输出（正文/工具调用）的最长等待；超时给出可读失败。
    responses_first_visible_timeout_seconds: int = Field(default=180, ge=30, le=1800)
    # 原生客户端写操作最低版本；无版本头的旧客户端保持兼容。
    min_native_client_version: str = "0.27.8"
    deepseek_max_retries: int = Field(default=2, ge=0, le=5)
    deepseek_temperature: float = Field(default=0.2, ge=0, le=2)
    deepseek_chunk_threshold: int = 32000
    # 完整沙箱需要跨越排队、部署、测试和报告阶段；工具轮数过低会在沙箱
    # 已成功时提前把 Responses 会话标记为 max_rounds_exceeded。
    agent_responses_max_rounds: int = Field(default=128, ge=20, le=128)
    # 上传后的固定全量验证在一个工具调用内等待唯一沙箱终态，避免模型提前
    # 结束或反复轮询。上限覆盖最长语言 profile 与报告后处理。
    agent_full_validation_wait_seconds: int = Field(default=600, ge=60, le=900)
    # 仪表盘聚合(问题统计/可见项目)进程内缓存秒数;0 关闭。一次工作台加载会并发
    # 请求 summary/risk/issue-type 三个接口,共享同一份计算结果,避免逐任务串行解析重复跑三遍。
    dashboard_stats_cache_seconds: int = Field(default=30, ge=0, le=600)
    # DeepSeek V4 上下文窗口与内部 Agent 投影预算。完整 transcript 仍持久化供审计。
    deepseek_context_window_tokens: int = 1_000_000
    deepseek_max_output_tokens: int = 65_536
    # 项目级白盒审计需要同时承载漏洞、入口和危险汇，不能沿用通用 Agent 的 4096 token 默认值。
    security_semantic_max_output_tokens: int = Field(default=65_536, ge=4_096, le=65_536)
    deepseek_compaction_threshold_tokens: int = 850_000
    deepseek_compaction_keep_recent_tokens: int = 200_000
    # 项目级语义审计先使用保守批次，输出截断时再递归拆分。
    security_semantic_batch_chars: int = Field(default=60_000, ge=8_000, le=120_000)
    security_semantic_min_split_chars: int = Field(default=2_000, ge=512, le=24_000)
    security_semantic_max_split_depth: int = Field(default=12, ge=1, le=12)
    security_semantic_max_requests: int = Field(default=256, ge=1, le=512)
    security_semantic_timeout_seconds: int = Field(default=3_600, ge=60, le=7_200)
    security_semantic_max_findings_per_batch: int = Field(default=12, ge=1, le=50)
    security_semantic_max_graph_items_per_batch: int = Field(default=20, ge=1, le=100)
    # static_full / triage 只调度可在共享请求预算内闭合的多文件语义窗口。
    security_semantic_bounded_total_chars: int = Field(default=32_000, ge=512, le=2_400_000)
    security_semantic_bounded_per_file_chars: int = Field(default=8_000, ge=512, le=240_000)
    security_semantic_bounded_max_files: int = Field(default=12, ge=1, le=32)
    # 全局审查并发上限:同时进行的后台审查任务数上限(2C2G 生产机默认 2)
    review_max_concurrency: int = 2
    allow_private_ai_base_url: bool = False
    enforce_ai_base_url_dns_check: bool = False

    # ── RAG 嵌入(embedding)配置 ──
    # 留空则降级为本地确定性哈希向量,保证无 Key 也能跑通(语义弱)。
    # 运行期可被 system_config 表(管理员在前端配置)覆盖。
    embedding_base_url: str = ""
    embedding_api_key: str = ""
    embedding_model: str = ""
    embedding_dim: int = 256  # 本地降级向量维度
    embedding_timeout: int = 30
    # 允许嵌入端点指向私网/容器内网(默认关闭保持 SSRF 防护):
    # 仅在部署了本地嵌入服务(如 compose 内 TEI)时由环境变量显式开启。
    embedding_allow_private_endpoint: bool = False

    agent_governance_scheduler_enabled: bool = True
    agent_mesh_dispatcher_enabled: bool = True
    agent_mesh_dispatch_interval_seconds: int = 2
    agent_mesh_dispatch_lease_seconds: int = 300
    # 已完成的 Responses 运行若 Mesh 回执写入失败,定期仅重放数据库回执,不重复调用模型。
    agent_run_receipt_recovery_interval_seconds: int = Field(default=15, ge=5, le=3600)
    # Agent Mesh 监管者每轮调度允许的最大轮数;1-5 之间,防止监管链无限循环。
    agent_mesh_supervision_max_rounds: int = Field(default=3, ge=1, le=5)
    # 空 Mesh 会话归档阈值:活跃但无消息、无 Responses 运行且超过此时长的会话将被归档。
    agent_mesh_empty_session_archive_hours: int = Field(default=24, ge=1, le=720)
    # 每个账号、每个入口最多保留的活跃会话数；归档只隐藏会话目录，不删除消息和审计记录。
    agent_mesh_max_active_conversations: int = Field(default=10, ge=1, le=100)
    # 管理小菱 JARVIS 巡逻:发现异常后采集只读证据。
    agent_jarvis_patrol_enabled: bool = True
    # 主动运维:巡逻发现新异常（证据指纹变化）时把简报交给在线管理小菱，
    # 由它直接组建只读巡检团队核验；改动服务器的写操作仍逐项等待管理员批准。
    # 同一证据按指纹幂等，只投递一次；可用环境变量关闭以节省模型费用。
    agent_jarvis_auto_dispatch_enabled: bool = True
    agent_jarvis_patrol_interval_seconds: int = Field(default=300, ge=60, le=86400)
    agent_jarvis_online_window_minutes: int = Field(default=10, ge=1, le=1440)
    # 动态子 Agent 团队的持久化队列和租约边界；小菱不计入子 Agent 槽位。
    agent_team_enabled: bool = True
    agent_team_max_active_children: int = Field(default=3, ge=1, le=32)
    agent_team_max_queue_length: int = Field(default=100, ge=1, le=10000)
    agent_team_task_lease_seconds: int = Field(default=300, ge=1, le=3600)
    agent_team_model_task_timeout_seconds: int = Field(default=180, ge=5, le=300)
    agent_team_dispatch_interval_seconds: int = Field(default=2, ge=1, le=60)
    agent_team_default_max_attempts: int = Field(default=3, ge=1, le=10)
    # 企业小菱队列只自动领取尚未开始的任务；运行中租约过期的任务仍需用户显式恢复，
    # 避免模型响应已计费但检查点未落库时被后台盲目重放。
    enterprise_assistant_worker_enabled: bool = True
    enterprise_assistant_worker_interval_seconds: int = Field(default=5, ge=1, le=60)
    enterprise_assistant_worker_batch_size: int = Field(default=5, ge=1, le=50)
    enterprise_assistant_worker_concurrency: int = Field(default=2, ge=1, le=8)
    enterprise_model_task_timeout_seconds: int = Field(default=180, ge=5, le=300)
    # 企业注册 Agent 团队首批只读成员只接收短文本片段；每个任务独立预占，
    # 单团队总预算同时受此上限、企业积分余额及适用的月度额度剩余共同约束。
    enterprise_agent_team_max_calls_per_task: int = Field(default=3, ge=1, le=20)
    enterprise_agent_team_max_input_tokens_per_call: int = Field(default=16000, ge=256, le=100000)
    enterprise_agent_team_max_output_tokens_per_call: int = Field(default=4096, ge=128, le=16000)
    enterprise_agent_team_max_budget_milli: int = Field(default=5000, ge=1, le=1_000_000_000)
    # 授权渗透测试七阶段流水线;探测类动作全部走既有沙箱单槽,
    # 这里只约束 LLM 推演线的并发上限与阶段产物尺寸。
    pentest_enabled: bool = True
    pentest_max_parallel_lines: int = Field(default=4, ge=1, le=4)
    pentest_max_hypotheses: int = Field(default=6, ge=1, le=12)
    pentest_max_window_hours: int = Field(default=24, ge=1, le=168)
    pentest_line_output_max_chars: int = Field(default=12000, ge=2000, le=60000)
    # 沙箱探测死线(秒): 轮询 3s 一拍, 达死线仍非终态即回收环境降级继续
    pentest_probe_wait_seconds: int = Field(default=480, ge=60, le=1800)
    # 单条推演线墙钟上限(秒): 含 LLM 重试在内, 超时线标失败不拖死阶段
    pentest_line_timeout: int = Field(default=420, ge=60, le=3600)
    # 渗透委托留存期(天): 终态委托超期由后台任务自动清理(含发现/报告), 0=关闭
    pentest_retention_days: int = Field(default=90, ge=0, le=3650)
    # 普通审查和圆桌报告留存；0 关闭相应策略，派生报告沿用父业务生命周期。
    report_success_retention_days: int = Field(default=30, ge=0, le=3650)
    report_failed_retention_days: int = Field(default=7, ge=0, le=3650)
    report_retention_batch_size: int = Field(default=25, ge=1, le=100)
    # 宿主机高频巡检/只读探测与可观测遥测流水留存期(天)；变更与高危记录永久保留，AI 调用保留计费汇总仅清空大文本正文
    ops_routine_execution_retention_days: int = Field(default=14, ge=0, le=3650)
    ops_execution_retention_batch_size: int = Field(default=1000, ge=50, le=5000)
    ops_execution_retention_max_batches: int = Field(default=30, ge=1, le=200)
    ai_call_log_payload_retention_days: int = Field(default=30, ge=0, le=3650)
    tool_call_log_retention_days: int = Field(default=30, ge=0, le=3650)
    agent_job_run_retention_days: int = Field(default=30, ge=0, le=3650)
    agent_knowledge_fetch_timeout: int = 15
    agent_knowledge_fetch_max_bytes: int = 1024 * 1024
    agent_knowledge_allow_private_urls: bool = False
    agent_knowledge_enforce_dns_check: bool = False
    agent_knowledge_github_token: str = ""

    # ── AgentSkill 自进化与总调度升级 ──
    # 双层调度总开关: True=意图分类+LLM 规划调用链; False=回退单层 handler
    # 出问题时可设 False 快速降级,不影响主流程
    chat_double_layer_enabled: bool = True
    # Skill 定时进化总开关(每日 03:00 跑 evolution,每小时跑 proactive_check)。
    # 默认关闭，避免部署后历史任务或缺省配置隐式消耗模型额度；管理员显式开启后
    # 仍受每个 Agent 的日预算闸门保护。用户主动对话和手动 Skill 调用不受影响。
    skill_scheduler_enabled: bool = False
    # Skill 事件触发总开关(订阅 event_bus 事件触发 Skill)。事件触发同样可能调用模型，
    # 因此默认关闭；需要自动学习时由管理员显式开启并配置预算。
    skill_event_trigger_enabled: bool = False
    # Skill 触发全局并发上限(定时+事件共用,防雪崩)
    skill_trigger_max_concurrency: int = 3
    # Skill 事件触发去抖窗口(秒,同 key 不重复触发)
    skill_event_debounce_seconds: int = 300
    # Agent SSE 跨 worker 广播。留空时自动降级为当前进程内事件总线。
    redis_url: str = ""

    # 反向代理与登录失败限流。生产 Nginx 会覆盖写入 X-Real-IP；应用只在
    # 直连对端属于这些网段时信任该请求头，避免客户端伪造 X-Forwarded-For。
    trusted_proxy_cidrs: List[str] = [
        "127.0.0.0/8",
        "::1/128",
        "10.0.0.0/8",
        "172.16.0.0/12",
        "192.168.0.0/16",
    ]
    login_failure_limit: int = Field(default=5, ge=1, le=100)
    login_failure_window_seconds: int = Field(default=60, ge=10, le=3600)

    # 远程项目异步导入队列。任务与租约落库，进程或容器重启后可重新领取。
    project_import_dispatcher_enabled: bool = True
    project_import_dispatch_interval_seconds: int = Field(default=2, ge=1, le=60)
    project_import_max_workers: int = Field(default=1, ge=1, le=4)
    project_import_max_attempts: int = Field(default=3, ge=1, le=10)
    project_import_lease_seconds: int = Field(default=900, ge=60, le=3600)

    # MCP Server 由平台在本地发现并转换为 function tools。DeepSeek 当前会忽略
    # 原生 type=mcp，因此不能把配置直接透传给上游。
    mcp_servers_json: str = "[]"
    mcp_allow_private_urls: bool = False
    mcp_timeout: float = 30.0
    agent_event_stream_maxlen: int = 500

    # 不可信代码只通过独立沙箱执行器运行，后端不挂载 Docker Socket。
    sandbox_enabled: bool = False
    sandbox_executor_socket: str = "/var/lib/prism-sandbox/agent.sock"
    sandbox_maintenance_file: str = "/var/lib/prism-sandbox/maintenance.lock"
    sandbox_executor_token: str = ""
    sandbox_default_ttl_hours: int = 72
    sandbox_max_ttl_hours: int = 168
    sandbox_max_concurrency: int = 1
    sandbox_required_runtime: str = "runsc"
    sandbox_mode: str = "strict"
    sandbox_allow_runc: bool = False
    sandbox_remote_targets_enabled: bool = True
    sandbox_max_repair_rounds: int = 2
    sandbox_repair_max_files: int = 3
    # 测试用例 LLM 生成总预算：超时后跳过动态白盒用例，只保留静态/黑盒链路。
    sandbox_agent_test_generation_seconds: int = Field(default=300, ge=60, le=600)
    # 进程内 TTL 缓存：相同源码/语言/测试模式的 agent 测试用例在窗口内直接复用。
    sandbox_agent_test_cache_seconds: int = Field(default=3600, ge=60, le=86400)
    # 长任务心跳与卡死回收。
    sandbox_heartbeat_seconds: int = Field(default=30, ge=10, le=300)
    sandbox_stuck_after_seconds: int = Field(default=900, ge=120, le=3600)
    sandbox_remote_timeout: int = 30

    # 宿主机运维白名单执行器；仅 Unix Socket，不开放 TCP。
    ops_executor_socket: str = "/run/prism-ops/agent.sock"
    ops_automation_enabled: bool = True
    # 成本保护:定时健康检查只采集状态和生成告警,默认不调用 LLM 诊断。
    ops_health_diagnosis_enabled: bool = False

    # ── 安全监控（security_monitor_service 规则阈值） ──
    security_monitor_enabled: bool = True
    security_monitor_interval_minutes: int = 5
    # SSH 登录来源白名单 CIDR；命中白名单的成功登录只入库不弹窗。
    security_ssh_allowlist_cidrs: List[str] = []
    security_failed_login_threshold: int = 20
    security_failed_login_window_hours: int = 1
    # Nginx 同一来源在单个窗口内重复返回 HTTP 400/403/444 的告警阈值。
    security_nginx_failure_threshold: int = Field(default=20, ge=1, le=5000)
    # Nginx 访问日志独立观察窗口，不复用已退役 FlyTrap 的历史配置。
    security_nginx_window_hours: int = Field(default=1, ge=1, le=24)
    # FlyTrap 已退役；默认不再采集、评估或生成上游恢复告警。
    security_flytrap_enabled: bool = False
    security_flytrap_threshold: int = 10
    security_flytrap_window_hours: int = 1
    security_backup_max_age_hours: int = 30
    security_backup_dir_max_gb: int = 10
    # 弹窗最低严重度：info<warning<high<critical
    security_popup_min_severity: str = "warning"
    # ── 小菱安全运营（SecOps，自动化攻防编排）──
    # 定时巡检：把四类传感器聚合成攻击源画像并生成告警（不落地封禁）。
    secops_patrol_enabled: bool = True
    # 自动封禁：默认关；打开后只处理"多源同时命中且不在白名单"的来源，每轮至多 5 个。
    secops_auto_block_enabled: bool = False
    # 基线核查探测的自有地址（如 https://lijiadong.cn）；留空则跳过网络探测。
    secops_public_base_url: str = ""
    # 允许作为渗透测试目标的自有主机名清单；为空时拒绝任何指向外部地址的委托。
    secops_asset_hosts: List[str] = []
    # 被动溯源情报服务固定前缀（执行器侧再做 URL 白名单校验）
    threat_intel_base_url: str = "http://ip-api.com/json"
    # 生产数据库内部威胁信号巡检（只读 mysql.general_log 采样；须先由运维开启
    # general_log 且 log_output=TABLE，未开启时该动作返回 ok=False 不影响整体巡检）。
    security_db_monitor_enabled: bool = True
    security_db_window_hours: int = 1
    security_db_sample_limit: int = 4000
    security_db_destructive_threshold: int = 1
    security_db_dump_threshold: int = 1
    security_db_error_threshold: int = 3
    # 生产数据库自动备份（调度）。开关默认关闭，须由最高管理员在 .env 显式开启；
    # 备份目录自动轮换清理由 backup.sh 按 BACKUP_RETENTION_DAYS 完成。
    backup_schedule_enabled: bool = False
    backup_schedule_retention_days: int = 14

    # ── AutoLoop 7×24 自主运维 ──
    # 状态与微信密钥落 system_config，不再依赖容器内 JSON 文件。
    autoloop_enabled: bool = True
    autoloop_interval_seconds: int = 300
    autoloop_auto_remediate_ops: bool = True
    autoloop_auto_secops_defense: bool = True
    autoloop_wechat_enabled: bool = False
    autoloop_wechat_provider: str = "wecom_webhook"
    autoloop_wechat_target: str = ""
    autoloop_wechat_topic: str = ""
    autoloop_state_path: str = "data/autoloop_state.json"

    # ── 审批自动化 ──
    # 默认自动审批所有非「删除核心生产数据 / 修改生产数据」事项。
    approval_auto_approve_enabled: bool = True
    # 创建点自动续跑（Responses 工具）；默认关闭，开启前需完成真实执行器/取消竞争测试。
    approval_auto_continue_enabled: bool = True
    approval_auto_review_enabled: bool = True

    max_upload_size: int = 20 * 1024 * 1024  # 20MB
    allowed_extensions: List[str] = ["*"]

    cors_origins: List[str] = ["http://localhost:5173"]

    @property
    def db_url(self) -> str:
        """构建数据库连接URL"""
        if self.db_host.lower() == "sqlite" or "sqlite" in self.db_name:
            return f"sqlite:///./{self.db_name}.db"
        return URL.create(
            "mysql+pymysql",
            username=self.db_user,
            password=self.db_password,
            host=self.db_host,
            port=self.db_port,
            database=self.db_name,
            query={"charset": "utf8mb4"},
        ).render_as_string(hide_password=False)

    @model_validator(mode="after")
    def _guard_deepseek_context_budget(self) -> "Settings":
        problems: List[str] = []
        if not 100_000 <= self.deepseek_context_window_tokens <= 1_000_000:
            problems.append("DEEPSEEK_CONTEXT_WINDOW_TOKENS 必须在 100000 到 1000000 之间")
        if not 128 <= self.deepseek_max_output_tokens <= 384_000:
            problems.append("DEEPSEEK_MAX_OUTPUT_TOKENS 必须在 128 到 384000 之间")
        if self.security_semantic_max_output_tokens > self.deepseek_max_output_tokens:
            problems.append("SECURITY_SEMANTIC_MAX_OUTPUT_TOKENS 不能超过 DEEPSEEK_MAX_OUTPUT_TOKENS")
        input_budget = self.deepseek_context_window_tokens - self.deepseek_max_output_tokens
        if input_budget <= 0:
            problems.append("DEEPSEEK_MAX_OUTPUT_TOKENS 必须小于上下文窗口")
        elif not 1_000 <= self.deepseek_compaction_threshold_tokens <= input_budget:
            problems.append("DEEPSEEK_COMPACTION_THRESHOLD_TOKENS 必须在 1000 到可用输入预算之间")
        if (
            not 1_000
            <= self.deepseek_compaction_keep_recent_tokens
            <= max(
                self.deepseek_compaction_threshold_tokens,
                0,
            )
        ):
            problems.append("DEEPSEEK_COMPACTION_KEEP_RECENT_TOKENS 必须在 1000 到压缩阈值之间")
        if self.security_semantic_min_split_chars >= self.security_semantic_batch_chars:
            problems.append("SECURITY_SEMANTIC_MIN_SPLIT_CHARS 必须小于初始语义批次字符数")
        if self.security_semantic_bounded_per_file_chars > self.security_semantic_bounded_total_chars:
            problems.append("SECURITY_SEMANTIC_BOUNDED_PER_FILE_CHARS 不能超过有界语义总字符数")
        if (
            self.security_semantic_bounded_total_chars
            > self.security_semantic_bounded_per_file_chars * self.security_semantic_bounded_max_files
        ):
            problems.append("SECURITY_SEMANTIC_BOUNDED_TOTAL_CHARS 不能超过单文件上限与文件数上限的乘积")
        # split 最坏可形成约 4 * chars / min_split 个叶片；invalid_item
        # 每个节点最多消耗原调用和契约修复各一次，并预留一次数据流请求。
        max_terminal_leaves = max(1, (self.security_semantic_max_requests + 1) // 4)
        safe_bounded_chars = max_terminal_leaves * self.security_semantic_min_split_chars // 4
        if self.security_semantic_bounded_total_chars > safe_bounded_chars:
            problems.append(
                f"SECURITY_SEMANTIC_BOUNDED_TOTAL_CHARS 超过共享请求预算的保守闭合上限 {safe_bounded_chars}"
            )
        # 分割点会尽量贴近换行边界，最坏时较大子叶约为父节点的 3/4。
        # 配置深度必须足以把有界窗口降至终端叶片上限。
        required_split_depth = 0
        worst_leaf_chars = self.security_semantic_bounded_total_chars
        while worst_leaf_chars > self.security_semantic_min_split_chars:
            worst_leaf_chars = (worst_leaf_chars * 3 + 3) // 4
            required_split_depth += 1
        if self.security_semantic_max_split_depth < required_split_depth:
            problems.append(
                f"SECURITY_SEMANTIC_MAX_SPLIT_DEPTH 不足以在最坏分割下闭合有界语义窗口,至少需要 {required_split_depth}"
            )
        # 使用高于数据库当前 500 字符路径上限的保守开销，防止
        # 路径、语言和分隔标记使有界窗口意外拆成多个初始批次。
        bounded_batch_estimate = (
            self.security_semantic_bounded_total_chars + self.security_semantic_bounded_max_files * 2_168
        )
        if bounded_batch_estimate > self.security_semantic_batch_chars:
            problems.append("有界语义窗口连同文件路径开销必须能够装入一个初始批次")
        if problems:
            raise ValueError("检测到无效的 DeepSeek 上下文预算: " + "; ".join(problems))
        return self

    @model_validator(mode="after")
    def _guard_production_secrets(self) -> "Settings":
        """非 dev 环境下,拒绝使用不安全的默认密钥/API Key 启动。

        生产忘配 .env 时会静默沿用公开的默认 JWT 密钥,导致任何人都能伪造令牌;
        此处在配置加载阶段直接 fail-fast,把隐患暴露在启动而非线上。
        """
        if self.app_env.lower() == "dev":
            return self
        problems: List[str] = []
        if self.jwt_secret in _INSECURE_JWT_SECRETS:
            problems.append("JWT_SECRET 仍为默认/空值,请设置为足够随机的字符串")
        if self.deepseek_api_key in _INSECURE_API_KEYS:
            problems.append("DEEPSEEK_API_KEY 未正确配置")
        if self.alipay_gateway_mode == "sandbox" and self.app_env.lower() in {"prod", "production"}:
            problems.append("ALIPAY_GATEWAY_MODE=sandbox 不得在生产环境启用")
        if self.beta_registration_enabled:
            beta_pepper = self.beta_code_pepper.strip()
            if len(beta_pepper) < 32 or beta_pepper.lower().startswith(("change_me", "please-change-me")):
                problems.append("BETA_CODE_PEPPER 必须配置至少 32 字符的独立随机密钥")
            elif beta_pepper == self.jwt_secret.strip():
                problems.append("BETA_CODE_PEPPER 必须与 JWT_SECRET 不同")
        encryption_keys = [key.strip() for key in self.api_key_encryption_keys if key.strip()]
        if not encryption_keys:
            problems.append("API_KEY_ENCRYPTION_KEYS 未配置独立密钥")
        elif len(encryption_keys[0]) < 32 or encryption_keys[0].lower().startswith("change_me"):
            problems.append("API_KEY_ENCRYPTION_KEYS 第一项必须是至少 32 字符的随机密钥")
        elif encryption_keys[0] == self.jwt_secret:
            problems.append("API_KEY_ENCRYPTION_KEYS 第一项必须与 JWT_SECRET 不同")
        if not self.malware_scan_fail_closed:
            problems.append("MALWARE_SCAN_FAIL_CLOSED 在非 dev 环境必须为 true")
        if self.sandbox_enabled and len(self.sandbox_executor_token.strip()) < 32:
            problems.append("SANDBOX_EXECUTOR_TOKEN 启用沙箱时必须至少 32 字符")
        if not 1 <= self.sandbox_default_ttl_hours <= self.sandbox_max_ttl_hours <= 720:
            problems.append("沙箱保留时间配置不合法")
        if not 1 <= self.sandbox_max_concurrency <= 8:
            problems.append("SANDBOX_MAX_CONCURRENCY 必须在 1-8")
        if self.sandbox_mode not in {"strict", "local_development"}:
            problems.append("SANDBOX_MODE 只能是 strict 或 local_development")
        if self.sandbox_allow_runc and self.sandbox_mode != "local_development":
            problems.append("SANDBOX_ALLOW_RUNC 只能在 local_development 模式启用")
        if problems:
            raise ValueError(
                f"检测到不安全的生产配置(APP_ENV={self.app_env}): " + "; ".join(problems),
            )
        return self


settings = Settings()
