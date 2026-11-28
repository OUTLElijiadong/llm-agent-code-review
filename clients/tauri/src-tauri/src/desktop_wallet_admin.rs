use crate::{desktop_account::DesktopAccount, desktop_library};
use reqwest::Method;
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

const URL: &str = "/api/billing/admin/wallet-topups";
const HISTORY: &str = "/api/billing/admin/entitlement-grants?limit=200";
const INVALID: &str = "积分操作的参数或回执不一致。";
const LIMIT: usize = 512 * 1024;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Request {
    Receipt {
        key: String,
    },
    Issue {
        key: String,
        owner_type: String,
        owner_id: String,
        amount_milli: String,
        reason: String,
    },
    History,
    Revoke {
        id: String,
        reason: String,
    },
    SearchUsers {
        #[serde(default)]
        keyword: String,
    },
    UserEnterprises {
        user_id: String,
    },
    TargetBalance {
        owner_type: String,
        owner_id: String,
    },
    Overview,
}

fn integer(text: &str) -> Result<i64, String> {
    text.parse::<i64>()
        .ok()
        .filter(|n| *n > 0 && n.to_string() == text)
        .ok_or_else(|| INVALID.into())
}
fn reason(text: &str) -> Result<&str, String> {
    let text = text.trim();
    if (1..=500).contains(&text.chars().count()) {
        Ok(text)
    } else {
        Err("请填写 1 至 500 字的原因。".into())
    }
}
fn receipt_url(key: &str) -> Result<String, String> {
    let id = Uuid::parse_str(key).map_err(|_| INVALID)?;
    if id.to_string() != key || id.get_version_num() != 4 {
        return Err(INVALID.into());
    }
    Ok(format!("{URL}/{id}/receipt"))
}
#[derive(Deserialize, PartialEq)]
struct Receipt {
    batch_id: i64,
    wallet_id: i64,
    owner_type: String,
    owner_id: i64,
    amount_milli: i64,
    issued_at: String,
}
impl Receipt {
    fn display(&self) -> Result<Value, String> {
        if self.batch_id <= 0
            || self.wallet_id <= 0
            || self.owner_id <= 0
            || self.amount_milli <= 0
            || !matches!(self.owner_type.as_str(), "user" | "enterprise")
        {
            return Err(INVALID.into());
        }
        Ok(
            json!({"batch_id":self.batch_id.to_string(),"wallet_id":self.wallet_id.to_string(),
                  "owner_id":self.owner_id.to_string(),"owner_type":self.owner_type,
                  "amount_milli":self.amount_milli.to_string(),"issued_at":self.issued_at}),
        )
    }
}
#[derive(Deserialize)]
struct History {
    items: Vec<Grant>,
}
#[derive(Deserialize)]
struct Grant {
    id: i64,
    target_user_id: i64,
    target_username: Option<String>,
    enterprise_name: Option<String>,
    product: String,
    status: String,
    effective: bool,
    monthly_token_cap: i64,
    seats: Option<i64>,
    starts_at: String,
    ends_at: String,
    reason: Option<String>,
    revoke_reason: Option<String>,
}
impl Grant {
    fn display(&self) -> Value {
        json!({"id":self.id.to_string(),"target":self.target_username.clone().unwrap_or_else(||self.target_user_id.to_string()),
               "enterprise":self.enterprise_name,"product":self.product,"status":self.status,"effective":self.effective,
               "cap":self.monthly_token_cap.to_string(),"seats":self.seats.map(|x|x.to_string()),
               "starts":self.starts_at,"ends":self.ends_at,"reason":self.reason,"revoke_reason":self.revoke_reason})
    }
}
impl Request {
    pub(crate) async fn run(self, account: &DesktopAccount, scope: &str) -> Result<Value, String> {
        if !desktop_library::access(account, scope)
            .await?
            .platform_owner
        {
            return Err("仅平台最高管理员可查看或办理。".into());
        }
        match self {
            Self::Receipt { key } => {
                let row: Option<Receipt> = account
                    .authorized(scope, Method::GET, &receipt_url(&key)?, None, LIMIT)
                    .await?;
                Ok(row.map(|r| r.display()).transpose()?.unwrap_or(Value::Null))
            }
            Self::Issue {
                key,
                owner_type,
                owner_id,
                amount_milli,
                reason: note,
            } => {
                let path = receipt_url(&key)?;
                if !matches!(owner_type.as_str(), "user" | "enterprise") {
                    return Err(INVALID.into());
                }
                let owner = integer(&owner_id)?;
                let amount = integer(&amount_milli)?;
                let body = json!({"client_request_id":key,"owner_type":owner_type,"owner_id":owner,"amount_milli":amount,"reason":reason(&note)?});
                let known: Option<Receipt> = match account
                    .authorized(scope, Method::GET, &path, None, LIMIT)
                    .await
                {
                    Ok(row) => row,
                    Err(message) => return Ok(json!({"decision":"before_send","message":message})),
                };
                let res: Receipt = match account
                    .authorized_status(scope, Method::POST, URL, Some(body), LIMIT)
                    .await
                {
                    Ok(row) => row,
                    Err((status, message))
                        if known.is_none()
                            && matches!(
                                status,
                                reqwest::StatusCode::BAD_REQUEST
                                    | reqwest::StatusCode::UNPROCESSABLE_ENTITY
                            ) =>
                    {
                        let verified: Option<Receipt> = account
                            .authorized(scope, Method::GET, &path, None, LIMIT)
                            .await?;
                        if verified.is_none() {
                            return Ok(json!({"decision":"declined","message":message}));
                        }
                        return Err("请核对已登记的积分发放回执。".into());
                    }
                    Err((_, message)) => return Err(message),
                };
                let row: Option<Receipt> = account
                    .authorized(scope, Method::GET, &path, None, LIMIT)
                    .await?;
                let checked = row
                    .filter(|r| {
                        r == &res
                            && r.owner_id == owner
                            && r.owner_type == owner_type
                            && r.amount_milli == amount
                    })
                    .ok_or("已提交，发放结果待核对。请用原请求号查回执。")?;
                checked.display()
            }
            Self::History => {
                let rows: History = account
                    .authorized(scope, Method::GET, HISTORY, None, LIMIT)
                    .await?;
                Ok(json!({"items":rows.items.iter().map(Grant::display).collect::<Vec<_>>()}))
            }
            Self::Revoke { id, reason: note } => {
                let id = integer(&id)?;
                let path = format!("/api/billing/admin/entitlement-grants/{id}/revoke");
                let rows: History = account
                    .authorized(scope, Method::GET, HISTORY, None, LIMIT)
                    .await?;
                if !rows
                    .items
                    .iter()
                    .any(|r| r.id == id && r.status == "active")
                {
                    return Err("这份赠予当前不可撤销，请刷新。".into());
                }
                let note = reason(&note)?;
                let ack: Value = account
                    .authorized(
                        scope,
                        Method::POST,
                        &path,
                        Some(json!({"reason":note})),
                        LIMIT,
                    )
                    .await?;
                if ack["id"].as_i64() != Some(id) || ack["status"] != "revoked" {
                    return Err(INVALID.into());
                }
                let rows: History = account
                    .authorized(scope, Method::GET, HISTORY, None, LIMIT)
                    .await?;
                rows.items
                    .iter()
                    .find(|r| {
                        r.id == id
                            && r.status == "revoked"
                            && r.revoke_reason.as_deref() == Some(note)
                    })
                    .map(Grant::display)
                    .ok_or("撤销已提交，尚未读到匹配的记录。".into())
            }
            Self::SearchUsers { keyword } => {
                let kw = keyword.trim();
                if kw.chars().count() > 80 || kw.chars().any(char::is_control) {
                    return Err("搜索关键词无效。".into());
                }
                let mut pairs = vec![("page", "1".to_owned()), ("page_size", "20".to_owned())];
                if !kw.is_empty() {
                    pairs.push(("keyword", kw.to_owned()));
                }
                let query = reqwest::Url::parse_with_params("https://localhost", &pairs)
                    .map_err(|_| INVALID)?;
                let path = format!("/api/users?{}", query.query().unwrap_or(""));
                let data: Value = account.authorized(scope, Method::GET, &path, None, LIMIT).await?;
                let rows = data["items"].as_array().ok_or(INVALID)?;
                let items: Vec<Value> = rows
                    .iter()
                    .filter_map(|u| {
                        let uid = u["id"].as_i64().filter(|n| *n > 0)?;
                        Some(json!({
                            "id": uid.to_string(),
                            "username": u["username"],
                            "nickname": u["nickname"],
                            "email": u["email"],
                            "role": u["role"],
                            "status": u["status"],
                        }))
                    })
                    .collect();
                Ok(json!({ "items": items }))
            }
            Self::UserEnterprises { user_id } => {
                let uid = integer(&user_id)?;
                let path = format!("/api/billing/admin/entitlement-grants/owned-enterprises/{uid}");
                let data: Value = account.authorized(scope, Method::GET, &path, None, LIMIT).await?;
                let rows = data.as_array().ok_or(INVALID)?;
                let items: Vec<Value> = rows
                    .iter()
                    .filter_map(|c| {
                        let cid = c["id"].as_i64().filter(|n| *n > 0)?;
                        Some(json!({
                            "id": cid.to_string(),
                            "name": c["name"],
                        }))
                    })
                    .collect();
                Ok(json!({ "items": items }))
            }
            Self::TargetBalance { owner_type, owner_id } => {
                if !matches!(owner_type.as_str(), "user" | "enterprise") {
                    return Err(INVALID.into());
                }
                let oid = integer(&owner_id)?;
                let path = format!("/api/admin/autoloop/wallet-balance?owner_type={owner_type}&owner_id={oid}");
                let data: Value = account.authorized(scope, Method::GET, &path, None, LIMIT).await?;
                let num_str = |v: &Value| {
                    if let Some(n) = v.as_i64() {
                        Value::String(n.to_string())
                    } else if let Some(n) = v.as_u64() {
                        Value::String(n.to_string())
                    } else if let Some(s) = v.as_str() {
                        Value::String(s.to_owned())
                    } else {
                        Value::String("0".into())
                    }
                };
                Ok(json!({
                    "exists": data["exists"].as_bool().unwrap_or(false),
                    "owner_type": owner_type,
                    "owner_id": oid.to_string(),
                    "available_milli": num_str(&data["available_milli"]),
                    "frozen_milli": num_str(&data["frozen_milli"]),
                    "balance_milli": num_str(&data["balance_milli"]),
                }))
            }
            Self::Overview => {
                let data: Value = account
                    .authorized(scope, Method::GET, "/api/billing/admin/overview?days=30", None, LIMIT)
                    .await?;
                let w = &data["wallet"];
                let num_str = |v: &Value| {
                    if let Some(n) = v.as_i64() {
                        Value::String(n.to_string())
                    } else if let Some(n) = v.as_u64() {
                        Value::String(n.to_string())
                    } else {
                        Value::Null
                    }
                };
                Ok(json!({
                    "personal_available_milli": num_str(&w["personal_available_milli"]),
                    "enterprise_available_milli": num_str(&w["enterprise_available_milli"]),
                    "reserved_milli": num_str(&w["reserved_milli"]),
                    "admin_issued_milli": num_str(&w["admin_issued_milli"]),
                    "wallet_charge_milli": num_str(&w["wallet_charge_milli"]),
                    "pricing": data["pricing"],
                }))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn precise_integer_and_canonical_receipts() {
        assert_eq!(integer("9007199254740993").unwrap(), 9_007_199_254_740_993);
        for bad in ["0", "01", "-1", "1.1", "9223372036854775808"] {
            assert!(integer(bad).is_err());
        }
        assert!(receipt_url(&Uuid::new_v4().to_string()).is_ok());
        assert!(receipt_url("../other").is_err());
        assert!(reason("  ").is_err());
        assert!(serde_json::from_value::<Request>(json!({"action":"search_users","keyword":"li"})).is_ok());
        assert!(serde_json::from_value::<Request>(json!({"action":"user_enterprises","user_id":"12"})).is_ok());
        assert!(serde_json::from_value::<Request>(json!({"action":"target_balance","owner_type":"user","owner_id":"12"})).is_ok());
        assert!(serde_json::from_value::<Request>(json!({"action":"overview"})).is_ok());
    }
}
