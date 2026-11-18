# 小菱上下文折叠设计

```mermaid
flowchart LR
    A[读取完整会话账本] --> B[计算输入预算和保护区]
    B --> C[折叠旧工具结果]
    C --> D[复用摘要并处理新增来源]
    D --> E[按预算投影最早历史]
    E --> F[发送 Responses 请求]
    A --> G[保留账户的原始历史]
```

Responses 运行时计算阶段、上下文来源和模型请求。数据库检查点保存摘要指纹、来源和阶段，原始消息仍由追加式会话账本保存。摘要命中已核验指纹时复用已摘要的分块，发生变更时只提交变化分块。代理权限仍由原有工具层判断。

DeepSeek Responses 的上下文管理参数当前不生效，平台继续构造完整合法的输入投影。[DeepSeek Responses 文档](https://api-docs.deepseek.com/guides/responses_api/)
