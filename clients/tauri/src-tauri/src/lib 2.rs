//! Prism 桌面壳。
//!
//! 窗口打开现有 Prism HTTPS 站点，权限与账号全部由服务端决定。壳本身只做三件事：
//! 1. 菜单栏常驻，关闭窗口不退出，重大审批仍能收到系统通知。
//! 2. 记住这台设备：把本机生成的设备令牌注入每个发往站点的请求头，
//!    服务端按账号开关决定是否凭它放行换网后的管理小菱。
//! 3. 接收网页发来的审批通知并以系统原生通知弹出。

use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    webview::PageLoadEvent,
    AppHandle, Emitter, Manager, Url, WebviewUrl, WebviewWindowBuilder,
};
use tauri_plugin_updater::UpdaterExt;

const PRISM_START: &str = "https://www.lijiadong.cn/";
const DEVICE_TOKEN_FILE: &str = "device-token";

fn allows_navigation(start: &Url, destination: &Url) -> bool {
    destination.scheme() == "https"
        && destination.origin() == start.origin()
        && destination.username().is_empty()
        && destination.password().is_none()
}

/// 读取或生成本机设备令牌。令牌只标识这台设备，不含账号信息。
fn device_token(app: &AppHandle) -> Option<String> {
    let path = app.path().app_config_dir().ok()?.join(DEVICE_TOKEN_FILE);
    if let Ok(existing) = std::fs::read_to_string(&path) {
        let trimmed = existing.trim().to_string();
        if !trimmed.is_empty() {
            return Some(trimmed);
        }
    }
    let fresh = uuid_token();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).ok()?;
    }
    std::fs::write(&path, &fresh).ok()?;
    Some(fresh)
}

fn uuid_token() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    format!("prism-device-{nanos:x}-{nanos:x}")
}

/// 只给发往 Prism 站点的请求加设备令牌头，避免把令牌泄漏到其他域名。
fn same_origin(url: &str) -> bool {
    let Ok(start) = Url::parse(PRISM_START) else { return false };
    let Ok(target) = Url::parse(url) else { return false };
    target.origin() == start.origin()
}

fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

async fn check_update(app: AppHandle) -> Result<(), String> {
    let update = app.updater().check().await.map_err(|error| error.to_string())?;
    if let Some(update) = update {
        update
            .download_and_install()
            .await
            .map_err(|error| error.to_string())?;
        app.restart();
    }
    Ok(())
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "打开 Prism", true, None::<&str>)?;
    let update = MenuItem::with_id(app, "update", "检查更新", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &update, &quit])?;
    let icon = tauri::include_image!("icons/tray.svg");
    TrayIconBuilder::new()
        .icon(icon)
        .tooltip("Prism")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => show_main(app),
            "update" => {
                let handle = app.clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(error) = check_update(handle).await {
                        let _ = error;
                    }
                });
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_main(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

/// 网页调用 `notify_approval` 时弹出系统通知；点通知回到主窗口。
#[tauri::command]
fn notify_approval(app: AppHandle, title: String, body: String) {
    use tauri_plugin_notification::NotificationExt;
    let _ = app
        .notification()
        .builder()
        .title(title)
        .body(body)
        .show();
    show_main(&app);
}

#[cfg(mobile)]
#[tauri::mobile_entry_point]
fn run_mobile() {
    run().expect("failed to run Prism");
}

pub fn run() -> tauri::Result<()> {
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_deeplink::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let handle = app.handle().clone();
            app.listen("deeplink", move |event| {
                let raw = event.payload().trim_matches('"').to_string();
                let Ok(destination) = Url::parse(&raw) else { return };
                let Ok(start) = Url::parse(PRISM_START) else { return };
                if !allows_navigation(&start, &destination) {
                    return;
                }
                if let Some(window) = handle.get_webview_window("main") {
                    let _ = window.navigate(destination);
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            });
            let start = Url::parse(PRISM_START)?;
            let token = device_token(app.handle()).unwrap_or_default();
            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(start.clone()))
                .title("Prism")
                .disable_drag_drop_handler()
                .initialization_script(&format!(
                    "Object.defineProperty(window, '__PRISM_DEVICE_TOKEN__', {{ value: '{}', writable: false }});",
                    token
                ))
                .on_navigation(move |destination| allows_navigation(&start, destination))
                .on_page_load(move |webview, payload| {
                    if payload.event() == PageLoadEvent::Finished && same_origin(payload.url().as_str()) {
                        let _ = webview.eval(&format!(
                            "window.__PRISM_DEVICE_TOKEN__ = '{}';",
                            token
                        ));
                    }
                });

            #[cfg(desktop)]
            let window = window
                .inner_size(1200.0, 800.0)
                .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny);

            window.build()?;
            build_tray(app.handle())?;
            Ok(())
        })
        .on_window_event(|window, event| {
            // 关闭窗口只是隐藏，进程留在菜单栏，审批通知仍能弹出。
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![notify_approval])
        .run(tauri::generate_context!())
}

#[cfg(test)]
mod navigation_tests;
