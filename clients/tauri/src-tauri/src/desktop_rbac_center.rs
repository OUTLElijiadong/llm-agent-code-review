use crate::desktop_role_assignments::capabilities;
use super::{desktop_account::DesktopAccount, desktop_library::access};
use reqwest::{Method, Url};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeSet;

const LIMIT: usize = 2 * 1024 * 1024;
const INVALID: &str = "主站返回的权限数据无法核对，请刷新重试。";

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Request {
    ListUsers {
        #[serde(default = "default_page")]
        page: u32,
        #[serde(default = "default_page_size")]
        page_size: u32,
        #[serde(default)]
        keyword: String,
        #[serde(default)]
        role: String,
        #[serde(default)]
        status: String,
    },
    ToggleUserStatus {
        user_id: String,
        status: u8,
        confirmed: bool,
    },
    ResetUserPassword {
        user_id: String,
        confirmed: bool,
    },
    DeleteUser {
        user_id: String,
        confirmed_username: String,
    },
    Catalog,
    RoleDetail {
        role_id: String,
        role_code: String,
        tab: DetailTab,
    },
    ScopeProjects {
        page: u32,
        keyword: String,
    },
    UpdateRole {
        role_id: String,
        name: String,
        #[serde(default)]
        description: String,
    },
    AssignRolePermissions {
        role_id: String,
        permission_ids: Vec<String>,
        expected_permission_ids: Vec<String>,
        confirmed: bool,
    },
    UpdateRoleDataScope {
        role_id: String,
        scope_type: String,
        #[serde(default)]
        project_ids: Vec<String>,
        expected_data_scope: Value,
        confirmed: bool,
    },
}

fn default_page() -> u32 {
    1
}
fn default_page_size() -> u32 {
    20
}

fn parse_id(raw: &str, label: &str) -> Result<u64, String> {
    raw.parse::<u64>()
        .ok()
        .filter(|n| *n > 0 && n.to_string() == raw)
        .ok_or_else(|| format!("{label}编号无效。"))
}

fn valid_role_code(code: &str) -> bool {
    !code.is_empty()
        && code.len() <= 64
        && code
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
}

fn preserve_precision(value: &mut Value) {
    match value {
        Value::Object(obj) => obj.values_mut().for_each(preserve_precision),
        Value::Array(items) => items.iter_mut().for_each(preserve_precision),
        Value::Number(n)
            if n.as_u64().is_some_and(|v| v > (1u64 << 53) - 1)
                || n.as_i64().is_some_and(|v| v < -((1i64 << 53) - 1)) =>
        {
            *value = Value::String(n.to_string())
        }
        _ => {}
    }
}

fn stringify_id_fields(value: &mut Value) {
    match value {
        Value::Object(map) => {
            for (k, v) in map.iter_mut() {
                if matches!(k.as_str(), "id" | "role_id" | "user_id" | "parent_id") {
                    if let Some(n) = v.as_i64() {
                        *v = Value::String(n.to_string());
                        continue;
                    }
                    if let Some(n) = v.as_u64() {
                        *v = Value::String(n.to_string());
                        continue;
                    }
                }
                stringify_id_fields(v);
            }
        }
        Value::Array(arr) => arr.iter_mut().for_each(stringify_id_fields),
        _ => {}
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum DetailTab {
    Perms,
    Scope,
    Members,
    Info,
}

fn wire_ids(values: &[String], max: usize) -> Result<BTreeSet<u64>, String> {
    if values.len() > max {
        return Err(INVALID.into());
    }
    let ids: BTreeSet<_> = values
        .iter()
        .map(|v| parse_id(v, "记录"))
        .collect::<Result<_, _>>()?;
    if ids.len() != values.len() {
        return Err(INVALID.into());
    }
    Ok(ids)
}

fn permission_ids(rows: &[Value]) -> Result<BTreeSet<u64>, String> {
    let mut ids = BTreeSet::new();
    for row in rows {
        let id = row["id"].as_u64().filter(|n| *n > 0).ok_or(INVALID)?;
        if !ids.insert(id) || row["code"].as_str().is_none_or(str::is_empty) {
            return Err(INVALID.into());
        }
    }
    Ok(ids)
}

fn scope_value(kind: &str, ids: BTreeSet<u64>) -> Result<Value, String> {
    match kind {
        "custom" => Ok(json!({"scope_type": kind, "project_ids": ids})),
        "all" | "project_member" | "project_own" if ids.is_empty() => {
            Ok(json!({"scope_type": kind, "project_ids": Value::Null}))
        }
        _ => Err(INVALID.into()),
    }
}

// Accept numeric IDs from the API and exact decimal strings from the webview.
fn normalized_scope(row: &Value) -> Result<Value, String> {
    if row.is_null() {
        return Ok(Value::Null);
    }
    let kind = row["scope_type"].as_str().ok_or(INVALID)?;
    let mut ids = BTreeSet::new();
    if !row["project_ids"].is_null() {
        for id in row["project_ids"].as_array().ok_or(INVALID)? {
            let id = match id.as_str() {
                Some(raw) => parse_id(raw, "项目")?,
                None => id.as_u64().filter(|n| *n > 0).ok_or(INVALID)?,
            };
            if !ids.insert(id) {
                return Err(INVALID.into());
            }
        }
    }
    scope_value(kind, ids)
}

impl Request {
    pub(crate) async fn run(self, account: &DesktopAccount, scope: &str) -> Result<Value, String> {
        let rights = access(account, scope).await?;
        if !rights.admin {
            return Err("此功能需要管理员权限。".into());
        }

        let template_direct = if matches!(&self, Self::UpdateRole { .. } | Self::AssignRolePermissions { .. } | Self::UpdateRoleDataScope { .. }) {
            capabilities(account, scope, "role_template_conditions", None).await?["direct"].as_bool()
        } else { None };
        match self {
            Self::ListUsers {
                page,
                page_size,
                keyword,
                role,
                status,
            } => {
                if !(1..=100_000).contains(&page) || !(1..=50).contains(&page_size) {
                    return Err("分页参数无效。".into());
                }
                let kw = keyword.trim();
                if kw.chars().count() > 80 || kw.chars().any(char::is_control) {
                    return Err("搜索关键词无效。".into());
                }
                if !matches!(
                    role.as_str(),
                    "" | "user" | "reviewer" | "admin" | "super_admin"
                ) {
                    return Err("角色筛选条件无效。".into());
                }
                if !matches!(status.as_str(), "" | "0" | "1") {
                    return Err("状态筛选条件无效。".into());
                }
                let mut pairs = vec![
                    ("page", page.to_string()),
                    ("page_size", page_size.to_string()),
                ];
                if !kw.is_empty() {
                    pairs.push(("keyword", kw.to_owned()));
                }
                if !role.is_empty() {
                    pairs.push(("role", role));
                }
                if !status.is_empty() {
                    pairs.push(("status", status));
                }
                let query = Url::parse_with_params("https://localhost", &pairs)
                    .map_err(|_| "查询参数编码失败。")?;
                let path = format!("/api/users?{}", query.query().unwrap_or(""));
                let mut data: Value = account
                    .authorized(scope, Method::GET, &path, None, LIMIT)
                    .await?;
                if !data["items"].is_array() {
                    return Err(INVALID.into());
                }
                preserve_precision(&mut data);
                stringify_id_fields(&mut data);
                data["actor"] = json!({
                    "id": rights.user_id.to_string(),
                    "super_admin": rights.platform_owner,
                    "platform_owner": rights.platform_owner,
                });
                Ok(data)
            }

            Self::ToggleUserStatus {
                user_id,
                status,
                confirmed,
            } => {
                if !confirmed {
                    return Err("请先确认账号状态变更。".into());
                }
                let uid = parse_id(&user_id, "用户")?;
                if uid == rights.user_id {
                    return Err("不能停用当前登录账号。".into());
                }
                if status > 1 {
                    return Err("目标状态无效。".into());
                }
                let protocol = capabilities(account, scope, "account_approvals", Some(uid)).await?;
                if protocol["target"]["status"].as_u64() == Some(u64::from(status)) {
                    return Ok(json!({"user_id":user_id, "status":status}));
                }
                let path = format!("/api/users/{uid}/toggle-status");
                let res: Value = account
                    .authorized(
                        scope,
                        Method::POST,
                        &path,
                        Some(json!({ "status": status })),
                        LIMIT,
                    )
                    .await?;
                if protocol["direct"] == false && res["status"] == "pending" {
                    let id = res["approval_id"].as_str().ok_or(INVALID)?;
                    parse_id(id, "审批")?;
                    return Ok(json!({"status":"pending", "approval_id":id}));
                }
                if protocol["direct"] != true || !res.is_null() { return Err(INVALID.into()); }
                let readback = capabilities(account, scope, "account_approvals", Some(uid)).await?;
                if readback["target"]["status"].as_u64() != Some(u64::from(status)) { return Err(INVALID.into()); }
                Ok(json!({ "user_id": user_id, "status": status }))
            }

            Self::ResetUserPassword { user_id, confirmed } => {
                if !confirmed {
                    return Err("请先确认重置该账号密码。".into());
                }
                let uid = parse_id(&user_id, "用户")?;
                if uid == rights.user_id {
                    return Err("请前往个人资料修改当前账号密码。".into());
                }
                let protocol = capabilities(account, scope, "account_approvals", Some(uid)).await?;
                let path = format!("/api/users/{uid}/reset-password");
                let res: Value = account
                    .authorized(scope, Method::POST, &path, Some(json!({})), LIMIT)
                    .await?;
                if protocol["direct"] == false && res["status"] == "pending" {
                    let id = res["approval_id"].as_str().ok_or(INVALID)?;
                    parse_id(id, "审批")?;
                    return Ok(json!({"status":"pending", "approval_id":id}));
                }
                if res.get("status").is_some() || (protocol["direct"] != true &&
                    !res["approval_id"].as_str().is_some_and(|id| parse_id(id, "审批").is_ok())) {
                    return Err(INVALID.into());
                }
                let pwd = res["temporary_password"]
                    .as_str()
                    .filter(|s| s.len() == 24 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))
                    .ok_or(INVALID)?;
                Ok(json!({
                    "user_id": user_id,
                    "temporary_password": pwd,
                }))
            }

            Self::DeleteUser {
                user_id,
                confirmed_username,
            } => {
                let uid = parse_id(&user_id, "用户")?;
                if uid == rights.user_id {
                    return Err("不能删除当前登录账号。".into());
                }
                let uname = confirmed_username.trim();
                if uname.is_empty() || uname.chars().count() > 80 {
                    return Err("请确认目标用户名。".into());
                }
                if uname == "admin" {
                    return Err("系统初始管理员账号受保护，不可删除。".into());
                }
                let protocol = capabilities(account, scope, "account_approvals", Some(uid)).await?;
                if protocol["target"]["username"].as_str() != Some(uname) {
                    return Err("页面所选用户名与当前账号不同，请重新读取。".into());
                }
                let path = format!("/api/users/{uid}");
                let res: Value = account
                    .authorized(scope, Method::DELETE, &path, None, LIMIT)
                    .await?;
                if protocol["direct"] == false && res["status"] == "pending" {
                    let id = res["approval_id"].as_str().ok_or(INVALID)?;
                    parse_id(id, "审批")?;
                    return Ok(json!({"status":"pending", "approval_id":id}));
                }
                if protocol["direct"] != true || !res.is_null() { return Err(INVALID.into()); }
                let readback = capabilities(account, scope, "account_approvals", Some(uid)).await?;
                if readback["target"]["status"].as_i64() != Some(-1) { return Err(INVALID.into()); }
                Ok(json!({ "user_id": user_id, "deleted": true }))
            }

            Self::Catalog => {
                let mut roles: Value = account
                    .authorized(scope, Method::GET, "/api/rbac/roles", None, LIMIT)
                    .await?;
                let mut permissions: Value = account
                    .authorized(scope, Method::GET, "/api/rbac/permissions", None, LIMIT)
                    .await?;
                let items = permissions.as_array().ok_or(INVALID)?;
                if roles.as_array().is_none() || items.is_empty() {
                    return Err(INVALID.into());
                }
                permission_ids(items)?;
                preserve_precision(&mut roles);
                preserve_precision(&mut permissions);
                stringify_id_fields(&mut roles);
                stringify_id_fields(&mut permissions);
                Ok(json!({
                    "roles": roles,
                    "permissions": permissions,
                    "super_admin": rights.platform_owner,
                }))
            }

            Self::RoleDetail {
                role_id,
                role_code,
                tab,
            } => {
                let rid = parse_id(&role_id, "角色")?;
                if !valid_role_code(&role_code) {
                    return Err("角色编码无效。".into());
                }
                let path = match tab {
                    DetailTab::Perms => format!("/api/rbac/roles/{rid}/permissions"),
                    DetailTab::Scope => format!("/api/rbac/roles/{rid}/data-scope"),
                    DetailTab::Members => format!("/api/rbac/roles/{role_code}/users"),
                    DetailTab::Info => return Ok(Value::Null),
                };
                let mut result: Value = account
                    .authorized(scope, Method::GET, &path, None, LIMIT)
                    .await?;
                match tab {
                    DetailTab::Perms => {
                        permission_ids(result.as_array().ok_or(INVALID)?)?;
                    }
                    DetailTab::Scope => {
                        if !result.is_null() && result["role_id"].as_u64() != Some(rid) {
                            return Err(INVALID.into());
                        }
                        result = normalized_scope(&result)?;
                    }
                    DetailTab::Members if !result.is_array() => return Err(INVALID.into()),
                    _ => {}
                }
                preserve_precision(&mut result);
                stringify_id_fields(&mut result);
                Ok(result)
            }

            Self::ScopeProjects { page, keyword } => {
                if !(1..=100_000).contains(&page) || keyword.chars().count() > 80 {
                    return Err(INVALID.into());
                }
                let query = Url::parse_with_params(
                    "https://localhost",
                    [
                        ("page", page.to_string()),
                        ("page_size", "50".to_string()),
                        ("keyword", keyword),
                    ],
                )
                .map_err(|_| INVALID)?;
                let path = format!("/api/projects?{}", query.query().ok_or(INVALID)?);
                let mut data: Value = account
                    .authorized(scope, Method::GET, &path, None, LIMIT)
                    .await?;
                if data["page"].as_u64() != Some(u64::from(page))
                    || !data["items"].is_array()
                    || data["pages"].as_u64().is_none()
                {
                    return Err(INVALID.into());
                }
                preserve_precision(&mut data);
                stringify_id_fields(&mut data);
                Ok(data)
            }

            Self::UpdateRole {
                role_id,
                name,
                description,
            } => {
                let rid = parse_id(&role_id, "角色")?;
                let trimmed = name.trim();
                if trimmed.is_empty() || trimmed.chars().count() > 64 {
                    return Err("角色名称长度需在 1 到 64 个字符之间。".into());
                }
                if description.chars().count() > 255 {
                    return Err("角色描述不能超过 255 个字符。".into());
                }
                let mut updated: Value = account
                    .authorized(
                        scope,
                        Method::PUT,
                        &format!("/api/rbac/roles/{rid}"),
                        Some(json!({
                            "name": trimmed,
                            "description": description.trim(),
                        })),
                        LIMIT,
                    )
                    .await?;
                if updated["id"].as_u64() != Some(rid) || updated["name"].as_str() != Some(trimmed)
                    || updated["description"].as_str() != Some(description.trim()) { return Err(INVALID.into()); }
                preserve_precision(&mut updated);
                stringify_id_fields(&mut updated);
                Ok(updated)
            }

            Self::AssignRolePermissions {
                role_id,
                permission_ids: selected,
                expected_permission_ids,
                confirmed,
            } => {
                if !confirmed {
                    return Err("请先确认角色权限变更。".into());
                }
                let rid = parse_id(&role_id, "角色")?;
                let desired = wire_ids(&selected, 1000)?;
                let expected = wire_ids(&expected_permission_ids, 1000)?;
                let path = format!("/api/rbac/roles/{rid}/permissions");
                let current: Vec<Value> = account
                    .authorized(scope, Method::GET, &path, None, LIMIT)
                    .await?;
                if permission_ids(&current)? != expected {
                    return Err("角色权限已变化，请刷新后再保存。".into());
                }

                let catalog: Vec<Value> = account
                    .authorized(scope, Method::GET, "/api/rbac/permissions", None, LIMIT)
                    .await?;
                if catalog.is_empty() {
                    return Err(INVALID.into());
                }
                let allowed = permission_ids(&catalog)?;
                if !desired.is_subset(&allowed)
                    || catalog.iter().any(|p| {
                        p["code"]
                            .as_str()
                            .is_some_and(|c| c.starts_with("server_ops:"))
                            && p["id"].as_u64().is_some_and(|id| desired.contains(&id))
                    })
                {
                    return Err("存在无法分配给基础角色的权限。".into());
                }
                let saved: Value = account
                    .authorized(
                        scope,
                        Method::PUT,
                        &format!("{path}?approval_receipt=true"),
                        Some(
                            json!({"permission_ids": desired, "expected_permission_ids": expected}),
                        ),
                        LIMIT,
                    )
                    .await?;
                if template_direct == Some(false) && saved["status"] == "pending" {
                    let id = saved["approval_id"].as_str().ok_or(INVALID)?;
                    parse_id(id, "审批")?;
                    return Ok(json!({"status":"pending", "approval_id":id}));
                }
                if template_direct != Some(true) || !saved.is_null() { return Err(INVALID.into()); }
                let verify: Vec<Value> = account
                    .authorized(scope, Method::GET, &path, None, LIMIT)
                    .await?;
                if permission_ids(&verify)? != desired {
                    return Err("已提交，回读权限与请求不一致，请刷新核对。".into());
                }
                Ok(json!({"role_id":role_id, "count":desired.len()}))
            }

            Self::UpdateRoleDataScope {
                role_id,
                scope_type,
                project_ids,
                expected_data_scope,
                confirmed,
            } => {
                if !confirmed {
                    return Err("请先确认角色数据范围。".into());
                }
                let rid = parse_id(&role_id, "角色")?;
                let ids = wire_ids(&project_ids, 1000)?;
                if scope_type == "custom" && ids.is_empty() {
                    return Err("请至少选择一个项目。".into());
                }
                let desired = scope_value(&scope_type, ids)?;
                let expected = normalized_scope(&expected_data_scope)?;
                let path = format!("/api/rbac/roles/{rid}/data-scope");
                let current: Value = account
                    .authorized(scope, Method::GET, &path, None, LIMIT)
                    .await?;
                if normalized_scope(&current)? != expected {
                    return Err("数据范围已变化，请刷新后再保存。".into());
                }
                let mut body = desired.clone();
                body["expected_data_scope"] = expected;
                let saved: Value = account
                    .authorized(scope, Method::PUT, &format!("{path}?approval_receipt=true"), Some(body), LIMIT)
                    .await?;
                if template_direct == Some(false) && saved["status"] == "pending" {
                    let id = saved["approval_id"].as_str().ok_or(INVALID)?;
                    parse_id(id, "审批")?;
                    return Ok(json!({"status":"pending", "approval_id":id}));
                }
                if template_direct != Some(true) { return Err(INVALID.into()); }
                let verify: Value = account
                    .authorized(scope, Method::GET, &path, None, LIMIT)
                    .await?;
                if saved["role_id"].as_u64() != Some(rid)
                    || verify["role_id"].as_u64() != Some(rid)
                    || normalized_scope(&saved)? != desired
                    || normalized_scope(&verify)? != desired
                {
                    return Err("已提交，回读数据范围与请求不一致，请刷新核对。".into());
                }
                Ok(json!({"role_id":role_id}))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rbac_center_validates_identifiers_and_role_codes() {
        assert_eq!(parse_id("42", "用户").unwrap(), 42);
        assert!(parse_id("0", "用户").is_err());
        assert!(parse_id("042", "用户").is_err());
        assert!(parse_id("../1", "用户").is_err());
        assert!(valid_role_code("super_admin"));
        assert!(valid_role_code("reviewer"));
        assert!(!valid_role_code("../admin"));
        assert!(!valid_role_code("Admin"));
    }

    #[test]
    fn rbac_center_serializes_64bit_ids_safely() {
        let mut payload = json!({
            "items": [{ "id": 9007199254740995_u64, "username": "alice" }]
        });
        preserve_precision(&mut payload);
        stringify_id_fields(&mut payload);
        assert_eq!(payload["items"][0]["id"], "9007199254740995");
    }

    #[test]
    fn permission_writes_require_exact_ids_and_a_snapshot() {
        assert!(serde_json::from_value::<Request>(json!({
            "action":"assign_role_permissions","role_id":"17","permission_ids":[],"confirmed":true
        }))
        .is_err());
        assert!(serde_json::from_value::<Request>(json!({
            "action":"set_user_role","user_id":"2","role_code":"admin","confirmed":true
        }))
        .is_err());
        let exact = vec!["9007199254740997".to_owned(), "9007199254740998".to_owned()];
        assert_eq!(wire_ids(&exact, 3).unwrap().len(), 2);
        assert!(wire_ids(&["0".into()], 1).is_err());
        assert!(wire_ids(&["11".into(), "11".into()], 2).is_err());
        assert!(permission_ids(&[json!({"code":"file:view"})]).is_err());
    }

    #[test]
    fn scope_snapshot_preserves_unconfigured_and_exact_project_ids() {
        assert_eq!(normalized_scope(&Value::Null).unwrap(), Value::Null);
        let ui = json!({"scope_type":"custom","project_ids":["9007199254740997","4"]});
        let api = json!({"scope_type":"custom","project_ids":[4,9007199254740997_u64]});
        assert_eq!(normalized_scope(&ui).unwrap(), api);
        assert!(normalized_scope(&json!({"scope_type":"custom","project_ids":["04"]})).is_err());
        assert!(normalized_scope(&json!({"scope_type":"all","project_ids":[8]})).is_err());
    }

    #[test]
    fn rbac_center_rejects_unknown_fields() {
        let bad = json!({
            "action": "list_users",
            "page": 1,
            "unexpected": true
        });
        assert!(serde_json::from_value::<Request>(bad).is_err());
    }
}
