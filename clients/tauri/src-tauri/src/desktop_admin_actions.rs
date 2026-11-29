use super::desktop_account::{DesktopAccount, EXPIRED};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

const INVALID: &str = "操作参数无效。";
const UNVERIFIED: &str = "主站回执未能核对，请按原编号重新读取。";
const REFUND_FIELDS: &[&str] = &[
    "refund_no",
    "order_no",
    "channel",
    "status",
    "reason",
    "reviewed_by",
    "review_note",
    "amount_fen",
    "amount_milli",
    "provider_status",
    "requires_reconciliation",
    "updated_at",
    "completed_at",
    "product",
];
const RECEIPT_FIELDS: &[&str] = &[
    "refund_no",
    "order_no",
    "channel",
    "status",
    "order_status",
    "payment_status",
    "reviewed_by",
    "review_note",
    "provider_status",
    "updated_at",
    "completed_at",
    "ledger_state",
    "verified_milli",
];
const TICKET_FIELDS: &[&str] = &[
    "id",
    "title",
    "category",
    "status",
    "priority",
    "create_time",
    "handled_at",
];
const TICKET_DETAIL: &[&str] = &[
    "id",
    "title",
    "category",
    "status",
    "priority",
    "description",
    "admin_reply",
    "handled_by",
    "create_time",
    "handled_at",
    "update_time",
];

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Decision {
    Approve,
    Reject,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum TicketStatus {
    Pending,
    Processing,
    Resolved,
    Closed,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Priority {
    Low,
    Medium,
    High,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum AdminActionRequest {
    Refunds {
        before_id: Option<String>,
    },
    RefundReceipt {
        refund_no: String,
    },
    DecideRefund {
        refund_no: String,
        decision: Decision,
        reason: String,
        confirmed: bool,
    },
    Tickets {
        page: u32,
        status: Option<TicketStatus>,
    },
    Ticket {
        id: String,
    },
    HandleTicket {
        id: String,
        status: Option<TicketStatus>,
        priority: Option<Priority>,
        reply: Option<String>,
    },
    ReadAllAlerts {
        #[serde(default = "default_true")]
        merge_duplicates: bool,
    },
}

fn default_true() -> bool {
    true
}

fn positive(s: &str) -> Result<i64, String> {
    s.parse::<i64>()
        .ok()
        .filter(|n| *n > 0 && n.to_string() == s)
        .ok_or_else(|| INVALID.into())
}
fn reference(s: &str) -> Result<&str, String> {
    if s.is_empty()
        || s.len() > 64
        || !s
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        Err(INVALID.into())
    } else {
        Ok(s)
    }
}
fn text_field(s: &str, max: usize, multiline: bool) -> Result<&str, String> {
    let value = s.trim();
    if value.is_empty()
        || value.chars().count() > max
        || value
            .chars()
            .any(|c| c.is_control() && !(multiline && matches!(c, '\n' | '\r' | '\t')))
    {
        Err(INVALID.into())
    } else {
        Ok(value)
    }
}
impl AdminActionRequest {
    fn http(&self) -> Result<(Method, String, Option<Value>), String> {
        use AdminActionRequest::*;
        let billing = "/api/billing";
        let tickets = "/api/maintenance";
        Ok(match self {
            Refunds { before_id } => {
                let mut uri = format!("{billing}/refund-reviews?limit=25");
                if let Some(id) = before_id {
                    uri.push_str(&format!("&before_id={}", positive(id)?));
                }
                (Method::GET, uri, None)
            }
            RefundReceipt { refund_no } => (
                Method::GET,
                format!("{billing}/refund-reviews/{}/receipt", reference(refund_no)?),
                None,
            ),
            DecideRefund {
                refund_no,
                decision,
                reason,
                confirmed,
            } => {
                if !confirmed {
                    return Err("请先核对原单并明确确认审核决定。".into());
                }
                (
                    Method::POST,
                    format!("{billing}/admin/refunds/{}/decision", reference(refund_no)?),
                    Some(
                        json!({"decision":decision,"reason":text_field(reason,500,false)?,"confirm_wallet_review":true}),
                    ),
                )
            }
            Tickets { page, status } => {
                if !(1..=100_000).contains(page) {
                    return Err(INVALID.into());
                }
                let mut uri = format!("{tickets}?scope=all&page={page}&page_size=10");
                if let Some(status) = status {
                    let value = serde_json::to_value(status).map_err(|_| INVALID)?;
                    uri.push_str(&format!("&status={}", value.as_str().ok_or(INVALID)?));
                }
                (Method::GET, uri, None)
            }
            Ticket { id } => (Method::GET, format!("{tickets}/{}", positive(id)?), None),
            ReadAllAlerts { merge_duplicates } => (
                Method::POST,
                format!(
                    "/api/admin/observability/alerts/0/read?all=true&merge_duplicates={}",
                    if *merge_duplicates { "true" } else { "false" }
                ),
                None,
            ),
            HandleTicket {
                id,
                status,
                priority,
                reply,
            } => {
                let mut body = Map::new();
                if let Some(s) = status {
                    body.insert("status".into(), json!(s));
                }
                if let Some(p) = priority {
                    body.insert("priority".into(), json!(p));
                }
                if let Some(r) = reply {
                    body.insert("admin_reply".into(), json!(text_field(r, 50_000, true)?));
                }
                if body.is_empty() {
                    return Err("请先修改工单状态、优先级或填写回复。".into());
                }
                (
                    Method::PUT,
                    format!("{tickets}/{}/handle", positive(id)?),
                    Some(Value::Object(body)),
                )
            }
        })
    }
}
fn scalar_fields(source: &Value, fields: &[&str]) -> Result<Value, String> {
    let row = source.as_object().ok_or(UNVERIFIED)?;
    let mut out = Map::new();
    for &key in fields {
        if let Some(value) = row.get(key) {
            let v = match value {
                Value::Number(n) if n.is_i64() || n.is_u64() => Value::String(n.to_string()),
                Value::String(_) | Value::Bool(_) | Value::Null => value.clone(),
                _ => return Err(UNVERIFIED.into()),
            };
            out.insert(key.into(), v);
        }
    }
    Ok(Value::Object(out))
}
fn records(data: &Value, fields: &[&str], max: usize) -> Result<Vec<Value>, String> {
    let rows = data["items"]
        .as_array()
        .filter(|r| r.len() <= max)
        .ok_or(UNVERIFIED)?;
    rows.iter().map(|r| scalar_fields(r, fields)).collect()
}
fn exact(row: Value, key: &str, expected: &str) -> Result<Value, String> {
    if row[key].as_str() == Some(expected) {
        Ok(row)
    } else {
        Err(UNVERIFIED.into())
    }
}
pub(crate) async fn run(
    account: &DesktopAccount,
    scope: &str,
    request: AdminActionRequest,
) -> Result<Value, String> {
    let user = account.current().await.ok_or(EXPIRED)?;
    if user.scope != scope {
        return Err(EXPIRED.into());
    }
    if !user.is_finance_administrator() && !super::desktop_library::access(account,scope).await?.permits_section("/admin/access","admin") {
        return Err("此工作台需要平台管理员权限。".into());
    }
    let (method, url, body) = request.http()?;
    let data: Value = account
        .authorized(scope, method, &url, body, 2_500_000)
        .await?;
    use AdminActionRequest::*;
    match request {
        Refunds { .. } => {
            let items = records(&data, REFUND_FIELDS, 25)?;
            for item in &items {
                reference(item["refund_no"].as_str().ok_or(UNVERIFIED)?)?;
                reference(item["order_no"].as_str().ok_or(UNVERIFIED)?)?;
            }
            let cursor = match &data["next_before_id"] {
                Value::Null => None,
                n => Some(
                    n.as_i64()
                        .filter(|id| *id > 0)
                        .ok_or(UNVERIFIED)?
                        .to_string(),
                ),
            };
            Ok(json!({"items":items,"next_before_id":cursor}))
        }
        RefundReceipt { refund_no } => {
            let row = exact(
                scalar_fields(&data, RECEIPT_FIELDS)?,
                "refund_no",
                &refund_no,
            )?;
            let row = exact(row, "reviewed_by", &user.id)?;
            if row["ledger_state"] == "verified" {
                positive(row["verified_milli"].as_str().ok_or(UNVERIFIED)?)?;
            }
            Ok(row)
        }
        DecideRefund { refund_no, .. } => {
            let row = exact(
                scalar_fields(&data, REFUND_FIELDS)?,
                "refund_no",
                &refund_no,
            )?;
            exact(row, "reviewed_by", &user.id)
        }
        Tickets { page, .. } => {
            let items = records(&data, TICKET_FIELDS, 10)?;
            for item in &items {
                positive(item["id"].as_str().ok_or(UNVERIFIED)?)?;
            }
            let total = data["total"].as_u64().ok_or(UNVERIFIED)?;
            Ok(json!({"items":items,"page":page,"has_more":u64::from(page)*10<total}))
        }
        Ticket { id } | HandleTicket { id, .. } => {
            exact(scalar_fields(&data, TICKET_DETAIL)?, "id", &id)
        }
        ReadAllAlerts { .. } => {
            let read = data["read"].as_u64().ok_or(UNVERIFIED)?;
            let merged = data["merged"].as_u64().ok_or(UNVERIFIED)?;
            Ok(json!({ "read": read, "merged": merged }))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn parse(v: Value) -> AdminActionRequest {
        serde_json::from_value(v).unwrap()
    }
    #[test]
    fn admin_actions_fixed_writes_require_confirmation_and_canonical_fields() {
        assert!(parse(json!({"action":"decide_refund","refund_no":"R-10","decision":"approve","reason":"核对完成","confirmed":false})).http().is_err());
        assert!(
            parse(json!({"action":"refund_receipt","refund_no":"foo/bar"}))
                .http()
                .is_err()
        );
        assert!(parse(json!({"action":"ticket","id":"02"})).http().is_err());
        assert!(parse(json!({"action":"handle_ticket","id":"2"}))
            .http()
            .is_err());
        assert!(serde_json::from_value::<AdminActionRequest>(
            json!({"action":"refunds","path":"/admin"})
        )
        .is_err());
        let (method,path,body)=parse(json!({"action":"decide_refund","refund_no":"R-10","decision":"reject","reason":" 核款 ","confirmed":true})).http().unwrap();
        assert_eq!(
            (method, path.as_str()),
            (Method::POST, "/api/billing/admin/refunds/R-10/decision")
        );
        assert_eq!(
            body,
            Some(json!({"decision":"reject","reason":"核款","confirm_wallet_review":true}))
        );
    }
    #[test]
    fn admin_actions_preserve_integer_precision_and_hide_unknown_response_fields() {
        let row = scalar_fields(
            &json!({"id":9007199254740995_i64,"private":"internal"}),
            TICKET_FIELDS,
        )
        .unwrap();
        assert_eq!(row, json!({"id":"9007199254740995"}));
        assert!(exact(row, "id", "1").is_err());
    }
    #[test]
    fn read_all_alerts_maps_to_existing_admin_command() {
        let request = parse(json!({"action":"read_all_alerts"}));
        let (method, url, body) = request.http().unwrap();
        assert_eq!(method, Method::POST);
        assert_eq!(url, "/api/admin/observability/alerts/0/read?all=true&merge_duplicates=true");
        assert!(body.is_none());
    }

}
