# 待验收项

- 官网真账号操作由用户暂停，剩余实际身份、论坛三项、企业开通及资金动作需要在允许后核验。支付宝沙箱联调沿用当前暂缓决定。
- Windows、Android、iOS 和 iPadOS 安装包还需对应构建与签名环境。macOS ARM64 测试安装包已完成构建和安装复制检查，客户端真实启动与正式签名待验收。Linux 已在隔离环境验证登录页加载及支付链接的手工复制。系统浏览器交接、真实登录和渠道付款待验收。
- 隔离接口回归与逐页业务结果继续按实际覆盖记录。应用端安装资源、身份拒绝矩阵和数据库主链的证据各自保留。
- Windows 原生包仍缺 Windows 构建机或配齐 MSVC SDK、LLD 和 NSIS 的独立 Linux 构建器。Android 的 JDK、Tauri CLI、Rust ARM64 目标和 Gradle 已准备并验证。官方 SDK、NDK 安装等待首次许可确认，待构建调试 APK。Apple Silicon Mac 已用临时 Rust、Tauri CLI 和现有 Command Line Tools 生成测试 DMG。iPhone 与 iPad 缺完整 Xcode 和模拟器。正式分发按渠道配置签名。 [Tauri 平台前置条件](https://v2.tauri.app/start/prerequisites/)
- 4.9.7 候选在 Orca 48.1 验证快、中、慢读及减少动效，在 Orca 43.1 补验慢读。正式资源已抽验快读及慢读后的标题导航。查单返回和保存焦点已有 Chromium 键盘证据。VoiceOver、NVDA 和其他平台指针焦点待验收。
