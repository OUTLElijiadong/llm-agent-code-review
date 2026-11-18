# 最终交付：管理员小菱平台计费作用域

## 交付状态

- 平台管理员赠予个人审查员权益、企业套餐、Token 补贴和平台成本记录已在 4.1.67 发布；本次 4.1.68 修复企业订阅状态查询漏导入 `Enterprise`。
- 生产版本 `4.1.68`，SHA `5f831685ad231289a439ff2f422f911feedcf83f`，Alembic `123_admin_entitlement_token_grants`。生产 Backend/Frontend/decoy healthy，本机与公网 health/ready 与发布账本一致；两个外部 executor 已恢复。
- 约 1.1 GB 发布前 SQL 备份校验通过，隔离恢复 182 张表。

## 验证结论

- 前端 Vitest 全量命令退出码 0；前后端/decoy 构建和部署脚本通过。
- 后端全量仅执行一轮：11,414 passed、842 skipped、362 failed、32 errors。企业授权故障由缺少 `Enterprise` 导入触发；原 32 个 error 用例修复后定点 32 passed。另对报告中的 4 个 Nginx 用例定点得到 4 passed。
- 后端全量仍未通过；其余失败没有逐项分诊，且未按用户要求重跑全量。因此这是已发布的修复版本和局部回归证据，不是全量测试全绿。

## 未完成

- 真实登录平台管理员浏览器中的赠予/撤销业务验收。
- 后端其余 362 个失败的归因与必要定点修复。
- GitHub push（服务器无可用 HTTPS 凭据，SSH host key 未信任）。
- 支付宝/微信商户资质、沙箱与真实收款，以及模型成本/商业盈亏验收；销售门保持关闭。

详细过程、测试计数与发布证据见[验收记录](ACCEPTANCE_管理员小菱平台计费作用域.md)。
