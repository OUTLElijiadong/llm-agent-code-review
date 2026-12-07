use super::desktop_account::DesktopAccount;
use reqwest::{Method, StatusCode, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const ROUTE: &str = "/api/rbac/role-assignments";
const LIMIT: usize = 32 * 1024;

#[derive(Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Role {
    User,
    Reviewer,
    Admin,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Request {
    Pending { #[serde(default)] kind: AccountAction, before: Option<String> },
    Decide { #[serde(default)] kind: AccountAction, id: String, approve: bool, confirmed: bool },
    Lookup {
        username: String,
    },
    Assign {
        id: String,
        expected_revision: u32,
        expected_role: Role,
        role: Role,
        confirmed: bool,
    },
}

#[derive(Deserialize, Serialize)]
struct Record {
    id: String,
    username: String,
    role: Role,
    revision: u32,
    choices: Vec<Role>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    approval_id: Option<String>,
}

fn id(raw: &str) -> Result<i64, String> {
    raw.parse::<i64>()
        .ok()
        .filter(|v| *v > 0 && v.to_string() == raw)
        .ok_or_else(|| "账号编号无效。".into())
}

const APPROVALS: &str = "/api/admin/approvals";
#[derive(Default, Deserialize, Clone, Copy, PartialEq)]
pub(crate) enum AccountAction {
    #[default]
    #[serde(rename = "user.set_role")]
    Role,
    #[serde(rename = "rbac.role_permissions_update")]
    Permissions,
    #[serde(rename = "rbac.role_data_scope_update")]
    DataScope,
    #[serde(rename = "user.change_status")]
    Status,
    #[serde(rename = "user.reset_password")]
    Password,
    #[serde(rename = "user.delete")]
    Delete,
    #[serde(rename = "user.delete_batch")]
    DeleteBatch,
}

impl AccountAction {
    fn capability(self) -> &'static str {
        match self {
            Self::Permissions | Self::DataScope => "role_template_conditions",
            _ => "account_approvals",
        }
    }

    fn code(self) -> &'static str {
        match self {
            Self::Role => "user.set_role",
            Self::Permissions => "rbac.role_permissions_update",
            Self::DataScope => "rbac.role_data_scope_update",
            Self::Status => "user.change_status",
            Self::Password => "user.reset_password",
            Self::Delete => "user.delete",
            Self::DeleteBatch => "user.delete_batch",
        }
    }
}

#[derive(Deserialize)]
struct Approval {
    id_text: String,
    action: String,
    status: String,
    request_json: Option<Value>,
}

fn config_view(value: &Value, kind: AccountAction) -> Option<Value> {
    if matches!(kind, AccountAction::Permissions) {
        let rows = value.get("permission_codes")?.as_array()?;
        if rows.len() > 1024 { return None; }
        let codes = rows.iter().map(|row| row.as_str().filter(|s| !s.is_empty() && s.len() <= 160))
            .collect::<Option<Vec<_>>>()?;
        let mut metadata = serde_json::Map::new();
        if let Some(fields) = value["metadata"].as_object() {
            for key in ["name", "description", "status", "sort"] {
                if let Some(v) = fields.get(key) {
                    if v.is_string() || v.is_number() || v.is_null() { metadata.insert(key.to_owned(), v.clone()); }
                    else {return None;}
                }
            }
        }
        return Some(json!({"permission_codes":codes,"metadata":metadata}));
    }
    let scope = value.get("data_scope")?;
    if scope.is_null() { return Some(json!({"data_scope":null})); }
    let mode = scope.get("scope_type")?.as_str()?;
    let rows = scope.get("project_ids")?.as_array()?;
    if mode.is_empty() || rows.len() > 10000 { return None; }
    let projects = rows.iter().map(|v| v.as_str().filter(|s| id(s).is_ok())).collect::<Option<Vec<_>>>()?;
    Some(json!({"data_scope":{"scope_type":mode,"project_ids":projects}}))
}

fn pending_item(item: Approval, kind: AccountAction) -> Result<Value, String> {
    id(&item.id_text)?;
    if item.action != kind.code() || item.status != "pending" {
        return Err("审批记录与筛选条件不符。".into());
    }
    // Historical approvals can lack a versioned target. Expose only display fields.
    let fields = item.request_json.unwrap_or(Value::Null);
    if matches!(kind, AccountAction::Permissions | AccountAction::DataScope) {
        let before = config_view(&fields["before"], kind);
        let after = config_view(&fields["after"], kind);
        let verified = fields["role_id"].as_str().is_some_and(|s| id(s).is_ok())
            && fields["role_code"].as_str().is_some_and(|s| !s.is_empty())
            && before.is_some() && after.is_some();
        return Ok(json!({"id":item.id_text,"kind":kind.code(),"verified":verified,
                        "role_code":fields["role_code"].as_str(),"before":before,"after":after}));
    }
    if kind != AccountAction::Role {
        let mut targets = Vec::new();
        let rows = fields["targets"].as_array();
        let expected = rows.map_or(0, Vec::len);
        if let Some(rows) = rows.filter(|rows| rows.len() <= 200) {
            for row in rows {
                if let (Some(uid), Some(name)) = (row[0].as_u64(), row[1].as_str()) {
                    if uid > 0 && !name.trim().is_empty() && name.chars().count() <= 100 {
                        targets.push(json!({"id":uid.to_string(), "name":name}));
                    }
                }
            }
        }
        let status = fields["status"].as_u64();
        let verified = !targets.is_empty() && targets.len() == expected
            && (kind == AccountAction::DeleteBatch || expected == 1)
            && (kind != AccountAction::Status || matches!(status, Some(0 | 1)))
            && fields["requester"].as_u64().is_some_and(|n| n > 0)
            && fields["revision"].as_u64().is_some();
        return Ok(json!({"id":item.id_text,"kind":kind.code(),"targets":targets,
                         "status":status,"verified":verified}));
    }
    let from = fields["expected_role"].as_str();
    let to = fields["role"].as_str();
    let valid_role = |role| matches!(role, Some("user" | "reviewer" | "admin"));
    let verified = valid_role(from) && valid_role(to) && from != to
        && fields["username"].as_str().is_some_and(|v| !v.is_empty())
        && fields["expected_revision"].as_u64().is_some()
        && fields["user_id"].as_str().is_some_and(|v| id(v).is_ok());
    Ok(json!({"id":item.id_text, "username":fields["username"], "from":from,
              "to":to, "target_id":fields["user_id"], "verified":verified}))
}

pub(crate) async fn capabilities(account: &DesktopAccount, scope: &str, feature: &str, target: Option<u64>) -> Result<Value, String> {
    let mut path = "/api/rbac/client-capabilities".to_owned();
    if let Some(id) = target { path.push_str(&format!("?target_id={id}")); }
    let data: Value = account.authorized_status(scope, Method::GET, &path, None, LIMIT).await
        .map_err(|(status, message)| match status {
            StatusCode::NOT_FOUND | StatusCode::METHOD_NOT_ALLOWED => "当前主站无法核对此操作，请刷新账号或升级主站。".to_owned(),
            _ => message,
        })?;
    if data[feature].as_u64() != Some(1) || data["direct"].as_bool().is_none() ||
        !data["actor_id"].as_str().is_some_and(|value| id(value).is_ok()) {
        return Err("主站未确认支持此写入协议，请刷新或联系管理员。".into());
    }
    if let Some(uid) = target {
        let row = &data["target"];
        if row["id"].as_str() != Some(uid.to_string().as_str()) || row["username"].as_str().is_none() ||
            !matches!(row["status"].as_i64(), Some(-1..=1)) { return Err("目标账号状态无法核对。".into()); }
    }
    Ok(data)
}

impl Request {
    pub(crate) async fn run(self, account: &DesktopAccount, scope: &str) -> Result<Value, String> {
        let direct = match &self {
            Self::Assign { .. } => capabilities(account, scope, "account_approvals", None).await?["direct"].as_bool(),
            Self::Decide { kind, .. } => {
                if capabilities(account, scope, kind.capability(), None).await?["direct"] != true {
                    return Err("审批需要最高管理员身份。".into());
                }
                Some(true)
            }
            _ => None,
        };
        let (method, path, body, expected_id) = match self {
            Self::Pending { kind, before } => {
                let cursor = before.as_deref().map(id).transpose()?;
                capabilities(account, scope, kind.capability(), None).await?;
                let mut path = format!("{APPROVALS}?action={}&status=pending&limit=100", kind.code());
                if let Some(cursor) = cursor { path.push_str(&format!("&before_id={cursor}")); }
                let rows: Vec<Approval> = account.authorized(scope, Method::GET, &path, None, 1 << 20).await?;
                if rows.len() > 100 { return Err("审批列表超过请求范围。".into()); }
                if let Some(cursor) = cursor {
                    if rows.iter().any(|row| id(&row.id_text).map_or(true, |n| n >= cursor)) {
                        return Err("审批列表已变化，请重新读取。".into());
                    }
                }
                return rows.into_iter().map(|row| pending_item(row, kind)).collect::<Result<Vec<_>, _>>().map(|items| json!(items));
            }
            Self::Decide { kind, id: raw, approve, confirmed: true } => {
                let number = id(&raw)?;
                let decision = if approve { "approve" } else { "reject" };
                let path = format!("{APPROVALS}/{number}/{decision}?expected_action={}", kind.code());
                let row: Approval = account.authorized(scope, Method::POST, &path, Some(json!({})), LIMIT).await?;
                let status = if approve { "approved" } else { "rejected" };
                if row.id_text != raw || row.action != kind.code() || row.status != status {
                    return Err("审批回执与所选申请不符，请重新读取。".into());
                }
                return Ok(json!({"id":row.id_text,"status":row.status}));
            }
            Self::Lookup { username } => {
                let value = username.trim();
                if value.is_empty()
                    || value.chars().count() > 80
                    || value.chars().any(char::is_control)
                {
                    return Err("请输入完整账号名。".into());
                }
                capabilities(account, scope, "account_approvals", None).await?;
                let query = Url::parse_with_params("https://localhost", &[("username", value)])
                    .map_err(|_| "账号名无效。")?;
                (
                    Method::GET,
                    format!("{}?{}", ROUTE, query.query().ok_or("账号名无效。")?),
                    None,
                    None,
                )
            }
            Self::Assign {
                id: raw,
                expected_revision,
                expected_role,
                role,
                confirmed: true,
            } => {
                let number = id(&raw)?;
                if expected_revision > i32::MAX as u32 || expected_role == role {
                    return Err("请重新选择角色。".into());
                }
                (
                    Method::PUT,
                    format!("{ROUTE}/{number}"),
                    Some(
                        json!({"expected_revision":expected_revision,"expected_role":expected_role,"role":role}),
                    ),
                    Some(raw),
                )
            }
            _ => return Err("需要确认角色变更。".into()),
        };
        let row = account
            .authorized_status::<Record>(scope, method, &path, body, LIMIT)
            .await
            .map_err(|(status, message)| match status {
                StatusCode::CONFLICT => "账号角色已更新，请重新读取。".to_owned(),
                StatusCode::FORBIDDEN => "当前会话无权调整此账号。".to_owned(),
                StatusCode::NOT_FOUND => "找不到该账号。".to_owned(),
                _ => message,
            })?;
        id(&row.id)?;
        if expected_id.is_some_and(|i| i != row.id) {
            return Err("账号回执不一致，请重新读取。".into());
        }
        match (&row.status, &row.approval_id) {
            (None, None) if direct != Some(false) => (),
            (Some(status), Some(number)) if direct == Some(false) && status == "pending" && id(number).is_ok() => (),
            _ => return Err("角色审批回执不完整。".into()),
        }
        Ok(json!(row))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pending(kind: AccountAction, data: Value) -> Approval {
        Approval { id_text: "9007199254740997".into(), action: kind.code().into(),
            status: "pending".into(), request_json: Some(data) }
    }

    #[test]
    fn pending_roles_only_expose_verified_display_fields() {
        let payload = json!({"user_id":"9007199254740998","username":"示例","role":"reviewer",
            "expected_role":"user","expected_revision":2,"private":"never_projected"});
        let view = pending_item(pending(AccountAction::Role, payload), AccountAction::Role).unwrap();
        assert_eq!(view["target_id"], "9007199254740998");
        assert_eq!(view["verified"], true);
        assert!(view.get("private").is_none());
        assert!(pending_item(pending(AccountAction::Delete,json!({})),AccountAction::Role).is_err());
    }

    #[test]
    fn account_decision_kinds_are_bounded_and_missing_snapshots_cannot_be_approved() {
        let snapshot = json!({"targets":[[9007199254740998u64,"示例","user",1,2]],
            "requester":9,"revision":1,"status":0,"private":"ignored"});
        let item=pending_item(pending(AccountAction::Status,snapshot), AccountAction::Status).unwrap();
        assert_eq!(item["verified"],true);
        assert_eq!(item["targets"][0]["id"],"9007199254740998");
        assert!(item.get("private").is_none());
        let old=pending_item(pending(AccountAction::Password,json!({})),AccountAction::Password).unwrap();
        assert_eq!(old["verified"], false);
        assert!(serde_json::from_value::<Request>(json!({"action":"pending","kind":"other"})).is_err());
    }
}
