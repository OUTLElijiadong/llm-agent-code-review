use super::{desktop_account::DesktopAccount, desktop_library};
use reqwest::Method;
use serde::{Deserialize, Serialize, Serializer};
use serde_json::{json, Value};

const ROUTE: &str = "/api/admin/beta-codes";
const INVALID: &str = "内测码请求或响应无效。";
const LIMIT: usize = 512 * 1024;

#[derive(Deserialize, Serialize, Clone, Copy)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Status {
    Active,
    Used,
    Expired,
    Revoked,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Request {
    List {
        page: u32,
        status: Option<Status>,
    },
    Generate {
        count: u16,
        days: u16,
        label: String,
    },
    Revoke {
        id: String,
    },
    Delete {
        id: String,
    },
}

fn id_as_text<S: Serializer>(id: &u64, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.collect_str(id)
}

fn optional_id_as_text<S: Serializer>(id: &Option<u64>, serializer: S) -> Result<S::Ok, S::Error> {
    id.map(|value| value.to_string()).serialize(serializer)
}
#[derive(Serialize, Deserialize)]
struct Code {
    #[serde(serialize_with = "id_as_text")]
    id: u64,
    display_prefix: String,
    status: Status,
    label: Option<String>,
    expires_at: String,
    create_time: String,
    #[serde(serialize_with = "optional_id_as_text")]
    used_by: Option<u64>,
    used_at: Option<String>,
}
#[derive(Deserialize)]
struct Page {
    items: Vec<Code>,
    total: u64,
    pages: u64,
}
#[derive(Deserialize)]
struct Generated {
    codes: Vec<String>,
    items: Vec<Code>,
}
#[derive(Deserialize)]
struct Deleted {
    id: u64,
    status: String,
}

fn checked_id(id: &str) -> Result<u64, String> {
    id.parse::<u64>()
        .ok()
        .filter(|n| *n > 0 && n.to_string() == id)
        .ok_or_else(|| INVALID.into())
}
impl Request {
    pub(crate) async fn execute(
        self,
        account: &DesktopAccount,
        scope: &str,
    ) -> Result<Value, String> {
        let rights = desktop_library::access(account, scope).await?;
        if !rights.permits_section("/admin/platform?section=beta-codes", "admin") {
            return Err("需要平台管理权限。".into());
        }
        match self {
            Self::List { page, status } => {
                if !(1..=1_000_000).contains(&page) {
                    return Err(INVALID.into());
                }
                let mut url = format!("{ROUTE}?page={page}&page_size=20");
                if let Some(status) = status {
                    let name = serde_json::to_value(status).map_err(|_| INVALID)?;
                    url.push_str("&status=");
                    url.push_str(name.as_str().ok_or(INVALID)?);
                }
                let list: Page = account
                    .authorized(scope, Method::GET, &url, None, LIMIT)
                    .await?;
                if list.items.len() > 20 {
                    return Err(INVALID.into());
                }
                Ok(
                    json!({"items":list.items,"total":list.total.to_string(),"more":u64::from(page)<list.pages,"can_delete":rights.platform_owner}),
                )
            }
            Self::Generate { count, days, label } => {
                let label = label.trim();
                if !(1..=100).contains(&count)
                    || !(1..=90).contains(&days)
                    || label.chars().count() > 100
                {
                    return Err(INVALID.into());
                }
                let result: Generated = account
                    .authorized(
                        scope,
                        Method::POST,
                        ROUTE,
                        Some(json!({"count":count,"expiry_days":days,"label":label})),
                        LIMIT,
                    )
                    .await?;
                if result.codes.len() != usize::from(count)
                    || result.items.len() != result.codes.len()
                    || result.codes.iter().any(String::is_empty)
                {
                    return Err(INVALID.into());
                }
                Ok(json!({"codes":result.codes}))
            }
            Self::Revoke { id } => {
                let id = checked_id(&id)?;
                let row: Code = account
                    .authorized(
                        scope,
                        Method::POST,
                        &format!("{ROUTE}/{id}/revoke"),
                        None,
                        LIMIT,
                    )
                    .await?;
                if row.id != id || !matches!(row.status, Status::Revoked) {
                    return Err(INVALID.into());
                }
                Ok(json!({"id":id.to_string()}))
            }
            Self::Delete { id } => {
                if !rights.platform_owner {
                    return Err("仅最高平台管理员可删除内测码。".into());
                }
                let id = checked_id(&id)?;
                let row: Deleted = account
                    .authorized(scope, Method::DELETE, &format!("{ROUTE}/{id}"), None, LIMIT)
                    .await?;
                if row.id != id || row.status != "deleted" {
                    return Err(INVALID.into());
                }
                Ok(json!({"id":id.to_string()}))
            }
        }
    }
}
