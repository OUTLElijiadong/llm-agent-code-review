# macOS 原生客户端交付与验收标准

本文对应 Prism 完整原生客户端 `0.27.10`（Tauri 2 + Rust + 内置本地 workspace），不包含旧的网页 WebView 壳。目标是本机可用、网页可下载、不上架 App Store。

## 0. 本次交付物

| 交付物 | 路径/位置 | 验收标准 |
|---|---|---|
| macOS DMG | `frontend/public/downloads/Prism-0.27.10-macOS-arm64.dmg` | 可挂载、可拖入 Applications、可启动 |
| 版本清单 | `frontend/public/downloads/latest-macos.json` | 版本、架构、大小、SHA-256、最低系统版本与实际文件一致 |
| 网页下载页 | `/download` | 公网/内网均可访问；显示版本、大小、SHA-256、安装步骤 |
| 下载入口 | 登录页底部、已登录用户菜单 | 点击进入 `/download` |
| 原生菜单栏 | `src-tauri/src/workspace_window.rs` | 关闭窗口隐藏到菜单栏，托盘可重新打开/退出 |
| 微信扫码绑定 | 管理小菱对话、AutoLoop 配置区 | 最高管理员可生成二维码；手机可打开一次性绑定页；绑定后密钥加密落库 |
| 对话图片 | `workspace/prism-assistant-rich.js` | 小菱回复可渲染本地二维码图片，不依赖外部图片服务 |

## 1. DMG 打包

### 实现要求

- 工程必须是 `clients/tauri` 下的完整原生工程，`src-tauri/Cargo.toml` 版本与发布版本一致（当前 `0.27.10`）。
- Apple Silicon 构建机执行，产出 `aarch64` DMG；Intel 需另切 `x86_64-apple-darwin` 目标。
- 本机内部分发使用临时签名（`signingIdentity: "-"`），不上架 App Store。
- DMG 内必须包含 `Prism.app` 与 `Applications` 快捷方式；挂载后可直接拖入。
- 构建后必须执行 `codesign --verify --deep --strict`；对外分发必须使用 Developer ID 签名 + Apple 公证 + stapler。
- 构建脚本不得把 `target/`、临时挂载卷或私钥写入仓库。
- 发布文件命名固定：`Prism-<version>-macOS-<arch>.dmg`。

### 交付命令

```bash
cd clients/tauri
./build-macos-dmg.sh          # 本机临时签名 + 网页下载目录
./build-macos-signed.sh       # 有 Apple 证书时正式签名/公证
```

### 验收清单

- [ ] `hdiutil attach -readonly` 成功，卷内存在 `Prism.app` 与 `Applications`。
- [ ] `codesign --verify --deep --strict /Volumes/Prism/Prism.app` 通过。
- [ ] 从 DMG 复制到 `/Applications` 后可启动，进程名 `prism-client`。
- [ ] 首次启动可登录，能打开本地项目并看到小菱入口。
- [ ] 关闭窗口后进程仍在，菜单栏图标可重新打开窗口。
- [ ] `shasum -a 256` 与 `latest-macos.json.sha256` 完全一致。
- [ ] DMG 未上架 App Store；未公证包在页面明确提示“右键打开”。

## 2. 网页端下载

### 实现要求

- 公开路由 `/download` 不要求登录；登录页与已登录用户菜单均有入口。
- 静态文件放在 `frontend/public/downloads/`，构建后随 `dist` 发布。
- Nginx 必须为 `/downloads/` 配置独立 `location`，直接返回文件，不能回退 `index.html`。
- 至少支持 DMG 的 `application/x-apple-diskimage` 或 `application/octet-stream`，并设置短缓存。
- 页面从 `latest-macos.json` 读取版本和 SHA-256；清单失败时使用内置兜底版本，不阻塞下载。
- 页面必须展示：版本、架构、文件大小、最低 macOS 版本、SHA-256、安装步骤、未公证提示。
- 下载按钮使用直链，不经过需要登录的 API。

### 验收清单

- [ ] `GET /download` 返回下载页（HTTP 200）。
- [ ] `GET /downloads/latest-macos.json` 返回 JSON，字段与文件一致。
- [ ] `GET /downloads/Prism-0.27.10-macOS-arm64.dmg` 返回文件，非 `index.html`。
- [ ] 断网或清单 404 时页面仍可显示兜底下载按钮。
- [ ] 复制 SHA-256 按钮可用；终端校验结果一致。

## 3. 管理小菱微信二维码配置

### 实现要求

- 仅最高管理员可调用；普通管理员/成员返回 403。
- 后端 `POST /api/admin/autoloop/wechat/bind-qr` 生成一次性会话，TTL 10 分钟。
- 绑定链接使用公网根地址 `SECOPS_PUBLIC_BASE_URL`；未配置时明确报错，不生成无效二维码。
- 二维码由 Web/原生客户端本地渲染，绑定令牌不得发往 `api.qrserver.com` 等外部图片服务。
- 手机扫码打开 `/api/public/wechat-bind/{token}`，提交 provider + Webhook/Token。
- 提交成功后写入 MySQL `system_config`，密钥加密；二维码标记 `used`，重复提交必须失败。
- 原生客户端管理小菱对话输入“绑定微信/微信推送/二维码”时，直接返回二维码图片；AutoLoop 配置区另有“微信扫码绑定”按钮。

### 验收清单

- [ ] 普通管理员调用绑定接口返回 403。
- [ ] 最高管理员对话输入“绑定微信”后，对话框出现二维码图片和绑定链接。
- [ ] 手机扫码可打开绑定页；提交合法 Webhook 显示成功。
- [ ] 数据库 `system_config` 中微信 target 为密文，不含原始 Token。
- [ ] 同一二维码第二次提交失败；超过 10 分钟提交失败。
- [ ] 绑定后 AutoLoop 状态显示 `wechat_push.enabled=true` 和脱敏 target。

## 4. 小菱对话发送图片

### 实现要求

- Web 管理小菱：保留用户图片上传（PNG/JPEG/GIF/WebP，≤4 张、单张 ≤1.5MB），助手消息支持 `images` 渲染。
- 原生小菱：合成消息支持 `images: string[]`，仅接受 `data:image/(png|jpeg|webp|svg+xml);base64,...`，最多渲染 4 张。
- 原生二维码由 Rust `qrcode` 本地生成 SVG data URI，经 CSP 允许的 `img-src 'self' data:` 显示。
- 不允许直接渲染任意外部 URL 图片；不得把绑定令牌写入日志。
- 图片气泡需自适应宽度，二维码完整显示不裁剪。

### 验收清单

- [ ] 原生对话输入“绑定微信”，二维码图片完整显示且可扫码。
- [ ] 图片在消息流中按回复顺序出现，刷新/重新打开会话不重复、不错位。
- [ ] 非法图片 MIME/超长 data URI 不渲染。
- [ ] Web 管理小菱上传图片后，消息缩略图正常显示。
- [ ] 图片渲染不影响文字、工具调用时间线和审批卡片布局。

## 5. 发布流程

1. 后端迁移到最新 Alembic 版本；配置 `SECOPS_PUBLIC_BASE_URL=https://www.lijiadong.cn`。
2. 执行 `cd clients/tauri && ./build-macos-dmg.sh`，生成 DMG 与 `latest-macos.json`。
3. 执行 `cd frontend && npm run build`，确认 `dist/downloads/` 包含 DMG 与清单。
4. 部署前端镜像；确认 Nginx `/downloads/` 独立 location 生效。
5. 用 `hdiutil attach`、`codesign --verify`、实际启动完成安装验收。
6. 页面打开 `/download`，核对版本、大小、SHA-256 与下载文件一致。
7. 用最高管理员账号完成一次真实扫码绑定和一次“绑定微信”对话验收。
8. 对外分发前替换临时签名，执行 `build-macos-signed.sh` 并核对公证票据。

## 6. 本次实测结果

| 项目 | 结果 |
|---|---|
| 原生客户端版本 | `0.27.10`，Bundle ID `cn.lijiadong.prism` |
| DMG | `Prism-0.27.10-macOS-arm64.dmg`，8,561,128 字节 |
| SHA-256 | `1ce9e20712a3101abf4dc80103b5bb5c68cf263a255e3a7651e82da3b8c2c607` |
| 签名 | ad-hoc 临时签名，`codesign --verify --deep --strict` 通过 |
| 安装启动 | 已从 DMG 复制并实际启动 `prism-client` |
| 原生 Rust 测试 | 261 passed, 4 ignored |
| 后端测试 | 以本次 4.10.8 回归结果为准 |
| 前端构建 | `npm run build` 通过 |
| 网页下载 | `/download`、`latest-macos.json`、DMG 直链本地预览均 200 |

## 7. 本次问题修复

### 7.1 客户端 403「来源 IP 不在管理小菱的访问白名单内」

- 原生客户端首次调用管理小菱前自动执行 `GET /api/copilot-security/devices`、登记本机并开启账号设备记忆。
- 设备令牌保存到应用配置目录 `trusted-device.json`，后续每次 `/api/agent-responses/stream` 都携带 `x-prism-device`。
- 令牌被网页安全中心移除后，原生端会通过 `/api/copilot-security/devices/verify` 发现并重新登记，不再持续 403。
- 账号面板新增「记住这台设备」开关；关闭后服务端重新按 IP 白名单校验，开关按个人账号独立。

### 7.2 原生客户端批准执行显示密码错误

- 根因：`change_own_password` 被当成普通写工具进入审批，批准时把模型生成的旧密码提交给后端，返回「旧密码错误」。
- 修复：运行时在批准 `change_own_password` 前直接终止，提示使用「账户 → 修改密码」表单，不再执行错误凭据。
- 原生审批请求现在检查 HTTP 状态并展示后端真实错误，不再被误判为登录/密码问题。

### 7.3 一键审批与自动审批

- 原生审批抽屉新增「一键通过全部 N 项」，调用 `/api/admin/approvals/bulk/approve`。
- 非核心生产数据删除/修改事项全部自动审批；高风险事项自动派 `code_reviewer` 子 Agent 复核。
- 只有生产数据删除/修改、服务器运维、全局权限等受保护操作保留最高管理员人工审批。

### 7.4 管理员与代码端分离

- 原生侧边栏对 `admin/super_admin` 隐藏本地源码审查、云端项目、审查任务、报告、问题追踪、安全中心代码入口。
- 管理员小菱强制固定为「管理小菱 · 仅管理面」，移除代码会话切换。
- 后端继续以 `require_code_user` 拒绝管理员访问代码工作区接口。

## 8. 当前限制

- 本机构建使用临时签名（ad-hoc），未使用 Apple Developer ID，未公证；对外公开分发前必须补齐证书与公证。
- 本机 DMG 仅验证 Apple Silicon；Intel 包需在 x86_64 构建机单独产出。
- 微信扫码绑定页依赖公网 `SECOPS_PUBLIC_BASE_URL` 可访问；内网部署需配置内网可访问根地址。
- 当前仓库没有 Apple 证书与公证凭据，正式签名脚本已提供但未在本机执行。
