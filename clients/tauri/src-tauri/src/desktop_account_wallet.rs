use super::desktop_account::DesktopAccount;
use reqwest::{Method, StatusCode};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use uuid::{Uuid, Version};

const PURCHASE: &str = "/api/billing/wallet/subscriptions/purchase";
const INVALID: &str = "无法核对账号钱包回执。";
const PARAMS: &str = "请核对订阅、金额和订单编号。";

pub(crate) fn checkout_rejection(
    path: &str,
    status: StatusCode,
    bytes: &[u8],
) -> Option<&'static str> {
    if path != PURCHASE || status != StatusCode::CONFLICT {
        return None;
    }
    let data: Value = serde_json::from_slice(bytes).ok()?;
    match data.pointer("/detail/code")?.as_str()? {
        "PRICING_CHANGED" => Some("积分价格已变化，主站未扣款。"),
        "INSUFFICIENT_BALANCE" => Some("积分余额不足，主站未扣款。"),
        _ => None,
    }
}

#[derive(Deserialize)]
#[serde(tag = "product", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Selection {
    ReviewerMonth,
    EnterpriseCreate {
        quantity: u32,
        enterprise_name: String,
    },
    EnterpriseRenew {
        quantity: u32,
        enterprise_id: String,
    },
}

fn positive(value: &str) -> Result<i64, String> {
    value
        .parse::<i64>()
        .ok()
        .filter(|v| *v > 0 && v.to_string() == value)
        .ok_or(PARAMS.into())
}

impl Selection {
    fn fields(&self) -> Result<Value, String> {
        match self {
            Self::ReviewerMonth => Ok(json!({"product":"reviewer_month","quantity":1})),
            Self::EnterpriseCreate {
                quantity,
                enterprise_name,
            } if (1..=10000).contains(quantity)
                && (1..=120).contains(&enterprise_name.chars().count())
                && enterprise_name.trim() == enterprise_name
                && !enterprise_name.chars().any(char::is_control) =>
            {
                Ok(
                    json!({"product":"enterprise_create","quantity":quantity,"enterprise_name":enterprise_name}),
                )
            }
            Self::EnterpriseRenew {
                quantity,
                enterprise_id,
            } if (1..=10000).contains(quantity) => Ok(
                json!({"product":"enterprise_renew","quantity":quantity,"enterprise_id":positive(enterprise_id)?}),
            ),
            _ => Err(PARAMS.into()),
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum WalletRequest {
    Balance,
    Entitlement,
    Pricing,
    Renewal,
    SetRenewal {
        enabled: bool,
        max_amount_milli: Option<String>,
    },
    Grants {
        before_id: Option<String>,
    },
    Orders {
        before_id: Option<String>,
    },
    Order {
        order_no: String,
    },
    Refund {
        order_no: String,
    },
    RequestRefund {
        order_no: String,
        reason: String,
    },
    Quote {
        selection: Selection,
    },
    Purchase {
        selection: Selection,
        client_request_id: Uuid,
        expected_pricing_version: String,
        expected_amount_milli: String,
    },
}

fn page(leaf: &str, cursor: Option<&str>) -> Result<String, String> {
    let mut route = format!("/api/billing/{leaf}?limit=20");
    if let Some(cursor) = cursor {
        route.push_str(&format!("&before_id={}", positive(cursor)?));
    }
    Ok(route)
}

fn order_route(reference: &str, suffix: &str) -> Result<String, String> {
    if reference.is_empty()
        || reference.len() > 64
        || !reference
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err(PARAMS.into());
    }
    Ok(format!("/api/billing/orders/{reference}{suffix}"))
}

fn pick(data: &Value, keys: &[&str]) -> Result<Value, String> {
    let object = data.as_object().ok_or(INVALID)?;
    let mut out = Map::new();
    for &key in keys {
        if let Some(v) = object.get(key) {
            let v = match v {
                Value::Number(n) if n.is_i64() || n.is_u64() => Value::String(n.to_string()),
                Value::String(_) | Value::Bool(_) | Value::Null => v.clone(),
                _ => return Err(INVALID.into()),
            };
            out.insert(key.to_string(), v);
        }
    }
    Ok(Value::Object(out))
}

const ORDER_FIELDS: &[&str] = &[
    "order_no",
    "detail_access",
    "status",
    "payment_status",
    "channel",
    "product",
    "quantity",
    "enterprise_id",
    "amount_fen",
    "amount_milli",
    "pricing_version",
    "created_at",
    "starts_at",
    "ends_at",
    "refund_no",
    "refunded_at",
    "refunded_milli",
];

fn refund(data: &Value, order_no: &str) -> Result<Value, String> {
    if data.is_null() {
        return Ok(Value::Null);
    }
    if data["order_no"] != order_no
        || data["refund_no"].as_str().unwrap_or("").is_empty()
        || data["status"].as_str().unwrap_or("").is_empty()
    {
        return Err(INVALID.into());
    }
    pick(
        data,
        &[
            "order_no",
            "refund_no",
            "status",
            "reason",
            "review_note",
            "channel",
            "amount_fen",
            "amount_milli",
            "created_at",
            "updated_at",
            "completed_at",
        ],
    )
}

impl WalletRequest {
    fn request(&self) -> Result<(Method, String, Option<Value>), String> {
        use WalletRequest::*;
        let base = "/api/billing/wallet/subscriptions";
        let read = |path: String| Ok((Method::GET, path, None));
        match self {
            Balance => read("/api/billing/wallet".into()),
            Entitlement => read("/api/billing/entitlement".into()),
            Pricing => read("/api/billing/pricing".into()),
            Renewal => read(format!("{base}/auto-renewal")),
            SetRenewal {
                enabled,
                max_amount_milli,
            } => {
                let body = match (enabled, max_amount_milli.as_deref()) {
                    (true, Some(amount)) => {
                        json!({"enabled":true,"quantity":1,"max_amount_milli":positive(amount)?})
                    }
                    (false, None) => json!({"enabled":false}),
                    _ => return Err(PARAMS.into()),
                };
                Ok((Method::PUT, format!("{base}/auto-renewal"), Some(body)))
            }
            Grants { before_id } => read(page("wallet/grants", before_id.as_deref())?),
            Orders { before_id } => read(page("order-history", before_id.as_deref())?),
            Order { order_no } => read(order_route(order_no, "?amount_format=decimal_string")?),
            Refund { order_no } => read(order_route(
                order_no,
                "/refunds?amount_format=decimal_string",
            )?),
            RequestRefund { order_no, reason } => {
                if reason.trim().is_empty() || reason.chars().count() > 500 {
                    return Err(PARAMS.into());
                }
                Ok((
                    Method::POST,
                    order_route(order_no, "/refunds")?,
                    Some(json!({"reason":reason.trim()})),
                ))
            }
            Quote { selection } => Ok((
                Method::POST,
                format!("{base}/quote"),
                Some(selection.fields()?),
            )),
            Purchase {
                selection,
                client_request_id,
                expected_pricing_version,
                expected_amount_milli,
            } => {
                if client_request_id.get_version() != Some(Version::Random)
                    || expected_pricing_version.trim().is_empty()
                    || expected_pricing_version.chars().count() > 64
                {
                    return Err(PARAMS.into());
                }
                let mut body = selection.fields()?;
                body["client_request_id"] = json!(client_request_id);
                body["expected_pricing_version"] = json!(expected_pricing_version);
                body["expected_amount_milli"] = json!(positive(expected_amount_milli)?);
                Ok((Method::POST, PURCHASE.into(), Some(body)))
            }
        }
    }

    pub(crate) async fn execute(
        &self,
        account: &DesktopAccount,
        scope: &str,
    ) -> Result<Value, String> {
        use WalletRequest::*;
        let (method, path, body) = self.request()?;
        let data: Value = account
            .authorized(scope, method, &path, body, 256 * 1024)
            .await?;
        match self {
            Balance if data["available_milli"].as_i64().is_some() => {
                pick(&data, &["available_milli"])
            }
            Entitlement if data["reviewer"].is_boolean() => {
                pick(&data, &["reviewer", "enforcement_enabled"])
            }
            Pricing if data["pricing_version"].is_string() => {
                let mut out = pick(
                    &data,
                    &[
                        "currency",
                        "pricing_version",
                        "pricing_effective_at",
                        "next_pricing_effective_at",
                        "sales_enabled",
                        "model_pricing_ready",
                        "tool_milli_credits_per_success",
                    ],
                )?;
                if data["reviewer_month"].is_object() {
                    out["reviewer_month"] = data["reviewer_month"].clone();
                }
                if data["enterprise_seat_month"].is_object() {
                    out["enterprise_seat_month"] = data["enterprise_seat_month"].clone();
                }
                if data["credit_pack"].is_object() {
                    out["credit_pack"] = data["credit_pack"].clone();
                }
                if data["channels"].is_object() {
                    out["channels"] = data["channels"].clone();
                }
                if data["model_milli_per_token"].is_object() {
                    out["model_milli_per_token"] = data["model_milli_per_token"].clone();
                }
                if let Some(models) = data["billable_models"].as_array() {
                    out["billable_models"] = Value::Array(models.iter().take(30).cloned().collect());
                }
                Ok(out)
            }
            Renewal | SetRenewal { .. } if data["enabled"].is_boolean() => pick(
                &data,
                &[
                    "enabled",
                    "quantity",
                    "max_amount_milli",
                    "authorized_at",
                    "revoked_at",
                ],
            ),
            Grants { .. } | Orders { .. } => {
                let keys = if matches!(self, Grants { .. }) {
                    &["id", "amount_milli", "created_at"][..]
                } else {
                    ORDER_FIELDS
                };
                let rows = data["items"].as_array().ok_or(INVALID)?;
                if rows.len() > 20 {
                    return Err(INVALID.into());
                }
                let mut out = pick(&data, &["next_before_id"])?;
                let cursor = &out["next_before_id"];
                if !cursor.is_null() {
                    positive(cursor.as_str().ok_or(INVALID)?)?;
                }
                out["items"] = Value::Array(
                    rows.iter()
                        .map(|row| pick(row, keys))
                        .collect::<Result<_, _>>()?,
                );
                Ok(out)
            }
            Order { order_no } if data["order_no"] == order_no.as_str() => {
                pick(&data, ORDER_FIELDS)
            }
            Refund { order_no } => refund(&data, order_no),
            RequestRefund { order_no, .. } if !data.is_null() => refund(&data, order_no),
            Quote { selection } => {
                let expected = selection.fields()?;
                if expected
                    .as_object()
                    .ok_or(PARAMS)?
                    .iter()
                    .any(|(k, v)| data.get(k) != Some(v))
                    || data["amount_milli"].as_i64().filter(|n| *n > 0).is_none()
                    || data["available_milli"].as_i64().is_none()
                    || data["pricing_version"].as_str().unwrap_or("").is_empty()
                {
                    return Err(INVALID.into());
                }
                pick(
                    &data,
                    &[
                        "product",
                        "quantity",
                        "enterprise_id",
                        "enterprise_name",
                        "pricing_version",
                        "amount_milli",
                        "available_milli",
                    ],
                )
            }
            Purchase {
                selection,
                expected_pricing_version,
                expected_amount_milli,
                ..
            } => {
                let expected = selection.fields()?;
                if data["product"] != expected["product"]
                    || data["quantity"] != expected["quantity"]
                    || (matches!(selection, Selection::EnterpriseRenew { .. })
                        && data["enterprise_id"] != expected["enterprise_id"])
                    || (matches!(selection, Selection::ReviewerMonth)
                        && !data["enterprise_id"].is_null())
                    || (matches!(selection, Selection::EnterpriseCreate { .. })
                        && data["enterprise_id"].as_i64().filter(|n| *n > 0).is_none())
                    || data["status"] != "paid"
                    || data["payment_status"] != "paid"
                    || data["channel"] != "wallet"
                    || data["pricing_version"] != expected_pricing_version.as_str()
                    || data["amount_milli"].as_i64() != Some(positive(expected_amount_milli)?)
                    || data["amount_fen"] != 0
                {
                    return Err(INVALID.into());
                }
                order_route(data["order_no"].as_str().ok_or(INVALID)?, "")?;
                pick(&data, ORDER_FIELDS)
            }
            _ => Err(INVALID.into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_account_wallet_routes_and_exact_amounts() {
        let parse = |v| {
            serde_json::from_value::<WalletRequest>(v)
                .unwrap()
                .request()
        };
        assert!(parse(json!({"action":"order","order_no":"a/refresh"})).is_err());
        assert!(parse(json!({"action":"grants","before_id":"01"})).is_err());
        assert!(
            parse(json!({"action":"set_renewal","enabled":false,"max_amount_milli":"1"})).is_err()
        );
        let (_,path,body)=parse(json!({"action":"purchase","selection":{"product":"reviewer_month"},
            "client_request_id":"31fb5ad8-6b7d-4770-b4e7-76bb9733e462","expected_pricing_version":"p1",
            "expected_amount_milli":"9007199254740995"})).unwrap();
        assert_eq!(path, PURCHASE);
        assert_eq!(
            body.unwrap()["expected_amount_milli"].as_i64(),
            Some(9007199254740995)
        );
        let projected = pick(
            &json!({"amount_milli":9007199254740995_i64,"payment_code_url":"secret"}),
            &["amount_milli"],
        )
        .unwrap();
        assert_eq!(projected, json!({"amount_milli":"9007199254740995"}));
        assert_eq!(
            checkout_rejection(
                PURCHASE,
                StatusCode::CONFLICT,
                br#"{"detail":{"code":"PRICING_CHANGED"}}"#
            ),
            Some("积分价格已变化，主站未扣款。")
        );
        assert!(checkout_rejection(
            PURCHASE,
            StatusCode::BAD_GATEWAY,
            br#"{"detail":{"code":"PRICING_CHANGED"}}"#
        )
        .is_none());
        let (_, pricing_path, _) = parse(json!({"action":"pricing"})).unwrap();
        assert_eq!(pricing_path, "/api/billing/pricing");
    }
}
