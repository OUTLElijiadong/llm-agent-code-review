//! 原生客户端设备记忆。
//!
//! 管理小菱的 IP 白名单只认账号已登记的设备。这里在登录后自动登记当前
//! 安装实例，并把服务端返回的一次性设备令牌保存到应用配置目录；后续
//! `/api/agent-responses/stream` 请求携带 `x-prism-device`，换网后仍放行。
//! 账号在网页安全中心关闭设备记忆后，服务端会重新按 IP 白名单拦截。

use std::path::PathBuf;
use std::sync::Mutex;

use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use super::desktop_account::DesktopAccount;

const FILE_NAME: &str = "trusted-device.json";
static CACHE: Mutex<Option<(i64, String)>> = Mutex::new(None);

fn path(app: &AppHandle) -> Result<PathBuf, String> {
    let root = app
        .path()
        .app_config_dir()
        .map_err(|_| "无法定位 Prism 配置目录。".to_string())?;
    std::fs::create_dir_all(&root).map_err(|_| "无法创建设备记忆目录。".to_string())?;
    Ok(root.join(FILE_NAME))
}

fn read_stored(app: &AppHandle, user_id: i64) -> Option<String> {
    let raw = std::fs::read_to_string(path(app).ok()?).ok()?;
    let value: Value = serde_json::from_str(&raw).ok()?;
    if value.get("user_id").and_then(Value::as_i64) != Some(user_id) {
        return None;
    }
    let token = value.get("token").and_then(Value::as_str)?.to_string();
    (!token.is_empty()).then_some(token)
}

fn write_stored(app: &AppHandle, user_id: i64, token: &str) -> Result<(), String> {
    let payload = json!({ "user_id": user_id, "token": token });
    std::fs::write(
        path(app)?,
        serde_json::to_vec_pretty(&payload).map_err(|_| "设备令牌序列化失败。".to_string())?,
    )
    .map_err(|_| "设备令牌保存失败。".to_string())
}

/// 返回当前账号在当前设备的设备令牌；首次使用时自动登记并开启设备记忆。
pub(crate) async fn ensure_registered(
    app: &AppHandle,
    account: &DesktopAccount,
    scope: &str,
) -> Result<String, String> {
    let me: Value = account
        .authorized(scope, reqwest::Method::GET, "/api/auth/me", None, 64 * 1024)
        .await?;
    let user_id = me
        .get("id")
        .and_then(Value::as_i64)
        .ok_or_else(|| "无法确认当前账户。".to_string())?;

    if let Ok(cache) = CACHE.lock() {
        if let Some((cached_user, token)) = cache.as_ref() {
            if *cached_user == user_id {
                return Ok(token.clone());
            }
        }
    }
    if let Some(token) = read_stored(app, user_id) {
        // 令牌可能已在网页安全中心被移除；先确认仍登记，避免继续被 IP 白名单拒绝。
        let verified: Value = account
            .authorized(
                scope,
                reqwest::Method::POST,
                "/api/admin/copilot-security/devices/verify",
                Some(json!({ "device_token": token.clone() })),
                64 * 1024,
            )
            .await
            .unwrap_or_else(|_| json!({ "registered": false }));
        if verified.get("registered").and_then(Value::as_bool) == Some(true) {
            if let Ok(mut cache) = CACHE.lock() {
                *cache = Some((user_id, token.clone()));
            }
            return Ok(token);
        }
    }

    let listing: Value = account
        .authorized(
            scope,
            reqwest::Method::GET,
            "/api/admin/copilot-security/devices",
            None,
            64 * 1024,
        )
        .await?;
    let enabled = listing
        .get("enabled")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let count = listing
        .get("devices")
        .and_then(Value::as_array)
        .map(Vec::len)
        .unwrap_or(0);

    // 已有设备但本机没有令牌（例如重装/清缓存）时，重新登记一台本机设备。
    let registered: Value = account
        .authorized(
            scope,
            reqwest::Method::POST,
            "/api/admin/copilot-security/devices",
            Some(json!({ "label": "Prism 原生客户端" })),
            64 * 1024,
        )
        .await?;
    let token = registered
        .get("device_token")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| "主站没有返回设备令牌。".to_string())?
        .to_string();

    // 首次登记自动开启；账号曾主动关闭时保持关闭，由个人账号自行决定。
    if count == 0 && !enabled {
        let _: Value = account
            .authorized(
                scope,
                reqwest::Method::PUT,
                "/api/admin/copilot-security/devices/enabled",
                Some(json!({ "enabled": true })),
                64 * 1024,
            )
            .await?;
    }

    write_stored(app, user_id, &token)?;
    if let Ok(mut cache) = CACHE.lock() {
        *cache = Some((user_id, token.clone()));
    }
    Ok(token)
}
