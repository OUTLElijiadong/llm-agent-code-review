# 验收记录：企业与计费体系

## 4.1.75 支持中心与管理外壳回归

- 用户体验：工单与反馈各使用现有标签定位，筛选与操作放在同一行，窄屏允许换行。删除重复标题、空态提示尾句及自动更新说明，错误、回复、状态和重试入口继续显示。
- 开发体验：支持页直接从路由查询参数计算当前标签，保留其他查询参数和反馈草稿。管理员标题由管理外壳呈现，普通用户仍有页面标题。
- 智能体体验：小菱继续读取唯一的支持页路径和当前分区标记。选择反馈、由网址切回工单和无效分区回退均有回归覆盖。
- 服务器定向前端回归 7 个文件、90 项通过，变更文件 ESLint 通过。该证据覆盖管理外壳、支持页、工单和反馈错误恢复、页面分区、充值弹窗组件。登录后的生产浏览器复查单独记录。
- 实际发布 SHA 为 `5599ff9ebe821613c76597f721bafbde28ccbf4d`。正式站就绪接口一致，数据库 head 为 `123_admin_entitlement_token_grants`，发布备份在独立 MySQL 恢复 182 张表，两项执行器均为 active。
- 普通审查员在 4.1.74 正式页面实测看到会员已开通。通过代码小菱发送纯文本时仍提示未进入可信计费作用域。生产赠予审计显示有有效记录、额度仍有余额、没有赠予结算。4.1.75 发布不包含此修复。
- 4.1.75 实测支付宝和微信商户配置均未就绪，正式计价目录未通过校验，支付销售关闭。用户要求后续同时处理前端、会员计量、业务团队调度及支付联调，测试过的改动按同一发布线整合。

## 2026-11-18 4.1.68 生产发布与后端全量测试：4.1.68 已发布，后端全量测试未全绿

- 生产版本 `4.1.68`，发布 SHA `5f831685ad231289a439ff2f422f911feedcf83f`；Backend、Frontend、decoy 镜像与发布账本一致，Alembic 唯一版本 `123_admin_entitlement_token_grants`。本机与公网 `/healthz`、`/readyz` 返回目标版本与 SHA，关键容器 healthy；运维与沙箱 executor 已恢复 active。
- 发布前备份 `backups/code_review_20261118T000034Z_5f831685ad23.sql.gz` 已通过完整性校验；隔离恢复验证 182 张表，Alembic 123。4.1.68 修复企业订阅状态查询漏导入 `Enterprise` 模型的问题，保留既有付费/赠予/到期判定。
- 前端 Vitest 全量命令退出码为 0（本轮记录未保留总用例数）；前后端与部署构建完成。后端全量只运行一轮，结果 **11,414 passed、842 skipped、362 failed、32 errors**，3357.30 秒；不能记为全量通过。
- 32 个 setup error 对应的原企业项目/权限用例修复后定点 **32 passed**；4 个 Nginx 安全头用例定点 **4 passed**。全量运行报告仍记录 362 个 failure，其中其余项未逐一分诊，且这四个 Nginx 用例在全量与单项结果间存在差异。本轮依照要求没有第二次全量运行。
- 生产发布提交已在服务器分支 `codex/admin-xiaoling-scope-20261118`；GitHub remote push 未完成，服务器没有可用 HTTPS 凭据且 SSH host key 未信任。此次生产发布不依赖 GitHub push。
- 真实登录平台管理员浏览器中的赠予、撤销流程未验收；支付宝/微信商户沙箱与真实收款仍未具备商户资质。保持销售门关闭。


## 2026-11-18 生产模型费率与售价核验（只读）

- **生产状态**：观测时间 `2026-11-17T20:13:15Z`。`www.lijiadong.cn/healthz` 与 `/readyz` 均为 HTTP 200，版本 `4.1.66`、release `5aee87f6ac9feb397bb5f3d59b052c529a21ad21`；容器 healthy，数据库唯一 head 为 `122_platform_model_cost_ledger`。
- **当前费率目录**：从生产 Backend 进程调用只读 `public_pricing()`，当前目录为 `9f87b58904f48a93c8ca9aed56436659bf18568064991be275969530e0b480cf`，生效时间仍为 1970-01-01；积分包为 1,000 credits / ¥4.00，三种 Flash 名称用户费率均为输入 1、输出 4 milli-credits/token。`model_pricing_ready=false`，Search/Fetch 的成功调用费率均为 `null`。当前目录没有人民币模型价格来源及核验时间，模型成本人民币列为空，故**当前目录尚未通过模型计费就绪门**；以上公开费率不能视为已批准的新目录或开售。
- **当前实际模型配置**：全局 LLM 有效配置为 DeepSeek `deepseek-flash`；模型注册表中也存在 `deepseek-v4-pro`，但它不在平台可计费模型名单内。官方文档说明旧 `deepseek-v4-flash`、`deepseek-v4-flash-vision-exp` 名称目前路由到 Flash 并按 Flash 价收费；V4 Pro 与 Flash 不能共用同一费率。
- **官方来源复核**：DeepSeek 当前价格页列明 Flash 峰时缓存未命中输入 ¥2 / US$0.30 每百万 Token、输出 ¥8 / US$1.20；闲时为峰时一半。V4 Pro 峰时为 ¥9 / US$1.32 输入、¥27 / US$3.96 输出。[DeepSeek 官方中文价格页](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/) [DeepSeek 官方英文价格页](https://api-docs.deepseek.com/quick_start/pricing/)。中国银行在 2026-11-18 00:15:40 公布美元现汇卖出价 668.25 元/100 美元，即 ¥6.6825/USD；[中国银行外汇牌价](https://www.boc.cn/sourcedb/whpj/)。
- **Flash 直采毛利测算**：以当前积分包折算，输入用户收入 ¥4.00 / 百万 Token，输出 ¥16.00 / 百万 Token。沿用目录内较保守的汇率 ¥6.7168/USD，US$0.30 / US$1.20 折算成本分别为 ¥2.01504 / ¥8.06016，直采毛利约 49.624%。这超过目录的 30% 模型直采毛利线；但未扣支付手续费、税费、退款损失、基础设施费用，也不覆盖平台承担的管理员赠予 Token，因此不能据此保证全站盈利。V4 Pro 的现费率目录不含成本条目，不得按 Flash 用户价启用。
- **操作边界**：本次没有修改费率、配置、生产数据库或销售开关，没有发起真实模型/支付调用。创建新费率目录需要录入新鲜的中英文官方价格与汇率来源，再由不同于创建人的获授权复核账号批准；系统要求至少提前一小时生效。当前浏览器没有已登录的 Prism 管理员会话，故未代替管理员创建或审批。用户此前确认暂无营业执照和支付宝/微信商户账号，真实收款与商户沙箱仍未具备条件。
- **测试边界**：本次只读审计无代码改动，不重复运行此前全量测试；生产全量测试结果沿用本文件已有记录，不能标记为新一轮通过。


## 2026-11-18 小菱根路由回执修复（4.1.66，已发布）

- 服务端允许导航到 `/`，前端守卫会按当前账号角色重定向到默认首页；旧回执仍核验 `/`，将合法跳转误报为未确认。修复后复用 `getRoleHomePath()` 得到账号对应的预期目标；没有已加载身份时不推测目标，权限校验与审批不变。
- 新增根路径下普通账号和管理员首页回归，定向测试 2 项通过；改动文件 ESLint、`vue-tsc` 与 Vite 生产构建通过。
- 已按正式脚本发布：版本 `4.1.66`，代码提交 `5aee87f6ac9feb397bb5f3d59b052c529a21ad21`。生产发布账本、Backend `APP_RELEASE`、Backend/Frontend 镜像 SHA 一致；`/healthz`、`/readyz`、HTTP→HTTPS 冒烟通过，生产首页 HTTP 200；数据库保持唯一 head `122_platform_model_cost_ledger`。
- 发布前备份已独立恢复验证：178 张表，Alembic `122_platform_model_cost_ledger`。未重跑此前已执行的全量后端套件；此前结果为 11,452 项通过、839 项跳过、20 项失败，其中一处陈旧 fixture 已修正并定向通过，余下 19 项尚未分诊。
- 普通浏览器已登录账号下实际点击 `/` 并核验不同角色落点，本次未完成；需在可用的已登录 Safari 会话中验收。
## 2026-11-17 运行代次与团队控制续修（4.1.51 候选，未发布）

- 企业小菱五个运行领取入口携带已领取的代次，运行构建、结果回传和最终发布前核验当前代次；旧执行者无法以迟到结果覆盖新运行。团队取消/重试在独立事务中核验来源、目标、权限和澄清，并固定父运行锁顺序；任务与团队错配、不可重试状态在产生澄清前拒绝。
- 本机隔离 MySQL 独立复跑团队控制和聊天权限 **38 项通过**，四个入口三种代次接管时机 **12 项通过**；另有相关 MySQL/单元组合 **135 项通过**，兼容探针 **42 项通过**及假 Docker 发布故障矩阵通过。部分测试使用模型、订阅及额度替身；未覆盖真实供应商或商户。
- 本阶段没有实现同一代次内的独立执行 owner，重复执行者可能使活跃请求保守中断或冻结；调用方若持有冲突锁，等待时长受数据库配置影响。销售和企业跨会话计费门保持关闭。提交 CI、生产备份恢复、发布及真实多账号浏览器仍待验收。

## 2026-11-17 续修候选（未发布）

- 生产只读核验：HTTPS 健康与就绪、运行镜像和 `APP_RELEASE` 均为 4.1.49 / `999d047baa9ebfdcbd0a904342924b0025ff9496`；Safari 复现两种管理员侧栏不一致，充值页的销售门关闭。候选版本预定为 4.1.50，尚未证明上线。
- 本地补充支付弹窗取消竞态、小菱按实际栏目感知及团队执行页面操作、企业工具独立短事务、陈旧模型账单隔离与双人证据对账，以及迁移 121 部署和回滚兼容门。人工证据不覆盖供应商原始记录，只有两项工具计数经两名管理员确认均为零才可走该对账路径。
- 本机独立 MySQL 空库迁移到 121 和账本证据/旧快照/真实团队调用竞态 **8 项通过**；论坛身份变更并发 **3 项通过**；企业 Search/Fetch 真实执行器 MySQL **28 项分两批通过**，再加双执行者及外层锁 **12 项通过**（供应商使用替身）。双执行者重入会保守中断或冻结活跃调用，后续所有权方案见[任务书](企业小菱工具执行所有权_设计与任务.md)。
- 对完整回归发现的范围锁及权限快照升级死锁做修复后，隔离 MySQL 的归属、跨组并发、撤权和审批相关组合 **25 项通过**；高风险审批人降权/禁用的先后竞争 **4 项通过**；注册 Agent 截止时间 **2 项通过**。Search/Fetch 最终单次 MySQL 组合 **40 项通过**。真实权限快照下撤员排队影响无关组的限制见[待办](TODO_真实权限快照撤权并发.md)。
- 迁移兼容探针 **33 项通过**，受控假 Docker 的部署/回滚故障矩阵 **50 项通过**；真实生产镜像与迁移中途断电未验证。前端全量 **212 文件、3,013 项通过**。后端全量 **11,969 通过、2 失败、6 跳过、5 预期失败**：SQLite 测试夹具缺表已修复，所在文件 22 项通过；跨团队 MySQL 范围锁已修复，最终 MySQL 组合 14 项、团队和账本单测 110 项通过。运行期间仍有后续代码改动，不能当作最终候选的全量结果。隔离 Redis 补跑 8 项通过、1 项需本地 Unix 套接字环境而跳过。CI、生产真实多角色、商户和成本验收、备份恢复及上线观察均未完成。

## 2026-11-16：4.1.49 生产发布、Safari 只读验收与 T+60 观察

- **合并与 CI**：PR [#15](https://github.com/OUTLElijiadong/llm-agent-code-review/pull/15) 已合并；合并 SHA `999d047baa9ebfdcbd0a904342924b0025ff9496`，Git tree `c2f1b031c6221fa00a7df45ef33286af43432aee`。PR 必需检查全绿：Python 与 JavaScript/TypeScript CodeQL、前端、部署/执行器/故障注入及后端全量回归通过；真实 MySQL fresh-chain 覆盖迁移 120，最终后端结果 `11,859 passed, 5 xfailed, 14 warnings`。
- **生产发布**：发布账本 `DEPLOYED_AT_UTC=2026-11-16T11:58:51Z`；脚本于 `11:59:23Z` 输出完成。执行 `./deploy.sh all --revision 999d047baa9ebfdcbd0a904342924b0025ff9496 --confirm-no-external-chat-writers`。预检通过；备份和隔离恢复验证通过后才切换服务。Backend、Frontend 镜像均绑定合并 SHA，decoy 为 `4.1.49`；后端 `APP_RELEASE`、生产 Git HEAD、`VERSION` 和运行镜像一致。
- **数据库**：发布前备份 `/opt/code-review/backups/code_review_20261116T114808Z_999d047baa9e.sql.gz`，大小约 1.1 GB，SHA-256 `5a92680d55526726c2734a1985fc011262699ebe0c5429e0c6c90238c935b501`；gzip、校验和通过。在隔离容器 `cr_testdb` 恢复验证 177 张表，备份内迁移版本为发布前的 `119_chat_message_authority`。生产迁移成功至唯一 head `120_discussion_turn_watermark`。
- **即时、T+15、T+30 与 T+60 运维检查**：后端、前端、MySQL、Redis、ClamAV、decoy 均 healthy；Backend API 冒烟、公开 `/healthz` 与 `/readyz` 均返回 `4.1.49 / 999d047…`；HTTP→HTTPS 返回 308。`12:01:25Z` 与独立复核 `12:04:04Z` 两次即时 `ops-check.sh` 均通过。距发布账本时间 `11:58:51Z` 的 T+15 窗口检查于 `12:15:02Z` 完成（T+16:11），`status=ok`、`can_continue=true`、无阻断项；磁盘 76%、内存 27%；独立于 `12:16:30Z` 复跑仍通过。T+30 手动巡检于 `12:29:42Z` 返回 `status=ok`、`can_continue=true`、`blocking_checks=[]`：发布账本/镜像一致，关键容器健康，磁盘 76%、内存 28%，备份 gzip/checksum、维护任务、隔离恢复验证、迁移 `120_discussion_turn_watermark` 和 HTTPS 均通过。T+60 巡检于 `12:59:50Z` 完成（T+60:59），`status=ok`、`can_continue=true`、`blocking_checks=[]`；关键容器健康，磁盘 76%、内存 28%，备份 `code_review_20261116T114808Z_999d047baa9e.sql.gz` 年龄 1 小时且 gzip/checksum 通过，maintenance 任务年龄 16 小时（上限 48 小时），最近一次 restore verification 年龄 41 小时（上限 216 小时），迁移 current/head 均为 `120_discussion_turn_watermark`，HTTPS required、HTTP 308、health 正常。独立复跑于 `13:00:42Z` 完成（T+61:51），仍无阻断项。41 小时是既有恢复验证的年龄，不表示 T+60 现场执行了恢复。
- **生产运行时计费门快照（只读）**：`2026-11-16T13:46:14Z` 在生产 `cr_backend` 容器环境中读取当前设置和数据库费率目录，未读取或输出凭据。`BILLING_SALES_CODE_GATE_OPEN=false`、`billing_sales_enabled=false`、`billing_commercial_metering_ready=false`、`billing_entitlement_enforcement_ready=false`；Alipay/WeChat 有效销售状态均 `false`；`model_pricing_ready=false`；可计费模型定义数为 3；Search/Fetch 的 `milli_credits_per_success` 均为 `null`；`_CROSS_SCOPE_ATTRIBUTION_VERIFIED=false`。这证明该观察时点销售和企业跨会话计费门关闭。有效渠道状态在前置门关闭时会短路，因此不能由 `false` 推断商户凭据不存在。
- **Safari 生产只读浏览**：在 Safari 当前已认证的平台超级管理员会话打开 `https://www.lijiadong.cn/`，页面落在 `/admin/operations`，管理员运行总览可见；点击小菱入口后，管理助手浮窗和既有对话可呈现。没有发送消息、触发模型调用或写入业务数据。它证明该管理员会话下的生产页面可加载，不证明匿名首页、普通用户、审查员、企业管理员、小组长或员工流程。
- **容量采样与口径**：本轮临时只读采样（原始终端输出未另存文件）：服务器 `top` 于 `12:24:10Z` 显示 4 CPU 主机 `93.2% idle`、load average `0.28/0.60/0.83`；后端容器内 4 次 1 秒 `psutil` CPU 样本为 `3.0/5.3/11.9/11.0%`，近时 `docker stats` 后端为 `29.80%`。管理员页短时间显示 CPU `33.3%` 和 `100%`，而后续短采样未见持续满载；各工具采样窗口及主机/容器口径不同，不能直接换算，也不能据此确认页面异常或持续过载。`ps %CPU` 是生命周期平均；`ps -eLo` 的 RSS/%MEM 是共享进程地址空间口径，不是线程独占内存。当前容器 `cr_testdb` 是测试库，不能把其 `mysqld` 与 `cr_mysql` 误判为两个生产库。
- **工作树保护**：生产 tracked/staged 改动为 0。原有 120 个未跟踪文件保留；发布脚本新增 1 个 `.env` 发布前快照，因此现在为 121 个未跟踪文件。未读取、修改或删除快照及其他未跟踪内容。
- **UX/DX/AX 与边界**：本次修复的是相等发布水位会重开旧小菱讨论的权限边界；CI、迁移兼容探针和生产门禁都通过。Safari 只读页验证仅覆盖当前超级管理员会话；T+60 运维检查只证明该观察时点的发布和服务状态，不证明真人企业角色流程、真实模型账单或支付资金链。生产多角色业务验收、支付宝/微信资金对账、真实供应商账单和完整成本证明仍待完成。生产计费门快照显示销售与企业跨会话计费门关闭，不代表商户渠道已通过验收；未完成商业验收前不批准开放销售或企业群/私聊跨会话计费。

## 2026-11-17：生产后本地计费与企业 Agent 团队续修（管理员界面续修前快照；未发布）

- 计费下单现在同时要求模型费率目录就绪；费率目录服务不可用时，报价接口返回 503；目录可读但当前模型来源或费率未达 ready 时，支付渠道显示未就绪，订单接口在创建订单或调用支付 provider 前返回 503。企业成员的公开论坛 API 与前端路由均拒绝访问；成员目录无法确认时前端也阻止公开论坛路由，后端对活跃企业成员统一返回 403。企业内部论坛、群聊、公告和知识功能不受影响。
- 企业 Agent 团队依赖从“等待前序任务完成”补为“传递已完成前序结果”：运行时只读取同团队完成任务的结构化结果，按声明顺序传递；累计 UTF-8 JSON 不超过 `min(32,000 bytes, floor(max_input_tokens_per_call / 4) bytes)`。这是保守字节上限，不代表 tokenizer 精确 Token 数。损坏、非对象或超限结果会在请求前写为任务失败，不发送模型请求；其下游依赖也会失败终止，同企业独立任务继续调度。已有未结算账单时转为待核对，保留财务冻结；每次模型请求发送前会检查团队待核对状态和未知账单，拒绝新的调用，已经发出的供应商请求仍无法撤回。Agent 收到的前序结果以 JSON 参考资料注入语言识别描述或代码审查规则，并明确标记为不可信内容；不改变服务端权限、项目范围、审批或付款人校验。
- 企业注册 Agent 团队工具 schema 现在开放 `security_sentinel` 与顶层项目 ID；服务端仍重验项目执行权限和 `security:scan`，只读扫描必须直接读取绑定项目，不能依赖前序任务结果。进度页新增代码审查结构化发现详情；按现有会话、团队和项目读取权限显示，折叠内容最多显示 20 条并保留总数。
- 定向验证：相关后端组合 **144 项通过、4 条警告**；前端完整套件 **210 个文件、2,988 项通过**；Python Ruff/编译、改动文件 ESLint、前端类型检查/生产构建和 `git diff --check` 通过。后端队列回归用生产 `autoflush=False` 会话验证超限任务终止、独立任务继续、失败下游关闭、未结账单保留，以及团队待核对或发现未知账单时不再发起新模型调用。另新增 MySQL `REPEATABLE READ` 双事务状态汇总回归；本机没有运行 Docker daemon，因此该用例本地跳过，等待 CI 的一次性 MySQL 作业实跑。测试使用本机合成数据；Vitest 输出 Vue 组件和 jsdom 导航相关测试环境警告，但退出码为 0。
- 此续修尚未提交、推送、合并或部署；生产仍为 `4.1.49 / 999d047baa9ebfdcbd0a904342924b0025ff9496`，未对生产写入或调用支付/模型 provider。后端全量、MySQL head 120 全链、CI、独立代码复核、真实浏览器多角色与商业收款仍须后续验收；开售与企业跨会话计费锁保持关闭。

## 2026-11-17 管理页导航、支付渠道弹窗与小菱页面上下文（本地未发布）

- 截图复核确认，两套管理员布局对计费与工作区入口的分组不一致，且支持中心有重复面包屑、说明和状态标签。新增单一 `adminNavigation.ts` 分类定义，管理员专用壳和应用壳按当前路由守卫/RBAC、空间状态和已核实的企业成员身份筛选后使用相同的“平台治理 / 计费与对账 / 工作区 / 社区与支持”；路由变化时当前组自动展开，用户可手动收起至下次路由变化。普通用户侧栏也把充值入口加入个人空间组。手机端分类横向滚动时不压缩标题；平台配置与支持中心去掉重复页内说明，支持中心保留一个页面标题。
- 个人充值、审查员月订阅、企业席位及企业钱包统一先展示支付确认弹窗；弹窗显示商品、数量、付款企业和金额预览，并在其中选择支付宝/微信。既有企业续费/充值显示从企业列表解析的公司名，新建企业显示输入名称。确认时重新查询目录；请求绑定 `expected_pricing_version` 和 `expected_amount_fen`，服务端比较当前版本/金额，不一致返回 409 且不创建订单，页面更新金额并要求再次确认。支付渠道、商品是否可售和最终订单金额仍由服务端裁定。
- 普通小菱与管理员小菱在开始每轮时附带当前路由/分区；后端按注册路由映射页面名与用途，拒绝不安全路径和未知页面线索。此信息仅帮助理解用户当前页面，不授予资源访问或操作权限，原工具授权、当前会话校验和风险确认不变。
- 后端风险复核另发现企业团队模型调用在 provider 已返回后、结算事务提交前存在崩溃窗口，且注册 Agent 分支错误引用 usage-validation 异常类，会把缺用量路径变成 `AttributeError`。现增加 provider attempt 持久标记；成功 usage 在持有团队最终授权锁的事务内结算；确知 provider 回调尚未调用时才允许原子清标记并释放；任何 `reserved/unknown` 账单均形成同团队外呼阻断。待核账单状态现在映射到 dispatcher 的 `reconciliation` 统计项，不再触发缺失统计键。
- 验证：前端全量 **210 个测试文件、2,995 项通过**；当前截图相关前端 **7 个文件、230 项通过**。`vue-tsc`/Vite 生产构建、目标 ESLint、Python Ruff/编译和 `git diff --check` 通过。完整后端 `pytest -q --no-cov` **11,194 passed、738 skipped、0 failed**；在团队 reservation 状态查询加 MySQL 当前读锁后，当前代码的账本/计量/团队与 gated MySQL 组合 **84 passed、8 skipped**。MySQL 8 个用例因本机 Docker 未运行而跳过；head 120 fresh-chain 仍待 CI。
- 不涉及线上浏览器、企业多角色真账号、模型供应商或商户。生产最近记录为 4.1.49；本地工作树变更仍未提交、推送或发布。商户沙箱/真实资金对账、真实供应商总成本证明、生产备份恢复与发布后业务验收依旧待完成，销售门与跨会话计费锁继续关闭。

## 2026-11-16：4.1.48 生产发布与观察（已完成）

- **版本与提交**：PR #13 合并 SHA `c038c0a1acb2141a8c6387820aa2893aa91feb21`，版本 `4.1.48`，生产账本记录发布时间 `2026-11-16T04:14:30Z`。生产 `/healthz` 和 `/readyz` 均返回 4.1.48 与同一 SHA；T+60 后的复核仍一致。
- **备份与迁移**：发布前备份 `/opt/code-review/backups/code_review_20261116T035431Z_c038c0a1acb2.sql.gz`，SHA-256 `3f03408c3111612289863ca2cb64b806dc1a6bafdbd9a20b6e7c8d4754d5c570`；隔离恢复验证 177 张表。生产 Alembic current/head 为 `119_chat_message_authority`；本次无新迁移。
- **巡检观察**：定时 `prism-ops-check.service` 在 T+15 附近 `04:31:37Z`、T+30 附近 `04:47:28Z`、T+60 附近 `05:13:03Z` 均输出 `status=ok`、`blocking_checks=[]`；MySQL、Redis、ClamAV、Backend、Frontend 均 healthy；HTTP→HTTPS 为 308，Alembic current/head 均为 119。`05:25:35Z` 手动巡检再次返回 `status=ok`，磁盘 75%、内存 27%，备份 gzip/checksum 正常。上述为发布运维证据，不是企业角色业务验收。
- **商业与业务边界**：本次为已提交代码发布，不表示企业权限、真实多账号、支付宝/微信交易退款与渠道资金对账、供应商真实账单或全成本核算通过。商业验收/开售批准尚未通过；4.1.48 上线后的线上开售锁运行值未重新核验，本记录不作为该锁当前值的证据。企业群/私聊跨会话计费仍须独立验收。

## 2026-11-16：F2 小菱当前讨论权限硬门（发布前候选快照；最终状态见上节）

- **规则实现**：当前讨论从最近一条已完成小菱答复在发布事务中记录的“最后一条人类消息”边界之后开始；不会再用早于答复的占位消息 ID 代替实际发布时间。运行中占位和待澄清状态不会结束讨论。候选不限于冻结最近 30 条且不要求 `@小菱`。新消息按不可变的发送时 rank 判断，不因作者后来升权或降权而重写原指令等级；历史普通消息在缺少 rank 时按当前会话权限判断，历史 `@小菱` 缺少 rank 时 fail closed。发起人必须仍是当前有效成员，候选消息的决定者也必须在决定时仍有当前会话权限。必要权限证据和提示本身超过 12,000 字符预算、讨论超过 2,000 条消息或候选超过 64 条时拒绝启动；普通上下文则按完整消息由新到旧保留，较早的完整消息可能被舍弃。来源消息之后，同级/更高权限或发起人发言使旧运行失效，低权后续消息不会取消高权任务。新消息由服务端写入发送时 rank；迁移 120 新增 nullable 发布边界列。若已完成答复的发布水位等于当前来源消息 ID，该来源也属于已关闭讨论；只有 ID 更大的后续消息才可开启新讨论。旧答复缺少水位时仍按时间戳保守兼容，同秒消息保留在讨论里。
- **权限边界与可见结果**：模型发送、每个工具副作用和最终发布前重验会话来源、候选 fingerprint 与澄清结果；拒绝意见阻止最终发布。澄清不提升发起人的企业/项目/审批/资源权限或额度。同企业聊天与本地工具通过现有企业行锁串行；供应商网络请求期间不持锁。供应商请求已经发出后无法撤回。若该请求最终已结算，旧答复会被抑制，用户会看到“请按最新讨论重新发起”；已结算用量仍保留在原运行账本，依该运行冻结的企业/小组计费范围记账。用户重新发起会创建新运行并按正常规则计量。若供应商结果或费用未知，则保留对账状态，不以权限冲突为由释放预占。
- **审查修正与当前验证**：旧逻辑曾在已完成答复水位等于在途来源消息 ID 时漏掉相等边界，导致来源消息可能重开旧讨论。本机全量回归先复现 `test_only_completed_xiaoling_answer_closes_prior_discussion_scope` 失败，随后将闭合比较从 `<` 修正为 `<=`，并将回归改为断言相等水位会拒绝已关闭来源。讨论轮次与澄清聚焦测试 **29 passed**；完整后端套件 **11,127 passed、737 skipped、0 failed、2,502 warnings（692.95 秒）**；Ruff、Python 编译、`git diff --check` 通过。737 项跳过中包括依赖一次性 MySQL 的 fresh-chain；本机没有 Docker daemon/测试数据库，真实 MySQL 120 fresh-chain 仍须远端 CI 验证。迁移 120 的单测与迁移 119 schema/rank probe、F2 行为 probe是不同门，不能互相替代。
- **镜像兼容门修正**：`0dc41d79` 的远端部署回归正确拒绝了旧 F2 probe 未识别的新发布边界。probe 已更新为同时要求 ORM nullable BIGINT 列、共享锁内对最新人类消息的当前读，以及最终答复写入发布水位；新增两项突变验证，分别移除 ORM 列或水位赋值时必须拒绝该镜像。随后 `deploy/tests/test_scripts.sh` 发布绑定 **53 passed、0 failed**，部署 pytest **236 passed、3 skipped、1 warning（21.10 秒）**，Python 编译及 Ruff 通过。上述本地部署门禁仍需在最终 head 的 CI 重跑。
- **自动化与回滚门**：此前相关企业助手/聊天/API/119 迁移及 MySQL gated 组合为 **237 passed、20 skipped**；20 项 MySQL 用例因本机未配置一次性数据库且 Docker daemon 未运行而跳过；4 项现存依赖/迁移配置弃用警告，13.04 秒。119 schema/rank probe 与 F2 行为 probe是两道不同的门：前者检查数据库结构和新 rank 写入兼容，后者检查讨论候选、模型发送门、工具权限门、限额/剩余上下文预算和最终发布控制流。首次部署在 F2 后端切换前失败且没有激活标记时，可恢复 4.1.48；后端切换开始前会写入并保留 F2 激活标记；即使 `current.env` 仍是 4.1.48，后续普通部署和回滚目标都必须通过 F2 行为 probe。成功发布后也不删除标记，因此不能通过普通部署绕过兼容门回退到不支持 F2 的镜像；须前向修复或切换到通过 probe 的 F2 镜像。回滚在获取维护锁后才读取 current/previous 状态，避免使用锁前旧快照。完整 `deploy/tests/test_scripts.sh` 脚本矩阵已通过：发布绑定 **53 passed、0 failed**，覆盖后端切换后前端构建/HTTPS 故障注入、F2 激活标记持久化、普通部署拒绝降级、回滚锁内刷新发布状态、手工内部回滚标记绕锁拒绝；持锁 deploy.sh 父子进程 fixture 允许 rollback 子进程复用锁、部署失败 fixture 验证标记传递；预算追加顺序、异常后重置 withheld、最终发布前写入和最终发布前门禁顺序的探针突变拒绝；独立 `deploy/tests` pytest 套件 **236 passed、3 skipped、1 warning（16.81 秒）**。3 项跳过依赖 Linux `/proc` 或 opt-in 隔离内核环境，未记作通过。MySQL 锁序和真实浏览器角色验收仍未通过。
- **发布/验收限制**：PR #14 已合并至未启用分支保护的 main，但合并前必需检查尚未全部完成；不能将该合并视为全绿发布。当前修复位于 `codex/fix-f2-publication-test-20261116`，尚未提交或推送；下一步应建立后续 PR，并在最新提交上等待后端全量、MySQL fresh-chain、部署门禁和 CodeQL 全部通过。生产仍为 4.1.48；4.1.49 尚未发布。不能将本地 SQLite/合成场景标作 MySQL 竞态、真实浏览器或生产角色验收。真实企业 owner/admin、组长、员工及个人双账号验证仍需专用隔离租户；支付商户、渠道资金对账、真实供应商账单和完整成本证明仍未完成，继续不开售。
- **并发限制**：供应商请求一旦发出，后到的同级/高权限消息不能撤销已经送出的外部请求；已结算费用仍归属原运行，旧答复被抑制并提示重新发起。未确认的供应商费用继续保持待对账状态。此行为仍需真实模型/多账号运行验收。

## 2026-11-16：4.1.47 生产发布验收（T+60 通过）

- **合并与 CI**：PR [#11](https://github.com/OUTLElijiadong/llm-agent-code-review/pull/11) 于 `2026-11-15T23:44:08Z` 合并。PR SHA `50489dc8447b4bc3f7b46d7677666932159a66fe` 与生产合并 SHA `196f45d807900255c75a0a1bf0777660e7df688f` 的 Git tree 相同。必需 CI 全绿：后端全量 `11,842 passed, 5 xfailed`、覆盖率 85%；前端测试/静态检查/构建、部署/执行器/故障注入回归及 Python、JavaScript/TypeScript CodeQL 均通过。
- **发布**：生产发布账本记录 `DEPLOYED_AT_UTC=2026-11-16T00:06:39Z`，版本 `4.1.47`，SHA `196f45d807900255c75a0a1bf0777660e7df688f`。Backend 和 Frontend 镜像都绑定该 SHA；decoy 镜像为 `4.1.47`。`/healthz` 返回 `status=ok`，`/readyz` 返回 `status=ready`，均报告同一版本/SHA；HTTP 端口返回 308 到 HTTPS。生产 Alembic current/head 均为 `119_chat_message_authority`，没有新迁移。
- **备份与恢复**：发布备份 `code_review_20261115T235546Z_196f45d80790.sql.gz`，SHA-256 `287920ee8a847c81bd8b3e6714378857ba3625f2f12ecb25d0af402b65802263`。元数据记录 177 张表及迁移版本 `119_chat_message_authority`；部署脚本在独立容器 `cr_testdb` 恢复验证 177 张表并核对 Alembic 版本，之后删除临时恢复库。发布前独立恢复验证和发布脚本内置恢复验证均通过。
- **容器重建说明**：发布树的 MySQL 初始化 SQL 绑定路径随工作目录变化，Compose 因此重建 `cr_mysql`。重建后的容器挂载 Compose 命名卷 `deploy_mysql_data`；启动后业务库仍有 177 张表、迁移版本未变，容器随后 healthy。没有执行数据库迁移；本次核对的是 schema 表数和 Alembic 版本，没有逐行比较业务数据内容。
- **巡检异常与恢复**：`00:06:31Z` 的定时 `ops-check` 恰好与发布中途切换重叠，观察到 Backend 已更新但发布账本尚未提交，因此报告镜像/账本不一致。部署事务随后在 `00:07:11Z` 完成 systemd 重绑及发布后巡检，账本一致并发布成功；后续巡检全部通过。此条保留为发布窗口瞬态告警，不描述为持续故障。
- **稳定性观察**：T+5 `00:11:32Z`、T+10 `00:16:32Z`、T+15 `00:21:35Z`、T+20 `00:26:36Z`、T+25 `00:31:36Z`、T+30 `00:36:49Z`、T+35 `00:41:51Z`、T+40 `00:46:58Z`、T+45 `00:51:58Z` 均为 `ops-check status=ok`、无阻断项。T+60 于 `01:07:06Z` 通过；T+65 `01:12:32Z` 再次通过。T+68 终检的 Backend、Frontend、MySQL、Redis、ClamAV、decoy 全部 healthy、重启计数均为 0；发布后 Backend `ERROR`/`Traceback`/`CRITICAL` 计数为 0。T+60 巡检显示磁盘 74%、内存 26%，发布后没有回滚或维护动作。
- **匿名浏览器补验**：真实 IAB 能打开生产登录及注册页；注册验证码图片 `naturalWidth > 0`，页面宽度与视口均为 1280px，无横向溢出。注册仍要求内测码；本次没有登录、提交注册、创建账号或写入生产业务数据。因此只证明匿名入口呈现与验证码加载，不证明角色业务流。
- **商业验收边界**：这次发布完成的是已合并代码的生产部署，不代表企业计费已经可对外收费。个人/审查员/企业管理员/组长/员工多账号业务链、支付宝沙箱与退款对账、微信受控小额交易/退款、真实模型供应商账单、支付/税务/基础设施完整成本，以及生产运行时计量配置仍待验收。相关外部条件未就绪前，不开放销售或企业群/私聊跨会话计费。
- **安全告警**：PR #11 的 Python、JavaScript/TypeScript 与聚合 CodeQL 检查通过；GitHub 当前仍有 55 条开放告警（8 critical、47 high）。扫描通过不等于历史告警已修复；具体逐条处置仍见 TODO。
- **UX/DX/AX**：发布前置检查与自动回滚边界可从账本、镜像、迁移、备份和恢复记录复核；用户端只验证无账号可见的登录/注册路径，不假定真实用户或企业权限链已通过。发生发布瞬态不一致时，后续完整巡检和 T+60 观察证明系统恢复一致。

## 2026-11-16：4.1.47 商业门与成本快照续核

- **生产计费页只读检查**：已登录 Safari 的平台计费价格页显示开售锁关闭、模型价格来源过期、人民币来源未核实、`model_pricing_ready=false` 且新预占暂停；Search/Fetch 费率均为 0/关闭。没有保存配置、创建订单或改动生产数据。该页面能确认当前对外收费门未就绪，但不能代替读取完整生产环境变量或商户凭据。
- **公开接口交叉检查**：`/healthz` 与 `/readyz` 仍报告 `4.1.47 / 196f45d807900255c75a0a1bf0777660e7df688f`。匿名 `GET /api/billing/pricing` 返回 401，故没有据此声称匿名可见或已验证当前数据库费率目录。受限管理员页面显示的模型费率来源仍是 2026-11-07 快照，必须先以新鲜双币来源重新创建、复核并审批费率目录，不能因公开供应商价已查到就直接开售。
- **更新后的公开成本参考**：2026-11-16 09:45:31 中国银行 USD 折算价为 ¥6.7141/USD。按 DeepSeek 官方峰时未命中价与人民币来源取较高成本：Flash 输入 ¥2.014230、输出 ¥8.056920/百万 Token；Search/Fetch ¥5.035575/千次；5000 积分全部用于峰时输出约 ¥10.07115。该值只覆盖模型直采，不证明套餐或企业服务净利润。详见[模型成本核对](模型成本核对.md)。
- **CodeQL 逐项复核结果（补丁前远端扫描快照）**：当时 55 条 open（8 critical、47 high），不是 55 个已确认可利用的生产漏洞，也不能视为已处理。只读代码流复核认为多数告警来自固定白名单、受限执行器、生产镜像外的历史/测试样例或路径约束；具体候选点包括 #1 E2E 主机子串豁免、#89 备份名没有显式长度上限、#8–#3 运维路径检查与打开之间的 TOCTOU 信任边界、#73–#76 容器读取权限与 socket 组访问的 Linux/Docker 前提。未关闭或压制告警；#1/#89 的本地修复与最终复扫状态见下方候选补丁记录和 TODO。

## 2026-11-16：4.1.48 发布前候选状态（历史快照；后续已合并部署）

- **提交**：当时的代码修正提交 `6e0bc01bea9616744fd63af74e84ee931d23cb7e`，版本 `4.1.48`。PR [#13](https://github.com/OUTLElijiadong/llm-agent-code-review/pull/13) 后续已合并部署；最终发布 SHA、生产证据以本文件开头的最新记录为准。
- **改动**：运维备份名验证与 API `file.maxLength=200` 一致，拒绝超长输入；E2E 控制台错误过滤只忽略 URL 主机名精确等于 `ab.chatgpt.com` 的噪声，不再对子串做豁免，也不再对子串忽略 `Statsig` 文本。成本文档改用最新中行参考汇率并复算相关数据。
- **验证状态**：当时完整 `backend/.venv/bin/pytest -q -rs --no-cov deploy/tests` 为 235 passed、3 skipped、1 条既有依赖弃用警告；其中运维执行器 70 项通过。Playwright 精确主机测试 1 passed；目标 Ruff、改动 Python 编译、变更文件 ESLint 和 `git diff --check` 通过。该 PR 后续 CI/CodeQL、合并和生产发布结果见本文件开头的 4.1.48 最新记录。
- **产品缺口**：当时独立复核重现，小菱服务端冲突候选只识别最近 30 条中的显式 `@小菱`。因此 4.1.48 生产版仍不具备 F2 硬门；该缺口已在本文件开头记录的 4.1.49 本地候选中实现，尚待 CI、发布及真实多账号验收。

## 2026-11-16：4.1.46 发布前浏览器补验与历史 CI 失败复核（历史快照）

- 生产站真实 IAB 打开 `https://www.lijiadong.cn/` 后跳转到 `/login?redirect=/`；登录页标题、账号/密码字段、登录按钮及注册入口均能呈现。直接打开 `/register` 后显示注册表单；首次读取时验证码仍在加载，随后重新读取时验证码图片已显示，刷新按钮已启用、验证码输入框可编辑。
- 注册页在服务端开启内测注册时要求内测码。没有提交表单、没有猜测/绕过内测码、没有创建生产账号或业务数据；因此本次只证明匿名页面可用，不证明账号注册、登录及登录后的企业/计费功能。线上页面显示 `v4.1.46`；本轮 `/healthz`、`/readyz` HTTPS 检查返回 200、TLS 校验通过，并报告 release SHA `09408361d6859ab16c4d06068c518652ed8d1f1a`。
- 复核合并后主线工作流 `43752250766`：后端全量回归报告 `1 failed, 11841 passed, 5 xfailed`。唯一失败为 `test_base_agent_http_is_cancelled_from_persisted_team_state[lease_replace-headers-call_json]`，在持久化撤权后等待 worker 于 2 秒内退出时超时。后续工作流 `43759376049` 对相同后端 Git tree 完成 `11842 passed, 5 xfailed`；本机使用项目 `.venv` 对该参数组合单次带覆盖运行通过，并连续无覆盖重复 5 次通过。历史失败可能与全量回归负载下的调度时序有关，但根因尚未证实；失败记录仍保留，不能写成所有历史 CI 均通过。
- **UX/DX/AX 复核**：匿名访问路径短且能到登录页；线上注册要求内测码，用户无法自行完成开放注册。测试结论可复现并链接到确切工作流/测试参数，Agent 也可据此区分页面可达与业务验收；登录后业务角色、企业权限及支付链仍未被验证。

## 2026-11-16：4.1.46 生产发布验收（T+60 已通过）

- **合并与 CI**：PR [#8](https://github.com/OUTLElijiadong/llm-agent-code-review/pull/8) 已 squash 合并，生产 SHA `09408361d6859ab16c4d06068c518652ed8d1f1a`，版本 `4.1.46`。PR 测试 SHA `d7b05ace9225fdba0f93cedf7a444414a17c12d8` 与合并 SHA 的 Git tree 均为 `07343adf9636ebf7de0a9b5fc9ddea9eb83b461a`。PR 工作流 `43735035873` 全绿：后端 **11,842 passed、5 xfailed、13 warnings，覆盖率 85%**；前端测试/静态检查/构建、部署执行器与故障注入回归、Ruff、编译和依赖审计通过。PR CodeQL 工作流 `43735035838` 的 Python、JavaScript/TypeScript 和聚合检查通过；合并后主分支工作流 `43738941338`（CodeQL）与 `43738941420`（业务回归）也已通过。
- **生产发布**：成功发布流程的首条服务端日志为 `2026-11-15 17:07:01 UTC`；发布账本 `DEPLOYED_AT_UTC` 为 `17:24:15Z`，脚本完成日志及观察 T0 为 `17:24:48 UTC`（台北时间 `2026-11-16 01:24:48`）。执行命令为 `deploy.sh all --revision 09408361d6859ab16c4d06068c518652ed8d1f1a --confirm-no-external-chat-writers`。Backend、Frontend 镜像均绑定该 SHA，后端 `APP_RELEASE` 一致；decoy 镜像为 `4.1.46`。Alembic current/head 均为 `119_chat_message_authority`，本次无新迁移。
- **备份与恢复**：发布前备份 `code_review_20261115T170703Z_09408361d685.sql.gz` 的 gzip 与 SHA-256 校验通过；隔离恢复库验证 **177 张表**，revision 为 `119_chat_message_authority`。恢复库已由发布脚本清理。T+1 分钟与 T+15 分钟两次 `ops-check` 均为 `status=ok`、无阻断项；T+15 的磁盘占用 73%、内存占用 27%。
- **线上冒烟**：HTTPS 证书校验有效；HTTP 返回 308，HTTPS 首页、`/healthz`、`/readyz` 返回 200。健康与就绪响应均报告版本 `4.1.46`、release SHA `09408361d6859ab16c4d06068c518652ed8d1f1a`。公网首页引用的新哈希资源可读取。公网 `/docs`、`/redoc`、`/openapi.json` 响应实际与 SPA 首页字节相同；直连后端三个路径均为 404，没有返回 API 文档或 schema。
- **T+15 稳定性**：`2026-11-15 17:40:29 UTC` 的复核中，MySQL、Redis、ClamAV、Backend、Frontend、decoy 均 healthy，重启数均为 0；后端近 15 分钟 `ERROR`/`Traceback`/`CRITICAL` 行计数为 0。Backend 237 MiB/768 MiB、Frontend 6.6 MiB/128 MiB、decoy 3.8 MiB/128 MiB、MySQL 714 MiB/1.25 GiB、Redis 4.6 MiB/128 MiB、ClamAV 959 MiB/2.15 GiB。
- **T+30 稳定性**：自动 `prism-ops-check.service` 于 `2026-11-15 17:54:36 UTC` 完成并为 `status=ok`；手动 `./ops-check.sh` 输出的 `checked_at_utc=2026-11-15T17:55:35Z`、`status=ok`，无阻断项。MySQL、Redis、ClamAV、Backend、Frontend、decoy 全部 healthy，重启数均为 0；后端 `healthz`/`readyz` 返回 4.1.46 和 release SHA `09408361d6859ab16c4d06068c518652ed8d1f1a`。两个 systemd 执行器均 active，近 30 分钟后端 `ERROR`/`Traceback`/`CRITICAL` 行计数为 0；磁盘 73%、内存 27%。公网首页、登录页、health、ready 均 HTTP 200 且 TLS 校验通过。登录页仅证明页面可达，不代表账号登录或业务流验收。
- **T+60 稳定性**：`2026-11-15 18:25:36 UTC` 手动 `./ops-check.sh` 输出 `status=ok`、无阻断项；发布账本、版本/SHA、镜像一致，MySQL、Redis、ClamAV、Backend、Frontend 均 healthy，Alembic current/head 为 `119_chat_message_authority`，磁盘 73%、内存 27%。最新备份 `code_review_20261115T181709Z_nogit.sql.gz` 的 gzip 与 SHA-256 校验通过。六个容器重启数均为 0，两个 systemd 执行器 active，后端近 15 分钟 `ERROR`/`Traceback`/`CRITICAL` 行计数为 0。公网首页、`/healthz`、`/readyz` 均 TLS 校验通过并返回 200。
- **浏览器验收边界**：普通浏览器可打开生产登录页；当前 IAB 的旧会话显示“token非法或已过期”。未提交账号、未登录、未创建生产数据；因此真实登录后的个人用户、审查员、企业管理员、组长、员工权限与业务链尚未验收。按 T+5 清单要求的项目/上传/审查、EICAR fail-closed、Agent 参数和 API Key 写入用例未执行。
- **收费边界**：本次生产发布与自动化通过不等于可开始收费。支付宝沙箱商户凭据与下单/退款对账、微信 APIv3 受控小额生产交易/退款、真实模型供应商账单和支付/基础设施全量成本仍待验收；生产运行时收费计量配置未读取，销售开关状态不能仅按源码推断。未完成这些外部验收前不得开售或开放企业跨会话计费。
- **安全告警**：PR #8/#9 CodeQL 未新增告警。GitHub API 当前显示 **55 条 open**（8 critical、47 high）和 11 条 fixed；其中 9 条（#9/#10/#11/#32/#66/#67/#69/#84/#85）于 `2026-11-15 17:07:32 UTC` 自动识别为 fixed，#77/#91 于 `2026-11-12` 已 fixed；11 条均无 `dismissed_at`，未手动 dismiss。已对 55 条 open 完成只读代码流复核，未关闭或压制：critical 告警分布于固定官方源请求、受限 argv 执行器及故意漏洞样例；未确认普通未授权用户可借这些代码路径远程触发 SSRF 或宿主命令注入。剩余条件性本机竞态、接口长度校验和权限收紧项见 TODO；夹具告警仍保留 open，因此告警数量没有减少。该复核不是全库渗透测试，也不代表 55 条已修复。
- **观察窗口**：T+15、T+30、T+60 均通过；T+60 手动复核在 T0 后 60 分 48 秒完成。不得把前一版本发布后的观察结果移用到本次发布。

## 2026-11-16：发布前复查快照（历史记录；当时 64 条告警 open）

- **生产 HTTPS**：本次直读 `/healthz` 与 `/readyz` 均 HTTP 200，分别报告 `ok` 与 `ready`；版本/SHA 仍为 `4.1.45 / 1cb8e2dd07667040e2485b38038dbd1f9f5021b6`。没有 SSH、生产数据库、容器或 `ops-check` 新证据；本轮未部署或写入生产。
- **工作树状态**：当前独立续验分支基于 `main` 的 `347a38713e0cc2d1946f117d572f259869172602`；本轮改动尚未合并或部署，不属于生产版本。生产状态不包含下列本地修复。
- **候选版本**：仓库根目录 `VERSION` 已更新为 `4.1.46`；生产仍运行 `4.1.45`，候选版本尚未合并、构建或发布。
- **CodeQL 状态**：GitHub `main` 现有 64 条开放告警（8 critical、55 high、1 medium）；主分支最新 CodeQL 扫描通过，但这些告警仍开放。分支本轮曾发现 3 条新增告警：context_fidelity 数值模式已将数字长度限制为 64 位；ops 文件读取改为从固定根目录逐段无符号链接打开；报告接口改为返回固定业务消息并继续用 JSONResponse 编码。工作树另有 #66/#67/#84/#85 四处 ReDoS 修复和日志有界读取加固。除报告接口之外，CodeQL 将一条受控 ValueError 文本视为堆栈信息；接口已不再回显异常内容。其余 #1 是 E2E 测试对子串噪声过滤过宽，#2 是本机源码台账生成脚本的检查/写入竞态；ops executor 的 33 条路径/命令告警经权限和数据流审阅未发现普通公网请求可利用路径，但仍需按告警流程留存处置。分支最终 SHA 的新 CodeQL 检查待执行，没有关闭或抑制告警。
- **回归结果**：后端独立定向集合 290 项通过；报告 API 全文件 51 项通过；ops 执行器 69 项通过。支付宝沙箱模式转发用例 2 项通过（包含在 290 项内，不应重复相加）。改动 Python 文件 Ruff、编译及 `git diff --check` 通过；部署测试文件的 6 条超行告警与 HEAD 基线相同，没有新增。
- **复现命令**（在仓库根目录执行；后端定向集合从 `backend/` 目录执行）：
  - `cd backend && .venv/bin/pytest -q tests/unit/services/test_agent_responses_integration.py tests/unit/services/test_context_fidelity.py tests/unit/services/test_experience_service.py tests/unit/services/test_billing_payment_gateway.py tests/unit/core/test_config_security.py tests/unit/api/test_billing_orders_api.py tests/unit/services/test_server_ops_service.py`（290 passed）
  - `cd backend && .venv/bin/pytest -q tests/test_report_api.py`（51 passed）
  - `backend/.venv/bin/pytest -q deploy/tests/test_prism_ops_executor.py`（69 passed）
  - `cd backend && .venv/bin/pytest -q tests/unit/core/test_config_security.py tests/unit/api/test_billing_orders_api.py -k 'alipay_gateway or alipay_sandbox'`（5 passed；其中 2 项覆盖沙箱配置转发）
- **未结项**：真实多角色账号、支付宝沙箱商户凭据、微信 APIv3 受控小额实单与退款、真实模型账单和完整成本、完整生产运维复查仍未完成。销售源码硬锁为 false，生产运行时计量配置未核验。

## 2026-11-15：截至当日的生产复查与合并后状态

- **生产公开页面**：普通 Safari 标签页打开 `https://www.lijiadong.cn/`、`/healthz`、`/readyz` 均 HTTP 200。健康端点返回 `status=ok`，就绪端点返回 `status=ready`；两者版本为 `4.1.45`、release 为 `1cb8e2dd07667040e2485b38038dbd1f9f5021b6`。独立复核也得到同样结果。本次没有 SSH 容器、数据库或 `ops-check` 证据；11 月 12 日的运维及恢复结果仍是该日时点的证据。
- **Safari 业务页面**：登录页在当前已认证浏览器会话中转到管理员运维页面；本次只读浏览、未执行写操作。该浏览器只有当前管理员角色证据，没有普通用户、审查员、企业管理员、组长和员工的独立账号验收。
- **文档合并与 CI**：PR #7 已于 `2026-11-15T15:34:59Z` 合并，merge SHA `347a38713e0cc2d1946f117d572f259869172602`。PR 必需的后端、前端、部署/故障注入、Python/JavaScript CodeQL 及聚合 CodeQL 检查全部通过。合并后主分支 CodeQL 工作流 `43730690244` 已通过；重复的主分支业务回归 `43730690185` 在 `15:39 UTC` 仍运行中。
- **安全告警当前快照**：GitHub 默认分支现有 **64 条开放 CodeQL 告警**：8 critical、55 high、1 medium；创建时间为 `2026-09-18` 至 `2026-10-21`，均早于本次企业计费合并。最新扫描通过，但告警仍开放；这只是时间和状态对照，不能替代逐条代码流分诊，也不表示告警已修复。本次没有关闭或抑制告警。
- **模型与新 API 成本**：已将官方价目页更新至 11 月 15 日观察。模型直采价格仍为 Flash 高峰未命中输入 `$0.30/百万 Token`、输出 `$1.20/百万 Token`；供应商 11 月 13 日新增的文件/OCR、语音和服务端搜索能力有独立费用，现有收费上界没有为这些能力定价。源码收费作用域拒绝未计价服务端工具和文件/音频/视频输入；新能力未接入平台计费。完整成本分析见[模型成本核对](模型成本核对.md)。
- **发布后时间窗**：11 月 12 日发布后的 T+30/T+60 观察没有留存证据，时间窗现已过去，不能补写为通过。11 月 15 日公开健康检查是新的当前快照，不等价于 T+30/T+60，也不包含容器、数据库、备份和运维巡检。
- **商业验收边界**：支付宝官方提供沙箱，但沙箱交易、退款与资金对账尚未验收；微信支付 APIv3 [官方文档](https://pay.wechatpay.cn/doc/v3/merchant/4012073699)说明没有独立沙箱，因此其签名/状态机先用模拟响应验证；真实渠道闭环必须另安排小额生产交易与退款。源码 `BILLING_SALES_CODE_GATE_OPEN=False`，但本次未读生产运行时计量配置；企业群/私聊跨会话计费未获商业验收，不得据代码默认值宣称线上运行态已确认。
- **Alipay 沙箱实现差距**：续验分支增加了 `ALIPAY_GATEWAY_MODE=production|sandbox` 固定网关映射，默认 `production`；`APP_ENV=prod|production` 时拒绝启动 sandbox 配置。沙箱地址 `https://openapi-sandbox.dl.alipaydev.com/gateway.do` 与[支付宝官方 SDK 沙箱请求测试](https://github.com/alipay/alipay-sdk-nodejs-all/blob/master/test/alipay.exec.test.ts)一致。该配置只切网关，不自动切换商户凭据；必须同时加载沙箱 app ID、应用私钥和支付宝公钥，并使用独立非生产数据库。预下单有签名 HTTP mock，查单/关单/退款/退款查单有模式转发测试；仍未用商户沙箱凭据实测，改动尚未合并或部署。

## 2026-11-12：生产发布 4.1.45

> 本文件更早的同日记录是发布前各检查点的历史快照；若与本节当前生产状态冲突，以本节最终 SHA 和复核结果为准。

- **生产已发布**：PR #4 企业与计费体系合并至 `0de2e3415eb5d796ece00d4b564684b44c99c3e6`（4.1.43）；PR #5 UTF-8 探针修复合并至 `92c25d30e8e22b8a72ffaa9d67ce6a88ec8deaf5`（4.1.44）；PR #6 安全续发修复合并至 `1cb8e2dd07667040e2485b38038dbd1f9f5021b6`（4.1.45）。生产 Backend 与 Frontend 均以最终 SHA 构建运行，发布账本、默认 Compose 环境与镜像一致。
- **发布故障及修复**：4.1.43 首次迁移已把生产 Alembic 从 `065_review_rule_lang_severity` 前向升级到 `119_chat_message_authority`，结构探针因 MySQL CLI 默认 `latin1` 将触发器中文字面量误读，发布门正确保持 Backend 停止且没有 downgrade/restore。4.1.44 明确 MySQL CLI 使用 `utf8mb4`；续发时又发现部署预检无法识别上一轮安全停机留下的 exited Backend。4.1.45 仅接受与发布账本镜像摘要/版本匹配、Compose service 标签正确且 `oneoff=False` 的唯一常驻 exited 容器；不启动旧 Backend，不削弱 `ops-check` 的运行态要求。
- **备份与数据库**：发布备份 `/opt/code-review/backups/code_review_20261112T103521Z_1cb8e2dd0766.sql.gz`，1,070,226,806 字节，SHA-256 `47c0b6cdb1d54e4eece79cbf1485f13f93324a082da58bc57661320302c9a8f7`。`.sha256` 与 `.meta` 一致；发布脚本在独立 `cr_testdb` 恢复验证通过，177 张表、唯一 Alembic revision `119_chat_message_authority`，临时验证库清理。此次验证是最新生产备份的隔离恢复，不等同于完整异地灾难恢复演练。
- **线上检查**：HTTPS `/`、`/healthz`、`/readyz` 均 HTTP 200；健康/就绪报告版本 `4.1.45` 与 SHA `1cb8e2dd…`。`ops-check` 状态 `ok`，release、containers、disk、memory、backup、maintenance、restore_verification、alembic、https 子项均 `ok`；线上 `alembic_version` 唯一值为 119。Backend、Frontend、MySQL、Redis、ClamAV 健康。systemd 运维执行器已绑定 `/opt/code-review/deploy`；沙箱执行器 active，继续运行 4.1.44 的 immutable snapshot（4.1.45 没有修改执行器协议）。
- **T+15 分钟观察**：首轮复查 `ops-check=ok`、`/healthz` 与 `/readyz` 均 200 且版本/SHA 未漂移；Backend/Frontend/MySQL/ClamAV 均 healthy、RestartCount=0；最近 15 分钟 Backend 日志中 `ERROR/CRITICAL/Traceback` 计数为 0。T+30 与 T+60 观察尚未完成。
- **非阻断项**：可选 `decoy` 镜像构建的 `apk add python3` 因上游下载超过 20 分钟无进度而终止；部署脚本按设计记录增强项失败并继续，旧 `prism-decoy:4.1.42` 容器保持 healthy。它不是本次 Backend/Frontend 发布镜像。
- **云端 CI**：PR #6 的后端全量回归、部署/执行器/故障注入、前端测试/静态检查/构建、Python 与 JavaScript/TypeScript CodeQL 单语言任务均通过；CodeQL 聚合检查显示 skipping。PR #4 同一产品代码后端全量为 **11,828 passed、5 xfailed**；PR #5、#6 的改动仅涉及发布/部署脚本和文档，不修改后端业务实现。之前 18 条基线告警未关闭或篡改，正式 triage 仍待完成。
- **验收边界**：本次完成生产代码发布、迁移状态核对、备份恢复验证和基础线上运维检查。没有使用真实企业/组长/员工多账号完成浏览器业务流程；没有进行支付宝/微信商户沙箱收款、退款及资金/手续费对账；没有获得真实供应商账单/完整成本上界。销售硬锁与企业群/私聊跨会话计费门继续关闭，不据此宣称已可收费开售。
- **UX/DX/AX**：服务恢复优先且不启动与 119 不兼容的旧 Backend；同一发布脚本能从经校验的安全停机状态继续，巡检仍拒绝将 stopped 服务当健康；版本、数据库结构、账本、容器身份和备份证据保持一致、可审计。

## 2026-11-12：d9a692d8 云端 CI 终态与生产发布阻塞

- PR #4 SHA `d9a692d8a561d0e08f0bdfc422d271fdee137d42` 的 GitHub 后端全量回归通过：**11,828 passed、5 xfailed、0 errors**，13 条警告，用时 3,205.82 秒；覆盖率 **85%**（82,681 statements、12,221 missed）。Ruff、字节码编译通过；`pip-audit` 报告无已知漏洞。上个 SHA 的 21 个 fixture setup errors 未再出现。
- 同 SHA 的前端测试/构建、部署回归、Python 与 JavaScript/TypeScript CodeQL jobs 均通过。GitHub Advanced Security 聚合 CodeQL 仍失败：18 条注解（2 critical、16 high），均位于 `deploy/prism_sandbox_executor.py`；和 `main` 现存告警相符的只读对照已记录，正式 triage 尚未完成，未关闭或规避告警。
- PR #4 仍 OPEN；SHA/分支无冲突，但因 aggregate CodeQL 失败显示 `UNSTABLE`，不得视为可安全合并或生产发布。
- 生产未部署，最新公开 `/readyz` 为 `ready / 4.1.42 / a165f94ed4c208fb05251e4c7d12accb427c8ba3`。生产迁移 119 前的 Compose 外写入者清单与停写、生产备份隔离恢复、兼容回滚/前向恢复、维护窗口、责任人和生产业务冒烟证据均未取得；即使 CI 通过，这些发布门也必须先完成。

## 2026-11-12：f558f301 云端全量回归与 fixture 修复

- PR #4 的 SHA `f558f301d6cf2b07039f073005a6752145e2c02a` 云端后端任务运行 2,594.72 秒后以失败结束：**11,807 passed、5 xfailed、21 errors**，13 条警告，覆盖率 **85%**（82,681 statements、12,225 missed）。21 项均为测试 setup 错误，不是业务断言失败：一个 MySQL schema probe 缺 `fresh_chain_url` fixture，渗透证据能力测试的 20 个参数化用例缺 `scenario` fixture；失败后 Ruff/compile 与 pip-audit 步骤未运行。
- 同 SHA 的前端测试/构建、部署回归、Python 与 JavaScript/TypeScript CodeQL job 通过；GitHub Advanced Security 聚合 CodeQL 仍失败，18 条注解（2 critical、16 high），均在 `deploy/prism_sandbox_executor.py`。之前的只读比对发现与 `main` 同文件已有对应告警；正式 triage 未完成，未关闭或忽略告警。
- 已依据云端 traceback 复现 fixture 注册问题：完整收集时把同时被 pytest 收集的测试模块当插件，导致共享 fixture 不可见。修复为将证据场景移入独立、非测试插件模块，并在 MySQL schema probe 显式别名化 `fresh_chain` 与 `fresh_chain_url`。
- 修复后的受影响模块本机 **32 passed、95 skipped**；95 项需显式 MySQL，本机未设置时按约定跳过。schema probe 在一次性、回环绑定 MySQL 8.0.45 上另行 **1 passed**。新改动 Ruff、Python 编译和 `git diff --check` 通过；修复提交及新 SHA 云端回归待执行。
- 生产仍未部署，公开 `/readyz` 最新复核为 `ready / 4.1.42 / a165f94ed4c208fb05251e4c7d12accb427c8ba3`。迁移 119 的 Compose 外写入者盘点与停写、生产备份隔离恢复、兼容回滚/前向恢复、维护窗口和业务冒烟证据仍未取得。

## 2026-11-12：提交前全量回归与生产发布门复核

- 修正 CI 的验证配置：PR 分支不再同时触发 `push` 与 `pull_request` 两套完整工作流；后端作业超时从 35 分钟提高到 120 分钟；MySQL 启用 `performance_schema`，供真实锁等待用例读取 `data_lock_waits`。PR、手动和定时触发仍保留。
- 本地一次性 MySQL 8.0.45 全量专项：72 个 MySQL 测试模块，**633 passed、5 xfailed、0 failed**，377 条弃用警告，366.77 秒；全新建库迁移链另有 **94 passed、0 failed**。相关历史迁移用例改用当时 schema 中实际存在的列；所有运行都使用临时、回环绑定、测试后销毁的空数据库。
- 修正的回归根因包括：MySQL 锁观测原先被关闭；企业小菱锁服务增加 `shared_lock` 后测试替身参数未同步；澄清消息测试夹具违反迁移 119 的发送权限快照约束；迁移 110/113 的旧库造数误用当前 ORM 字段；应用生命周期关闭进程级审计队列后，直调服务的测试未恢复 worker。每个问题均在 MySQL 8.0 上复现并重跑对应回归。
- `backend/app` Ruff 全通过；改动 Python 文件编译通过；CI/CodeQL 工作流 YAML 解析通过；`git diff --check` 通过。该次本地结果不是 GitHub Actions 结果；推送新 SHA 后仍需等待云端全量 CI 与 CodeQL 状态。
- 生产未部署。生产最新核验仍为 `ready / 4.1.42 / a165f94ed4c208fb05251e4c7d12accb427c8ba3`；迁移 119 的生产写入者盘点/停写、备份隔离恢复、兼容回滚/前向恢复、维护窗口和业务冒烟证据仍未取得。

## 2026-11-12：提交推送与 GitHub CI 终态

- 工作树已提交并推送到 `codex/prism-enterprise-billing`，代码提交 SHA `417ef5a1d5858a492006f85b9b2149a82ce34edb`；PR #4 保持 OPEN，未合并。首次提交时本地工作树干净。
- 针对该 SHA 的 GitHub 前端完整测试/ESLint/构建、部署执行器/发布脚本回归、JavaScript/TypeScript 与 Python 单语言 CodeQL 均通过。
- GitHub Advanced Security 聚合 CodeQL 检查失败，报告 18 条注解（2 critical、16 high），均映射到 `deploy/prism_sandbox_executor.py`。独立对照确认 `main` 对同一文件已有对应的 18 条告警，规则类别和数量一致；CodeQL 提示大改动可能把 PR 未引入的告警纳入；两条 Critical 命令调用经数据流审阅未发现可利用命令注入，但仍需完成正式告警 triage 并使必需检查通过。不能将 aggregate check 写作通过。
- GitHub 后端全量测试使用隔离 Redis/MySQL 夹具；两个同 SHA 工作流在运行约 35 分钟后均被取消，测试步骤约运行 34 分 25 秒，未返回通过/失败摘要（job 配置上限为 35 分钟）。本机后端结果仍为 11,097 passed / 736 skipped / 0 failed，不能替代这次云端 MySQL 回归。
- 生产未部署。生产健康接口最新仍为 `ready / 4.1.42 / a165f94ed4c208fb05251e4c7d12accb427c8ba3`。生产迁移 119 仍缺外部数据库写入者盘点及停写、生产备份隔离恢复、兼容回滚/前向恢复方案、维护窗口与业务冒烟证据；本地 SSH 盘点连接失败。


- 后端全量：`backend/.venv/bin/python -m pytest -q`，**11,097 passed、736 skipped、0 failed**，85% 覆盖率，2,501 条警告，耗时 993.96 秒。MySQL 新库全链环境变量 `PRISM_FRESH_CHAIN_MYSQL_URL` 未配置且本机无可用 Docker daemon，因此跳过的数据库专项不算本轮全链验收。
- 前端：**210 个测试文件、2,978 项通过**；ESLint 与 Vite 生产构建通过。部署回归：发布绑定 **41 项通过**，故障注入 **40 个场景通过**；`git diff --check` 通过。
- 候选版本 `4.1.43`，当前代码仍为未提交工作树；GitHub PR #4 上可见的检查属于旧 SHA `2a429d45`，不是本轮最终内容，需提交推送后等待新 SHA 的 CI。
- 生产只读 `/readyz` 返回 `ready / 4.1.42 / a165f94ed4c208fb05251e4c7d12accb427c8ba3`。本次没有部署或修改生产。尝试对历史 SSH 主机做只读盘点时，连接在 SSH 端口被关闭，未获得当前生产主机证据。
- 生产门仍未满足：迁移 119 前 Compose 外写入者清单和停写证据、生产备份的隔离恢复演练、迁移后的兼容回滚/前向恢复方案、维护窗口及生产业务冒烟尚未核验。旧生产镜像 4.1.42 不支持迁移 119；新镜像失败时部署逻辑会保持 Backend 停止，而不启动不兼容旧镜像。真实浏览器角色验收、商户沙箱和生产迁移亦未完成。

这些是工作树本地自动化与只读生产观察记录；不等于 GitHub CI、生产恢复能力或线上业务验收。


## 2026-11-09：企业聊天摘要与个人渗透项目绑定门

- 会话列表 API 在服务端先完成企业/小组/私聊可见性过滤，再按最多 500 个会话 ID 一批聚合读取最新消息；响应增加可选摘要、发送者、消息 ID 和时间，原会话与消息详情接口兼容。前端按最近消息时间排序，显示真实摘要和时间，移除重复类型标签；40360 明确显示计费尚未就绪，不再建议稍后重试。
- 复现了持久执行 staging 关闭时，已启动并取消的旧个人渗透任务仍可绑定企业项目。绑定现在始终核验终止证据；活动或未知状态拒绝。没有运行记录且没有启动时间的未启动草稿/申请仍可绑定；已授权任务须先取消授权。历史运行缺少父线程/子活动/沙箱回执时保持待核查。
- 修复后个人渗透绑定、执行证据和企业项目策略组合 **86 项通过**；企业沟通前端 **78 项通过**，`vue-tsc --noEmit` 通过；企业聊天 service **12 项通过**。拒绝绑定用例先以旧代码复现为未抛预期 `ConflictError`，修复后在 86 项组合中通过。随后合并重跑相关后端模块 **98 项通过**；目标 Ruff 全部通过。
- UX/DX/AX：会话列表用真实授权数据识别对话；前端消费可选字段且旧响应可读；后端只对通过资源授权过滤的会话读取摘要。本地自动化不代表真实浏览器或生产验收。生产仍为 4.1.42，本轮未操作生产数据库、商户或真实角色账号。

## 2026-11-09：Linux CI 复现、修复与预览 RPC 边界

- GitHub 对候选 SHA `3bca80e` 的部署回归在 Linux 失败。复现确认 `cleanup.sh` 的只读全局变量 `proc_root` 与公共锁函数的同名局部变量冲突；初次修复遗漏引用已由 Linux 回归捕获并修正。首次修复提交的 Linux `deploy/tests` 为 **225 通过、2 跳过**。本轮追加 fake `/proc/<pid>/stat` 与 `boot_id` 的锁身份回归后，Mac 完整 `deploy/tests` 为 **224 通过、3 跳过**；当前这一最终 follow-up 尚待 GitHub Linux job 验证。
- SHA `3bca80e` 的 CodeQL 聚合检查曾报告预览代理 `py/partial-ssrf`。后端现以固定 `/preview-rpc/v1` 请求 worker，把 method、path、query、受限请求头和 Base64 请求体放入字段白名单 JSON；worker 重验后只代理到关联沙箱的 loopback。Unix 与 HTTP worker 通道都有真实 handler 集成回归；响应成功、认证失败、业务错误和 worker 错误均带协议版本标记，旧 worker 缺少标记时失败关闭。worker 地址含 query/fragment 会在 DNS 解析前拒绝。
- 最终 follow-up 后端沙箱回归 **133 项通过**；包含最大 Unicode path/query/headers 加 1 MiB POST 的 JSON 字节边界测试。发布绑定/故障注入脚本矩阵、worker/backend 目标 Ruff、Python 编译、ShellCheck、`bash -n` 与 `git diff --check` 通过。该 follow-up 记录时尚未推送；新 GitHub CodeQL、完整 CI 和 Linux deploy 回归待执行，不能据本地静态结构宣称 CodeQL 告警已关闭。
- 生产仍是最近核验的 4.1.42；本轮没有部署、生产数据迁移或商户收款验收。

## 2026-11-09 续验：供应商官方价格变更与发布状态

- 最新重新打开的 DeepSeek 英文与中文官方价格页显示：Flash 高峰缓存未命中输入/输出为 US$0.30/US$1.20 与 ¥2/¥8 每百万 Token；Search、Fetch 各 US$0.75/¥5 每千次成功请求。本轮较早一次页面读取曾显示输出 US$1.32/¥9，已记录为读取差异，不作为当前价。
- 按中国银行最新折算参考价 ¥6.7188/USD 取中英文成本较高值，Flash 每百万输入/输出模型成本为 ¥2.01564/¥8.06256；当前积分价对应面值 ¥4/¥16，模型直采毛利均约 49.61%。5,000 积分全用于输出约 ¥10.0782 模型成本，占 ¥49/¥69 月费 20.57%/14.61%。只覆盖模型直接成本，不证明整体盈利。
- 成本下限代码、低价历史目录运行时拒绝测试和模型成本文档更新已完成；相关定向测试属于本地服务验证。
- 生产健康/就绪接口最近一次只读复核报告 4.1.42 与 `a165f94ed4c208fb05251e4c7d12accb427c8ba3`。最终完整后端回归 **11,033 通过、718 跳过、1 xfailed、0 失败**（17分49秒）；覆盖率 85%，2,493 条警告。随后 3 处 Ruff 行宽已修正，后端版本默认值同步到 4.1.43；配置与健康信息回归 **31 项通过**。最终源码 Ruff、`compileall`、`git diff --check` 通过。前端 **210 个测试文件、2,976 项通过**，ESLint、`vue-tsc`、Vite 生产构建通过。运行与开发依赖哈希锁已补齐 PDF 解析并更新已公告漏洞版本；哈希安装预演通过，`pip-audit` 无已知漏洞，`npm audit --audit-level=high` 通过但仍报告 14 项中危开发工具链公告。GitHub CI、完整 MySQL `001→118` 全链与生产数据副本恢复尚未验收。部署、真实浏览器多账号、商户沙箱和生产迁移均未验收。

本记录区分代码实现、本地自动化与外部业务验收，不将其中一种证据替代另一种。

## 2026-11-09：CodeQL 告警与发布锁回归续验

- `e60c718` 的 PR 检查中，部署回归、前端回归、Python/JavaScript 单语言 CodeQL 均通过；聚合 CodeQL 报 3 条告警，后端全量回归当时仍在执行。该提交之后的本地未提交补丁尚未进入 GitHub CI。
- 预览代理现对路径做有界重复百分号解码，并在读取 worker token 前拒绝 `.`/`..` 路径段、反斜杠、控制字符、无效 UTF-8 和过深编码；绝对 URL 与 `//host` 输入仍作为固定 worker `/preview/{id}/...` 路径发送。Unix 和 HTTP worker 正向用例验证固定 authority；HTTP 用例使用公网 DNS 解析替身并调用真实 URL pinning 逻辑，确认 Host/SNI、固定 IP、关闭环境代理及不跟随重定向。
- Responses 本地错误改为按公开错误码返回静态消息，隐藏内部异常内容；保留安全的 HTTP 503、`after`、`input` 参数及 OpenAI 错误 envelope。上游原始响应透传保持既有合同，不属于本次本地异常脱敏范围。报告测试从任意 URL 子串断言改为精确匹配完整来源行。
- 维护锁进程身份以 Linux 启动 tick 与 `boot_id` 识别 PID 复用/系统重启；僵尸视为遗留锁、证据不全时拒绝推断锁已过期。企业项目兼容探测覆盖启用/停用绑定及绑定函数被移除后的失败关闭；企业策略本身由隔离 probe 替身模拟。
- 当前未提交补丁相关后端组合 **221 项通过**；部署测试 **224 项通过、3 项跳过**；发布脚本及故障注入矩阵通过；目标 Ruff、ShellCheck、`bash -n`、`git diff --check` 通过。真实 Linux GitHub 回归仍待最新提交 CI，生产服务、真实 worker、商户和真实账号尚未验收。

## 2026-11-09：团队进度账号边界

- 已用组件测试复现跨标签页凭据更换后旧团队结果仍显示，以及凭据变化后迟到详情重新显示。面板现会在认证失效或凭据变化时清空列表、详情和安全报告，丢弃旧账号的读取及操作响应；会话切换后由新的身份重新读取。
- 团队进度与企业沟通组件 **88 项通过**；独立复核补齐跨标签清空存储和刷新长时间挂起时的凭据检测。随后前端全量 **206 个文件、2936 项通过**，ESLint、`vue-tsc` 与 Vite 生产构建通过。一次全量中因测试未等待异步消息摘要而先切换会话，首项失败并引发后续状态污染；测试现在等待实际发送后再切换，重跑全部通过。浏览器测试环境的模拟接口不能证明真实多账号浏览器或生产环境行为。
- 仍需真实浏览器的多账号切换、撤权及跨企业验收；后端的权限检查和终止证据须单独验证。本节点不改变商业计量与销售门禁。

- **历史节点（截至 F3-C：企业注册 Agent 团队租约与计量基础）**：当前唯一 Alembic head 为 `094_enterprise_agent_teams`。F3-A 五张企业团队表有父运行、原发起消息、会话/小组、审批小组、任务成员及事件团队/任务/成员复合范围约束；新增独立 `(enterprise_id, conversation_id)` 外键确保公司/私聊记录也必须存在，`group_id` 非空时由会话表复合外键保证小组属于同一企业；父运行小组 ID 也绑定到团队范围并在运行时重验。F3-B 当前只读摘要 API：管理员仅见运营摘要，组长限当前小组，普通成员仅列本人发起（显式筛选公司/私聊/小组会话仍过滤本人），会话 ID 与 group ID 不匹配会拒绝。F3-C 有企业专用任务 claim/lease renew/cancel/retry/complete/fail、可注入 dispatcher、按 task attempt + provider call index 唯一预占键的企业钱包计量调用。服务端重验企业、订阅、发起人/会话/父运行代次/角色快照、计划及 Agent 能力摘要；高风险任务要求不同且当前仍有企业/小组权限的审批者。计划快照固定模型白名单、每任务调用上限、输入/输出 Token 上限和团队费用上限；企业运行行锁串行化最后发送授权与单次 provider 调用，账本预占与团队预算检查同事务提交；超预算不会发出请求。取消先提交时旧 worker 不发请求且释放未发送预占；请求已开始时取消等待当前请求结束。所有计费只使用企业钱包，绝不回退个人钱包；可信 usage 原子结算并记录事件，超时/未知 usage 冻结；存在 reserved/unknown/settled reservation 的过期/失败任务进入待对账，禁止自动重放；账本标为 released/not_sent 的预占可以确认没有发出，允许在租约安全恢复后重试。取消清理租约并 fencing 旧 worker，迟到结果不能写入。运行时 12 项、授权服务/API 5 项、094 约束 2 项共 19 项专项测试；团队计费、账本与 066/068/079/094 迁移组合 44 项通过。完整 MySQL `065→094` 链尚未验证；尚未接入注册 Agent 实际执行器、企业小菱建队/审批工具与消息回执、后台自动调度或 UI。一次性隔离 MySQL `065→093` 的 51 项结果为旧节点证据，不能代替 `065→094`。未部署，未做真实模型/支付/生产数据验收；销售锁关闭。
- **最终全量回归的失败闭环**：首轮全量出现 4 个测试失败，分别是权限 runner 固定路由计数过期（当前匿名可达/无权限可达为 455/299）、远测计费测试桩未传平台凭据身份（2 个 payer 参数）、083 迁移测试仍把 head 写死为 088。复现后修正断言/测试桩，失败组定向复跑 **35 项通过**；随后完整后端套件复跑 **9,741 通过、57 跳过、0 失败**。没有因这 4 项修改生产调用权限或关闭计费门禁。

## 供应商计量外呼边界与个人助手计费（2026-11-06）

本节下方早期价格数字是历史快照；2026-11-09 最新直读官方页面的 Flash 输入/输出为 US$0.30/US$1.20 与 ¥2/¥8，见 [模型成本核对](模型成本核对.md) 开头。

- 本轮追踪后端模型、Embedding、MCP 与 API 配置测试的直接网络入口；未发起真实模型、支付或远端工具请求。源码盘点后为论坛助手和个人授权渗透测试补入个人钱包计量。当前已发现的入口和商业计量保护如下：

| 外呼类型 | 入口 | 商业计量开启时的行为 | 仍未覆盖的费用 |
| --- | --- | --- | --- |
| Chat Completions | `BaseAgent`、`ChatAssistantAgent`、`DeepSeekAgent` | 每个请求尝试进入 `metered_response_request`；先校验供应商身份和输入/输出上限，再预占，缺少可信 scope 时发送前拒绝 | tokenizer 上界仍待按供应商真实计费规则校准 |
| Responses SSE/缓冲/上下文压缩 | `NativeResponsesTransport`、`DeepSeekResponsesService` | HTTP 前 `begin_attempt`；有可信付款 scope 才预占，usage 缺失或结果未知保持冻结 | Search/Fetch 返回的成功次数虽写入账单审计列，但没有价格、调用上限或自动扣款 |
| Responses 服务端工具 | `verify_priced_tools` | 计费 scope 只允许已识别的客户端函数工具和受限 patch 格式；未知/服务端工具在 HTTP 前拒绝；无 scope 时默认按 `BILLING_ALLOW_UNMETERED_EXTERNAL_CALLS=false` 拒绝服务端工具，BYOK 公共代理例外 | 公开 `/v1/responses` 的 BYOK 仅在计量关闭时由调用方承担且不进入 Prism 账本；计量开启时该无可信付款 scope 的入口在上游 HTTP 前拒绝 |
| 远端 Embedding | `embedding_service._api_embed` | 进入任何收费 scope、计量 ready 但无 scope、或旧兼容开关关闭且无 scope 时均在网络前拒绝 | 未配置钱包归属、费率、批量上限和积分账本；计量关闭时旧流程仍可能使用平台配置的 API Key |
| 外部 MCP 发现和执行 | `McpToolProvider._session_rpc` | `initialize`、通知、`tools/list`、`tools/call` 共用门禁；收费 scope 或 ready 状态下无 scope 均在 DNS/HTTP 前拒绝；计量关闭但未显式开启旧兼容开关时也在 DNS/HTTP 前拒绝 | 没有 MCP 工具级预占、价格与企业/个人付款归属；计量关闭时现有远程 MCP 仍可运行 |
| 模型连接测试 | `api_config_service._request_with_retries` | 生成请求的 POST 在网络前按未计价资源拒绝；模型列表 GET 不生成 Token | 计量关闭且显式开启 `BILLING_ALLOW_UNMETERED_EXTERNAL_CALLS` 时 POST 测试可能形成平台侧模型费用，不进入积分账本；默认关闭 |
| 论坛草稿助手 | `personalization_service.assist_forum_draft` | 个人钱包 scope 覆盖普通建议与每次上下文压缩；无钱包 402；计量失败/unknown usage 返回服务错误，不降级伪装为成功 | 仅 personal payer；无个人余额时不可用 |
| 个人授权渗透测试 | `pentest_service._run_pipeline` | 委托 owner 的个人钱包 scope 覆盖流水线阶段和并行推演线；每次预占前锁定检查 running 状态、授权窗口、当前项目权限与进程内执行代际 | 每次模型调用仍受余额逐笔预占；远测目标探测、沙箱 worker 时长不作为 Token 计费 |
| 个人 Agent 团队 | `agent_team_dispatcher._execute_claimed` | user surface 的每个模型请求进入团队所有者个人钱包；账单键绑定 team/task/attempt，预占前重验租约、成员与项目权限；旧 attempt 有 `reserved/unknown` 时禁止重派 | admin surface 和企业团队未配置付款主体/租户队列；计量开关关闭时仍保留旧免费路径 |

- 代码审查、个人聊天、企业小菱、论坛助手、个人授权渗透测试和个人 user-surface Agent 团队的收费模型路径已有可信 payer scope。Agent 团队的管理员 surface 与企业团队尚未接入平台/企业付款主体；ready 时拒绝无 scope 路径。legacy 渗透测试拒绝企业绑定项目；企业远测审批使用独立企业项目服务，并不因此获得个人钱包 scope。其它没有明确付款主体的 Chat Completions 仍在 ready 状态下由共享 DeepSeek 入口拒绝，避免静默平台代付。
- 另有一类成本不属于模型 Token：远测服务对目标的探测和沙箱 worker 执行受授权、并发、时间与执行预算约束，但当前没有进入个人/企业钱包，也没有按公司归属的金额账单。套餐净利润核算前必须把这些运行资源与支付费率、存储、监控和退款成本一并列入平台成本模型。
- 定向回归：`test_billing_runtime_gate.py`、`test_mcp_tool_provider.py`、`test_embedding_service.py`、`test_agent_responses_billing_scope.py` 和 `test_forum_context_compaction.py` **89 项通过、3 条依赖弃用警告**。该结果证明本地保护分支，不证明供应商真实账单、沙箱资源单位成本或生产商户合同。
- 个人渗透测试和企业远测权限回归：`test_pentest_service.py`、`test_pentest_viewer_boundaries.py`、`test_enterprise_project_policy.py` **149 项通过、111 条依赖/日期弃用警告**。新增回归证明没个人钱包时不清理旧记录、不启动后台流水线；模型假传输的 reservation 归属委托 owner 的个人钱包并结算；执行代际变旧时在预占前拒绝且不发送。
- 论坛助手回归验证个人钱包 reservation 已结算、无钱包拒绝和计费异常不降级。论坛及渗透测试模型均使用本地假传输；没有真实供应商调用。

## 个人 Agent 团队计费边界（2026-11-06）

- 商业计量开启后，个人 `user` surface 团队的每个 Chat Completions 请求使用可信个人钱包 scope；预占上界取实际请求的输入字节上界和请求自身 `max_tokens`，不再按 scope 最大输出额度虚增预占。每次调用的幂等键采用 `agent-team:<team>:task:<task>:attempt-<attempt>:<call>`，重试不同任务 attempt 有独立键。
- 每次预占前重新检查当前任务租约、worker 成员声明、账户状态、`agent:chat` 权限及项目执行权。后台任务发现同一 team/task 存在之前未核清的 `reserved/unknown` 记录时拒绝新 attempt，防止上游结果未知后自动重复发请求和重复扣费。没有个人钱包/可用额度时 worker 不会发起模型请求。`admin` surface 未建立明确平台成本中心，因此计量开启时直接拒绝，不转扣管理员个人钱包。
- 本地 fake transport 回归覆盖个人钱包结算、稳定账单键、作用域输出上限和未知账单阻断后续重试；计费门/Agent 团队 dispatcher **144 项通过**，加上个人计费趋势归集测试共 **149 项通过、7 条依赖/弃用警告**。新增并发回归验证多个线程共享计费作用域时请求幂等键不碰撞；Ruff 通过，没有调用真实供应商。
- 该历史节点当时关闭计量门会保留 Agent 团队 free-mode；现共享模型 wrapper 在无 scope 时默认拒绝平台凭据，只有显式开启 `BILLING_ALLOW_UNMETERED_EXTERNAL_CALLS=true` 才恢复可能产生未记账费用的旧行为。企业群聊还没有使用此个人队列：要接入需提供企业成员/项目实时授权、企业与小组额度、跨账号任务可见范围、企业钱包及取消/审批一致性，不能把 employee 的任务写进个人钱包。

## 本地双账号浏览器验收（2026-11-06）

- 使用隔离 SQLite 文件 `/tmp/prism_browser_qa.db`、本地 FastAPI/Vite 和两个一次性普通账号，组织为一个企业、一个小组；没有连接生产库、真实模型或支付渠道。浏览器实际打开企业空间并经 UI 登录、退出和切换账号，聊天 API 的建会话、读消息、发消息请求均返回成功，页面控制台无错误。
- 桌面视口实测了浮窗首次定位、拖动、边缘约束、右下角缩放、方向键/Shift 快速移动、键盘缩放、关闭重开后位置与尺寸恢复，以及 Esc 收窗后焦点回到触发按钮。桌面实测尺寸由 `400×620` 调到 `496×680`，收回并重开后坐标和尺寸保持一致。
- `513×645` 窄屏视口下，聊天浮窗覆盖整个可视区（`0,0,513×645`），缩放控制隐藏；点击“返回会话列表”关闭浮窗并清空选中会话。
- 两账号验收了公司群与成员私聊：员工账号能读取管理员账号发到公司群的消息；员工发送的私聊消息能由私聊对方读取；私聊内容没有出现在公司群；从公司群切到小组群或私聊时，上一会话消息立即清空。测试内容仅写入上述临时 SQLite。
- **范围限制**：账号是本地隔离数据，不是生产真实账号；只覆盖企业 owner/member 和小组 leader/member，不等于完整角色矩阵、跨企业拒绝或撤权竞态验收；没有真机触屏验收。由于本地企业没有已生效订阅和积分，小菱在页面显示不可用，本轮没有触发 `@小菱`、真实模型或费用结算。浏览器执行时 Vite 未注入 `VITE_APP_VERSION`，显示旧源码回退值 `v4.1.24`；随后已将前端本地回退值更新为仓库 `VERSION` 的 `4.1.42`。本次浏览器未在该单行标识修正后重启复验，发布构建仍须由脚本明确注入版本。

## 企业小菱权限时序回归（2026-11-06）

- 服务端角色等级为 owner 4、admin 3、本组 leader 2、普通 member 1；非当前小组的 leader 只按企业 member 等级处理，direct/company 私聊和公司群不会借用小组 leader 权限。角色优先级只用于冲突处理，工具始终以原发起人身份执行。
- 发现并修复排队时序缺口：一条低权限成员的 `@小菱` 已排队后，较高权限成员新发的 `@小菱` 原本不在旧运行的冻结消息快照中。现在每次模型预占/工具授权都会用新数据库会话查询较晚消息；若其他同级或更高权限成员发出新的 `@小菱`，旧运行停止后续调用。较低权限的新消息不会中止较高权限发起人的运行；未艾特小菱的普通聊天不会作为中断信号。此策略保守地暂停潜在冲突，而不是猜测两条自然语言指令是否冲突。
- 修复模型已返回完成、但更高权限成员在最终发布前发送新 `@小菱` 的竞态：结果发布事务按运行→检查点→企业的锁序检查当前权限及较新指令；若较高/同级指令已先提交，则将运行标为 `suppressed`、替换“处理中”占位消息、不发布旧答案，同时保留已结算费用，不伪造退款。新指令与结果提交由企业行锁串行化；SQLite 回归验证了先提交新指令时旧答复不外露；后续隔离 MySQL 用例已通过真实锁序验证更高权限指令先提交时旧答复被抑制。
- 本地定向回归：`test_enterprise_assistant_authority.py`、`test_enterprise_assistant_attachment_context.py`、`test_enterprise_assistant_service.py`、`test_enterprise_assistant_dispatcher.py` 共 **16 项通过、2 条依赖弃用警告**。覆盖角色排序、组长作用域、较晚同级/高权限指令中断、较低权限指令不覆盖 owner、最终发布前的新指令抑制及现有企业助手队列与服务行为。
- 当前同一冻结上下文中的自然语言冲突仍由模型按 `ask_user` 规则暂停，尚无通用语义冲突检测器。企业群聊尚未连接个人 Agent 团队调度器：后者只允许 `user/admin` surface，子任务凭据和归属依赖个人运行；直接连接会绕过企业成员当前权限和企业钱包计量，因此本项继续列为未完成。

## 历史检查点：渠道账单与迁移（当时 head 093）

- 该早期检查点的隔离任务分支基于提交 `a165f94ed4c208fb05251e4c7d12accb427c8ba3`，对应当时核对的生产版本 4.1.42 和迁移 `065_review_rule_lang_severity`。当时未重新查询生产；本文顶部记录的是后续最近一次只读核验结果。
- 此前节点唯一 head 为 `092_billing_rate_snapshot`；当前唯一 head 为 `093_billing_provider_identity`；迁移 092 的 SQLite 结构和历史行保留测试通过：不猜测存量预占价格，旧记录的快照字段保持全空，禁止空版本及部分快照。最新一次性隔离 MySQL 8.0.45 空库 `065→092` 全链 **51 项通过、11 条配置/ORM/弃用警告**，其中 MySQL 计费账本回归验证价格上调后按预占费率结算，并验证省略 Token 用量会被拒绝且保持预占。SQLite 定向组合 **113 项通过**，另覆盖正常 Responses、通用计费包装、小菱恢复路径的快照结算。`076` 仅回填旧 RBAC 身份一致的有效审查员为永久权益；`077` 增加退款审计与积分冻结；`078` 将企业远测批准记录与已有远测任务绑定；`079/080` 建立企业小菱运行记录、检查点及 fencing 恢复字段；`081` 加入远测执行阶段实时权限复核；`082` 增加小菱权限快照、租约和审批状态；`083` 为退款复核增加企业账单挂起字段；`084/085` 建立 Agent/Skill 发布快照与子调用幂等账本；`086` 记录供应商回传的 Search/Fetch 成功次数；`087` 将远测申请和任务绑定项目；`088` 建立企业附件原文、抽取正文、片段和企业范围索引；`089` 为退款增加渠道查单认领令牌与 60 秒租约，支持过期响应 fencing。088–093 的 Alembic revision ID 均在默认 `version_num VARCHAR(32)` 范围内；未写生产库，临时容器已停止。
- 迁移 090 建立渠道账单批次、归一化记录、审阅事件和按来源区分的导入幂等键；迁移 091 增加本地渠道退款号快照及渠道摘要字段。手动/API 导入均不保存原始账单或身份列，也不改订单、退款、钱包、积分或权益。金额缺失拒绝导入；未知退款状态、渠道退款号缺失/不一致、本地支付事件缺失均不判为匹配。渠道 API 只允许固定 HTTPS 主机/路径、拒绝重定向并限制 12 MiB；微信 API JSON 验签，GZIP 下载先受限解压再对原始账单字节验 SHA1，支付宝官方示例返回 HTTP 链接时拒绝自动下载。账单明细和批次列表均限制 offset 不超过 100,000；单批次归一化记录同样限制为 100,000，批次明细可完整翻页，批次数量超出上限时需改用游标分页。后端目标测试 **46 项通过**，前端工作台/路由/侧栏 **34 项通过**，Ruff、py_compile、ESLint 与前端生产构建通过。隔离 MySQL 8.0.45 空库 `065→091` 全链 **50 项通过、11 条配置/ORM/弃用警告**。真实商户样本、支付宝安全下载合同、微信沙箱及资金账单仍待验。
- 历史证据：更早的隔离 `mysql:8.0.45` 容器从 `init.sql`、`seed.sql` 执行到 head 085：**11 项通过、3 条配置/ORM 警告**，包含 ORM 表列对照、调用表约束及两项 MySQL `REPEATABLE READ` 撤员/审批并发测试；该历史容器绑定 loopback、仅用空测试库，之后已停止清理。此前 head 087 全链 **12 项通过、3 条警告**。自动化结果均不代表生产数据库迁移、备份恢复或生产数据副本验收。
- 迁移保护测试覆盖 `066–093`。企业续费/席位、远测执行、账本/退款等定向组合通过；权限矩阵与路由上下文现覆盖 **471 条路由、1406 项通过、54 条既有依赖/业务弃用警告**。

## 已实现的本地代码范围

- 企业组织、成员、邀请、小组、角色检查；企业会话（公司群、小组群、私聊）、公司公告/论坛、企业文本知识条目、Agent/Skill 私有草稿、企业额度与用量 API。
- 企业附件知识库已支持 UTF-8 TXT/Markdown、DOCX 与可提取文字 PDF；owner/admin 上传/删除，有效企业成员列表/详情/搜索/下载，小菱运行上下文和 `search_enterprise_knowledge` 工具可按企业范围召回附件片段。单文件≤8MiB、抽取≤500,000字符、企业有效片段≤10,000；复用 fail-closed 病毒扫描、DOCX/PDF 受限子进程解析，Nginx 与解析前 middleware 执行包含 multipart overhead 的请求上限；本地 hash-v1 词项/字符向量不外发、不计模型费，不是模型语义 embedding。附件删除清原件/正文/片段，但明确保留已存聊天与历史检查点；排队小菱运行在每次模型预占前校验固定附件 ID/版本并拒绝已撤引用。MySQL current-lock/shared-lock读取使 `REPEATABLE READ` 旧快照不能复用撤销前成员或附件；企业写锁和 current-read 片段计数实施 10,000 条硬上限。OCR、项目/小组级附件授权和远端语义检索不在本阶段。
- 企业 Agent/Skill 草稿现支持精确版本申请企业内/全局发布：企业 owner/admin 审批企业目录项，平台唯一最高管理员审批全局项；申请、批准、拒绝、撤回与撤销均有记录。企业内新申请要求另一名有效 owner/admin，申请人不能自批；待审时禁止删除源草稿，离职申请可以拒绝但不可批准。申请摘要绑定范围、企业、申请人、草稿、版本和内容哈希，展示时重算校验。批准与成员变更共享企业行锁，申请人、账号、草稿和版本通过当前锁定读重验；两种审批/撤员先后顺序已在真实 MySQL `REPEATABLE READ` 测试通过。目录 API 显式返回 `execution_available=false`，表示不能从资产目录/旧 Agent Studio 直接启动；草稿仅作者可见且不可执行。小菱可按名称搜索企业/全局目录元数据，不返回提示词。企业小菱专用工具可按精确 publication ID 调用已批准、schema v1、无工具的 Prompt Agent 与 `llm_transform` Skill；每次使用企业钱包及发起人/小组额度，并记录父运行 + tool call 幂等账本、结果缓存和 lease fencing。失败或未知用量不自动重试，权限变化时抑制结果。企业范围暂为全企业，不支持小组级目录；全局申请由最高管理员本人提交会被拒绝，避免唯一审批人自提后形成死锁。
- 本阶段企业资产目录、解析器和受限子调用共 **36 项通过**；包含 `test_enterprise_asset_invocation.py`、发布草稿、企业助手服务、暂停/撤权及 dispatcher 定向测试。覆盖已批准/撤销摘要、跨企业拒绝、全局可见、legacy/未知字段拒绝、公开目录响应剔除申请人/审批人内部字段、运行配置兼容标记、UTF-8 输入上限及转义后整请求预算预检、企业钱包结算、完成结果重放缓存、活跃 lease 拒绝并行重放、过期 lease 有/无预占两条恢复边界、未知账单阻断重试及模拟 provider 后快照变化抑制输出。Ruff 与 `py_compile` 通过。撤权测试通过动态替换权限快照验证重新开事务和输出抑制；没有在 MySQL `REPEATABLE READ` 下真实并发移除小组成员，也没有并发创建相同子调用行。尚未调用真实模型、真实商户、生产数据或真实浏览器。
- 企业资产页面与全局目录定向 Vitest **12 项通过**，ESLint 和 `npm run build` 通过。目录逐项显示运行配置格式/大小是否兼容，并说明实际调用仍受企业权限、计量开关、订阅、额度和模型配置限制；公开目录不再返回申请人/审批人 ID、审批理由或草稿/版本内部 ID。本地 UI 测试不等于真实浏览器多账号验收。
- 个人审查员周期权益、永久权益迁移与按月额度发放；企业续费数量表示下一周期总席位，周期开始再调容；超员时保留既有成员并阻止新邀请；超过 7 天宽限期后限制普通成员访问，企业 owner/admin 保留管理和续费入口。均已有本地定向覆盖，尚未完成真实生产账户/调度恢复验收。
- 退款并发审计复现并修复一个真实 InnoDB 死锁：用户重复提交幂等退款申请按“订单→退款单”加锁，渠道退款此前按“退款单→订单”加锁，并发可触发 MySQL 1213。退款复核、渠道准备与渠道结果更新现统一按“订单→退款单”执行当前锁定读，并用 `populate_existing()` 刷新身份映射中的旧对象。修复后，在一次性 MySQL 8.0.45 `REPEATABLE READ` 并发回归中，两条事务均完成、重复申请仍命中同一退款单、渠道状态持久为 `processing`；支付服务/API 定向组合 **58 项通过**，Ruff、`py_compile` 与 `git diff --check` 通过。未访问商户或生产支付渠道。
- 退款渠道查单采用 089 迁移新增的数据库 UTC 租约与令牌 fencing：先前两个管理员同时通过 15 秒时间戳判断后可同时请求同一退款单；当前单条条件更新只允许一个有效认领，设置 60 秒租约后先提交再访问支付宝/微信查询。慢查询即使超过 15 秒仍被租约挡住；租约到期后旧令牌立即失效，新管理员重新认领后旧查询结果也会因令牌不匹配被拒绝。退款创建响应若晚于查单认领，会清除旧查单令牌；旧查单必须重试，不能覆盖创建响应后的状态。MySQL 以数据库 UTC 在认领 UPDATE 中计算冷却与租约，并在持行锁后校验结果令牌/有效期，避免应用节点时钟偏差。正常响应清除租约并启动 15 秒冷却；进程中断后租约最多 60 秒自动过期。无挂载 MySQL 8.0.45 并发和恢复测试验证这些边界，支付服务/API 定向组合 **58 项通过**。未访问真实商户。
- 支付宝 RSA2 与微信支付 API v3 的预下单、响应/通知验签、查单、关单、退款和退款查单适配器；前端计费中心使用服务端价格，提供个人积分/审查员月卡、企业席位包/续费/积分、二维码、查单、关单和退款申请。企业 owner/admin 还可查看企业订单历史。销售锁关闭时前端禁用下单，后端仍强制拦截。退款工作台支持平台最高管理员审批、执行、查单及重试；自动退款仅处理整批未消费、未预占的购买积分；订阅全额退款也要求该周期额度完全未消费。渠道已报成功但本地账本校验失败时保留冻结，只有再次查单仍为成功才重试本地处理；人工复核中渠道仍未知/处理中时只能查单。没有真实商户沙箱实付、部分退款、资金账单下载或支付账户级资金/手续费日结。渠道交易账单可手动导入；微信 API 下载只有 mock 合同验收；支付宝官方文档示例返回 HTTP 下载地址，当前实现安全拒绝明文抓取，需手动下载后导入。
- 企业项目 API 允许成员把本人创建的个人项目绑定至其所在小组；绑定和初始 editor 授权同事务提交，重复归属拒绝。项目组成员默认 reviewer（可查看/执行），组长为 leader，owner/admin 继承企业管理；跨组成员只能由项目管理者显式授予 viewer/reviewer/editor，组长仅能改本组普通成员授权。移除企业成员时显式项目授权会在同事务失效，重新加入后只获得当前小组默认权限，旧项目角色须重新授予。企业计费挂起、退款阻断或订阅过期后，owner/admin 保留查看、管理和续费，但不能执行付费项目任务。项目目录、旧文件和报告均按当前父项目权限检查；企业绑定项目报告按当前项目 view 权限供项目成员读取，不提供他人报告删除权。企业远测审批 API 现在要求 `project_id`，审批与执行任务都保存该归属；申请、批准、启动及执行各阶段重验当前项目 execute 权限、申请人和审批人资格、企业/小组状态、摘要、任务快照与时间窗。历史无项目申请只能拒绝/取消，不能批准/执行。项目/组织/报告/远测/迁移组合 **71 项通过**，目标 Ruff 通过；未执行真实外部目标探测，未完成真实浏览器多账号验收。
- 旧项目知识来源隔离：项目绑定会在同一事务中清除个人知识副本，并停用指向该项目的旧全局 Agent 项目抓取来源、软删除其文档、删除 Agent 切片。旧 Agent 项目内容入库在发送嵌入请求前锁定 Project/来源行并用当前读复查企业绑定；抓取期间绑定后再入库会拒绝，且没有触发嵌入请求。管理员批量重嵌入按项目→企业绑定→文档/切片顺序锁定，过滤绑定项目来源和 `response_run:` 私人运行笔记。独立复核发现并修复精确 `project:<id>` 引用遗漏、个人知识来源前缀混淆及批量重嵌入字节预算游标跳项；同时将旧来源匹配改为数值解析或应用层精确引用，规避 MySQL 默认排序规则与旧表列排序规则冲突。旧 Agent 知识、个人知识、项目绑定及重嵌入相关服务组合 **187 项通过**；一次性 MySQL 8.0.45 `REPEATABLE READ` 下，绑定先行与入库先行 **2 种并发顺序均通过**。并发测试还验证旧个人副本及切片被撤权清理，并直接构造绑定后的历史格式引用，确认个人/Agent 检索均隐藏这些残留。目标 Ruff、`py_compile` 和 `git diff --check` 通过。没有将隔离测试当作生产数据或真实多账号验收。
- 企业沟通界面为微信式会话列表 + 消息流；桌面悬浮窗为非模态浮层，背景页面仍可操作；支持拖动、鼠标/键盘缩放、方向键移动（Shift 加速）、窗口外焦点下的 Esc/按钮收回并恢复焦点。**企业群聊窗口**宽度 ≤760px 或高度 ≤520px 时全屏展示且保留桌面尺寸偏好；个人、管理员和 Agent 团队聊天窗继续使用 520px 宽度断点。群聊范围文案不再显示分页通讯录数量，搜索无结果提供清除操作，刷新权限会从最近会话移除已撤销小组。悬浮聊天、小菱运行状态/恢复、追问、取消、审批入口、账号切换、旧账号迟到消息响应和网络错误均有组件覆盖；企业群聊断点 760/761px、通用窗口断点 520/521px（含 600px 桌面拖动）已覆盖；企业沟通、浮窗定位和个人用量定向组合 **56 项通过**。本地隔离 SQLite 双账号浏览器已验证公司群/私聊送达与会话隔离、拖动缩放、位置恢复、Esc 焦点返回和窄屏全屏；生产真实角色账号、触屏及跨企业/撤权竞态仍未验收。企业小菱已接独立企业运行时：服务端持久化 queued/checkpoint/角色快照/租约，当前会话活动运行列表支持刷新恢复；新增周期 worker 自动消费未开始且未停止的 queued 任务，HTTP 后台执行与周期扫描共用数据库租约认领。运行中租约过期仍要求用户显式恢复，未知账单不自动重试；工具开放同企业文字知识搜索、本人私有不可执行 Agent/Skill 草稿、受限已发布 Prompt Agent/`llm_transform` 子调用及经其他 owner/admin 精确审批的企业公告。工具执行者仍为原发起人，角色优先级不抬权；原发起人、企业 owner/admin、当前小组 leader 或私聊中更高角色参与者按会话范围控制运行；企业挂起、撤权、订阅变化和运行 fencing 会阻止工具/模型预占/审批或发布。小菱未结算账单的跨崩溃 exactly-once 自动恢复尚未实现；同级冲突目前由 `ask_user` 模型语义提示处理，不是形式化检测器。后端目标测试不真实调用模型或支付。
- 个人用量页保留旧 `AiCallLog` 图表，并新增独立计费账本图表；后者按当前认证账号汇总其个人和企业空间发起的已计量调用，并分列企业/个人钱包扣费、未知用量及待结算数。两种来源分开展示，不把可能重叠的 Token 记录相加。账号 token/profile 静默变化时同步清除旧数据并加载新账号；迟到响应不能回填。新增 HTTP 测试同时伪造 `user_id` 查询参数，验证路由仍只返回认证账号记录。认证凭据快照在草稿读写 API 请求发送前复核；认证失效时清除旧账号用量/草稿显示。
- 历史基线（2026-11-16 本轮修订前）：全站个人/企业空间切换已接入 `workspace` store；个人与企业共用一个登录身份，公开论坛 API 当时对所有登录账号开放。空间/企业路由相关测试 **10 个文件、562 项通过**，全量前端单 worker **185 个文件、2645 项通过**。该历史状态已由下方候选修正取代，不应作为当前授权结论。
- 2026-11-16 候选修正：模型费率目录缺失、失效或 `model_pricing_ready` 为 false 时，账单销售门拒绝下单且不创建订单，计费报价也把渠道保持为关闭；支付商户/计量配置门仍须分别开放。论坛全部服务端路由在有效企业成员账号下统一返回 403；登录用户不能通过切换个人空间或直调论坛草稿助手绕过。`workspace` 从服务端企业成员目录维护论坛资格，侧栏/搜索隐藏企业成员论坛入口，论坛路由对成员跳转企业空间。定向后端账单/论坛 **45 项通过**，前端工作空间/路由/导航/企业页 **532 项通过**，`npm run build` 和定向 ESLint 通过。该候选尚未合并、发布或做真实生产角色账号浏览器验收。
- 模型价格 API 现由与账本结算相同的精确费率表生成，包含 `deepseek-v4-flash` 与 `deepseek-v4-flash-vision-exp` 两个旧别名；API 公开价格版本、余额单位、费率单位与逐请求向上取整说明。迁移 092 为新预占保存不可变费率快照，三条实际结算/恢复路径按快照结算。价格快照 SQLite/账本/API/三条调用路径 **80 项通过**，隔离 MySQL `065→092` **51 项通过**；前端 `vue-tsc`/生产构建、目标 Ruff、`py_compile`、`git diff --check` 通过。存量费率不回填、不猜测，待处理旧记录须人工核对；Pro 实际账单、价格预警与计划生效时间仍未完成。官方旧视觉别名费率目录已覆盖，但视觉图片输入因预占上界未证仍拒绝收费调用，销售代码锁保持关闭。
- （历史记录，截至迁移 092）账本服务新增硬性结算前提：不能只提供调用者传入的 `actual_milli`；自动结算必须携带输入/输出 Token 用量，并与该笔完整预占费率快照重新核算。当时人工审批、证据和工作台未实现；后续 C4 阶段现已完成，见文末最新记录。针对之前“省略 Token 后可以按任意金额释放预占”的真实失败回归已先复现，再修复；计费账本/订阅/权限/小菱恢复等当时定向组合 **113 项通过**，隔离 MySQL 链回归补入同类拒绝断言。
- 本次账本结算契约收紧后，Responses 与 Agent Responses API、流式结束事件、恢复、取消和审查工作线程组合 **284 项通过、5 条既有弃用警告**；未调用真实模型服务。完整后端 **9647 项**是较早的全量基线，不覆盖本次末尾变更；最新代码证据以本节 113 项、284 项定向组合及 `065→092` MySQL 链为准。
- 小组 leader 发起的运行重试在每次模型费用预占前重新检查控制者仍具本组管理权限；撤销 leader 身份后后续预占被阻断。企业非组成员 owner/admin 可获取小组运行最小状态并取消，不能读取群消息/输出或代替发起人重试。
- 销售代码硬锁 `BILLING_SALES_CODE_GATE_OPEN=False`；商户环境变量无法绕过它。

## 自动化验证

- 修复前历史全量后端 pytest 为 **9647 passed、32 skipped、0 failed、1847 warnings**（563.93 秒），已被上方本轮最新全量结果取代；该全量运行在公共授权、小菱工具新鲜账单复核、退款锁序与查单租约修复前结束；该后续变更经企业/计费服务及 API 组合 **292 passed**，本轮组织、项目授权、企业聊天、企业知识及组织 API 定向组合 **56 passed、138 warnings**，MySQL `065→089` 全链 **50 passed、11 warnings** 覆盖。新增 MySQL RR 回归证明退款处理中旧快照不能继续执行付费项目、创建或接受企业邀请，已排队的小菱工具也不能再写公告审批；邀请接受不会突破最后席位，小组移除后旧快照拒绝且重入不恢复授权；同事务建组和成员分配也通过。权限矩阵与路由上下文现为 **471 条路由、1406 项通过、54 条既有依赖/业务弃用警告**。Ruff 对本阶段目标文件通过。独立复核要求升级审批取消并发测试；现 MySQL 测试真实调用 `cancel_run()` / `decide_approval()`，监听实际 `SELECT ... FOR UPDATE` 并确认审批请求在取消事务持锁时未完成，提交后只得到冲突，最终审批未被决定。
- **历史记录，已被后续全量复跑取代：**前端完整 Vitest 曾在 184 个文件、2622 项通过、4 项失败后，串行全量复跑为 **184 个文件、2626 项通过**；该结果不包含本阶段其后的工作区切换变更。新增资产草稿、共享目录、平台审批、路由与权限守卫定向组合此前 **385 项通过**。`npm run build`（含 `vue-tsc`）与相应改动范围 ESLint 通过；日志有 jsdom 不支持页面导航提示。全仓 Ruff 的历史既有问题未在本阶段全仓验证。
- 本轮新增的企业小菱队列消费者与相邻运行路径定向验证：**18 项通过**（dispatcher、企业运行服务和运行 API）；相关 Python 文件 `py_compile` 与目标 Ruff 检查通过，`git diff --check` 通过。测试使用 SQLite 与 fake execution，不访问真实模型、生产库或支付渠道。
- 本阶段新增旧项目企业绑定/显式授权、成员移除时撤权、计费暂停执行限制、项目级报告共享、企业远测项目快照和执行时撤权复核：项目/组织/报告/远测/迁移组合 **71 项通过、0 失败**；Ruff 目标文件检查通过，087 SQLite 索引与 ORM 元数据一致，HTTP 缺少项目 ID 返回 422。隔离 MySQL `065→087` 全链 **12 项通过**、3 条配置/ORM 警告；没有访问生产数据库。
- 本轮计费账本、Responses 服务端工具用量留证/冻结、个人与企业聚合及迁移相关定向测试：**79 项通过、0 失败**；前端个人/企业用量组件 **11 项通过**，ESLint、Vue/TypeScript 构建、Ruff、`py_compile` 与 `git diff --check` 通过。测试覆盖畸形/超出数据库整数范围的工具计数、正数保留未知并冻结、零计数正常结算、Native Responses 最终事件留证、无可信计费上下文时 Embedding fail closed、两类计数成对约束、账号/小组/企业范围聚合、待结算趋势断点及管理员按小组选成员时仅显示该组成员。
- 本轮外部 MCP 计费保护：provider 定向测试 **11 项通过**，覆盖商业计量开启时收费 scope 与无 scope 两种状态下的发现和执行拒绝、非收费模式下发现/执行兼容、受管内部 MCP 不受外部费用门禁影响；拒绝发生在共享 `_session_rpc` 内、DNS 校验及 HTTP 客户端创建之前。
- 本轮计量边界回归（账本门、Search/Fetch 未知用量、Embedding、MCP、论坛上下文压缩/降级、安全测试及 Agent Responses 计费上下文）：**305 项通过、3 条依赖弃用警告**。源码核对确认商业计量开启时无可信预占作用域的 DeepSeekAgent 路径在网络发送前拒绝；当商业计量开关关闭时，个人公开 `/v1/responses` 是调用方 BYOK，上游费用由调用方承担且不进入 Prism 钱包；开关开启时无可信 scope 会在上游 HTTP 前拒绝。论坛和安全助手尚未建立付费钱包上下文，所以当前在商业计量模式下不能生成模型结果；该保护不是这些功能已计费。
- 历史隔离 MySQL 8.0.45 从空库完整链到 head 087：**12 项通过、3 条警告**，包括 ORM 表列对照、资产调用表约束及 Search/Fetch 成对计数约束检查；本轮 head 089 全链及撤权、退款租约回归见本节首条，生产数据库未写入。
- 企业/计费服务与 API 最近定向组合 **292 项通过**；一次性隔离 MySQL 8.0.45 从空库 `065→089` 全链 **50 项通过、11 条配置/ORM/弃用警告**。新增回归验证旧 `REPEATABLE READ` 快照下退款进入 processing、成员被移除或管理员降权并同时退款后，附件、会话列表、企业文本知识和通用成员授权均立即拒绝；企业管理员旧快照不能通过付费执行、邀请创建或邀请接受门，或让已排队小菱工具写入公告审批；两个并发邀请争用最后一个席位时，后一个在等待公司行锁后使用当前计数并被拒绝；真实审批决定/取消服务经过实际 InnoDB 运行行锁串行化。首轮迁移验证复现 Alembic 默认版本列长度不足，088 revision 已缩短至 32 字符内后整链通过；089 新增退款查单租约列经 ORM 与 MySQL 全链对照。目标 Ruff、`py_compile` 与 `git diff --check` 通过。临时 MySQL 容器已停止，未触及生产库。
- 知识库 Harness：前一阶段闭环见 `/Users/li/Documents/Obsidian/myself/03_索引/审计/任务闭环/任务闭环-20261105-133628.md`；本轮最终结论确定后将更新本轮 validate/postflight。
- 本地隔离 SQLite 双账号浏览器验收已完成；生产真实账号角色矩阵、支付商户沙箱、生产数据副本迁移/备份恢复、发布镜像与 `APP_RELEASE` 核验均未执行。

## 企业小菱已发布资产团队协作（2026-11-06）

- 新增 `run_approved_enterprise_asset_team` 工具，可顺序调用 2–3 个不同的已审批 Prompt Agent/`llm_transform` Skill；每个子调用复用企业资产调用账本、独立按企业钱包预占并按供应商 usage 结算，未知用量保持冻结；每步前重新校验当前企业和发起人权限。任务、目标和每个步骤有 UTF-8 字节上限；上一步输出以不可信引用材料传递并截断；任一步失败、余额不足、权限变化或账单状态不确定时停止后续步骤。
- 该功能仅编排已发布且无工具的提示词资产，不连接 `AgentRegistry` 注册运行时 Agent，不提供任意代码、文件、网络、审批写操作或任意工作流。个人 Agent 团队队列仍不复用于企业。
- 企业小菱/资产/聊天服务与运行 API 组合 **56 项通过、3 条依赖弃用警告**；新增覆盖资产步骤顺序、子调用 ID 分离、前序输出不可信标记、每步进入企业钱包的独立结算、最大步数 schema、未知账单停止后续步骤和重复资产在模型调用前拒绝。编排控制测试用 fake child executor，实际子调用账单链用 fake Responses transport；未访问真实模型、支付或生产库。目标 Ruff、`py_compile` 与 `git diff --check` 通过。
- 个人账单趋势 API 对 `BillingReservation.user_id` 归集；`test_billing_usage_api.py` **5 项通过**，并与 Agent 团队 dispatcher 的钱包结算回归合并验证。现平台凭据经过共享计量 wrapper 且无 scope 时默认拒绝；仅显式开启 `BILLING_ALLOW_UNMETERED_EXTERNAL_CALLS=true` 才恢复个人团队旧 free-mode。

## 仍未达到完整目标的项

1. **真实用量计费仍未闭环**：代码审查后台、个人 Agent Responses/聊天与企业小菱已使用可信 scope；并行审查线程传播 scope，未知 usage 保持 unknown。计量 ready 且缺 scope 时 fail closed。当前 gate 默认关闭，输入上界协议余量尚未按供应商 API/tokenizer 校准；DeepSeek Responses 的正数 Search/Fetch 成功次数已写入 `BillingReservation` 对账列，但因供应商忽略 `max_tool_calls`，没有可强制次数上限，费用仍未报价或扣款，未知 reservation 保持冻结。远端 embedding、论坛/独立安全测试助手仍未确定付款主体与工具价格；当 `billing_commercial_metering_ready=False` 时，公共 `/v1/responses` 将调用方 Bearer 凭据直转 DeepSeek，并据该凭据隔离回放记录；该 BYOK 路径不占 Prism 钱包，也不进入 Prism 用量图。计量开关开启时，该公开代理入口因没有可信付款 scope 而在上游 HTTP 前失败关闭。若改为平台代付/统一计费，需新增 Prism API Key 到账号/企业钱包映射。管理员旧 Token 图来自 `AiCallLog`，个人/企业计费趋势来自 `BillingReservation`，统计口径不同。图表不能代表所有模型和收费工具。
2. **企业小菱的完整生态仍未完成**：本地已有独立企业运行时、服务端角色快照、后台执行、会话运行列表、追问/取消/重试、知识搜索、私有草稿、Agent/Skill 企业与全局版本发布审批目录、受限资产子调用、2–3 步已发布资产串行协作及精确公告审批；新增周期 worker 只恢复未开始的 queued 任务。运行中租约过期的安全自动恢复仍未实现，避免在上游已收费而检查点未落库时盲目重放。受限资产协作不连接 `AgentRegistry` 注册运行时 Agent；旧 Agent Studio、真实注册 Agent 团队、跨 Agent 结果与可见性治理、多工具权限审查、通用语义冲突检测以及真实模型账单/浏览器验收仍未实现。受限团队步骤返回 `usage_unknown` 时停止后续工作，并要求用户明确授权后才能新开重试。当前会话角色快照只用于冲突处理，不能作为授权引擎；较晚同级/高权限成员发出新 `@小菱` 时会阻断旧运行的后续模型/工具调用，实际动作仍由服务端重验原发起人权限。
3. **企业旧资源和知识授权部分完成**：旧项目绑定/显式授权、文件父项目权限、项目报告共享、远测项目绑定均已完成本地服务端闭环。旧个人 RAG/全局 Agent 项目知识在绑定时已清理并撤权，来源抓取和远端重嵌入也按当前绑定失败关闭；旧知识撤权和入库竞争的两种 MySQL `REPEATABLE READ` 锁顺序已通过一次性数据库测试。普通个人项目仍可进入原全局 Agent 知识库。企业附件现为企业级共享（非小组/项目授权），支持有限格式解析及本地特征检索；OCR、付费语义向量和生产杀毒/对象存储扩展仍未验收。旧 Agent Studio 资产仍按作者账号私有，企业分享走独立审批发布目录，不自动迁移历史草稿。已移除成员显式项目授权会停用，重新加入需要重新授权。以上未经过真实多账号浏览器或生产数据副本验收；MySQL 自动化不能替代真实账号验收。
4. **支付仍非完整商业闭环**：退款审批/执行台、未消费周期全额退款及未知状态恢复已有本地实现；渠道交易账单的手动导入/只读对账已完成，微信 API 下载仅 mock 验证。真实支付宝/微信商户沙箱、可安全自动下载支付宝账单、微信资金账单、自动资金/手续费日结、部分退款和异常工单尚未完成。销售代码锁保持关闭。
5. **空间与真实交互**：前端个人/企业页面模式、普通/管理员侧栏、小菱导航过滤和个人路由拦截已实现；当前空间仍是会话级界面上下文。企业 API 按真实成员/角色/资源授权，公开论坛 API 拒绝有效企业成员身份，企业论坛与公告保留在企业空间。本地双账号普通用户企业聊天已有浏览器验收；论坛账号隔离目前只有本地自动化证据，仍缺生产账号角色矩阵、跨标签页/撤权竞态和真机触屏验收。
6. **生产验收待完成（4.1.43 候选时期的历史条目）**：本条只记录当时候选版本的发布门槛；当前生产版本和线上状态以本文顶部 4.1.49 记录及其时间戳为准，不能把这条历史待办当作当前版本状态。

## 成本与开售判定

按 2026-11-07 05:30:00 中国银行页面所示美元折算参考值 ¥6.7168/USD 与 DeepSeek 高峰未命中缓存价复算，Flash 独立积分充值的 Token 直采毛利约 **49.62%**。套餐压力测试假设每月包含的 5,000 积分全部用于高峰 Flash 输出并用完，直采成本约 ¥10.0752；该成本约占候选 ¥49/月审查员套餐的 20.56%、候选 ¥69/席位企业套餐的 14.60%。套餐内 5,000 积分的 ¥20 独立充值等值不是套餐额外收入。这些只计算模型 Token，不含其他成本，不能证明套餐整体盈利。Pro 不在公开可计费白名单；价格页虽列单独 Pro 价，路由公告又称其暂按 Flash 费率，真实账单未验，代码在计费 scope 下拒绝 Pro，不能按参考费率向客户报价。Search/Fetch 各为 US$0.75/1000 次成功请求（按参考汇率约 ¥5.04）；现仅记录 Responses usage 次数用于未知账单对账，没有纳入钱包扣费，也不覆盖独立 Search/Fetch API 调用。中行折算价仅供参考，实际汇兑和供应商结算可能不同；支付费率、税费、退款、其他工具和基础设施也未完整计入。因此整体盈利未证明，**不得开售**。详细计算和来源见 [模型成本核对.md](模型成本核对.md)。


## 企业注册 Agent 团队与聊天进度面板（2026-11-06）

- F3-D 接入企业小菱建队、详情、取消和显式重试工具；`call_id` 幂等回执防止重复创建。周期 worker 仅消费持久队列中当前授权且满足已固定计划快照的任务；调用前重新校验权限/租约并使用企业钱包逐调用预占、可信用量结算，已验证团队结果、任务和企业助手回执闭环。集成测试采用 mock handler 和计费 transport，不访问真实模型。
- 注册 Agent 执行白名单当前为 `language_detector`、`code_reviewer`。`security_sentinel` 处理器需要持久化项目、文件或审查任务记录，而此企业队列只接受调用方文字输入，所以服务端拒绝该 Agent，避免创建不可执行或假装完成的任务。危险工具仍 fail closed。
- F3-E 新增聊天内团队进度面板与团队列表/详情/取消/重试 API 客户端；面板按已授权摘要过滤，详情仅拉取当前选中的团队，操作权限按钮按发起人/当前控制角色展示，服务端仍做最终授权。切换房间时废弃旧响应。F3-E 初次交付时组件/聊天集成定向测试 **41 项通过**、前端全量 Vitest **187 个文件、2663 项通过**；本轮前台刷新改动后分别为 **45 项定向测试、187 个文件/2667 项全量测试通过**。Vue/TypeScript 生产构建与改动范围 ESLint **通过**。
- F3-D 队列/权限/计费相关目标组合 **103 项通过、3 条既有测试依赖弃用警告**；覆盖 Agent 白名单拒绝、注册 Agent worker 到企业钱包结算、幂等建队、取消/重试、助手终态回执和迁移 094 单元合同。Ruff、Black、`py_compile`、`git diff --check` 通过，Alembic head 为 `094_enterprise_agent_teams`。一次性无数据卷 MySQL 8.0.45 从 `deploy/mysql/init.sql`/`seed.sql` 基线完整执行 Alembic `001→094` 通过；Alembic 当前 head 为 `094_enterprise_agent_teams`，五张企业团队 ORM 表的列与 MySQL 实际结构一致。临时数据库容器已自动删除，未接触生产。
- **F3-E 隔离浏览器与详情权限验收（2026-11-06）**：本地 FastAPI 旧进程最初对新团队列表路由返回 `404`；确认它连接 `/private/tmp/prism_browser_qa.db` 而非生产后，保留原库并在 SQLite 副本 `/private/tmp/prism_browser_qa_f3_20261106.db` 建立 F3 表。随后仅在该副本创建合成企业 owner、普通组员、组长及四条合成团队记录，未调用模型或支付渠道。真实浏览器中 owner 公司群进度列表显示本人及成员发起的两条公司团队；普通组员公司群仅显示本人团队；组长小组群显示一条由他人发起的本组团队；组长切回公司群看不到其他成员团队。owner 在成员私聊中看到自己发起的团队；私聊参与者看到相同消息但团队面板无对方团队。进一步复现发现普通组员虽在列表中看不到他人小组团队，却可猜测团队 ID 并直接 `GET /api/enterprises/1/agent-teams/3` 取得完整结果（修复前 HTTP 200）。现将房间级结果可见权限抽成共享服务端判定并用于列表、详情；详情请求重新锁定核验当前企业/小组成员，隐藏团队统一返回 404。修复后本地 HTTP 矩阵：普通组员他人团队详情 `404`、本人团队 `200`；组长本组团队列表/详情 `200`，跨到公司群他人团队 `404`；私聊发起人详情 `200`、另一参与者猜 ID 详情 `404`、非参与组长 `403`；owner 在有会话权限时详情 `200`。修复后浏览器确认组长面板只显示本组团队，私聊发起人/参与者分别看到团队/空列表。新增服务回归验证组员被移出小组后详情立即拒绝，组长降为普通组员后失去查看其他成员团队的权限；团队服务/运行时定向组合 **25 项通过**，Ruff、Black、`py_compile` 通过。隔离副本原始 schema 无 `alembic_version`，团队表由 ORM 创建，故不构成迁移验证；生产未访问。
- **前端撤权回归（2026-11-06）**：新增组件用例模拟团队列表仍返回摘要、详情因权限撤销返回 `404`；组件需清除旧结果并显示可重试的权限错误。本轮该组件文件 **6 项通过**。此前前端全量 **187 文件/2663 项**是先前阶段记录，本轮未重跑全量套件。
- **仍未验证**：另一个企业 admin、第二小组/跨组管理浏览器矩阵、真实双浏览器刷新验收及真机触屏；真实注册 Agent provider、支付商户沙箱、生产数据迁移和生产验收。前台焦点/可见态同步已由组件用例覆盖，不能替代真实生产账号验收。MySQL `001→094` 一次性整链已通过；未调用真实 provider，未访问/修改生产。销售锁保持关闭。

## F3-E 企业小组并发与撤权（2026-11-06）

- 在专用、无持久数据卷的 MySQL 8.0.45 容器中完整执行 `deploy/mysql/init.sql`、`seed.sql` 和 Alembic `001→094`。实际并发测试使用合成企业、同一小组中的三名成员、三个持久化团队任务和模拟 provider。
- **先复现**：第一名成员的模拟 provider 请求暂停在发送中；组行以排它锁持有到 provider 返回，第二名同组成员无法进入 provider。此前企业行的排它锁也会造成同样的整租户阻塞。
- **修复**：企业团队单次模型调用改为持有当前发起人的企业成员、小组成员、父运行、租约团队、Agent 成员和任务行，不在网络等待期间持有企业行；小组有效状态在运行授权路径使用 MySQL 共享读锁；小组移除先检查管理者权限，再按“目标企业成员→目标小组成员”的顺序加锁。这样同一成员的撤权会等待其已开始的请求，而其他成员的请求可以并发继续。
- **并发结果**：第一名成员请求尚未返回时启动小组移除；撤权在目标成员锁处等待，第二名成员仍能进入模拟 provider。再启动第三名成员的 provider 请求并取消对应团队；取消等到该请求结束，期间第二名成员仍可发起同一任务的第二次独立模型调用。随后验证企业暂停可在 provider 等待期间提交，已发送调用仍按 usage 结算，暂停后的新调用不会到达 provider；账单冻结时也在发送前拒绝。账号禁用与活动调用并发后，正在发送的调用结算，禁用后下一次调用被拒绝。最终六次已发送请求的预占均结算，撤权/取消状态正确；没有真实模型网络请求。
- MySQL `001→094` 并发用例、RR 撤权快照和建组分配事务共 **3 项通过**；企业团队 service/runtime 与组织 service 定向测试 **36 项通过**，新增 HTTP 详情端点覆盖组长、普通成员、owner/admin、私聊参与者和跨企业账号。Ruff、`py_compile` 通过。Black 对完整目标文件报告了现有文件其他部分需重新格式化；为避免把整文件格式重写混入本轮，没有运行 Black 写文件。MySQL/provider 采用本地合成数据，生产未访问。
- 同企业不同小组权限回归 **1 项通过**：用户在甲组为组长、乙组为普通成员时，只能看到本人在乙组发起的团队；乙组组长仍可查看本组其他成员的团队。此项为本地 SQLite 服务测试，不是浏览器验收。


## F3-E 后续：活动页面撤权与跨企业浏览器隔离（2026-11-06）

- 在独立 SQLite 数据库和实际 Chrome 浏览器中，使用两组彼此隔离的登录上下文；FastAPI 保留项目实际路由、中间件和异常响应，但不启动后台 worker。数据库通过 ORM 建表，不构成 Alembic 迁移证据。所有企业、账号、群聊消息和小菱团队记录均为合成验收数据。
- 组长登录后从企业聊天打开研发组，读取群消息和已完成的小菱团队任务详情。企业 owner 通过“组织管理 → 管理小组 → 移出小组”界面移除该组长；活动页面的现有 5 秒轮询在权限请求被拒后清空群聊消息和团队进度面板，不保留撤权前的内容。此验收证明轮询发现撤权后的页面清理路径；没有单独测量撤权到清理的精确时延。
- 撤权后，原组长读取研发组消息及该会话团队列表均返回 HTTP 403；`/enterprises/mine` 仍返回 200。刷新企业空间后，研发组不再出现，但安全组和公司群仍可打开并读到各自合成消息，证明撤权限定在小组范围。
- 第二企业 owner 的独立 Chrome 上下文只列出“他司独立企业”，可读自己的公司群消息；猜测第一企业的群聊消息及团队列表均返回 HTTP 403。反向由第一企业 owner 读取第二企业消息同样返回 HTTP 403。未观察到前端异常或 5xx。
- 此处使用本地 SQLite ORM schema 和合成账号，不触及生产数据库、真实模型、支付渠道或真实供应商费用。生产真实账号矩阵、支付沙箱、备份恢复演练和发布仍待完成。


## F3-E 后续：企业订阅退款与调用并发（2026-11-06）

- 扩展 `test_enterprise_team_calls_allow_parallelism_while_revocation_cancel_and_lifecycle_changes`：不再 mock `_require_subscription`，改用已支付企业订单、支付事件、有效订阅周期、退款记录和企业积分账本；保留额度配置和角色快照的既有隔离替身。provider 使用本地阻塞回调，不发起真实模型请求。
- MySQL 8.0.45 上先将一次模型调用暂停在 provider，再提交同一订阅退款状态为 `processing`。退款事务在活动调用仍等待时完成；已发请求返回后按真实 usage 结算。退款处理中发起的新调用被当前成员/计费授权门拒绝，provider 未触发，账本预占数不增加。
- 将退款状态推进到 `failed` 后，同一调用序号可安全重试并成功发送/结算；把订阅结束日设为 8 天前（超过现有 7 天宽限期）后，新调用再次在 provider 前被拒绝且不产生 reservation。恢复周期后，既有账号禁用并发检查仍通过。
- 新增并发用例与四条既有退款锁序、退款状态 RR 快照、退款对账认领 fencing 回归合计 **5 项通过**。这些测试对 `deploy/mysql/init.sql`、`seed.sql` 和 Alembic `001→094` 使用一次性本地 MySQL；迁移夹具自动清除自身 `code_review` 库。出现 2 条既有 pytest/`crypt` 弃用警告。
- 场景使用合成企业和账单数据；退款状态通过测试事务驱动，用来检验授权门的状态变化，不代表商户退款 API 沙箱已验收。生产账号、支付宝/微信商户回调、真实 provider 成本、支付退款对账、备份恢复和发布均未执行，销售锁保持关闭。


## F3-E 后续：已计费任务租约过期 fencing（2026-11-06）

- 在同一真实 MySQL 企业 Agent 团队用例中，模拟 provider 已返回、账本 reservation 已结算，但 worker 尚未把任务结果写成 completed 时进程失联；随后将任务租约置为过期。
- 租约回收识别到当前 attempt 存在已结算 reservation，将任务和团队转为 `awaiting_reconciliation`，不自动生成新 attempt；再次 claim 返回空。旧 worker 携带原 lease 再试时收到 `ConflictError`，provider 回调未触发，企业 reservation 总数仍为 **8 条且全部 settled**。
- 这验证了危险状态下的 fail-closed、防重复调用和账单保护，不代表系统已支持自动安全恢复。缺少供应商可查单/幂等协议、结果重建证据或人工核对闭环时，任务保持人工对账；自动恢复协议仍列为待办。


## F3-E 后续：高权限新指令先于答案发布（2026-11-06）

- 扩展现有 MySQL 并发用例创建一条已完成但尚未最终发布的小菱运行和已结算 reservation。发布线程锁定运行/检查点后暂停在企业行锁之前；组员被提升为小组长后，先经企业聊天服务提交新的 `@小菱` 指令，再恢复旧答案发布事务。
- 发布事务的当前授权检查通过新数据库会话读取已提交的新消息，识别小组长权限高于原普通组员发起人，将运行与状态标为 `suppressed`，用最新指令提示替换“处理中”占位消息；旧答案没有写入 `response_text` 或聊天消息，旧 reservation 保持 `settled`，不伪造退款。
- 该时序与订阅退款、租约过期、撤权、取消及退款 RR/锁序场景一起执行。五条隔离 MySQL `001→094` 回归通过；团队服务/运行时、迁移 094 与企业权限优先级相关单测 **42 项通过**。MySQL 组出现 2 条既有 pytest/`crypt` 弃用警告，单测组出现 3 条既有 pytest/Starlette/`crypt` 弃用警告。
- 新指令和旧答复均为合成数据，provider 没有真实网络请求。本回归只覆盖高权限指令先取得企业写锁的顺序，没有覆盖相反的先后顺序。没有声称语义冲突检测器、真实模型、真实账号或生产聊天已完成。


## 最新追加：企业聊天与团队进度前台刷新（2026-11-06）

- 企业聊天重新获得窗口焦点或标签页从隐藏变为可见时，立即重查当前企业、组、小组目录、成员目录和会话列表，再刷新当前消息与小菱运行状态；连续的 focus/visibility 事件在 1 秒内合并。前台每 30 秒重查组织与小组权限，隐藏标签页停止 5 秒消息/小菱轮询。
- 组织刷新以服务端当前成员关系过滤最近会话；撤销当前小组权限时立即关闭会话、清空消息/草稿/小菱状态并收回浮窗。团队进度面板同样只在前台轮询，恢复可见或获得焦点后立即重新查询，组件按会话代次丢弃旧响应。
- 企业聊天与团队进度两个测试文件合计 **45 项通过**，包含焦点时小组撤权清理和隐藏/恢复轮询；Vue/TypeScript 构建、改动范围 ESLint、`git diff --check` 均通过。前端全量测试本轮结果另记在最终总结。
- 本轮仅验证合成组件行为；真实多浏览器账号同时变更权限、刷新/切换账号以及生产账号仍待验收。未触及生产、支付渠道或模型 provider。


## 最新追加：前台权限同步 Chrome 回归（2026-11-06）

- 在隔离 Vite 端口 `15177` 上运行 Playwright Chrome 通道（Chromium 引擎），API 使用页面内合成夹具，不连接后端、生产服务、真实模型或支付渠道。
- 两项通过：企业成员提升为管理员后出现组织/用量/小菱审批入口；管理员降回成员并处于组织管理页时，焦点同步收回管理入口并回到聊天；组长失去小组资格后，当前群聊、旧消息和小组入口被清除。
- 两项测试均检查无页面级 JavaScript 异常。执行命令：`CI=1 PLAYWRIGHT_PORT=15177 PLAYWRIGHT_BASE_URL=http://127.0.0.1:15177 npm run test:e2e -- e2e/enterprise-focus-sync.spec.ts`；结果 **2 项通过**。
- 撤权用例通过脚本派发 `focus` 事件触发同步；没有实际切换标签页/窗口焦点，也未覆盖 `visibilitychange`。这是 mocked API 的 Chrome 页面回归，补充组件测试；不等同于真实双账号浏览器、后端授权、生产权限同步或移动设备验收。


## 最新追加：C4 模型预占人工对账工作台（2026-11-06）

- 迁移 095 已创建最高管理员对账审计事件表；唯一 Alembic head 为 `095_billing_res_reconcile`。列表只提供必要账务元数据、计费/供应商快照完整性、Token 与 Search/Fetch 计数、提案和历史，不读取 prompt、聊天正文、凭据或原始外部证据。
- 只有明确为终态 `unknown` 的 reservation 可提案；活动 `reserved` 仅可查看。结算要求供应商身份、费率快照和 Token usage 完整，按 reservation 原费率重新计算且不超过原预占；必须明确提供 Search/Fetch `0/0`，NULL 不当成零。释放要求不同的第二名最高管理员批准并复核“从未发送”证据；账本本身还会拒绝任何已有 Token/Search/Fetch usage 的释放。
- 提案人不能自批，同一 reservation 只能有一个未决提案；批准事务锁定并重新检查 reservation，MySQL 并发用例验证同一预占只能结算一次、钱包只扣一次。结算/释放时若账本校验失败，先回滚账本变更，再单独记录阻断事件。已过期提案不能批准；reservation 已自然终结后，另一名管理员仍可拒绝归档。
- 可归属到既有 reservation 的业务规则拒绝会追加 `blocked` 事件，包括无提案审批请求。事件只记录原因、操作者、reservation、可选提案 ID 和可选动作类别；不复制 provider request ID、Token、金额、证据引用/哈希或被拒请求正文。无提案时 resolution 为 NULL，不伪造结算/释放意图；审计拒绝不会改变账本或待审状态。认证失败、格式错误和找不到 reservation 的请求不记财务事件。API 没有事件更新/删除操作；数据库层并未实施不可变触发器，拥有数据库写权限者仍可改表。
- 修复两项独立复核问题后，本阶段一次后端 C4/权限定向组合 **14 项通过、3 条既有弃用警告**；目标 Ruff 通过；前端工作台、路由、侧栏组合 **401 项通过**，改动范围 ESLint、Vue/TypeScript 检查与 Vite 生产构建通过。随后一次性无卷 MySQL 8.0.45 执行 `001→095` 及 reservation 双人并发批准组合 **53 项通过、11 条配置/ORM/弃用警告**；这是 2026-11-06 的前次运行结果，2026-11-07 的最新完整链结果见后文 **56 项通过**记录。临时容器已停止并由 `--rm` 删除。
- 上述结果是本地代码、隔离自动化与合成账务数据证据。未在生产升级迁移、未调用真实模型/provider、未核验外部证据真实性、未运行商户沙箱，也未部署。历史无供应商身份/费率快照和未计价 Search/Fetch 的记录继续冻结；销售锁保持关闭。


## DeepSeek Flash 图片计量边界（2026-11-06）

- 当日回源查阅的[DeepSeek Vision 指南](https://api-docs.deepseek.com/guides/vision/)说明：DeepSeek Flash 每张图片最多 1,024 输入 Token；单请求最多 600 张、请求体 48 MiB，整份请求包含 15 张及以上（即使图片分散在多条消息中）时图片最大边长为 4,096 px，否则为 8,192 px。[DeepSeek 模型与价格页](https://api-docs.deepseek.com/quick_start/pricing/)将视觉旧别名请求按 Flash 价路由。
- 收费 scope 只开放 Responses API 的内联 PNG/JPEG/GIF/WebP data URL。服务端重新解码并核验实际文件格式与声明 MIME；单图沿用项目 1,500,000-byte 上限，本地请求累计原图不超过 28 MiB，逐张落实供应商边长限制。外部 URL、Files API file_id、Pro、Chat Completions 图片、其它多模态和未知图片字段继续在预占前拒绝。
- 计费输入边界在规范化副本中用短标记代替 base64，并对每张图额外预留 1,024 输入 Token；原请求仍原样送给供应商。单图上限成本按高峰未命中缓存 Flash 输入价与 ¥6.7168/USD 折算为约 ¥0.0020634；对应平台费率预占面值约 ¥0.004096/张，最终依供应商 usage 结算。超过上界的 usage 进入 unknown 并冻结，不按 0 结算。
- 测例先复现旧实现对图片始终拒绝，再覆盖图像字节大小不影响 Token 上界、按图累加预占、跨消息累计 15 张图片时的整体尺寸门、角色/模型/来源/MIME/格式/尺寸/数量/总量拒绝、预算不足时无预占，以及超出该请求实际预占上界时账单转 unknown 并保留冻结。独立复核曾发现尺寸阈值按单消息统计；现已改为按整个 Responses input 统计并增加跨消息回归。计费门和 Agent Responses scope 定向组合 **84 项通过、3 条既有依赖弃用警告**；目标 Ruff、git diff --check 通过。未调用真实模型或供应商账单，未改变销售代码锁。
- 该实现只建立当前 DeepSeek Flash 图片 Token 的保守预占边界，不验证真实上游 usage 与图片 Token 估算，也不补齐其它工具成本、用户套餐盈利证明、支付渠道、生产迁移/发布或真实角色验收。


## Responses 纯文本计量回归与后端全量复跑（2026-11-06）

- 首轮完整后端测试发现 7 个企业资产子调用测试失败。独立复现定位为 `_validate_responses_message_content()` 的字符串分支只返回 3 项，而调用方统一按 4 项解包；资产调用将 `ValueError` 转成“未能发起”，Provider 假传输均未触发。先新增纯文本 Responses message 预算上界回归，确认旧代码稳定复现 `ValueError: not enough values to unpack (expected 4, got 3)`，再把该分支补成 `(content, 0, 0, [])`。顶层字符串 `input`、文本块和图片计量合同保持原样。
- 定向计量门、资产调用与 Agent Responses scope **98 项通过**。修复后完整后端套件 **9,855 项通过、59 项跳过、0 失败、1,847 条警告**，耗时 569.94 秒；原 7 个资产失败全部消失。Node CJS/ESM 参数化测试在完整套件和隔离重跑中均通过；原全量中的单项 Node 失败未能复现，未据此修改沙箱代码，也未确认原错误的具体环境根因。
- 新增测试独立复核通过；改动文件目标 Ruff、`py_compile` 通过。全量运行均为本地自动化；未访问生产、未调用真实模型、未触碰支付渠道。已知的 1,847 条警告仍需按来源逐步治理，但不影响本次测试退出码。


## 未计量平台与第三方调用默认关闭（2026-11-06）

- 根配置与部署模板均列明该变量。没有新增迁移或更改账本结构；DeepSeek Search/Fetch 已核得供应商单价但仍缺 Prism 费率、强制调用上限和 payer 结算；远端 Embedding、任意 MCP 仍缺供应商费率、预算上限、payer 结算和真实账单核验，销售代码锁继续关闭。

- 新增 `BILLING_ALLOW_UNMETERED_EXTERNAL_CALLS` / `billing_allow_unmetered_external_calls`，默认 `false`。商业计量尚未 ready、无可信 scope 时，平台 `system/global/fallback` 凭据的 `metered_response_request`/`begin_attempt`、远端 Embedding、外部 `streamable_http` MCP 的发现/执行、平台生成型连接测试和全局模型列表 GET 及 DeepSeek Responses 服务端工具均默认在供应商 HTTP 请求前拒绝；部分调用在门禁前会做 DNS pinning。收费 scope 中未定价 MCP/Embedding 与 DeepSeek 服务端工具继续拒绝。商业计量 ready 时无 scope 仍拒绝所有上述模型调用，包括 BYOK。
- BYOK payer 例外按入口显式传递：公开 `/v1/responses` 及普通用户 `/api/api-config/test` 将调用者 Bearer/API Key 标记为 caller-pays，商业计量尚未 ready 且没有 Prism 收费 scope 时由调用者承担上游费用；平台管理员的全局 LLM 配置测试和模型列表查询不豁免，默认在 DNS 查询前返回可读失败结果。受管 MCP 和沙箱是平台内部算力/目标流量，不属于外部 MCP 费用门，仍须另立基础设施预算和用量控制。
- 需要旧版无计量平台调用的部署可显式设置 `BILLING_ALLOW_UNMETERED_EXTERNAL_CALLS=true`；这只恢复兼容行为，不能作为已计量、可盈利或可开售证据。它不会覆盖没有接入共享 wrapper 的未知外呼，也不等于全站成本保险。
- 先以默认关闭状态新增回归并确认其失败；将默认阻断扩展到已知共享模型 wrapper 后，初次回归复现 56 个旧测试默认依赖平台免费调用，再把这些行为测试显式置为兼容 opt-in。最终计量门、Chat/Responses、Embedding/MCP、模型测试 payer、企业助手、审查 worker 和授权渗透测试相关组合将在本轮回归后记录。新增 HTTP 回归覆盖无 scope 的平台模型 Key 默认不发送、显式旧兼容开关可恢复、BYOK payer 仅在计量未 ready 时通过、计量 ready 后拒绝 BYOK、平台管理员连接/模型列表请求在 DNS 前以业务失败返回，以及普通用户 BYOK 测试按调用者付款。目标 Ruff、`py_compile`、`git diff --check` 通过。早期外部 MCP 网络安全测试使用显式兼容 opt-in，覆盖 DNS pinning、TLS SNI、Host 和私网解析拒绝；生产默认不启用该兼容开关。未发起真实供应商调用、未访问生产或支付渠道。


## 模型直连出口复核与 Search/Fetch 成本边界（2026-11-06）

- 静态检索到的模型 POST 入口已逐一回到授权链：`BaseAgent`、`ChatAssistantAgent`、`DeepSeekAgent` 进入 `metered_response_request`；`NativeResponsesTransport` 与 `DeepSeekResponsesService` 的缓冲、流式和压缩请求先调用 `begin_attempt`。远端 Embedding、外部 `streamable_http` MCP、普通用户 API 连接测试及平台管理员模型测试各自有外呼前门禁。独立复核未发现商业计量就绪时的无 scope 调用或收费 scope 的未定价工具绕过。此为源代码与定向自动化证据，不能证明动态加载、生产部署配置或所有公网流量都已纳入账本。
- 本次回源复核的 [DeepSeek 价格页](https://api-docs.deepseek.com/quick_start/pricing/)列 Search 和 Fetch 均为每 1,000 次成功请求 US$0.75；[Responses 兼容说明](https://api-docs.deepseek.com/guides/responses_api/)规定 `usage.server_tool_use` 汇总成功次数、失败和空结果不计数、全零时会省略整个字段，单次 search call 可能贡献多个 query 计数，同时明确 `max_tool_calls` 被忽略。因此账单中的 NULL 次数不能当作已记录的 0/0。供应商单价和成功计数口径已知，但 Prism 费率、可强制的调用上限、钱包预占结算、独立 Search/Fetch API 计量及供应商账单核验仍未完成。收费 scope 继续 HTTP 请求前拒绝服务端工具，正数用量继续冻结对账；不能因为已有公开单价就自动结算。
- 私网 TEI 不是无成本路径：`embedding_allow_private_endpoint` 只允许使用部署指定的私网目标，当前未计量外呼门默认仍会拦截它。恢复内部 TEI 前须先明确承载推理的基础设施账单、预算上限和个人/企业 payer；不要通过全局 `BILLING_ALLOW_UNMETERED_EXTERNAL_CALLS` 顺带开放公网兼容调用。
- 修正了计量模块顶部将“无 scope”描述成旧免费行为的误导注释，并新增回归：商业计量 ready 时 `caller_pays=True` 也不能绕过缺失的可信计量 scope。此前 21 个计费/助手/权限相关测试文件 **721 项通过、10 条既有警告**；本次改动后的新回归与静态检查结果在后续条目记录。未访问生产、未调用真实模型或支付渠道。


## 最新追加：小菱模型预占与检查点崩溃防重（2026-11-06）

- 原逻辑在模型用量结算后才写运行标记；结算事务按“钱包/预占 → 运行状态”锁定，发送授权事务按“运行状态 → 钱包/预占”锁定，存在反向锁序。现将 `provider_attempt_pending_reconciliation` 标记写入预占成功事务：该事务先持有运行状态锁，再锁定钱包并创建预占；提交后才允许调用供应商。取消了结算事务写运行状态的回调，避免新增反向锁。
- 该标记表示本次模型尝试已预占，但不证明请求是否到达供应商、是否产生费用或响应是否进入检查点。只有检查点中 `last_response` 相对调用前确实更新并被持久化时才清标记；传输异常、未知 usage 或未收到终态的失败检查点保留标记。模型发送授权还会逐次检查本运行是否仍有 `reserved/unknown` reservation，避免将来新增同轮 fallback 时跨过账单核对。租约过期后显示 `awaiting_reconciliation` 且不可恢复；显式重试在租约接管前拒绝。未知账单仍由 `reserved/unknown` 账本状态独立阻止重试。预占后、网络发送前崩溃也采取保留预占的保守策略，不能猜测为“未发送”。
- 隔离 SQLite 回归覆盖已保存检查点清除标记、结算成功但检查点未确认保存、预占成功但发送状态未知、活动租约仍显示执行中、传输失败仍待核对、未决旧预占阻止下一次模型调用，以及后台执行器将未知预占持久化为 `awaiting_reconciliation` 七类时序。小菱检查点/恢复、助手服务、团队分派与审批锁序组合 **138 项通过、8 条既有弃用警告**；目标 Ruff、`py_compile`、`git diff --check` 通过。企业沟通页面 **39 项通过**，新增待核对状态友好提示且隐藏内部错误码并不显示恢复按钮；ESLint 与 `vue-tsc --noEmit` 通过。该验证不代表 MySQL 锁并发已验证，不调用真实 provider。
- 本修复只补足故障时失败关闭和防止盲目重复请求；供应商无请求查单/幂等合同，自动安全恢复仍未实现，待人工对账闭环也未打通。

## 上游取消终帧与停止响应核对信息（2026-11-06）

- 复现并修复 `response.cancelled` 被 Responses 收集器误判为“缺少终止帧”的问题。收集器现在将其解析为明确终态；运行时保存原始响应和 usage，并以失败终态提示用户显式重试。终帧中即使带有部分 function call，也不会执行，也不会把部分文本作为完整答复发布。若供应商 usage 缺失或无效，计费层仍将 reservation 标记为 `unknown`，待核对前禁止重试。
- 停止运行 API 在内容读取权限允许时，若本次运行保留 `provider_attempt_pending_reconciliation`，会随取消结果返回 `error` 字段，聊天界面据此展示“模型请求状态待核对”及人工核对提示；不具备原群内容读取权的企业管理员仍只收到最小状态，不会获得消息或计费错误细节。普通取消不附带该字段。
- 先新增回归并复现两项失败：取消事件原响应未进入检查点；真实取消响应缺少待核对字段。完成后相关后端运行时、账单结算、暂停、助手、团队分派与团队审查组合 **218 项通过、8 条既有弃用警告**；企业沟通组件 **39 项通过**；目标 Ruff、`py_compile`、ESLint 和 `vue-tsc --noEmit` 通过。此次是 SQLite/单测与前端组件证据，不代表 MySQL 并发、生产浏览器、真实供应商账单、生产部署或支付沙箱验收。
- 上游取消修复本身未触及生产、真实模型或支付渠道。供应商查单/幂等能力和未知账单后的安全恢复协议仍需单独闭环。

## C4 未发送释放到显式重试映射（2026-11-06）

- 用户可见的运行状态现在读取当前 `billing_invocation_count` 对应的直接小菱 reservation 与 C4 审核事件。待核对账单仍保持不可恢复；账单已结算但响应检查点缺失会显示 `provider_result_missing_after_settlement`，不提供重试。只有所有本轮预占都已结清/释放、最新未发送释放有两名不同平台最高管理员的提案/批准记录，且运行租约过期时，状态才显示可恢复；双人确认未发送后不自动重跑。
- 用户显式恢复时先锁定运行状态并重新核验释放事件、企业订阅、成员权限和权限优先级，再增加 `lease_generation` 与计费 invocation 代次并清标记。新代际接管后，旧 worker 的后续 provider attempt 会被拒绝。被权限规则抑制或主动取消的运行不能借账单对账复活。活动租约期间 UI 不显示可执行恢复按钮；租约过期后由页面轮询刷新状态。
- 独立复核发现团队资产的合成 `team_...` 子调用 ID 不存在于父 transcript；旧逻辑用 transcript ID 再过滤，导致双人批准的未发送释放仍不能恢复。现在只要求已完成、且父 transcript 可验证的团队 tool call 在 transcript 中；子 ID 继续从父运行 ID、父 tool-call ID 与步骤序号确定性派生。直接资产调用仍必须以自身 call ID 匹配 transcript。参数化回归覆盖两条路径，证明各自都能映射到待恢复子调用。
- 企业资产子调用与其 `enterprise-asset:*` reservation 按 root key 关联。只有父完成响应和未闭合工具调用能从 checkpoint 精确配对、父轮 reservation 全部 settled、子调用 lease 过期、子 reservation 全部为双人批准的 `released` 时，才显示可恢复；用户显式重试会在新父 generation 下生成新的 reservation key。若子账单 settled 但资产输出未缓存、仍 unknown/reserved、活动 lease 或 checkpoint 无法配对，则不恢复。资产成功输出与父 pending marker 在同一事务内提交；未能确定账单状态时 marker 保留。SQLite 回归覆盖子调用双人释放、活动租约阻断、未知账单阻断、新代际幂等键、正常多步骤资产调用，以及一个 child 完成时另一个 child 仍 running 则 marker 保留、另一个 child 终止后才清除。一次性空 MySQL 8.0.45 完整建库及迁移链测试 **54 项通过、11 条警告**，包括新增的团队 C4 集成回归：并发双人审批仅一人批准；审批后以团队父 tool-call 派生 child ID；显式领取新父 generation 与旧 worker 完成并发时，已释放账单不被缓存；领取完成后对旧 `_finish_asset_invocation` 的独立断言要求 `ConflictError`，直接证明父 generation fence。此用例不调用真实 provider，也不覆盖真实网络中断时供应商请求与数据库事务的完整时序；测试结束后 `code_review` 库清理为 0 schema/0 table。
- 本轮相关后端运行时、checkpoint、资产调用、账单结算、企业挂起、团队分派/审查和 API 组合 **244 项通过、9 条既有弃用警告**；企业沟通组件 **41 项通过**。目标 Ruff、`py_compile`、ESLint、`vue-tsc --noEmit` 通过。未验证真实网络中 provider 与数据库崩溃窗口、真实双账号浏览器、生产、真实模型账单或支付沙箱。

## 企业悬浮聊天跨功能页（2026-11-06）

- 复现了桌面悬浮聊天切换到企业论坛等功能页后立即消失的问题。原因是切换功能时主动关闭浮窗，且聊天组件随聊天页卸载。修复后，桌面悬浮窗跨企业聊天、论坛、公告、知识库、Agent/Skill、审批、组织管理和用量功能页保持运行，底层页面继续操作；关闭浮窗后回到聊天页仍恢复原会话。切换企业、账号变化或权限撤销仍清空聊天并收回浮窗，避免跨作用域内容残留。窄屏/短视口全屏聊天切换功能时先收起全屏窗口，防止遮挡新页面。
- 新增的跨功能页回归先按旧实现运行并失败，再按修复代码通过；另覆盖窄视口与短视口从全屏聊天进入审批页、账号切换关闭浮窗、清除旧群聊内容并把焦点交给企业页标题，以及同一更新周期内保留外部控件焦点。企业沟通组件与浮窗定位 **63 项通过**；`npm run build` 中 `vue-tsc` 与 Vite 构建通过（3,878 个模块转换），目标 ESLint 和 `git diff --check` 通过。尚未执行用户指定浏览器的真实页面截图审查，因此这一阶段的视觉与实际浏览器行为仍待核验；未访问生产、真实模型或支付渠道。

## 企业聊天浮窗本地 Chrome 视口验收（2026-11-07）

- 在系统 Chrome 的本地 Vite 页面运行 `frontend/e2e/enterprise-floating-chat.spec.ts`，3 项全部通过：桌面浮窗可用鼠标拖动和缩放，切换企业公告页时仍可见、消息不丢且可收回；390×844 手机竖屏通过触控打开与收起全屏聊天；844×390 手机横屏通过触控打开，全屏且页面没有水平溢出。三项均未出现页面异常；桌面/竖屏断言确认浮窗边界位于视口内，窄屏显示全屏聊天。
- 浏览器使用本地合成 API 响应，不经过 Prism 后端或数据库；账号、企业和消息都是测试夹具。该结果证明浮窗在 Chrome 桌面/移动视口下的前端交互，不证明真实企业权限、多账号隔离、后端持久化、Safari 或真机触控。截图为本地临时 QA 文件，不作为生产验收凭据。
- 后续将 `enterprise-floating-chat.spec.ts`、`enterprise-focus-sync.spec.ts`、`enterprise-remote-approval.spec.ts` 串行组合复跑：**6 项通过**（浮窗 3、管理员/组长焦点及撤权清理 2、成员申请/owner 审批/申请人显式启动 1）。仍使用本地合成 API，不能当作后端/数据库或真实角色账号的端到端证据。

## Search/Fetch 计费边界二次回源（2026-11-06）

- DeepSeek 官方 [Search & Fetch 指南](https://api-docs.deepseek.com/guides/search/)当前说明 Search 与 Fetch 均按每 1,000 次成功请求 US$0.75 计费；官方 [Responses 指南](https://api-docs.deepseek.com/guides/responses_api/)说明成功计数来自 `usage.server_tool_use`，且 `max_tool_calls` 被忽略，不能用它构造可强制的费用上限。
- 重新核对本地实现后，没有发现默认 no-scope 平台调用绕过：`metered_response_request` 在未进可信计费作用域时，要求调用方使用 BYOK 凭据，或由部署显式打开旧兼容开关；该开关默认关闭。收费 scope 的 `web_search` 在 HTTP 前拒绝。假传输定向回归 **3 项通过、2 条既有弃用警告**，覆盖平台凭据默认拒绝、BYOK/兼容 opt-in 边界，以及计费 scope 的 Search/Fetch HTTP 前拒绝。未调用真实供应商。
- 这不是 Search/Fetch 的钱包计费闭环：超过调用次数目前不能由供应商参数限制，正数用量继续进入 `unknown` 对账并冻结；Prism 工具费率、按次预占结算和供应商账单核验仍缺失。不能向计费 scope 开放服务端搜索/抓取，也不能据此打开销售。

## Search 上限的 Anthropic 兼容协议复核（2026-11-07）

- DeepSeek 官方 [Anthropic API 兼容说明](https://api-docs.deepseek.com/guides/anthropic_api/)另给出 `web_search_20250305` 与 `max_uses` 示例；它报告的 `web_search_requests` 是尝试数，可能包含超过 `max_uses`、无效查询和失败请求，因此可大于上限；`tool_search` 才是成功且有结果的搜索计数。示例使用 `deepseek-v4-pro`。
- 该合同属于 `POST /anthropic/v1/messages` 的不同协议，不能直接成为 Prism 当前 OpenAI Responses 请求的成本上限。Responses 文档明确服务端 `web_search` 仅支持 Pro、Flash 会忽略该工具，且 `max_tool_calls` 被忽略；Pro 路由/账单口径仍未核实并被计费身份门禁拒绝。现有单一响应级 `max_uses` 示例也没有证明 Prism 多次模型调用、重试和整次 Agent 运行的累计 Search/Fetch 上限或退款/账单结算合同。
- 新增计费闸门回归把 Anthropic `web_search_20250305` 形状作为未识别服务端工具处理，在付费 scope 预占前拒绝；当前六文件定向组合 **213 项通过、3 条既有依赖弃用警告**。可复跑：

  ```bash
  cd backend && .venv/bin/pytest -q -o addopts='' \
    tests/unit/services/test_billing_runtime_gate.py \
    tests/unit/services/test_mcp_tool_provider.py \
    tests/unit/services/test_embedding_usage_recording.py \
    tests/unit/services/test_api_config_service.py \
    tests/unit/services/test_llm_endpoint_service.py \
    tests/unit/services/test_deepseek_responses_service.py
  ```

  未实现协议转换或开放 Search。Anthropic 协议如果未来接入，流式用量必须读取官方约定的最终 `message_delta.usage.server_tool_use`，不能读初始 `message_start`。独立 Search/Fetch API 的按次预占、运行级累计限额、费用结算与供应商账单仍是开售阻塞项。

## 企业知识库范围边界复核（2026-11-06）

- 回查现行共识后确认，本期企业知识库设计为全企业共享：在职成员可读、搜索与下载；企业 owner/admin 可创建、编辑、删除文字条目，并可上传、删除附件；附件没有原位编辑接口。平台身份不因全局管理员角色扩大企业内容权限。文本条目和附件均由服务端按 `enterprise_id` 过滤；附件向量为本地 `local:hash-v1`，不会发送外部 embedding 请求。
- 小组/项目级知识范围在本期共识中明确排除，不视为本次企业知识库的验收缺陷。若产品要改为局部可见，需先重新对齐组长、项目授权、企业管理员的读写规则和撤权即时性，再改数据模型与 API；不能只在前端隐藏。
- 现有知识服务、附件服务和附件迁移专项回归 **19 项通过、3 条既有依赖弃用警告**。这次为本地 SQLite/假扫描与假向量的隔离测试，不代表真实生产、多账号浏览器或远端语义检索验收；本轮未访问生产、未调用模型或支付渠道。


## 支付与渠道模拟接口复核（2026-11-06）

本地订单预处理、支付适配器、签名/通知验证、渠道账单获取与差异对账，以及对应 HTTP API 定向回归 **89 项通过、3 条既有弃用警告**。本次精确测试集合为 `test_billing_checkout_service.py`、`test_billing_payment_gateway.py`、`test_billing_payment_verification.py`、`test_billing_statement_gateway.py`、`test_billing_statement_reconciliation.py`、`test_billing_orders_api.py`、`test_billing_payment_callbacks.py`、`test_billing_statement_api.py`、`test_billing_reservation_reconciliation_api.py`；Pytest collect-only 再次确认 89 项。用例通过 `httpx.MockTransport`、monkeypatch、临时密钥、FastAPI TestClient 与 SQLite 模拟渠道，不访问支付宝或微信商户接口；商户资质、真实密钥、沙箱下单/退款、微信资金账单与生产资金对账仍待外部条件具备后验收。代码销售门保持关闭。

## 企业发布资产撤销与子调用授权时序（2026-11-06）

- 先新增用例并在修复前复现：发布资产已通过初始解析，但在账单授权前被撤销时，模型请求确实没有到达 provider、也没有创建 reservation；然而子调用记录错误地留在 `running`。根因是计费授权闸正确拒绝后直接向上返回，未终结本次已持有的子调用执行令牌。
- 修复后，仅当异常发生于授权/状态校验路径且当前父代次没有任何 reservation 时，才用原 execution token 与 lease generation fencing 将子调用置为 `suppressed`。当前代次已有预占的异常不走此收尾路径，仍保持账单与运行核对保护。执行期间撤销的请求按已发生 usage 结算，随后复核发布状态并抑制输出，不将账单释放或伪装为未发送。
- 企业资产子调用完整测试文件 **19 项通过**，企业资产草稿/发布文件 **21 项通过**；新增断言还确认当前代次已有 `unknown` reservation 时不会被抑制收尾覆盖，以及旧父代次/旧 execution token 无法更改新 worker 的状态。加上小菱检查点结算、权限优先级和附件撤权后，相关组合共 **72 项通过、3 条既有依赖弃用警告**。附件撤权测试夹具补齐 billing reservation/子调用表及持久运行 ID，避免在新计费授权检查中因测试 schema 不完整而误报。
- 目标 Ruff、Python `py_compile` 与 `git diff --check` 通过。
- 新增 MySQL RR 两种锁序的集成回归：授权事务先锁定时，撤销等待授权事务提交；撤销事务先锁定时，之后的运行授权读到撤销状态并失败。当前环境没有设置 `PRISM_FRESH_CHAIN_MYSQL_URL`，这两个 MySQL 用例本轮收集后跳过；**真实 MySQL 行锁结果仍未验收**。本轮没有访问生产，也没有调用真实模型或支付渠道。

## 企业公告审批工具假上游完整工作流（2026-11-07）

- 新增持久运行时端到端回归：普通企业成员在公司群聊 @小菱提出公告请求，假 Responses 上游返回公告提案工具调用；运行进入 `awaiting_approval`，保存精确待批参数，审批前公告数为 0，首轮账单已结算。企业所有者作为不同于发起人的管理员批准后，原工具调用结果回送假上游，助手生成最终答复，公告归属当前企业且作者为批准者；两轮账单均结算。
- 非管理员企业成员的批准请求会被拒绝，审批保持 pending、公告未写入，且不增加上游请求。独立最小状态回归验证即使企业管理员是公告发起人，也不能自批；拒绝后审批状态仍是 pending，运行不变且公告不存在。批准后的 `function_call_output` 进一步断言 `status=success`，并验证返回的 `announcement_id` 与实际公告记录 ID 一致，最终答复依赖成功的工具结果。
- 对同一来源消息再次调用入口，会回放同一已完成运行及答复，不产生额外 provider 请求、公告或 reservation。该回归走真实本地队列、检查点、审批服务、工具执行器、公告保存和账本服务；仅模型传输被假实现，支付状态/企业授权前置条件采用隔离测试桩。
- 公告工作流、检查点结算、权限、审批锁顺序、挂起、分派及服务层组合 **40 项通过、2 条既有弃用警告**；目标 Ruff、Python `py_compile` 与 `git diff --check` 通过。该结果证明本地假传输工作流与幂等回放，不代表真实模型服务、真实双账号浏览器或生产数据库验收；未访问生产、支付宝/微信或真实模型。

## 企业注册 Agent 重试与第二小组 HTTP 权限（2026-11-07）

- 新增第二小组的真实 FastAPI `TestClient` 回归后，先复现注册 Agent 重试路由对所有请求都抛 `TypeError`：路由传入 URL 中的 `team_id`，但 `retry_task()` 服务契约没有该参数。服务现在锁定任务上下文后校验其真实 team ID 与路由 team ID 一致，错配隐藏为 404 且任务状态不变。
- 同一企业的组 A 组长即使是组 B 普通成员，也不能读取组 B 他人任务、不能重试；企业管理员可看到跨组最小摘要但无权读非成员小组的任务内容，可停止异常团队但不能替组长重试；组 B 当前组长可以重试。用例同时覆盖 team/task 路径错配、租约有效与取消后的持久状态。
- 独立复核再发现私聊团队重试路径仅按企业角色等级，没有验证执行人是会话参与者；复现证明非参与者 owner 可把私聊团队任务从 retryable 改为 queued。统一重试授权现在先检查 direct 会话参与者，拒绝后任务状态不变。回归同时确认非参与者 owner 不能取消私聊团队；owner 是私聊参与者时，仍可按更高企业角色权限重试他人任务。
- 企业 Agent 团队服务、运行时、角色优先级和企业运行 API 组合 **47 项通过、3 条既有弃用警告**；目标 Ruff、Python `py_compile`、`git diff --check` 通过。测试在本地 SQLite 合成企业数据运行；不是普通浏览器双账号或生产权限验收，未访问生产或真实模型。

## 企业远测角色闭环与工作台（2026-11-07）

- 对齐文档规定的企业 owner/admin 可审批自己提交的企业远测申请；组长只审批本组其他成员，不能自批；个人审查员角色不自动取得企业成员或企业项目权限。修复前 owner/admin 自己的申请会被统一自批禁令拒绝；审批创建、任务执行前和小菱授权查询现在均按当前企业角色、项目执行权限、固定范围摘要和时间窗重新验证，降权后即失效。个人远测双人审批规则保持不变。
- 之前“跨组远测审批”测试没有建立有效的第二小组项目，不能证明组长隔离；现改为第二小组有独立项目和成员，复现组 A 组长被拒、组 B 组长获准。也覆盖个人审查员不是企业成员时不能审批企业请求。
- 企业空间新增远测工作台：成员从当前可执行项目提交申请并查看服务端授权范围内的记录；owner/admin 可审批企业申请；小组长只对自己小组的他人申请显示审批操作；批准后只有申请人能显式启动，启动前二次确认目标。对网络错误锁住变更操作并要求刷新核对；已知权限/状态拒绝会刷新或清除撤权内容。目标前端校验拒绝域名根路径以外的地址，不自动剥离路径后提交。
- 后端远测服务/API与个人远测组合 **62 项通过、14 条既有警告**；企业沟通、远测工作台、小菱审批三个前端测试文件组合 **54 项通过**；前端生产构建和本轮目标 ESLint 通过，后端目标 Ruff/`py_compile` 通过。测试只使用本地 SQLite、合成账号与 stub 执行器；未访问远程目标、真实浏览器账号、生产、模型供应商或支付渠道。

## 企业远测 owner/admin 自审批角色边界（2026-11-07）

- 按 ALIGNMENT 的企业角色规则新增 owner/admin 自审批回归；修复前两种角色都被统一的申请人自批限制拒绝，回归先复现了这一冲突。企业 owner/admin 可审批自己提交的本企业申请，组长仍只能审批本组其他成员且不得自批。
- 审批通过后，执行任务保留申请人和审批人相同的身份记录；启动与小菱委托查询仍重新验证当前 owner/admin 身份、企业项目 execute 权限、审批摘要和授权时间窗。管理员降为普通成员后，执行和活动授权查询均拒绝；个人审查员身份不授予企业审批权，个人远测审批接口也不能替代企业审批流程。
- 新增服务层和真实 FastAPI `TestClient` 覆盖；企业远测服务/API/权限回归 **16 项通过**。这些是本地 SQLite 合成身份与 stub 执行器验证，不触达远程目标，也不等于真实浏览器账号、生产数据或生产授权验收。

## 远测跨账号浏览器闭环与撤权后清理（2026-11-07）

- 新增本地 Chromium 双上下文流程：企业成员提交固定范围申请，owner 另一账号刷新后审批，申请人刷新并明确点击启动；审批前和申请人启动前都断言授权目标未收到请求。启动 API 与远测详情由本地合成 API 夹具回答，未触达目标或生产。
- 独立复核发现远测工作台原本只监听企业 ID、用户 ID 和企业角色。小组长降为普通成员后，已载入的他人申请仍可能留在前端。现按小组 ID/状态/当前角色变更先废弃旧请求、清空申请详情与表单，再向服务器刷新；新增延迟响应回归验证旧授权依据在刷新返回前已不可见。
- 后端独立复核指出原 owner/admin 降权测试会先因申请人缺少小组成员资格被拒，不能证明审批人权限复核。测试现让降权账号继续保持申请组普通成员身份，确保拒绝来自当前审批角色不再合格。个人规则文本明确注明仅适用于个人远测，版本升级至 `remote-pentest-safe-v2`；企业工作台展示企业审批规则。
- 修复聊天单测中依赖真实 WebCrypto 的异步竞态；该测试仅核对消息幂等和重试流程，现使用确定性摘要 stub，避免发送中的断言失败后遗留组件定时器污染后续权限用例。
- 最终本地回归：后端远测服务/API及个人规则 **63 项通过、14 条既有弃用警告**；前端远测工作台、企业沟通、小菱审批和个人远测页面 **61 项通过**；Playwright Chromium 双上下文 **1 项通过**；目标 ESLint及 Vue/TypeScript 生产构建通过。此前并行运行构建、浏览器和组件测试时有 6 个聊天断言因 WebCrypto 未完成而失败；单独复现后以确定性测试 stub 修复，最终串行定向组合 61/61 通过。
- 这是代码、SQLite 合成账号和本地浏览器自动化验收；真实企业账号浏览器、生产权限、远程目标和真实模型/支付仍未验收。

## MySQL 8.0.45 空库迁移链与 RR 并发锁序（2026-11-07）

- 在一次性 `tmpfs` MySQL 8.0.45 容器中，以空实例运行真实 MySQL 方言的完整建库链：`init.sql → seed.sql → Alembic 001→075`，在 075 建立后插入合成的升级前有效审查员及其 `user_role` 绑定，再升级到 `095` 唯一 head。MySQL 集成用例核对原账号/角色仍存在、076 已为其创建 `active` 永久权益，并以有效最高管理员为授权人写入 `grandfather` 来源审计事件；另有 076 SQLite 用例覆盖停用账号、冲突 RBAC 与正常账号。链测试还确认迁移版本、ORM 表/列，并运行 MySQL RR 竞态及账本/企业约束回归。容器只绑定本机临时端口，无持久卷；测试结束后容器已停止并自动移除。
- 完整 `backend/tests/test_fresh_database_chain.py`：**56 项通过、11 条警告**；两种“资产授权与发布撤销”事务锁序参数单独复跑 **2 项通过**。警告来自 pytest/依赖弃用、Alembic 配置兼容回退、`agent_response_run` 与 `agent_team` ORM 外键排序循环提示，以及现有 `utcnow()` 弃用，不是本轮失败。
- 首次完整运行中，授权先锁定分支的测试夹具没有释放撤销线程等待的事件，导致线程在测试超时后仍存活。按单参数复现后修复测试协调：授权提交后等待撤销持有成员锁、显式释放撤销门闩，并在 `finally` 释放两侧门闩和回收线程。修复只涉及测试夹具，无应用运行时代码变化；随后单项两参数和整条 MySQL 链均通过。
- 该验收是本机全新空库和合成数据，不是生产数据副本迁移、恢复演练、线上锁行为或生产回滚证明。单条合成旧审查员回填未覆盖生产里角色冲突、多重/失效 RBAC 绑定及重复历史记录的真实分布。迁移 076–095 仍需在隔离的生产数据副本盘点、预演并验证恢复；禁止用生产写连接替代。真实企业账号浏览器、支付商户沙箱、供应商账单核对和生产验收仍未完成，销售代码锁保持关闭。

## 企业安全哨兵团队准入只读审计（2026-11-07）

> 历史审计快照：以下记录说明当时的 fail closed 状态；安全哨兵项目任务和不可变报告随后在本文件的“企业安全哨兵项目任务与不可变报告接入”中完成本地实现与测试。

- `security_sentinel` 已在 AgentRegistry/Agent Mesh 注册，但企业团队执行准入只允许 `language_detector` 与 `code_reviewer`；现有服务测试明确断言安全哨兵被拒绝。本轮未改准入代码，继续 fail closed。
- 团队任务输入是文本，不绑定项目；哨兵处理器需要服务端持久项目/文件/任务 ID，并在新授权 session 中检查项目 `execute` 与 `security:scan`。企业团队详情按会话/小组权限投影，尚未与项目 `view` 权限求交，因此扫描报告不能默认暴露给同会话其他成员。未来读取必须同时通过当前会话/团队结果权限和项目 `view`，不能让 owner/admin 或组长越过项目授权边界。
- 哨兵只有在 `ProjectSourceArchive` 存在时才将完整结果写入该归档的当前审计字段；普通 CodeFile 项目没有完整结果持久化路径，且归档表保存的是项目当前结果，不是不可变逐运行 ID。项目扫描还会在归档模式执行 `begin`、heartbeat `touch`、`finish` 写操作；这些路径当前只按自己的 `audit_run_id`/运行状态护栏，不知道企业 task lease/generation。团队能力快照仍按 `model_only`、无工具/外部副作用描述。团队默认每 task 最多 3 次模型调用、配置上限 20；哨兵默认语义请求预算 256。团队任务结果上限 200,000 bytes，哨兵持久结果上限 16 MiB。通用不可变报告制品、读权限求交、三类归档写操作的 task lease fencing、企业任务硬预算、预算耗尽时的非成功状态及团队重试与 `audit_run_id` 幂等关系均未闭合。
- 本轮只做源码合同审计和设计文档更新，没有启用安全哨兵或声称企业项目扫描已完成。待办顺序见 [安全哨兵准入设计](DESIGN_企业与计费体系.md#security_sentinel-项目扫描的企业准入门槛) 和 [待办](TODO_企业与计费体系.md#企业-agent-团队接入安全哨兵的前置任务2026-11-07)。

## 企业 Agent 预算拒绝终态与覆盖状态（2026-11-07）

- 修复前置复现了团队预算/调用上限在 provider 前拒绝时，`BaseAgent` 将业务计费异常归为 `invalid_response`；注册 Agent 执行器又忽略 Mesh 结果的 `retryable=false`，导致无账单的确定性拒绝进入 `retryable`，已结算部分调用后的覆盖失败也没有稳定终态。
- `BaseAgent` 现在仅在 HTTP 尚未发送时将 `PaymentRequiredError` 与积分不足识别为 `budget_exhausted`；请求已发送后的同类异常属于 `billing_error`，不会错误宣称请求未发出。账本校验错误也归为 `billing_error`。Mesh 的结构化重试标志传入 `fail_task`：`reserved/unknown` 仍优先转为 `awaiting_reconciliation`；已确定不可重试且账单均已结算或没有账单时，任务转为 `failed`；未分类但已有 settled 费用仍留待核对，保持原有保守行为。
- 预算、截断、不完整响应会以 `coverage_status=incomplete` 与终止原因保存在失败结果；存在覆盖元数据时仅保存有界摘要，避免突破团队 200 KB 结果限制。
- 已发送请求的 `settled/unknown` 账务事件只写计费审计，不再被中途订阅、月额度或成员变更阻止；完成/失败落库仍检查当前企业成员、会话、父运行、审批和任务租约。完成/失败清理及带账单的过期租约回收不再要求当前可开启新计费周期；队列领取新任务仍必须通过订阅、企业状态和额度门。这样既保留请求前的收费授权，也不会因请求中途订阅变化丢失已返回的供应商用量。
- 本地 SQLite + 假 provider 回归覆盖预算预占拒绝（provider 0 次、reservation 0 条）、先成功结算后触及 `max_calls_per_task`（provider 1 次、reservation 1 条 settled）、请求已发送后订阅校验失效仍完成账务结算，以及未知账单不得被 `retryable=false` 解冻/订阅到期不领取新任务。两种确定性拒绝均以 `failed` 结束，后续 claim 不再领取。企业 Agent 团队运行时、Mesh dispatcher 与 CodeReviewer 单测组合 **114 项通过、2 条既有依赖弃用警告**；目标 Ruff 和 `git diff --check` 通过。
- 截至该阶段记录时，没有调用真实模型/支付渠道，也没有验证生产数据库、真实多账号权限或供应商账单。该修复关闭的是当时的本地企业 Agent 任务状态/重试缺口；后续安全哨兵项目任务与报告流程见本文件较新的实施和验收章节，真实 provider 与生产验证仍未完成。

## MySQL 096 安全报告制品迁移验收（2026-11-07）

- 迁移 096 在企业报告制品基础表上建立企业/项目、团队/会话、任务/团队复合外键、attempt 与覆盖状态约束，并安装 MySQL 和 SQLite 的 UPDATE/DELETE 拒绝触发器。单独 SQLite schema 迁移测试通过；本轮补上 MySQL 生产方言完整链验证。
- 在一次性、仅 tmpfs 数据目录的 MySQL 8.0.45 容器中，从 `deploy/mysql/init.sql` 与 `seed.sql` 执行完整 Alembic `001→096`。数据库集成测试核对唯一 head、全部 ORM 表/列、既有并发与撤权/账务锁序，以及报告表的复合外键列映射和两条不可变触发器；触发器通过故意 UPDATE/DELETE 哨兵探针验证确实拒绝写入。
- 完整 `backend/tests/test_fresh_database_chain.py` 最终 **57 项通过、11 条警告**。首次运行中，既有 MySQL 并发用例的 `_live_role_snapshot` monkeypatch 未接收新增关键字参数，出现 1 项测试失败；检查后确认是测试替身签名过期，修正为接收关键字参数，再次从空库完整复跑 57/57 通过。警告为已有 pytest/依赖/Alembic 配置、ORM 环排序与 `utcnow()` 弃用警告。
- 测试容器未挂载持久卷，停止后自动移除；未连接其他运行容器、生产数据库或真实业务账号。096 只证明 MySQL DDL、复合外键和触发器建立有效；报告 writer/read API、团队项目范围固化、权限求交、租约 fencing 与安全哨兵执行仍未实现，哨兵继续 fail closed。该空库测试不等于生产数据副本迁移、备份恢复、上线或开售验收。

## 最新项目范围迁移与运行权限检查（2026-11-07）

迁移 097 为 `enterprise_agent_team` 增加 nullable `project_id`，建立 `(enterprise_id, project_id)`→企业项目同租户复合外键及项目列表索引；历史团队允许空项目范围，不能绑定其他企业的项目。SQLite 迁移用例覆盖同租户、NULL 兼容、跨租户拒绝和 downgrade。团队创建时固定项目范围到计划摘要和团队记录；任务领取、每次模型发送授权、成功完成及结果读取重验当前项目绑定/权限；项目授权撤销后拒绝新模型请求和成功结果提交，同时允许失败/账单收口。群聊只能绑定本小组责任项目。项目结果列表/详情要求当前 team 会话可见范围与 project `view` 权限同时成立。

验证：097 定向迁移、服务与运行时 **44 项通过**；一次性 tmpfs MySQL 8.0.45 完整 `001→097` 空库迁移链 **58 项通过、11 条既有警告**，包含 ORM schema 对照、既有 RR/计费/撤权回归、096 复合外键和不可变触发器实写验证，以及 097 可空列、同租户复合外键与索引元数据。目标 Ruff、`git diff --check` 通过；临时 MySQL 容器自动删除。

该阶段只固化团队项目范围和当前权限检查。完整 Sentinel 仍 fail closed：`security:scan` 专属团队授权、报告制品原子写入/读取 API、ProjectSourceArchive 旧写路径隔离、任务级扫描调用/Token/积分预算，以及报告覆盖不足的端到端状态尚未闭合。生产数据库迁移/恢复、真人企业账号、真实模型账单、支付沙箱、生产发布未验证。


## 企业安全哨兵项目任务与不可变报告接入（2026-11-07）

- 企业团队创建/任务合同现将 `security_sentinel` 限定为单一服务端绑定项目的只读扫描：无项目范围时建队失败；任务输入只接受 `scan_mode`、`top_n`、`trace_dataflow`，拒绝任何调用方资源 ID；小组会话继续受项目责任小组约束。Worker 构造的可信上下文传入项目 ID 与计划调用上限，Trusted Mesh 分支不读取任务 JSON 项目覆盖。建队检查当前 `security:scan`，Sentinel 既有的新 Session 检查在扫描开始和每次模型调用前复核项目 execute 与 `security:scan`。
- 企业扫描禁用 `ProjectSourceArchive` 当前结果的 begin/touch/finish 写入，普通项目扫描路径保持原行为。完整或有可验证部分报告的终态在一笔事务内将源码 SHA-256、服务端 audit run ID、范围摘要、覆盖/终止信息和完整 JSON 报告写入不可变制品；企业任务只保存制品 ID、报告摘要与覆盖状态。报告 API 要求当前会话/team 结果范围与项目 view 权限同时满足，并核验报告 JSON 的 SHA-256。取消/重试由现有 attempt、lease generation 与 artifact 唯一关系 fencing。
- Sentinel 语义/数据流预算与企业任务 `max_calls_per_task` 取较小值；对抗复核只能使用余下调用额度。报告中的模型请求计数必须与当前任务 attempt 的账本 reservation 数一致。零模型调用静态扫描可用零 reservation 完成；报告声明存在模型请求但没有 reservation，或账本与报告数量不同，任务拒绝提交报告。预算耗尽/结构不完整报告不能标为成功；有可验证源码摘要时按终态失败保存不完整制品。
- 端到端模拟 worker 用例验证绑定项目下零模型调用的静态扫描完成、报告原子保存、Team 结果只存制品引用；API/服务/运行时/企业 Agent team/Mesh/安全哨兵五个测试文件合计 **255 项通过**，目标 Ruff 全部通过。测试未发起 provider 请求，未验证真实供应商账单或模型输出。
- 截至该阶段记录时，尚未执行 Sentinel 专用 MySQL REPEATABLE READ 取消/撤权/迟到 worker 报告并发矩阵、真实企业账号浏览器、生产数据库迁移/恢复、商户沙箱或生产发布；当时前端团队面板也尚无安全报告详情流程。后续已接入报告详情 UI，见本文件“安全报告访问复核与到期收尾续验”。销售代码锁继续关闭。

## 安全报告访问复核与到期收尾续验（2026-11-07）

- 团队进度面板已实现报告按需查看：取报告正文后必须通过同企业/团队/报告范围的 HEAD 权限检查才写入 UI；打开期间每次团队详情刷新都会再次核验。复核失败会清空报告正文并显示“权限失效或暂时无法重新确认”的轻量提示；401 仍交给统一登录过期流程。相同报告的 HEAD 在途请求按企业/团队/任务/制品/报告代际单飞，慢响应不会被 5 秒轮询作废；不同报告的旧响应由序号隔离。
- 后端 HEAD 只选择制品 ID、任务 ID 和项目 ID，不读取最大 16 MiB 的 `report_json`，以空 204 返回。GET 与 HEAD 共用当前团队结果可见性、企业成员和项目 `view` 范围检查。API 测试捕获实际 SQL 并断言不含 `report_json`。
- UI 将 `triage` 显示为“风险优先扫描已完成/风险优先子集”，并注明不代表完整项目覆盖；`full` 和 `static_full` 分别标明全量与静态全量。
- MySQL RBAC 收尾对 User、UserRole/Role 和 RolePermission 使用当前锁定读取，防止旧 RR 快照保留已撤销的 `security:scan`。在一次性 tmpfs MySQL 8.0.45 上从 `deploy/mysql/init.sql`、`seed.sql` 运行完整 Alembic `001→097`；`backend/tests/test_fresh_database_chain.py` **59 项通过、11 条既有警告**，包含先建立旧 RR 快照、后提交撤权、再检查授权的专用用例。测试容器已删除；未连接生产或其他现存容器。
- 新增真实订阅期结束后 8 天的失败收尾用例：已结算 reservation 下 `fail_task(retryable=False)` 正常失败终结；`unknown` reservation 保持 `unknown` 并使任务/团队进入 `awaiting_reconciliation`。**2 项通过**，没有通过订阅到期路径解冻未知账单。
- 企业团队/运行时/dispatcher/契约/Sentinel 五个后端文件 **263 项通过、7 条既有警告**；改动范围 Ruff 通过。报告/API/HTTP 三份前端定向测试 **47 项通过**；全量 Vitest **190 文件、2703 项通过**。`npm run build`（含 `vue-tsc`）和目标 ESLint 通过。全量 Vitest 期间有 JSDOM 不支持页面导航的诊断日志，但全部测试通过、退出码为 0。
- 以上都是候选工作树、一次性空 MySQL、假 provider/前端合成夹具的证据。未调用真实模型、支付宝、微信或生产服务；当时 Sentinel 专用取消/租约过期/迟到 worker 完整 MySQL 竞争矩阵仍待完成，后续结果见下节。真实企业角色账号浏览器、支付商户沙箱、生产数据副本迁移/恢复与生产发布仍待完成。销售锁继续关闭。

## 最新追加：Sentinel MySQL 报告提交竞态矩阵（2026-11-07）

- 安全扫描报告仍只在服务端确认当前企业/项目/会话范围、当前 `security:scan`、任务 attempt、worker lease token/generation 与账单 reservation 状态后，才与任务终态同事务提交。本轮新增 MySQL 服务层竞态覆盖，没有修改生产数据库，也没有调用模型 provider。
- 取消先提交：报告 worker 已建立 REPEATABLE READ 快照但尚未取得企业锁时，取消先提交；worker 后续锁定当前行，旧任务 lease 已失效，报告提交被拒，task 维持 `cancelled`，不可变 artifact 数为 0。
- 租约先过期并被新 worker 接管：旧报告 worker 先建立旧快照，新 worker 领取新 attempt/generation 后，迟到 worker 因 lease fencing 被拒；task 保持新 generation 的 `running` 状态，结果 JSON 未被旧报告覆盖，artifact 数为 0。
- 撤权先提交：报告事务已存在旧 RR 快照且旧快照仍能读到授权行时，先提交 `reviewer → security:scan` 撤权；报告提交使用当前锁定读取观察撤权并拒绝，task 不变、artifact 数为 0。测试在 `finally` 恢复模块共享测试库原有角色授权，避免污染后续用例。
- 报告先锁授权：报告提交先以当前授权读取锁住对应 RBAC 行；撤权事务实际进入 MySQL `INNODB_TRX` 的 `LOCK WAIT`，待报告和 task/artifact 原子事务提交后，撤权才完成。结果为 task `completed`、恰有一个不可变 artifact，之后授权关系已撤销。
- 一次性 tmpfs MySQL 8.0.45 从 `deploy/mysql/init.sql`、`seed.sql` 完整执行 Alembic `001→097`；完整 `backend/tests/test_fresh_database_chain.py` **63 项通过、11 条既有警告**。覆盖的是隔离新库与合成企业数据的服务层锁序，不代表生产数据副本、真实 provider usage/账单或真实企业账号体验。测试容器已删除。
- MySQL 报告取消/接管/撤权两种顺序矩阵现已完成。仍待真实 provider 账单核验、真实企业 owner/组长/成员浏览器验收、生产副本迁移/恢复演练、支付宝/微信商户沙箱和生产验收；销售代码锁保持关闭。

## 最新追加：计费出网入口审计（2026-11-07）

- 静态检索后逐个核对当前后端模型调用点：`backend/app/agents/base.py`、`backend/app/agents/chat_agent.py` 和 `backend/app/ai/deepseek_agent.py` 的 Chat Completions 使用 `metered_response_request`；`backend/app/services/agent_responses_service.py` 与 `backend/app/services/deepseek_responses_service.py` 的 Buffered/Streaming Responses 使用 `begin_attempt`，并以 `finish_attempt` / `unknown_attempt` 收尾。未发现当前静态模型供应商请求绕过共享计量门的调用点。
- 远端 Embedding 在 `_api_embed()` 中调用 `reject_unpriced_call`；外部 MCP 在共享 `_session_rpc()` 中对 initialize、discovery、notification 和 tools/call 统一调用该门；模型列表/连接测试在请求前按 payer 属性校验。私网 TEI 配置只改变网络目标许可，不构成计算费计量或付款主体。
- 早于 Anthropic `web_search_20250305` 拒绝用例的历史运行记录为 **212 项通过、3 条既有依赖弃用警告**；新增该用例后的当前复跑为 **213 项通过、3 条既有依赖弃用警告**，可复跑命令见本节前方“Search 上限的 Anthropic 兼容协议复核”。其中模型配置 service 级假传输测试覆盖普通用户 BYOK payer、平台连接/模型列表请求前拒绝及商业计量 ready 时拒绝 BYOK；不构成真实供应商请求或生产 API 全链路验收。该证据支持已知静态入口与请求前门禁，不覆盖运行时动态加载、任意公网抓取、漏洞源服务、远测目标、内部 MCP/沙箱的基础设施成本，也不构成真实供应商账单或全站网络出口审计。
- 状态统一：已完成的是当前已知模型供应商静态调用点与对应本地门禁的审计；尚未完成的是动态扩展与非 Token 网络/算力的全站费用归属、限额及付款主体。部署可显式打开旧兼容开关恢复无账本调用，因此此代码证据不能证明部署已保持安全配置，也不能作为放开销售代码锁的依据。

## 历史节点：模型价目与汇率回源复核（2026-11-07；价格已更新）

- 该历史节点重新查看 [DeepSeek 官方 Models & Pricing](https://api-docs.deepseek.com/quick_start/pricing/) 与 [中国银行外汇牌价](https://www.boc.cn/sourcedb/whpj/)。当时 Flash 版本为 V4.1-Flash-1017；页面列高峰缓存未命中输入/输出 US$0.30/US$1.20/百万 Token，Search/Fetch 各 US$0.75/1,000 次成功请求。该价格已被本文开头 2026-11-09 最新复核覆盖。该次页面采样的中行美元折算价为 ¥671.68/100 USD，即 ¥6.7168/USD；折算价仅供参考，模型实际人民币成本应以供应商/银行账单结算为准。
- 将官方峰值、参考汇率与当前账本费率 `1/4` 毫积分每输入/输出 Token、充值价 1,000 积分 ¥4 复算：1,000 积分全部用输入或输出时，独立充值口径的模型毛利均约 49.62%；5,000 积分全部用最贵的 Flash 输出成本约 ¥10.0752；按每月 ¥49 审查员和 ¥69 企业席位套餐计算，该项成本占比分别约 20.56%、14.60%。5,000 积分的 ¥20 只是独立积分充值的等值，不是会员/席位套餐额外收入。这仅是模型 Token 直采假设，不能推出全产品不会亏损；工具、支付费率、税费、退款、服务器及滥用成本均未计入。
- Pro 路由仍有冲突：当前价目页列 Pro 高峰价 US$1.32/US$3.96；[官方路由公告](https://api-docs.deepseek.com/news/news260910/)称 `deepseek-v4-pro` 暂按 Flash 价路由至 V4.1-Pro 发布，而[官方更新日志](https://api-docs.deepseek.com/updates/)称继续提供 Pro API、计费方式不变但没有说明路由和计价如何衔接。代码虽然保留 Pro 参考费率，但 Pro 不在 `_BILLABLE_MODELS`，收费身份解析会在预占前拒绝；表格里的 Pro 金额不是当前平台扣费。未取得真实账单或供应商确认，Pro 继续排除于收费白名单。以上为文档/官方公开资料复核，无真实模型调用、支付渠道调用或生产访问。

## 历史节点：费率目录计划变更与双来源审计（2026-11-07）

- 迁移 098 将生产基线费率目录持久化；新费率需覆盖当前全部可计费 Flash 模型，按每笔积分商品固定收入基准 ¥4/1000 积分计算 Token 直采毛利，低于 30% 时拒绝建草稿。积分商品售价和赠送量是只读基准，避免将模型计费费率变更误当成支付商品调价。来源 SHA-256 绑定费率、生效时刻、FX、积分基准、DeepSeek 价格来源/核验时间及中国银行汇率来源/核验时间。
- 后台只接受官方 DeepSeek 价格页和中国银行外汇牌价指定 HTTPS 页面，分别限制核验年龄、保存链接和时间；创建人不能自批，另一位平台最高管理员审批后计划生效。唯一约束处理并发相同价格版本/生效时间，冲突映射为可刷新重试的 HTTP 409。目录快照不可更新/删除，模型预占读取有效版本并冻结费率，原 reservation 仍按旧快照结算。销售代码硬锁仍为关闭。
- 该历史节点当时的价格数据为：DeepSeek Flash 高峰缓存未命中输入/输出 US$0.30/US$1.20 每百万 Token；中行折算参考价 ¥6.7168/USD。中国银行明确折算价仅供参考，因此这一比例仅用于毛利压力估算，实际应以供应商和结算银行账单为准。基线输入/输出毛利估算约 49.62%，只覆盖模型 Token 直采，不能代表全产品盈利；当前价格见本文开头的 2026-11-09 最新复核。
- 本地后端费率目录/迁移/API/预占/计费闸门/积分下单/支付宝与微信验签回调组合 **151 项通过、3 条依赖弃用警告**；积分订单单价读取生效费率目录、到账数量使用共享常量，目录与账本的到账数量不一致时拒绝下单/计费，并校验订单金额、到账积分和退款一致。两条独立 API 回调测试数据库已通过测试专用基线 seeder 初始化目录，真实应用仍仅由迁移写基线。一次性 tmpfs MySQL 8.0.45 从 `init.sql → seed.sql → Alembic head 098` **4 项通过**：唯一 head、全部 ORM 表列、来源快照不可变、结账读取新目录价格且新草稿继承当前收入分母；已有订单创建后的金额保留原值。此 MySQL 用例没有跨价版本实际完成旧订单付款回调；目标 Ruff 通过。前端费率/路由/侧栏定向 Vitest **34 项通过**，目标 ESLint、`vue-tsc` 与生产构建通过，`git diff --check` 通过。
- 此验收只证明本地实现、自动化回归和空库 MySQL DDL。未执行生产迁移/部署/写数据库、真实供应商请求/账单、支付沙箱、真实账号浏览器验收；未建立供应商自动抓价、FX 实时预警、Search/Fetch 工具级预占结算或完整全站成本/利润核算。

## 最新追加：D1 订阅周期恢复与并发发放（2026-11-07）

- 新增 MySQL 8.0.45 REPEATABLE READ 用例，检查付费企业订阅周期激活在服务逻辑返回后、事务提交前回滚时，积分批次、周期 `granted_at` 和席位变化一并回滚；之后重新运行周期调度可以成功恢复。
- 同一周期随后由两个独立调度器事务竞争。测试在第二个调度器提交钱包行更新语句后确认它仍未完成，释放首个事务后，结果为首个激活成功、第二个返回已处理；最终只存在一份 20,000,000 毫积分周期批次，席位从 2 应用到 4 一次。此处验证锁竞争下的串行化结果，不宣称直接读取了 InnoDB 锁等待状态。订单与支付事件按 4 席 × ¥69 = ¥276 的业务金额共同设为 27,600 分。
- 一次性 tmpfs MySQL 8.0.45 从 `init.sql → seed.sql → Alembic head 098` 执行邀请最后席位并发及周期回滚恢复/双调度器竞争 **2 项通过**；容器停止后自动移除。计费下单、订阅/周期和 076 审查员权益本地服务测试组合 **33 项通过**。目标 Ruff、`py_compile` 和 `git diff --check` 通过。
- 这些合成记录与隔离数据库只验证本地服务事务和 MySQL 锁竞争。没有强杀进程/模拟断电，没有验证生产历史账号迁移、生产数据库恢复、真人企业账号、真实支付回调或商户沙箱；对应外部验收仍待做，销售锁保持关闭。

## 最新追加：D2 支付通知并发幂等（2026-11-07）

- 将 MySQL 隔离用例参数化覆盖支付宝与微信的支付服务应用路径，验签函数在该用例中由测试替身替换。每个渠道先创建两份个人积分的目录定价订单；在迁移 098 默认目录下单价 400 分（人民币分），两份合计 ¥8 / 800 分。并发线程对同一订单提交相同模拟支付流水。在首事务写入事件与积分批次后暂停，再让第二事务竞争同一订单行，首事务提交后由第二事务读取已支付状态并走幂等回放。
- 两个渠道均断言两个回调事务返回 `paid`，事件金额等于订单创建时冻结的 `amount_fen`，最终每单恰有一条支付事件、一个 2,000,000 毫积分充值批次，钱包可用额恰为 2,000,000 毫积分。RSA2、微信 API v3 签名/解密及 HTTP 通知应答由现有接口测试覆盖；MySQL 证明的是测试验签替身接受后的服务事务与幂等，不是真实验签或渠道回调。并发证据是已发出锁 SQL且第二事务尚未完成的竞争时序，没有直接读取 InnoDB `LOCK WAIT`。
- 新增同一 `client_request_id` 并发下单回归：测试显式断言 MySQL `@@transaction_isolation=REPEATABLE-READ`；两个事务同步在订单幂等查询前，随后同时创建个人积分订单，最终都拿到相同订单号且数据库仅保存一行，证明唯一约束冲突恢复路径可重用赢家订单。
- 另覆盖本地关单与支付应用路径的两种锁序；支付验签函数由测试替身接受，测试仅验证接受后的订单事务落账。关单先提交时，模拟成功通知仍可把订单转为已支付并入账；支付先提交时，后续关单读取已支付状态而不关闭权益。两个顺序均最终只有一个支付事件、一笔积分批次，钱包到账一次，支付事件金额等于订单冻结金额。此处调用本地 `mark_order_closed`，不模拟真实渠道查单/关单网络或验签。
- 一次性 tmpfs MySQL 8.0.45 从 `init.sql → seed.sql → Alembic head 098`，本轮 D1 席位/周期两用例、D2 两渠道重复通知、双击并发下单及付款/关单双顺序合计 **7 项通过**；完成后容器自动移除。下单/订阅/周期、076 权益、支付 API、网关与验签共 7 个指定测试文件组合 **61 项通过、3 条既有依赖弃用警告**。可复跑：`cd backend && .venv/bin/pytest -q -o addopts='' tests/unit/api/test_billing_payment_callbacks.py tests/unit/api/test_billing_orders_api.py tests/unit/services/test_billing_checkout_service.py tests/unit/services/test_billing_payment_gateway.py tests/unit/services/test_billing_payment_verification.py tests/unit/services/test_billing_subscription_runtime.py tests/unit/test_migration_076_reviewer_legacy_entitlements.py`。目标 Ruff、`py_compile`、`git diff --check` 通过。
- 这不是支付宝/微信商户沙箱验收，也没有发起真实支付或对接真实渠道；生产订单、资金账单/手续费对账及生产收款未验证。销售代码锁保持关闭。

## 最新追加：Head 098 全量 MySQL 空库链与测试数据隔离（2026-11-07）

- 在一次性、仅 tmpfs 的 MySQL 8.0.45 容器中，从 `deploy/mysql/init.sql`、`seed.sql` 执行完整 Alembic `001→098`，运行全量 `backend/tests/test_fresh_database_chain.py`：**71 项通过、11 条既有警告**；容器自动停止并移除，未连接现存 MySQL 容器、生产数据库或商户。
- 首次完整运行复现 4 个 D2 金额断言失败：费率目录 MySQL 测试把已批准的 501 分目录提交到共享测试库，后续 D2 回调测试却硬编码旧默认价 800/400 分。根因是同一 fresh-chain 数据库在模块内共享，测试目录状态泄漏；支付服务按订单创建时目录定价并保存金额快照本身符合预期。
- 修复后，费率目录测试在未提交外层事务中验证新目录结账与新草稿继承，session 结束后整个测试目录回滚，不污染后续用例；D2 回调测试依据当时活动目录验证下单金额，回调事件金额与订单 `amount_fen` 快照比较，不再依赖后续目录价格。关单竞态用例名称和文档明确为测试验签替身接受后的模拟支付应用。
- 本轮全链还覆盖 head 098 唯一 head/ORM 表列、费率来源快照不可变、目录价格结账、D1 周期事务恢复/调度器竞争、D2 支付应用幂等和当前既有 MySQL 锁序矩阵。该结果是一次性空库与合成数据，不代表生产数据副本迁移/恢复、真实支付沙箱、真实验签、provider 账单或生产发布。

## 最新追加：D2 账单与支付专项回归（2026-11-07）

- 后端支付网关/结账/通知验签、账单下载与归一化、只读匹配/审阅、退款预占对账及订单/回调 API 的 10 个定向测试文件组合 **100 项通过、3 条既有依赖弃用警告**。隔离数据库 API 用例首次复现没有迁移 098 基线目录时积分预占失败；按项目已有 `seed_test_baseline()` 测试专用方法补齐夹具后，单例复跑通过，再运行全组合通过。生产仍仅由 098 迁移写基线。
- 前端 `BillingStatements`、`BillingRefunds`、`BillingReservationReconciliation`、`BillingRateCatalog` 与 `BillingCenter` 五个页面/工作台测试文件 **24 项通过**。覆盖订单/用量、对账批次与差异审阅、退款审阅、费率目录和预占人工复核界面；没有把组件测试说成真人浏览器或后端生产链路验收。
- 为让 MySQL 回调测试明确守住下单时金额，本轮保存 `frozen_amount_fen`，终态分别断言订单金额和支付事件金额仍等于创建时快照；同样覆盖支付宝/微信重复通知和付款/关单两种竞争顺序。随后在全新 tmpfs MySQL 8.0.45 上重新执行 `init.sql → seed.sql → Alembic head 098`，定向运行以上四个并发场景 **4 项通过、1 条既有警告**。该运行未重跑全量 71 项链测试，但 MySQL fixture 实际重新走完迁移链；验签仍使用测试替身，不访问渠道。
- 目标 Ruff、`py_compile` 与 `git diff --check` 通过。上述仅为本地合成数据和自动化结果；真实商户样本、支付沙箱/通知/查单/退款、资金与手续费日结、生产数据库副本恢复和真人账号验收仍待完成，销售代码锁继续关闭。

## 最新追加：完整后端与前端回归收尾（2026-11-07）

- 初次全量后端回归发现 7 项失败：6 项测试仍假设计费拒绝发生在 URL/DNS 安全校验之前，且测试替身返回了 `None` 而不是公网解析结果；另 1 项 097 SQLite 迁移测试错误将 `MigrationContext` 当作可调用上下文管理器。逐项复现后更新为确定性公网 DNS/固定目标替身，继续断言被拒绝的调用不会构造 HTTP 客户端；迁移测试改用仓库现有 `Operations(MigrationContext.configure(connection))` 模式。7 项定向复跑 **7 项通过**。
- 完整后端 `cd backend && .venv/bin/pytest -q -o addopts='' --tb=short`，未设置计费环境变量：**9,976 项通过、77 项跳过、0 项失败、1,849 条警告，597.02 秒**。警告包含现有依赖弃用、pytest collection 和 datetime 弃用记录。
- 前端完整 Vitest：**191 个测试文件、2,713 项通过**；`npm run lint` 通过；`npm run build` 中 `vue-tsc` 与 Vite 生产构建通过（3884 个模块转换）。Vitest 有既有 Vue Test Utils 组件注入/组件解析诊断，进程退出码为 0 且没有失败项。
- 本次修正没有放宽产品端未计量调用门禁。`backend/.venv/bin/ruff check` 覆盖三个修正测试文件通过，`git diff --check` 通过。
- 本地源码与自动化阶段达到当前回归门槛；没有调用真实模型供应商、支付宝/微信商户、生产数据库或生产站点。隔离真实账号浏览器验收、provider 原始账单/成本核对、商户沙箱通知/退款、生产数据副本迁移与恢复仍未完成；`BILLING_SALES_CODE_GATE_OPEN=False` 保持关闭。

## 最新追加：Search/Fetch A1 双币费率与来源治理（2026-11-07）

- 迁移 099 在 098 不可变模型目录上增加 Search/Fetch 每成功请求成本、客户售价和双币价来源快照。历史行成本/售价默认为 0；数据库检查成本售价配对、CNY/USD URL 与核验时间配对，目录触发器禁止更新/删除。
- 独立复核确认官方中文指南为 ¥5/1,000 次、英文价目为 US$0.75/1,000 次；按中行核价 ¥6.7168/USD，美元口径换算 ¥5.0376/1,000 次，采用更高值并进位后最低成本为 5,038 CNY 微元/成功请求。积分收入基准 ¥4/1,000 积分下，1,800 毫积分收入 ¥0.0072，毛利 30.027777…% / 3,002 基点；1,799 毫积分被 30% 保护线拒绝。
- 修复独立审计发现的防护缺口：人民币指南和美元价目页必须分别记录为固定官方 URL；CNY/USD 与汇率来源时间必须覆盖计划生效日；创建、审批及工具计费快照重验 30 天新鲜度；快照重新检查官方来源、成本底线及 30% 毛利。过期费率不出现在公共工具价格里，仍保留有效模型费率。
- 后端费率目录服务/API/083/099 定向测试 **22 项通过**，前端费率目录 **5 项通过**，目标 ESLint/Ruff/`git diff --check` 通过。`npm run build` 的 `vue-tsc` 与 Vite 构建通过。新建一次性 tmpfs MySQL 8.0.45 从 `init.sql → seed.sql → Alembic 001→099` 执行完整链 **71 项通过、11 条既有警告**，容器已移除。
- A1 仅交付来源审计与 fail-closed 费率快照；没有按次预占、Search/Fetch HTTP 适配器或小菱工具开放。A2–A5 仍待实施；无真实供应商调用/账单、支付沙箱、生产迁移或部署，销售代码锁关闭。数值与来源详见 [Search/Fetch A1 专项验收](专项_Search_Fetch计费/ACCEPTANCE_Search_Fetch计费.md)。

## Search/Fetch A2–A3 阶段验收（2026-11-07）

- 迁移 100 当前为唯一 Alembic head，A2 reservation/C4/usage 与 A3 固定端点适配器组合 **28 项后端测试通过**；个人用量、企业用量、C4 工作台前端目标组合 **16 项通过**。`npm run build` 最近一次在 A2 UI 修改前通过；本轮企业用量追加模型扣费列后的前端 lint/build 尚待复跑。
- A2 对未知请求保留冻结，明确无计费结果按 DeepSeek 官方口径释放；C4 核实 0 次时不扣费并展示为确认未计费；数据库工具快照约束显式拒绝 NULL 成本/价格。SQLite migration 100 有真实历史 reservation/part/limit 行迁移回归。
- A3 transport mock 覆盖固定 DeepSeek host、Bearer 头、`trust_env=False`、不跟随重定向、无重试、输入 schema、Search 空结果和成功、Fetch 输出截断、非 200、timeout、malformed 200、响应上限、权限预占后撤销。该实现仍未由 A4 注册为企业小菱工具；因此没有真实 DeepSeek 请求。
- 当前没有 MySQL 001→100 全链、全量后端/前端回归、真实供应商账单、支付宝/微信商户沙箱、生产数据库迁移/恢复或部署验收；销售代码锁保持关闭。专项范围和官方规则见 [Search/Fetch 专项验收](专项_Search_Fetch计费/ACCEPTANCE_Search_Fetch计费.md)。
## 退款独立复核补充（本地）

- 已在隔离 SQLite 中先复现人工退款审核人与执行人为同一人时未被拒绝；现增加服务端校验。未消费会员、席位等人工审核退款由独立受委任的平台管理员复核，由不同的唯一最高管理员执行；退款申请人不能复核自己的申请。购买积分的自动退款流程保持原有规则。
- 委任和撤销使用独立权限与审计记录，不授予费率、C4 或退款执行权限；复核锁定账号、RBAC 和委任记录至事务结束，账号停用、删除或平台管理员降级时同步撤销委任。
- 对历史 `approved` 单，只有原审核人为账号 `admin` 且旧角色仍为 `super_admin`、从未发起渠道退款（`attempt_count=0` 且渠道状态为空）时，可由受委任人重新复核。重审前校验原订单、权益、积分批次和冻结额，并保存旧审核快照与新审核审计；已提交渠道或身份、冻结额无法确认的单不自动重审或解冻。历史审核人与当前唯一最高管理员为不同账号时，执行仍须通过现有服务端到账和冻结校验。存在身份、RBAC 或渠道状态异常时须单独核查，不能据此推断资金结果。
- 隔离 MySQL 8.0.45 从 `init.sql → seed.sql → Alembic 109` 建链，撤权先提交和审核先持锁两种顺序均观察到实际行锁等待并通过；前者即使审核事务持有旧快照也被拒绝，后者审核提交后撤权才完成：**2 项通过**。容器已移除。退款服务、隔离 HTTP 授权、历史异常及迁移定向组合 **56 项通过**，退款待审游标分页和渠道未知状态过滤另单独通过。真实商户、生产数据和浏览器多账号尚未验收，渠道资金对账未完成，销售代码锁继续关闭。

### 退款竞态与冻结复核补充

- 已先复现历史已批准退款的拒绝分支在冻结额异常时仍会清零冻结的问题；现在旧批准单仅在冻结额等于剩余额时允许拒绝并解冻，普通待审核单仅接受零冻结。异常时事务回滚，原退款状态、审核人和审计证据保持不变。
- 查单 `NOT_FOUND` 不证明退款请求未送达；当前结果维持未知和冻结，不允许再次发起。升级前已持久化的 `approved/failed + NOT_FOUND` 仅允许再次核对渠道，不自动退款；旧 `failed` 单的额度可能已由旧代码释放，如已有消费，成功结果将进入人工复核，不能将历史冻结视作已恢复。
- 退款发起响应携带本地 attempt 代次，旧代次的失败和未知响应不能覆盖新代次；旧代次成功只能冻结并要求再次查单。发起新代次时使旧查单认领失效，缺少代次的多次尝试结果拒绝应用。这些保护不证明切换部署时仍在运行的旧版本 worker 已停止，生产发布需确认旧进程退出和在途单核对。
- 同代次已应用验签查单后，迟到的退款创建响应只记录冲突审计，不覆盖查单或据此完成退款；与已有失败等状态冲突的迟到成功转为未知并等待再次查单。创建调用未返回时，即使查单报告失败也先保持冻结，避免在途创建请求晚到后出现资金冲突。109 迁移为创建响应和查单分别记录代次，旧行保留 NULL 表示顺序未知，新建尝试初始化标记；历史在途单的创建响应不作为结算证明。支付宝和微信均须由已验签查单确认成功才回收权益；查单通信或验签异常释放查单认领并返回错误，不伪造为已验签查询。隔离测试先以正式认领令牌复现两种相反结果，再验证保持退款及账本状态；全新 MySQL 8.0.45 建链至 109，并完成 head、委任撤权锁序和查单租约共 **4 项通过**。
- 微信文档指出刚发起退款时查单不存在可能需要稍后再查，使用同一退款号重试有特定条件；本系统在结果不明时采取更保守的冻结策略。[微信退款错误码](https://pay.wechatpay.cn/doc/v3/merchant/4020801246)、[微信退款开发指引](https://pay.wechatpay.cn/doc/v3/merchant/4013071031)。支付宝文档说明同一退款按外部请求号幂等，超时不能推断结果：[支付宝交易退款接口说明](https://developer.alibaba.com/docs/doc.htm?articleId=105170&docType=1&treeId=292)、[支付宝退款查询指引](https://aipay.alipay.com/article/3471)。具体渠道结果和资金状态仍需商户沙箱与原始账单核验。


## 个人渗透证据只读核查（本地）

新增仅平台最高管理员使用的委托和活动状态查询；请求在返回前写入固定访问审计，当前角色和 JWT 版本通过现有事务锁校验。执行、账务或沙箱归属无法确认时不公开对应对象详情；无执行记录保留为历史证据缺失。本地自动化使用隔离 SQLite 和真实 JWT 验证角色隔离、敏感字段不返回、审计失败拒绝、关联错主、分页与未知状态保留。接口仅展示可能过期的数据库快照，回执记录存在不等于可验证终止；不触发外部任务、扣款、退款、解除冻结、排空或删除。

独立 MySQL 撤权竞争、真实浏览器、历史生产数据与真实外部终止协议仍待核验；管理员手工核查与审计留存/脱敏删除的完整处理流程尚未交付，staging 保持关闭。设计和测试契约见 [个人渗透人工核查设计](个人渗透人工核查设计.md)。

## 企业群受控主动建议（本地，2026-11-09）

企业管理员可对公司群和小组群显式开启主动建议并设置企业月预算，旧企业默认关闭；真实员工消息同事务写入受限事件，经已有队列和企业自动额度计费，单条来源最多一个供应商尝试。主动运行不允许调用工具；关闭、人员权限失效、订阅失效或来源超过十分钟时不得发起新调用。消息和设置的 HTTP 写入在事务内核对当前令牌版本，并在停用或计量、worker 未就绪时阻止开启。主动预占的运行和账本发送标记先于网络调用提交，结果未知时冻结，不得按未发送释放。

本地验证：主动运行、公告工作流和通用计费 gate 的组合 **116 项通过**；聊天前端三个测试文件 **65 项通过**、`vue-tsc` 通过。独占 tmpfs MySQL 8.0.45 从空库迁移至唯一 head 113，设置/消息/额度并发、认证撤销两种锁序、管理员降权/企业暂停、预占后过期、未知用量和 C4 未发送提案拒绝共 **5 项通过**。费率与供应商响应均为测试替身；本轮未改动生产。

群成员多 Agent 协作、自由文本权限冲突的可靠自动判定、真实多账号浏览器、真实供应商计费及生产验收仍未完成。更多限定和测试边界见 [主动讨论设计与任务](企业小菱受控主动讨论_设计与任务.md)。

## 微信式悬浮群聊本地浏览器验收（2026-11-09）

- Playwright 本地浏览器 **3 项通过**：桌面悬浮窗口拖动、缩放、切换企业功能页后保留当前会话并收回；手机竖屏与横屏触控打开全屏聊天、收起且无水平溢出。
- 验收使用本地前端与模拟 API，不代表真实后端、多账号隔离、普通 Safari 或生产账号的浏览器验收；这些仍待独立完成。
## 2026-11-09：澄清权限版本的 SQLite REPLACE 防护

- Migration 118 为 `user`、`enterprise`、`enterprise_member`、`enterprise_group_member` 添加物理 DELETE 拒绝触发器；SQLite 应用 Engine 的连接初始化启用 `recursive_triggers`，让 REPLACE 隐式删除受到同一保护。原生冲突更新仍由权限字段版本触发器处理。
- 普通成员移除、组成员移除和平台用户删除均核对为状态变更/软删除；没有发现这四类表的应用物理删除入口。
- 本地定向测试 33 项通过，覆盖 app SQLite 连接 PRAGMA、REPLACE 删除触发器、权限版本回退/跳增限制、权限 ABA 和原生更新行为。一个未配置递归触发器的隔离连接仍能 REPLACE 权限行；数据库文件直连、可改触发器或 PRAGMA 的主体不受应用 Engine 设置保护。MySQL DELETE/REPLACE 专项需再运行，生产数据库及生产迁移未执行。
- 本项仅修复澄清证据存储的本地防护边界，不代表澄清执行栅栏已闭环，也不改变支付销售锁。

## 2026-11-09：注册 Agent 团队的显式指令澄清后端切片

- owner 先明确 `@小菱` 反对建队、普通成员后发建队工具调用的本地红测，由原先的创建替身被调用变为暂停且调用数为 0；无候选时保留原创建流程。候选只取运行冻结的最近 30 条、来源消息之前、其他当前有效且等级不低于发起人的显式 `@小菱` 消息。
- 新增同会话预览、逐条决议及原发起人显式恢复 API；服务重新锁定当前身份并核对 token 版本、有效期、请求版本和精确动作。拒绝保留澄清并禁止继续，允许作者修订或更高权限者复核；上下文失效、新高权指令和参数不匹配会停止原运行。恢复中断后普通 retry 不绕过，团队写入后最终校验失败会回滚同事务写入。
- SQLite 企业助手/团队、通用 Responses 和澄清路由最终组合 **341 passed、1 xfailed**。小组和私聊候选范围通过合成数据服务测试，部分运行器、团队创建和模型为替身；新增普通成员拒绝后 owner 复核允许、原调用重放、owner 拒绝后低权限不可代改，以及订阅中途到期回滚。隔离 MySQL 8.0.45 建队澄清 **3 项通过**：Run 行锁等待后决议与重复决议、锁等待期间 JWT 过期拒绝、高权限复核拒绝；锁等待由 `performance_schema` 验证。同一次隔离运行的 118 DELETE/REPLACE 防护 **1 项通过**。以上不代表所有角色或竞态均已覆盖。
- 尚未验证真实模型、真实多账号浏览器、生产数据库和支付渠道；也没有接入其他副作用工具、模型发送或自由文本冲突。公司群和私聊新运行仍受原有跨空间计费归属开关限制。支付销售锁保持关闭。

## 2026-11-09：更高权限复核可覆盖任一低权决议

- 先新增 `allow → deny`、`unrelated → deny`、`allow → unrelated` 三个用例并确认旧逻辑均拒绝复核；独立复核发现预览 API 会隐藏按钮后，又补齐 GET、POST、组合候选、恢复接口与界面用例。澄清 API 路由、服务、权限版本、运行时预览/决议相关后端组合 **79 项通过**；前端悬浮聊天复核按钮交互 **1 项通过**。
- 后端结果可用 `cd backend && .venv/bin/pytest -q --no-cov tests/unit/api/test_enterprise_clarification_routes.py tests/unit/services/test_enterprise_assistant_clarification_records.py tests/unit/services/test_enterprise_assistant_clarification_authority_version.py tests/unit/services/test_enterprise_assistant_clarification_open_gaps.py tests/unit/services/test_enterprise_assistant_team_clarification.py` 重现；结果为 79 passed、3 warnings。
- 更高权限者的复核仍要求当前会话成员有效、权限级别高于原作者及上一决议人；同级不能覆盖较高复核。决议审计只追加不改写，复核者角色降级再恢复后旧证据失效。
- 更高权限复核是可行的纠正路径，不是每条较低/同级 `allow` 的强制二次审批；但已识别的更高权限候选需独立决议，不能由低权候选替代。组合候选回归确认低权 `allow` 后原发起人恢复仍返回 `awaiting_clarification/waiting`；高权最终拒绝后返回 `awaiting_clarification/denied`。
- 这是决议优先级的局部修复，已推送至 PR #4，提交 `2a429d45318f384e2dc71f28dc6defc8aba48ce5`。该提交的前端、部署执行器、CodeQL Python 与 JavaScript 工作流均通过；后端全量回归在 workflow 配置的 35 分钟超时点被取消，没有得到测试结论。aggregate `CodeQL` 检查因变更文件告警失败，并报告 18 条新告警（2 critical、16 high）；不能称为远端 CI 通过。当前工作树新补丁尚未提交或推送，不属于该 SHA 的检查结果。未扩展自然语言冲突覆盖范围、未解除公司/私聊跨空间计费门，也不是企业/小菱运行的全部副作用门禁验收。

## 2026-11-09：退款、企业小菱授权与团队执行锁序复核

- 通过新事务快照无锁预检，未获委任的请求在查退款号前即拒绝；企业订阅退款服务在订单与企业行之后仍锁定复核账号、RBAC、委任和令牌版本，保留撤权竞态防护；企业积分退款不经过企业订阅锁序。团队执行、主运行和其他共用 `_require_subscription()` 的企业小菱路径均使用当前订阅读取；团队 MySQL 测试只验证计费 guard，角色快照和额度读取为替身。
- 当前订阅积分批次上存在 `reserved` 或 `unknown` 的 reservation 时，人工批准退款会被拒绝；未来续费退款不会撤销当前有效周期授权。测试先后触发批次账本一致性拒绝，未单独命中新加的企业范围 reservation 兜底查询。支付订单仍保留创建时冻结金额，付款/退款边界未改为外部网络原子操作。
- 计费服务、订单 API、退款复核 API 与团队运行单测组合 **163 项通过、3 条既有弃用警告**。复跑方式：`cd backend && .venv/bin/pytest -q --no-cov tests/unit/services/test_billing_checkout_service.py tests/unit/api/test_billing_orders_api.py tests/unit/api/test_billing_refund_review_api.py tests/unit/services/test_enterprise_agent_team_runtime_service.py`。
- 一次性隔离 MySQL 8.0.45 上，退款与团队锁序三组测试共 **29 项通过、18 条既有弃用警告**。复跑方式：设置 `PRISM_FRESH_CHAIN_MYSQL_URL` 指向测试专用空库后，执行 `cd backend && .venv/bin/pytest -q --no-cov tests/test_mysql_enterprise_billing_auth_protocol_probe.py tests/test_mysql_enterprise_send_lock_probe.py tests/test_mysql_enterprise_team_lock_order_repair.py`。结果验证 InnoDB 实际锁等待、退款 writer 对企业行的串行化、当前订阅批次的 `reserved/unknown` 均拒绝批准、旧快照被新快照拒绝，以及未来周期退款保留当前授权；不是商户、模型供应商或生产验收。
- 真实模型/工具外呼、支付宝/微信商户沙箱、浏览器多账号、生产迁移/恢复/部署仍未验收；跨空间小菱计费门保持关闭，不能以本地事务回归开放销售。

## 2026-11-09：后到权限指令使旧澄清失效

- 冻结上下文之后，其他会话成员发送时权限同级或更高的显式 `@小菱` 时，不把新消息塞入旧澄清候选；旧澄清返回 `stale`，禁止继续决议、恢复、创建旧运行的新澄清或模型发送。迁移 119 让新消息的权限等级由服务端随消息一起写入并不可变；低权限成员和发起人自己的后续消息不触发失效。候选仍限来源消息之前的冻结历史。
- 锁序沿用企业当前行在先；在该锁保护下读取后到人类 `@小菱` 消息。回归覆盖指令事务先提交后状态失效、检查持锁时并发消息等待、提交后再次检查失效、失效运行不能创建新澄清、消息作者后来撤权仍保持失效，以及普通权限消息和发起人自己的后续消息不触发失效。迁移前旧聊天消息因没有权限快照而按检查时当前权限兼容判断；没有或损坏运行冻结快照时服务失败关闭。
- 本轮本地目标组合 **306 项通过、21 条既有弃用警告**；覆盖账单/退款/团队/聊天服务、澄清记录/权限版本/模型发送/工具门、迁移 068/083/119 与 5 个企业 MySQL 模块。MySQL 8.0.45 全链夹具升至 Alembic head `119_chat_message_authority`；另验证 117 历史数据升级至 head 119 后旧澄清保持 stale。复跑文件：`tests/unit/services/test_billing_checkout_service.py`、`tests/unit/api/test_billing_orders_api.py`、`tests/unit/api/test_billing_refund_review_api.py`、`tests/unit/services/test_enterprise_agent_team_runtime_service.py`、`tests/unit/services/test_enterprise_chat_service.py`、澄清服务/权限/模型发送/团队澄清四组单测、`tests/unit/test_migration_{119_chat_message_authority,083_manual_refund_review,068_enterprise_chat}.py`、`tests/test_mysql_enterprise_{assistant_clarification,billing_auth_protocol_probe,send_lock_probe,team_lock_order_repair,chat_authority}.py` 与 `tests/test_mysql_clarification_legacy_migration_118.py`。隔离 MySQL 测试需令 `PRISM_FRESH_CHAIN_MYSQL_URL` 指向一次性空库并设置 `PRISM_FRESH_CHAIN_REQUIRED=1`。
- 目标业务源码、新增 119 迁移及对应目标测试 Ruff 通过；涉及 Python 文件 `py_compile` 通过，`git diff --check` 通过。未执行真实模型、支付渠道或生产环境验收。
- 本结果是本地自动化和隔离数据库证据，不表示真实模型、商户渠道、生产数据库、真实账号浏览器、部署或完整自由文本冲突检测已验收；支付销售锁与公司/私聊跨空间计费门仍按原约束保持关闭。

## 2026-11-09：退款复核范围与指令消息快照复核

- 明确 C4 专指模型/工具预占人工对账；会员/席位人工退款复核是 D2 下的 D2-R 独立委任。退款复核不授予 C4、费率审批或渠道退款执行权。真实 JWT/FastAPI 退款接口回归覆盖未授权管理员、自批、只读待审、独立批准/拒绝、撤权、禁用后恢复、平台角色降级后重新升职仍无授权；API/迁移定向组合 **3 项通过**。
- MySQL 退款并发测试现直接走 `review_manual_refund(... reviewer_token_version=...)` 的生产审核锁序，不先用外部测试调用替代授权门。审核与授权撤销、审核与平台角色降级分别测试“审核先锁”和“撤权/降级先提交”两种顺序，共 **4 项通过**；审核先锁时撤权等待，撤权或降级先锁时审核等待后失败关闭。
- 迁移 119 的数据库层保护现覆盖：新写入显式人类 `@小菱` 必须含 1–4 的发送时权限等级；等级不可改；人类 `@小菱` 消息正文、作者、企业/会话归属和客户端消息身份不可改、不可删，MySQL `REPLACE` 也不能替换该行。普通聊天消息可以继续使用空权限等级；升级前历史消息保持原值，不伪造历史权限。SQLite 迁移回归 **2 项通过**；MySQL 聊天权限及旧澄清相关组合覆盖以上触发器。
- 一次性空 MySQL 8.0.45 从 `init.sql → seed.sql → Alembic head 119_chat_message_authority` 后，退款/权限/聊天/团队/澄清相关组合 **35 项通过、1 项既有严格 xfail**；容器测试结束确认 `code_review` schema 表数为 0。上述仅为本地隔离数据库，不是生产或商户验收。
- 发布约束：119 会拒绝仍在运行的旧后端对显式 `@小菱` 消息写入缺失快照；应用回滚到不认识新字段的旧版本后，该消息发送仍失败关闭。发布编排必须确保旧写进程在迁移前退出，并为迁移后回滚准备兼容版本；当前未在生产执行或验收。

## 2026-11-09：迁移 119 的部署与回滚安全门

- `deploy.sh` 在目标 Alembic head 为迁移 119 或其后继时要求操作者确认 Compose 外所有 `code_review` 写进程已停；随后停止并核实 Compose Backend，核对数据库 revision、权限列和三个 MySQL 触发器，执行迁移并复核目标 Backend 镜像能力。目标 119 迁移预检中数据库 revision 或权限结构无法读取/确认时，也会先尝试停止并核实 Compose Backend；候选 Alembic 图解析失败或与 119 已知不兼容时，在任何迁移/应用切换前拒绝发布并保留当前 Backend。目标 head 更早时只读核对 revision/schema：数据库领先旧目标时拒绝切换；revision/schema 查询失败时拒绝本次发布并保留当前 Backend；多 current revision、可查询出的部分结构或 revision/schema 不一致时会先尝试停止并核实 Compose Backend；旧 head 前已有 119 物理结构时停止 Backend 并拒绝按旧迁移链继续。
- 迁移成功后的自动回滚及手动回滚共享 119 schema 与目标镜像能力门。手动回滚遇到结构查询失败、revision 未知/多行、权限快照兼容图无法解析、结构部分完成或 revision/schema 不一致时会先尝试停止并核实 Compose Backend；结构完整但目标旧 reader 能力 probe 失败时，在替换容器前拒绝并保留当前 Backend 运行。自动回滚会先停止当前 Backend；若上一镜像不兼容，保持停机且不启动它。回滚只切换应用镜像，不自动 downgrade 或恢复数据库。
- 隔离 MySQL 8.0 元数据实测使用迁移 119 原始三个触发器，在 `utf8mb4_0900_bin` 下执行同一份部署状态查询：完整状态为 `1,1,1,1`；移除不可变触发器后为 `1,1,0,1`。这次实测发现并修正了依赖大小写不敏感比较的 `BINARY` 文本检查；临时数据库已删除。
- `bash deploy/tests/test_scripts.sh` 全量通过：发布绑定 **41 项通过**，发布故障注入 **40 个场景通过**，包含 revision/权限结构查询失败、损坏迁移图、多 current revision、旧目标 head、部分 DDL、数据库超前、手动回滚停写及新旧镜像兼容。目标 Alembic 图解析失败时，本次发布在迁移前拒绝且保持现运行版本；手动回滚图解析失败则先停写并拒绝切换。`bash -n`、目标 Python Ruff/编译、ShellCheck `-S error` 与 `git diff --check` 通过。完整 ShellCheck 仍会报告既有 warning/info；不把 `-S error` 通过误报成零警告。
- 本地自动化和隔离 MySQL 验证不代表生产发布已验收；生产写入者清单、停写、生产备份恢复演练、真实账号浏览器、模型供应商/支付渠道、生产迁移及线上回滚仍未完成。真实商户沙箱未执行，销售门仍关闭。

## 2026-11-09：跨会话默认小组的模型发送时序

- 默认组 A→B→A 若在模型最后一次当前授权事务提交之前完成，当前锁定读看到单调版本变化并拒绝发送；若发生在该事务提交之后，本次调用已获准进入在途，仍使用运行和 reservation 冻结的 A 组，后续调用按新版本重新授权。这是明确的事务线性化边界，不承诺改组后撤回已获准调用，也不会把当前费用转移、释放或再次收取。
- 旧 strict xfail 已改为普通测试；公司群和企业私聊的发送时序及相关归属/计费门组合 **46 项通过**。此前 `--runxfail` 先复现了该失败；修订后模拟供应商返回正常用量，本次 reservation 按 A 结算为 `settled`，成员默认组保持 A 但版本增长。该时序切片未用 MySQL 或真实 HTTP 验证。
- 此处的供应商为测试替身，未验证实际 HTTP 请求体、网络取消或 MySQL 并发。跨会话计费功能门仍关闭；Search/Fetch、发布资产、团队 Agent 和其他撤权/企业状态外发边界仍未闭环，不能据此开放企业群或私聊收费。

## 2026-11-09：旧版企业小菱新外呼入口关闭

- 当前企业聊天 API 和队列调度器使用版本化运行时；旧 `enterprise_assistant_service.run_for_message` 没有生产路由调用，但仍是可调用的服务函数。其旧计费 scope 对公司群/私聊传 `group_id=None`，无法应用新运行默认小组的用户额度，因此不允许该入口再启动公司群/私聊新模型调用。
- 旧入口现在在模型配置、预占和外呼前失败关闭；已完成结果仍可读取，已有答复可走旧结果恢复，小组会话保留原实际小组口径。公司群/私聊需使用当前版本化运行时，该运行时的跨会话总门仍关闭。
- 对已设置有效默认组的合成企业成员，公司群和私聊两类回归均确认旧入口在 provider 配置前拒绝，且不创建运行或 reservation。旧服务与归属模块定向 **11 项通过**；前序发送门组合 **46 项通过**。这些是 SQLite/模拟供应商自动化，不是 HTTP、MySQL、浏览器或生产验收。
- 该边界按三个维度处理：UX 保留会话历史并返回既有计费门错误语义；DX 让版本化运行时成为公司群/私聊新调用的唯一入口，避免两套计费发送路径；AX 不允许旧路径跳过默认组额度，当前归属快照仍由版本化运行时提供。不能据此宣称 Search/Fetch、资产或团队子调用已完成。

## 2026-11-09：Search/Fetch 继承父运行小组并复核发送授权

- `EnterpriseAssistantToolExecutor._execute_search_fetch` 从父运行的版本化 billing snapshot 得到 `group_id`，同值传给 Search/Fetch 预占和幂等重放校验。授权回调通过 `_current(db=..., lock_state=True)` 重验当前运行、会话权限、订阅/退款状态、小组、默认组及单调成员版本；计费服务在新预占前、提交 `provider_attempt_started_at` 发送标记前以及供应商响应后结算前调用该回调。
- Search/Fetch 的最终授权事务成功提交 `provider_attempt_started_at` 是进入在途的逻辑线性化点；数据库提交与物理 socket 写入之间没有跨网络锁。提交前改组则拒绝；提交后改组不撤回本次调用，reservation 继续绑定原组；响应后的权限复验失败则保持 `unknown` 待核对，不迁移或释放原组账单。
- 新增公司群和私聊两类 A→B→A 回归：预占后用独立事务调用真实组织服务将默认组从 A 改至 B 再改回 A，发送前当前授权因单调版本变化拒绝；验证没有 HTTP、原组 reservation 以 `not_sent` 释放、最终默认组仍为 A 且版本递增。ABA 用例直接组合计费服务、合成父运行快照和真实归属校验；完整 Runtime wiring 另由既有测试覆盖，但该 wiring 测试 mock 了 `_current` 与计费 service。服务、归属及 wiring 定向组合 **34 项通过**。这次 ABA 用例在 SQLite/mock transport；没有用 MySQL RR 验证并发锁行为，也没有真实 HTTP/供应商账单。公司群/私聊的新运行总门仍关闭，不代表功能可售或线上启用。
- 三个维度：UX 在发送前变化时阻止旧组请求，在途请求不被静默转组；DX 复用父运行授权回调和 Search/Fetch 账本服务；AX 以冻结 payer group 校验 reservation/重放并留住 unknown 证据。资产和团队的单独验证及状态差异见下一节。

## 2026-11-09：发布资产与 Agent 团队继承冻结小组

- 发布资产子调用经 `_billing_scope` 使用父 `EnterpriseAssistantRun` 的冻结 `billing_group_id`，预占与 `before_stream_send` 当前授权均通过 `_validated_billing_group` 校验单调默认组版本；成员计费后续仍查同一成员/小组额度。企业 Agent 团队通过 `_task_billing_scope` 冻结父运行组，`attempt_guard`、`on_reserved` 与 `send_guard` 均经 `_lock_live_context`→`billing_group.validate` 复验，再校验 request reservation 仍属该组。
- 新增资产公司群和私聊两类 A→B→A 回归：真实组织服务在子调用预占后、流式发送授权前独立提交组 A→B→A。父运行检查拒绝，mock provider 零调用，reservation 仍记录冻结 A 组；通用 Responses 流式闸把预占标记为 `unknown` 且无 provider attempt marker，资产调用也立即转为 `unknown`，不输出子调用结果。该状态保持积分冻结并阻止重试，不自动记账或释放；按既定财务流程需 C4 双人凭证审查，不能因本地 mock 观察到未调用就跳过审计。
- 新增团队公司群 A→B→A 回归：实际 `claim_task`/`metered_team_call`/发送守卫在独立事务组变更后复核父运行，provider callable 未执行；reservation 以原 A 组记为 `released/not_sent`，团队追加 `billing.not_sent` 事件，成员计费归属版本从 5 单调递增到 7。
- 资产调用专项文件 **21 项通过**，团队运行服务专项文件 **48 项通过**；此为本阶段的 SQLite/模拟 provider 结果，后续 MySQL RR 发送边界见本文末尾专项。团队 `send_guard` 为保持现有取消/撤权语义，会持运行、组织和团队授权行直至同步 provider callable 返回；企业内相关操作可等待该调用结束。未改变此锁序，本轮不声称其吞吐或长时调用体验已验收。
- UX/DX/AX：UX 发送前改组即不外发；团队错误可明确释放未发送预占，资产未知预占需双人核对，避免错误扣费但会暂时占住额度。DX 复用统一父归属校验和现有 C4 核对流程，不新增并行归属源。AX 账单与运行都保留冻结组、单调版本和 attempt 证据；不以旧权限快照执行或自动释放未知用量。
- 企业群/私聊跨会话计费总门仍为 `_CROSS_SCOPE_ATTRIBUTION_VERIFIED = False`。本段是资产/团队 MySQL RR 回归补充前的阶段记录；其后新增测试见本文末尾。provider 实际送达、撤权/企业状态全部 ABA、真实供应商费用和生产验收仍未覆盖。

## 2026-11-09：企业群聊权限与团队锁序 MySQL 复验（历史基线）

- 修正锁序测试数据：只让第一条会话消息显式 `@小菱`，第二条仍是普通消息，避免测试本身生成同级竞争指令并触发预期的权限优先级拒绝。权限冲突仍由 authority 专项测试覆盖，锁序文件只检查授权锁顺序和并发行为。
- 在一次性 MySQL 8.0.45 容器中从空库走完整建库链至唯一 Alembic head 119，再执行聊天权限、助手澄清、小组澄清、群共享锁、团队锁序五个 MySQL 文件：**42 passed、1 strict xfailed、0 failed**（27.03 秒，8 条依赖弃用警告）。隔离容器已删除。strict xfail 是既有明确标注的预期失败，未以 `--runxfail` 改写结果。
- 随后的企业授权共享锁复验已替换此处仍有 strict xfail 的状态；最新结果见下节。此处仍用于记录测试夹具修正后的中间基线。以上均为隔离 MySQL 合成数据，不代表真实浏览器、生产数据库、供应商或支付渠道验收；企业群/私聊跨空间计费门仍关闭。

## 2026-11-09：企业授权共享锁并发复验

- 真实角色快照对企业状态使用共享当前读并持有到受保护事务结束。组织成员权限变更、企业停用和退款等排他写事务仍需企业排他锁，因此不能越过在途授权；不同成员的锁定读可以并行。`test_live_team_authorization_does_not_serialize_independent_members` 已从严格预期失败改为必须通过的竞争断言。
- 一次性 MySQL 8.0.45 从空库迁移到唯一 head 119 后，企业聊天权限、助手/团队澄清、群共享锁、团队锁序、发送/退款 HTTP 探针和计费归属版本七个测试文件组合 **58 passed、0 failed**（42.05 秒，42 条弃用警告）。`performance_schema` 实测独立成员授权并行，成员撤权/小组停用/企业写入等待；本地 HTTP 收到请求时锁已释放，账本未知用量仍保持 `unknown` 并冻结。新增 MySQL RR A→B→A 测试确认携带旧成员版本的计费归属快照，即使旧事务先前读到 A 组，也会因单调归属版本变化在 `billing_group.validate` 中被拒绝；该测试止于账本授权校验，不是完整 Search/Fetch、资产或团队供应商发送链。临时容器已删除。
- 定向 SQLite 服务回归 **90 passed、2 warnings**；这组 MySQL 样本使用合成数据和测试计费目录/部分业务桩，不是实际供应商或生产负载。此段为当时阶段状态：Search/Fetch 的发送前 A→B→A 随后已在下面“Search/Fetch 默认小组 A→B→A 与钱包锁范围复验”通过；资产与团队的 MySQL RR A→B→A、真实供应商账单、真实浏览器和生产验收仍待完成。

## 2026-11-09：Search/Fetch 默认小组 A→B→A 与钱包锁范围复验

- 在一次性 MySQL 8.0.45 中从 `init.sql → seed.sql → Alembic head 119` 执行 `tests/test_mysql_search_fetch_replay.py`，最终 **6 passed、0 failed**。除四条既有账本/重放/并发用例外，新增公司群 Search、Fetch 两条用例：建立真实企业、小组、成员、公司会话，并由真实 `billing_group.capture` 生成冻结归属快照；父运行对象是 `SimpleNamespace` 测试快照，不是持久化 `EnterpriseAssistantRun`，也未执行完整 Runtime executor wiring。随后执行实际 `execute_tool`，首轮授权后真实提交 reservation，再用组织服务在独立 MySQL 事务中把默认组 A→B→A；第二次授权通过实际 `billing_group.validate` 拒绝，传输层零请求；检查 reservation 归属仍是 A、状态为 `released/not_sent`、发送标记为空、批次恢复余额，成员版本增加 2。整个环境只使用合成数据及 HTTP mock。
- 首次完整文件复跑失败在既有的“不同企业并行 Search”用例。同步线程屏障单独重现后，读取 MySQL `performance_schema.data_lock_waits`，看到企业 2 的 `billing_credit_batch` 锁定查询等待另一钱包的索引记录。最初确认带过期 OR 条件的锁定读采用了主键扫描；即使强制使用既有 `(wallet_id, expires_at)` 索引，RR 范围锁仍等待相邻钱包。最终锁定读取改为只以 `wallet_id` 精确查询并固定钱包前缀索引；读取后在应用层滤除过期批次。并行用例在两个事务均持有预插入锁且同时到达 reservation INSERT 屏障时读取 `performance_schema.data_lock_waits`，该时点 `billing_credit_batch` 待锁数为 **0**；两笔请求随后均完成。此断言验证屏障采样点没有该表的等待，不外推为所有时刻都不存在任何短暂锁等待。修复后并行用例和所有新旧模块用例 6/6 通过。
- `test_billing_ledger_service.py`、`test_billing_tool_reservations.py`、`test_billing_search_fetch_service.py` 与 `test_billing_metered_call.py` 合计 **59 passed**；目标 Ruff 通过。初次 A→B→A 夹具因没有将合成员工加入企业，被组织服务正确拒绝；修正夹具后专项通过。全模块初跑的并发失败已按上文说明复现与修复，没有计为通过。
- 本次仅覆盖 Search/Fetch 已发标记前的组织归属变化和钱包锁竞争；没有覆盖 provider 收到的真实请求/账单、资产和团队的 MySQL RR 发送栅栏、多账号浏览器或生产数据库。企业群/私聊跨会话计费门仍为关闭，`_CROSS_SCOPE_ATTRIBUTION_VERIFIED` 不变。

## 2026-11-09：发布资产与 Agent 团队默认小组 MySQL RR 发送复验

- 使用一次性 MySQL 8.0.45，从 `init.sql → seed.sql → Alembic head 119_chat_message_authority` 建库；新增测试与既有团队锁序测试合计 **10 passed、0 failed**。命令：`cd backend && PRISM_FRESH_CHAIN_MYSQL_URL=<一次性空 MySQL 回环地址> PRISM_FRESH_CHAIN_REQUIRED=1 .venv/bin/pytest -q -o addopts='' --tb=short tests/test_mysql_enterprise_asset_billing_group.py tests/test_mysql_enterprise_group_shared_lock.py`。复跑含资产积分批次和成员/小组额度双重冻结断言。夹具在结束时删除自建 `code_review` schema；专用一次性容器随后已停止并移除。
- 发布资产覆盖公司群、企业私聊两类真实 MySQL RR 场景：持久化 `EnterpriseAssistantRun`、runtime state、发布版本、子调用、真实 `EnterpriseAssistantToolExecutor` 与真实账本。预占提交后由独立事务通过真实组织服务把默认组 A→B→A，再调用原始 `billing_runtime_gate.before_stream_send`；当前归属版本变化使发送失败，provider 零调用。reservation 与资产 invocation 保持 `unknown`、发送标记为空、子调用输出为空，额度继续冻结，必须进入 C4 双人凭证审查；这避免把“本地替身未观察到调用”错误升级成可自动释放的供应商未送达凭证。
- 团队覆盖公司群范围的真实持久化运行、`claim_task`、`metered_team_call`、reservation 和 `send_guard`。reservation 提交后默认组发生 A→B→A，实际发送守卫重新检查父运行并拒绝；provider callable 零调用。该同步守卫能证明发送函数未执行，因此 reservation 以原 A 组记为 `released/not_sent`，积分批次余额和成员额度已释放，并写入 `billing.not_sent` 团队事件。不得把资产与团队状态合并：两者使用不同的发送适配器和可验证证据。
- 定向 MySQL Ruff 检查通过；运行时未调用真实网络、模型供应商或支付渠道，仅使用合成企业、测试费率和 provider 替身。资产/团队的本地 MySQL RR 发送栅栏已覆盖，真实 HTTP 到达/供应商账单、长时间持锁的用户体验和容量、生产数据库/恢复/发布及真实浏览器账号仍待验收；跨会话计费总门保持关闭。
- UX/DX/AX：UX 在当前发送授权提交前发现组版本变化就不外发；资产未知账单显示为待审计冻结，团队有明确未发送证据时及时退回额度。DX 复用默认组单调版本、父运行归属校验及现有 C4 流程，不增添第二套计费范围来源。AX 保留冻结 payer group、A→B→A 版本变化、发送标记和子调用状态；只有可证明未发送时才自动释放。

## 2026-11-09：权限快照与计费运行时全量复验

- 当时全量后端回归为 **11,095 passed、728 skipped、0 failed**；在本轮增加 6 项需独立 MySQL 的用例后，完整命令最新结果为 **11,095 passed、734 skipped、0 failed**（14 分 21 秒、2,494 条警告）。两次全量命令均未配置 `PRISM_FRESH_CHAIN_MYSQL_URL`，新库 MySQL 专项因此跳过；`tests/test_fresh_database_chain.py` 的既有隔离 MySQL 8.0.45 建库链结果为 `init.sql → seed.sql → head 119` **94 passed、11 warnings**，测试结束删除其 `code_review` schema。退款复核与撤权双向锁序另有独立 MySQL RR 专项 **4 项通过**。
- 首轮全量复验暴露 16 个测试失败：计费检查点测试替身未接受新增 `now` 参数；权限测试把迁移 119 的未知发送权限快照当作普通角色等级，并以旧式断言验证。已修正替身及明确的快照测试数据，加入真正同级普通成员用例，并按已定规则验证发送时高权指令在作者之后撤权仍保持优先级。随后权限、计费检查点与组长重试 **41 项通过**；再跑完整后端套件全部通过。
- 运行时代码、新迁移、部署辅助模块和本轮重点单测 Ruff 通过；目标 Python 编译、修改部署脚本 `bash -n`/ShellCheck、全量 `bash deploy/tests/test_scripts.sh`（发布绑定 41 项、故障注入 40 场景）及 `git diff --check` 通过。未运行前端全量（本轮未修改前端），未运行最新远端 CI。
- MySQL 专项最初的 cancel/reclaim 两项失败来自测试屏障在 worker 已持有父授权锁之后才暂停；调整为先建立 RR 快照、再让取消/新租约先提交，原测试意图下的两种顺序现均通过。单独复现 **2 项通过**，完整 `001→119` 专项随即 **94 项通过**。这一变化只修正竞态测试屏障，不改变生产锁序。
- 本结果仅为当前本地工作树自动化。生产仍为最近核验版本 4.1.42；没有提交、推送、部署或接触生产数据库。真实浏览器、支付商户沙箱、模型账单与生产迁移/备份恢复仍未验收。

## 2026-11-09：退款撤权竞态与 119 触发器兼容探针复验

- 企业退款 API 不再把预检得到的管理员布尔值传入账务服务。服务先锁订单和企业，再以当前锁定读复核申请人的企业角色；若请求在企业锁上等待期间管理员被降级，退款请求返回无订单语义，不创建退款单、不冻结退款额度。一次性 MySQL 8.0.45 上新撤权先提交并发用例与退款锁序/钱包竞争模块组合 **20 passed**；目标计费服务/API 单测组合 **115 passed、20 skipped**。MySQL 用例使用合成企业、订单和积分，无真实支付外呼。
- 部署状态探针现直接读取 `enterprise_chat_message` 的全部触发器，并将三个预期 `ACTION_STATEMENT` 与 119 迁移文件中的 SQL 做忽略格式与关键字大小写、保留字符串字面值的 token 比对。实际 MySQL 8.0.45 fresh-chain 测试通过：原迁移定义识别为 `complete`；保留全部保护语句但放入恒假分支后识别为 `partial`；额外 `BEFORE INSERT` 改写权限等级的触发器也识别为 `partial`。该测试结束时恢复三个原始触发器，fresh-chain 夹具删除 `code_review` schema。
- 回滚目标版本位于 119 后、数据库 schema 却仍为 119 前时，拒绝启动依赖 `sender_authority_rank` 的镜像；旧 reader 才能匹配旧 schema。独立镜像能力探针现验证 `_live_role_snapshot` 的直接调用点、未知权限分支和实际阻断异常。回滚绑定新增拒绝场景，完整部署/运维回归最终 **41 项发布绑定、40 个故障注入场景通过**。首轮运行暴露的是测试夹具漏拷贝新探针；修正夹具后完整脚本通过。
- 本次修复按 UX/DX/AX 收敛：撤权后不生成误导性的退款待办或冻结额度；退款管理员身份以锁内当前状态为唯一服务端事实，避免 API 与账务两套授权口径；小菱权限快照以迁移 SQL 实际控制流为依据，未知触发器、死分支和不兼容 reader 均失败关闭。
- 该证据只覆盖本地代码、合成业务数据与隔离 MySQL。生产仍为最近核验版本 4.1.42；本轮补丁未推送或部署，也未完成真实浏览器账号验证、支付商户沙箱、生产备份恢复演练、外部写入者盘点或生产回滚验收。

## 2026-11-09：退款授权与 119 发布兼容复核收尾

- 最终本地后端全量命令 `.venv/bin/pytest -q -o addopts='' --tb=short` 结果为 **11,095 passed、736 skipped、0 failed**（788.97 秒，2,493 条警告）。本次未设置 `PRISM_FRESH_CHAIN_MYSQL_URL`，故需独立新库的 MySQL 测试在该全量运行中跳过；退款撤权竞态、迁移 119 部署触发器探针另在一次性 MySQL 8.0.45 测试环境分别 **20 passed**、**1 passed**。MySQL 结果仅为合成数据与隔离数据库。
- `bash deploy/tests/test_scripts.sh` 通过：**41 项发布绑定、40 个故障注入场景**。相关目标 Ruff、Python 编译、Shell `bash -n`、ShellCheck `-S error`、`git diff --check` 通过；未修改前端，本轮没有重跑前端全量。
- 独立只读 diff 复核未发现 P1/P2；确认退款权限在企业锁内重验，119 部署探针核对实际列与迁移定义中的完整触发器集合，并拒绝死分支、缺失定义、未知额外触发器及不兼容镜像。复核未另行跑测试或操作生产。
- 生产只读观察：当前浏览器打开 `https://www.lijiadong.cn/login?redirect=/`，登录页显示构建版本 `v4.1.42`；没有已登录账号。本次只核实登录页版本展示，不计为真实角色、计费或企业功能验收。
- 本轮修订文档证据口径：区分 MySQL 手工元数据向量观察与 pytest 的 `complete/partial` 断言；将任务表 head 100 条目标注为历史快照；补齐本轮后端全量和部署矩阵最新结果。
- UX/DX/AX：撤权后不生成误导退款待办或冻结额度；服务端锁内当前权限是退款授权唯一事实；数据库触发器结构与运行镜像契约以可重复探针核验，遇未知情况失败关闭。以上是实现与本地/隔离 MySQL 自动化证据，不是生产验收。
- 未完成：真实角色多账号浏览器、支付宝/微信商户沙箱与资金/手续费对账、供应商真实账单与整体成本证明、生产副本迁移及备份恢复、外部写入者盘点、生产迁移/发布/回滚和发布后业务验收。生产未变更，最近核验版本仍为 4.1.42；支付销售门与企业群/私聊跨会话计费门继续关闭。

### 支持中心管理员外壳（本地候选）

- `/support` 对平台管理员与超级管理员复用管理外壳；普通用户与审查员保留原有外壳，URL、栏目查询和服务端权限不变。管理外壳保留空间切换，管理员小菱在页头仅一个入口，保留支持页及栏目上下文。
- 本地模拟 Chromium 在 1440px、390px 验证管理员支持页，以及普通用户/审查员角色页面；窄屏首次加载会让当前导航项可见，用户操作后和栏目切换不抢夺导航滚动位置。模拟账号/API 不代表真实多账号或生产验收。
- 模拟浏览器验证支持页与平台配置页双向切换后，每页仍有且仅有一个可打开的页头小菱入口；请求中的心跳写操作均由测试拦截。小菱支持页栏目上下文、角色变化、URL 查询和槽位重建等相关组件及路由测试共 134 项通过，前端构建与目标 ESLint 通过。
- 本次只处理支持中心；`/billing`、`/enterprise`、`/forum` 等其他工作区路由的外壳差异仍需分别评估。

## 2026-11-18 生产网站入口与匿名路由验收

- 生产 `https://www.lijiadong.cn` 登录页和注册页通过只读浏览器检查；未登录直达 `/admin` 会重定向至登录页并保留管理员总览返回路径。
- 未提交账号、密码、内测码或验证码；没有创建、修改生产业务数据。
- 真实管理员会话及企业 owner/组长/员工会话未取得，故未验证登录后的管理员导航、平台用量图、赠予、企业权限和群聊。`lijd1107` 不存在于当前生产 `user` 表。
- 此验收不能证明生产前端全部路由和角色功能通过；仅作为公开登录/注册入口与管理员匿名守卫的生产证据。


## 2026-11-18 支付渠道测试环境边界复核

- 生产只读健康与就绪接口当前均为 HTTP 200，版本 4.1.69，SHA 7674f8d77c9c39462e165b85a7768b5bd9dadf56。4.1.65 原提交 3c7b74e8dbd3eea3b3eb74ad423f67c0226a98e9 未改写，仍是该生产提交的祖先；已核实提交内版本文件为 4.1.65。
- 支付验收口径更正：支付宝开放平台提供沙箱环境；当前虽有固定沙箱网关实现，但没有配置并实际使用沙箱商户凭据，故不能记作支付宝沙箱通过。微信支付 APIv3 官方文档明确没有独立沙箱及测试参数；现有 mock/签名替身只能证明本地合同与状态机测试，不是微信商户沙箱。
- 用户已确认目前没有营业执照或支付宝/微信商户账号。未发起真实收款或退款，销售锁保持关闭。支付宝沙箱需准备官方开发者沙箱 AppID/密钥/公钥与隔离数据库后单独验收；微信需先以隔离的本地模拟覆盖成功、拒绝、重放和未知状态，且明确标识模拟环境，待商户开通后再进行受控小额生产交易、退款、交易/资金/手续费对账。
- 用户随后在 Safari 登录管理员并打开 /admin/operations。管理员导航壳、Token 总览、平台承担用量面板和管理副驾驶均可见；旧会话已恢复。新建管理会话进行只读连通性提示后，没有复现“平台模型调用未进入可信计费作用域”错误。平台承担面板从 815,367 Token / ¥1.737198 更新到 904,167 Token / ¥1.92729，即新增 88,800 Token、8 次模型调用、已结算成本增量 ¥0.190092；面板明确标注不扣个人或企业额度。按全任务团队规则，小菱创建 2 个本任务临时 Agent（应答与核验），二者均显示完成；没有执行审批或业务写操作。生产对话最终仍只显示“任务已派发”，未展示最终小菱汇总，因此这次只证明管理员调用与平台计费链路成功，不证明主会话团队终态收尾完整。创建临时团队与模型成本是本次测试的实际副作用，已如实记录。
- 本段为文档与外部能力口径校正，不改支付代码、生产配置、数据库或销售门；没有重跑完整测试套件。

UX/DX/AX：UX 不把模拟支付误显示成真实付款；DX 按渠道实际测试能力安排复现与验收；AX 保留环境来源标记，防止模拟回调误授生产权益。

- 4.1.76 / `3d6275e1` 已发布。首轮因磁盘达到 95% 自动回滚，清理退役镜像和构建缓存后原提交重发成功。隔离 MySQL 恢复 182 张表，迁移为 `123_admin_entitlement_token_grants`。线上审查员的新会话已完成，赠予账本结算 85,668 输入与 903 输出 Token，个人积分余额变化为 0。

- 4.1.79 候选将普通个人团队任务接入赠予额度。主对话曾完成但普通子任务报 `billing_error`，因为它走独立的团队模型入口。赠予可覆盖时个人余额为零也可调用，子任务与主会话共用真实 Token 额度。服务器隔离验证 4 项通过，含正常结算、付费账户、管理员成本与未知预占拒绝重放。生产子任务验收以实际账本为准。
