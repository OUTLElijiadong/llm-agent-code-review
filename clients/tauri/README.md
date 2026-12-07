# Prism 桌面客户端

Prism 在当前电脑直接登录。打开本地项目后，可浏览源码、差异和本机审查报告。小菱、账户、任务、内存和模型选项在同一窗口打开。界面资源随安装包交付。原生端使用当前账号访问 Prism 的授权接口。

当前版本：`0.27.16`。macOS 客户端关闭窗口后隐藏到菜单栏继续接收重大审批通知；管理小菱支持微信扫码绑定二维码，并可在对话中直接显示二维码图片。

## 构建本机 macOS DMG（网页直链分发）

```bash
clients/tauri/build-macos-dmg.sh
```

脚本会生成 `Prism-0.27.16-macOS-arm64.dmg`，校验临时签名后复制到
`frontend/public/downloads/`，同时写入 `latest-macos.json`（版本、SHA-256、大小、最低系统版本）。
网页入口为 `/download`，生产 Nginx 的 `/downloads/` 不经过 SPA fallback。
正式对外分发时改用 `build-macos-signed.sh` 配置 Developer ID 与 Apple 公证。

## 构建 Linux x86_64 软件包

```bash
clients/tauri/build-linux.sh "$(mktemp -d)"
```

在装有 Docker 的 Linux x86_64 构建机执行。脚本用 Debian 12 构建镜像，在独立目录验证导航和本地工作区后生成 `.deb` 和 `SHA256SUMS`。构建使用应用自带的 Prism 图标。依赖下载慢时，可以用 `PRISM_DEBIAN_ARCHIVE_HOST` 指定支持 Debian 正式及安全更新归档的 HTTPS 镜像，APT 会按镜像内的 Debian keyring 验签。

## 构建 Windows x64 NSIS 测试安装包

从服务器构建候选执行。默认镜像可列出缺件。实际构建时用 `PRISM_WINDOWS_BUILDER_IMAGE` 指定已经准备好的本地 Linux amd64 镜像。

```bash
clients/tauri/build-windows.sh --check
PRISM_WINDOWS_BUILDER_IMAGE=prism-tauri-builder:windows-x64 \
  clients/tauri/build-windows.sh /var/tmp/prism-windows-0.4.0
```

镜像需要 Tauri CLI 2.12.6、Rust 的 `x86_64-pc-windows-msvc` 目标、与 `Cargo.lock` 匹配的缓存、LLVM/LLD、`cargo-xwin` 和完整 Unicode NSIS 工具及插件。由有相应使用权的构建者预备 MSVC CRT 与 Windows SDK，放在镜像的 `XWIN_CACHE_DIR`（默认 `/opt/prism-windows/xwin`）。将 Tauri 公共 NSIS 插件 0.5.3 放在镜像的 `$XDG_CACHE_HOME/tauri/NSIS/Plugins/x86-unicode/additional/nsis_tauri_utils.dll`（默认缓存根 `/opt/prism-windows/cache`）。镜像中的工具与缓存须可供调用者 UID 使用。

脚本使用无外网容器和只读源码挂载，向项目之外的新目录输出 `*_x64-setup.exe` 及 `SHA256SUMS`。Windows 平台使用由 Prism 原图生成的 6 尺寸 ICO。首次安装需要 Windows 10/11 的 WebView2 运行时。系统缺少 WebView2 时，安装器会联网从 Microsoft 安装。仍需在 Windows 10/11 验证安装和同窗交互。公开正式发行的签名需在授权环境另行处理。

[Tauri Windows 安装包](https://v2.tauri.app/distribute/windows-installer/) · [cargo-xwin 离线缓存](https://github.com/rust-cross/cargo-xwin#pre-caching-for-offline-builds)

## 品牌资源

界面字标使用 `workspace/prism-mark.svg`，功能图标以稳定名称引用 `workspace/ui-icons.svg` 中的 20 个符号。启动图标母版为 `src-tauri/assets/prism-appicon.svg`。改动母版时同步导出 1024 像素 PNG、Mac ICNS 和 Windows ICO。macOS 构建会按 `tauri.macos.conf.json` 直接打包已生成的 ICNS。

## 构建 macOS ARM64 测试安装包

在有 Tauri CLI 和 Apple Silicon Rust 目标的 Mac 执行。构建环境使用隔离副本，安装后的应用开发签名用于本机测试。对外分发前核对签名、下载制品和安装回执。

```bash
cd clients/tauri
mkdir -p src-tauri/icons
cp src-tauri/assets/prism.png src-tauri/icons/icon.png
cargo test --manifest-path src-tauri/Cargo.toml --release --locked --features custom-protocol
tauri build --bundles dmg --config '{"bundle":{"macOS":{"signingIdentity":"-"}}}' --ci --target aarch64-apple-darwin -- --locked
```

## 本机工作区

- 选择工作目录后，显示真实目录和文件规模。支持文件定位、选区复制、本机规则以及部分文件的差异预览和保存独立副本。
- 大目录可点「显示更多文件」继续浏览。点击本地报告的行号可以回到文件，选择「问小菱」会将发现追加到对话草稿。编辑并应用修改后，可复查当前文件；模型复查沿用原有确认流程。旧报告会提示核对项目，当前源码与报告不匹配时只打开文件并提示复查。
- 在成员小菱的「协作设置」展开阵容，点「选择云端源码」选项目和文本文件，再填审查目标。提交前可以更换或移除文件。团队卡片按主站回执显示当前进度，插话会显示实际收到补充说明的待执行任务数。重开会话可回看原团队。
- 本机规则在安装包自带的 WebAssembly 沙箱运行，限制输入、内存、执行指令和结果。完整报告留在本机。从报告浮层可导出仅含标题、规则和行号的托管文件，上传由 Prism 网页单独确认。
- 登录当前账号即可在本机打开项目，任务动态展示本地执行记录。
- 模型辅助在用户确认后读取所选文本。支持 Prism 主站、本机 Ollama 和第三方 HTTPS。共享 Agent 使用经过核对的公开版本，配置只参与本次审查。

维护固定规则时，用安装了 `wasm32-unknown-unknown` 目标的 Rust 执行 `clients/tauri/sandbox/build-rules.sh`，再用 `--check` 比对包内规则。

软件包和应用更新各自按平台校验。移动端从 [iPhone 和 iPad](../ios/README.md) 或 Android 工程构建。

### Mac 账户与网页内容核对

在欢迎页直接输入账号和密码；注册也在当前窗口完成。账号登录使用主站，凭证保存在原生进程中；关闭应用需要重新登录。现有主站采用单会话策略，新登录可能使同一账号的旧网页登录失效。企业派单和其他设备授权操作另需设备配对。本机试装使用临时签名，打包参数可加 `--config '{"bundle":{"macOS":{"signingIdentity":"-"}}}'`，随后对 DMG 中的应用执行 `codesign --verify --deep --strict`。

原生端验收以 [DMG 与微信功能验收标准](../../docs/原生客户端/DMG与微信功能验收标准.md) 为准；版本号唯一来源是 `src-tauri/Cargo.toml`。原 `check-mac-parity.mjs` 对照脚本已停止维护，不再作为发布门禁。
