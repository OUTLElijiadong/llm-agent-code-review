# Prism 桌面客户端原型

客户端打开现有 Prism HTTPS 站点，使用同一套 Vue 界面和服务端账号权限。软件包版本从 `0.1.0` 起单独管理，打开后的站点版本以网页信息为准。

## 构建 Linux x86_64 软件包

```bash
clients/tauri/build-linux.sh "$(mktemp -d)"
```

在装有 Docker 的 Linux x86_64 构建机执行。脚本用 Debian 12 构建镜像，在独立目录运行导航规则单测并生成 `.deb` 和 `SHA256SUMS`。构建使用 `frontend/public/icons/prism-512.png`，共享站点图标。依赖下载慢时，可以用 `PRISM_DEBIAN_ARCHIVE_HOST` 指定支持 Debian 正式及安全更新归档的 HTTPS 镜像，APT 会按镜像内的 Debian keyring 验签。

## macOS ARM64 测试安装包

基于站点发布提交 `97cbf93959ddf21657e463948f4156ee1eb1a6ed`，用 Rust 1.100.0 和 Tauri CLI 2.12.6 在 Apple Silicon Mac 的隔离目录构建。客户端版本为 `0.1.0`，最低系统版本声明为 macOS 11.0。

`Prism-0.1.0-macOS-arm64-test.dmg` 有 2,591,484 字节，SHA-256 为 `c807ee1a91deee0b1e48290ccd7a60f1880bfb01aad2c3e1c73d2d8b4e4060eb`。镜像校验、临时签名校验和两个导航测试通过。安装到 `/Applications/Prism.app` 后实际启动，应用窗口显示官网登录页和表单控件。目标为 GitHub 测试包，登录提交和业务操作仍待独立验收。

[下载 Apple Silicon 0.1.0 测试包](https://github.com/OUTLElijiadong/prism-downloads/releases/tag/v0.1.0-test.1)。独立下载仓库只上传此 DMG，匿名下载与本机安装验证制品一致。

## 试用范围

- 窗口内可在 `https://www.lijiadong.cn` 的站内路由导航。原型拒绝弹出窗口，跨站支付和外链暂用普通浏览器。支付页面的复制操作遇到剪贴板限制时，可在原订单弹窗手动复制链接。站内登录使用客户端自己的 WebView 数据，首次打开需登录。
- 壳没有原生插件、远程能力授权和本机 HTTP 服务。网页调用站点原有 HTTPS API。
- Linux 构建使用 Debian 12 的 WebKitGTK 4.1。Windows 可复用桌面壳源码，安装包仍需对应工具链和签名验收。Android、iOS 与 iPadOS 先使用同一站点的 Web App 路径。Tauri 的新窗口处理在移动端暂不可用，移动壳需单独核对系统行为。

## 安装 Web App

| 系统 | 入口 |
| --- | --- |
| macOS | Safari 访问官网，使用「文件 → 添加到程序坞」 |
| Windows、Linux | 支持 Web App 安装的 Chromium 浏览器，使用浏览器菜单安装网站 |
| Android | Chrome 访问官网，使用「添加到主屏幕」或「安装」 |
| iPhone、iPad | Safari 的分享菜单中选择「添加到主屏幕」 |

优先从 `https://www.lijiadong.cn` 安装。登录状态按系统客户端保存，业务数据会同步到同一个 Prism 服务。账号会话策略依然适用。

[Chrome 官网安装说明](https://web.dev/articles/install-criteria) · [Safari Web App](https://developer.apple.com/videos/play/wwdc2023/10120/)

## 共用启动入口

桌面入口从 Rust 库启动，移动端构建可复用同一 HTTPS 来源和站内导航校验。窗口尺寸及新窗口处理仍在桌面分支。最新共享入口已完成 Linux x86_64 离线构建、导航测试及隔离安装。Android 需要 SDK、NDK 和 Gradle。iPhone 与 iPad 需要 macOS 和 Xcode；各移动端生成的原生工程、签名和启动行为仍待验收。
