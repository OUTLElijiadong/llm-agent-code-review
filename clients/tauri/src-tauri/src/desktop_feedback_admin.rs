use super::{desktop_account::DesktopAccount, desktop_library::access};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const LIMIT: usize = 4 * 1024 * 1024;
const INVALID: &str = "反馈编号或内容无效。";

#[derive(Deserialize, Serialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Status {
    New,
    Read,
    Replied,
    Closed,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Kind {
    Suggestion,
    Complaint,
    Praise,
    Bug,
    Other,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Changes {
    #[serde(skip_serializing_if = "Option::is_none")]
    admin_reply: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<Status>,
}
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Request {
    Stats,
    List {
        page: u32,
        status: Option<Status>,
        feedback_type: Option<Kind>,
    },
    Detail {
        id: String,
    },
    MarkRead {
        id: String,
    },
    Reply {
        id: String,
        changes: Changes,
    },
}
#[derive(Deserialize)]
struct Page {
    items: Vec<Row>,
    pages: u64,
    total: u64,
    page: u32,
}
#[derive(Deserialize, Serialize)]
struct Row {
    id: u64,
    user_id: u64,
    feedback_type: Kind,
    status: Status,
    content: String,
    contact: Option<String>,
    admin_reply: Option<String>,
    handled_by: Option<u64>,
    handled_at: Option<String>,
    create_time: String,
    update_time: String,
}
impl Row {
    fn display(self) -> Result<Value, String> {
        if self.id == 0 || self.user_id == 0 {
            return Err(INVALID.into());
        }
        let mut v = serde_json::to_value(&self).map_err(|_| INVALID)?;
        v["id"] = json!(self.id.to_string());
        v["user_id"] = json!(self.user_id.to_string());
        v["handled_by"] = json!(self.handled_by.map(|n| n.to_string()));
        Ok(v)
    }
}
fn path(id: &str) -> Result<String, String> {
    let n = id
        .parse::<i64>()
        .ok()
        .filter(|n| *n > 0 && n.to_string() == id)
        .ok_or(INVALID)?;
    Ok(format!("/api/feedback/{n}"))
}
fn param<T: Serialize>(v: T) -> Result<String, String> {
    serde_json::to_value(v)
        .map_err(|_| INVALID)?
        .as_str()
        .map(str::to_owned)
        .ok_or(INVALID.into())
}
impl Request {
    pub(crate) async fn run(self, a: &DesktopAccount, s: &str) -> Result<Value, String> {
        if !access(a, s)
            .await?
            .permits_section("/admin/support", "admin")
        {
            return Err("仅平台管理人员可处理全站反馈。".into());
        }
        match self {
            Self::Stats => {
                let raw: Value = a
                    .authorized(s, Method::GET, "/api/feedback/stats", None, LIMIT)
                    .await?;
                let mut out = json!({});
                for k in ["new", "read", "replied", "closed", "total"] {
                    out[k] = json!(raw[k].as_u64().ok_or(INVALID)?.to_string());
                }
                Ok(out)
            }
            Self::List {
                page,
                status,
                feedback_type,
            } => {
                if !(1..=1_000_000).contains(&page) {
                    return Err(INVALID.into());
                }
                let mut uri = format!("/api/feedback?scope=all&page={page}&page_size=20");
                if let Some(v) = status {
                    uri.push_str("&status=");
                    uri.push_str(&param(v)?);
                }
                if let Some(v) = feedback_type {
                    uri.push_str("&feedback_type=");
                    uri.push_str(&param(v)?);
                }
                let raw: Page = a.authorized(s, Method::GET, &uri, None, LIMIT).await?;
                if page != raw.page || raw.items.len() > 20 {
                    return Err(INVALID.into());
                }
                Ok(
                    json!({"items":raw.items.into_iter().map(Row::display).collect::<Result<Vec<_>,_>>()?,"pages":raw.pages,"total":raw.total.to_string()}),
                )
            }
            Self::Detail { id } => {
                let row: Row = a
                    .authorized(s, Method::GET, &path(&id)?, None, LIMIT)
                    .await?;
                if row.id.to_string() != id {
                    return Err(INVALID.into());
                }
                row.display()
            }
            Self::MarkRead { id } => {
                let row: Row = a
                    .authorized(
                        s,
                        Method::POST,
                        &format!("{}/read", path(&id)?),
                        None,
                        LIMIT,
                    )
                    .await?;
                if row.id.to_string() != id {
                    return Err(INVALID.into());
                }
                Ok(Value::Null)
            }
            Self::Reply { id, mut changes } => {
                if changes.admin_reply.is_none() && changes.status.is_none() {
                    return Err(INVALID.into());
                }
                if let Some(reply) = changes.admin_reply.as_mut() {
                    *reply = reply.trim().to_owned();
                    if reply.chars().count() > 20_000
                        || (reply.is_empty() && changes.status == Some(Status::Replied))
                    {
                        return Err(INVALID.into());
                    }
                }
                let row: Row = a
                    .authorized(
                        s,
                        Method::PUT,
                        &format!("{}/reply", path(&id)?),
                        Some(json!(changes)),
                        LIMIT,
                    )
                    .await?;
                if row.id.to_string() != id {
                    return Err(INVALID.into());
                }
                Ok(Value::Null)
            }
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fixed_routes_validate_ids_fields_and_status() {
        assert!(path("../../admin").is_err());
        assert_eq!(
            path("9007199254740995").unwrap(),
            "/api/feedback/9007199254740995"
        );
        assert!(serde_json::from_value::<Request>(
            json!({"action":"reply","id":"2","changes":{"user_id":1}})
        )
        .is_err());
        assert!(serde_json::from_value::<Request>(
            json!({"action":"list","page":1,"status":"any"})
        )
        .is_err());
    }
}
