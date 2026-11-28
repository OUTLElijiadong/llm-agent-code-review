use reqwest::{header, Client, StatusCode, Url};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::desktop_device::{read_reply_body, ORIGIN};
use super::desktop_enterprise_community::valid_time;
use super::desktop_enterprise_directory::{identifier, PAIRING_LOST};

const PATH: &str = "/api/desktop-devices/billing/wallet";
const PAGE_SIZE: usize = 20;
const MAX_REPLY_BYTES: usize = 32 * 1024;
const INVALID_SCOPE: &str = "钱包查询范围无效。";
const INVALID_REPLY: &str = "无法核对钱包回执。";
const FORBIDDEN: &str = "当前钱包权限已变化。";
const UNSUPPORTED: &str = "当前主站暂未提供钱包。";
const RATE_LIMITED: &str = "查询频繁，请稍后重试。";
const UNAVAILABLE: &str = "暂时无法读取钱包，请重试。";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Request {
    enterprise_id: Option<String>,
    before_id: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Wallet {
    device_id: Uuid,
    account_id: String,
    enterprise_id: Option<String>,
    available_milli: String,
    reserved_milli: String,
    refund_reserved_milli: String,
    reviewer: Option<bool>,
    enterprise_subscription: Option<Subscription>,
    auto_renewal: AutoRenewal,
    items: Vec<Item>,
    next_before_id: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Subscription {
    active: bool,
    status: SubscriptionStatus,
    seat_limit: Option<u32>,
    expires_at: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum SubscriptionStatus {
    Active,
    Grace,
    Expired,
    None,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct AutoRenewal {
    enabled: bool,
    quantity: Option<u32>,
    max_amount_milli: Option<String>,
    last_attempt: Option<Attempt>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Attempt {
    status: AttemptStatus,
    at: String,
    order_status: Option<OrderStatus>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum AttemptStatus {
    Paid,
    PriceLimit,
    InsufficientBalance,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum OrderStatus {
    Paid,
    Refunded,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Item {
    id: String,
    kind: ItemKind,
    amount_milli: String,
    created_at: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum ItemKind {
    Subscription,
    Purchase,
    Trial,
    Permanent,
    AdminTopup,
    WalletRefund,
}

impl Request {
    fn url(&self) -> Result<Url, String> {
        let mut url = Url::parse(&format!("{ORIGIN}{PATH}")).map_err(|_| INVALID_SCOPE)?;
        let mut query = url.query_pairs_mut();
        query.append_pair("limit", &PAGE_SIZE.to_string());
        for (key, value) in [
            ("enterprise_id", self.enterprise_id.as_deref()),
            ("before_id", self.before_id.as_deref()),
        ] {
            if let Some(value) = value {
                identifier(value).ok_or(INVALID_SCOPE)?;
                query.append_pair(key, value);
            }
        }
        drop(query);
        Ok(url)
    }

    pub(super) async fn execute(
        self,
        client: &Client,
        proof: header::HeaderValue,
        expected_device: Uuid,
        expected_account: &str,
    ) -> Result<Wallet, String> {
        if identifier(expected_account).is_none() || expected_device.is_nil() {
            return Err(INVALID_SCOPE.into());
        }
        let reply = client
            .get(self.url()?)
            .header(header::AUTHORIZATION, proof)
            .send()
            .await
            .map_err(|_| UNAVAILABLE)?;
        if let Some(error) = status_error(reply.status()) {
            return Err(error.into());
        }
        let wallet: Wallet = read_reply_body(reply, MAX_REPLY_BYTES)
            .await
            .map_err(|_| INVALID_REPLY)?;
        if !wallet.matches(&self, expected_device, expected_account) {
            return Err(INVALID_REPLY.into());
        }
        Ok(wallet)
    }
}

impl Wallet {
    fn matches(&self, request: &Request, device: Uuid, account: &str) -> bool {
        let enterprise = request.enterprise_id.is_some();
        if self.device_id != device
            || self.account_id != account
            || self.enterprise_id != request.enterprise_id
            || self.reviewer.is_some() == enterprise
            || self.enterprise_subscription.is_some() != enterprise
            || !self
                .enterprise_subscription
                .as_ref()
                .is_none_or(Subscription::valid)
            || !self.auto_renewal.valid(enterprise)
            || !valid_amount(&self.available_milli)
            || !valid_amount(&self.reserved_milli)
            || !valid_amount(&self.refund_reserved_milli)
            || self.items.len() > PAGE_SIZE
        {
            return false;
        }

        let mut before = request.before_id.as_deref().and_then(identifier);
        for item in &self.items {
            let Some(id) = identifier(&item.id) else {
                return false;
            };
            if before.is_some_and(|before_id| id >= before_id)
                || !valid_amount(&item.amount_milli)
                || !valid_utc(&item.created_at)
            {
                return false;
            }
            before = Some(id);
        }
        self.next_before_id.as_ref().is_none_or(|cursor| {
            self.items.len() == PAGE_SIZE
                && self.items.last().is_some_and(|item| &item.id == cursor)
        })
    }
}

impl Subscription {
    fn valid(&self) -> bool {
        let has_access_period = matches!(
            self.status,
            SubscriptionStatus::Active | SubscriptionStatus::Grace
        );
        (!self.active || has_access_period)
            && self
                .seat_limit
                .is_none_or(|seats| has_access_period && seats > 0)
            && self.expires_at.as_deref().is_none_or(valid_utc)
    }
}

impl AutoRenewal {
    fn valid(&self, enterprise: bool) -> bool {
        let maximum_quantity = if enterprise { 10_000 } else { 1 };
        self.quantity
            .is_none_or(|quantity| (1..=maximum_quantity).contains(&quantity))
            && self.max_amount_milli.as_deref().is_none_or(valid_amount)
            && (!self.enabled
                || (self.quantity.is_some()
                    && self
                        .max_amount_milli
                        .as_deref()
                        .is_some_and(|value| value != "0")))
            && self.last_attempt.as_ref().is_none_or(|attempt| {
                self.enabled
                    && valid_utc(&attempt.at)
                    && (attempt.order_status.is_none()
                        || matches!(attempt.status, AttemptStatus::Paid))
            })
    }
}

pub(super) fn valid_amount(value: &str) -> bool {
    value == "0"
        || ((1..=38).contains(&value.len())
            && !value.starts_with('0')
            && value.bytes().all(|byte| byte.is_ascii_digit()))
}

pub(super) fn valid_utc(value: &str) -> bool {
    value.ends_with('Z') && valid_time(Some(value))
}

fn status_error(status: StatusCode) -> Option<&'static str> {
    match status {
        StatusCode::OK => None,
        StatusCode::UNAUTHORIZED => Some(PAIRING_LOST),
        StatusCode::FORBIDDEN => Some(FORBIDDEN),
        StatusCode::NOT_FOUND | StatusCode::METHOD_NOT_ALLOWED => Some(UNSUPPORTED),
        StatusCode::TOO_MANY_REQUESTS => Some(RATE_LIMITED),
        _ => Some(UNAVAILABLE),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ACCOUNT: &str = "9007199254740993";
    const ENTERPRISE: &str = "9007199254740995";

    fn request() -> Request {
        Request {
            enterprise_id: Some(ENTERPRISE.into()),
            before_id: Some("40".into()),
        }
    }

    fn wallet(device: Uuid) -> Wallet {
        serde_json::from_value(serde_json::json!({
            "device_id": device, "account_id": ACCOUNT, "enterprise_id": ENTERPRISE,
            "available_milli": "18446744073709551614", "reserved_milli": "1200",
            "refund_reserved_milli": "35", "reviewer": null,
            "enterprise_subscription": {"active": true, "status": "grace", "seat_limit": 8, "expires_at": "2026-11-20T12:00:00Z"},
            "auto_renewal": {"enabled": true, "quantity": 8, "max_amount_milli": "9007199254740999",
                "last_attempt": {"status": "insufficient_balance", "at": "2026-11-19T12:00:00Z", "order_status": null}},
            "items": [{"id": "39", "kind": "wallet_refund", "amount_milli": "9007199254741001",
                "created_at": "2026-11-19T12:01:00Z"}], "next_before_id": null
        })).unwrap()
    }

    #[test]
    fn builds_a_fixed_read_url_and_rejects_invalid_identifiers() {
        let request = request();
        let url = request.url().unwrap();
        assert_eq!(url.origin().ascii_serialization(), ORIGIN);
        assert_eq!(url.path(), "/api/desktop-devices/billing/wallet");
        assert_eq!(
            url.query(),
            Some("limit=20&enterprise_id=9007199254740995&before_id=40")
        );
        for invalid in ["0", "01", "-1", "9223372036854775808", "1&other=2"] {
            assert!(Request {
                enterprise_id: Some(invalid.into()),
                before_id: None
            }
            .url()
            .is_err());
            assert!(Request {
                enterprise_id: None,
                before_id: Some(invalid.into())
            }
            .url()
            .is_err());
        }
    }

    #[test]
    fn validates_precision_without_numeric_conversion_and_enforces_scope() {
        let request = request();
        let device = Uuid::new_v4();
        let mut wallet = wallet(device);
        assert!(wallet.matches(&request, device, ACCOUNT));
        assert_eq!(
            serde_json::to_value(&wallet).unwrap()["available_milli"],
            "18446744073709551614"
        );
        assert!(!wallet.matches(&request, Uuid::new_v4(), ACCOUNT));
        assert!(!wallet.matches(&request, device, "42"));
        assert!(!wallet.matches(
            &Request {
                enterprise_id: None,
                before_id: None
            },
            device,
            ACCOUNT
        ));
        for invalid in [
            "",
            "-1",
            "01",
            "1.2",
            "1e3",
            "９",
            "000000000000000000000000000000000000001",
        ] {
            wallet.available_milli = invalid.into();
            assert!(!wallet.matches(&request, device, ACCOUNT));
        }
    }

    #[test]
    fn requires_descending_ids_and_only_accepts_the_last_id_as_the_cursor() {
        let device = Uuid::new_v4();
        let request = request();
        let mut wallet = wallet(device);
        wallet.next_before_id = Some("39".into());
        assert!(!wallet.matches(&request, device, ACCOUNT));
        let row = wallet.items.pop().unwrap();
        wallet.items = (20..40)
            .rev()
            .map(|id| Item {
                id: id.to_string(),
                ..row.clone()
            })
            .collect();
        wallet.next_before_id = Some("20".into());
        assert!(wallet.matches(&request, device, ACCOUNT));
        wallet.items[0].id = "40".into();
        assert!(!wallet.matches(&request, device, ACCOUNT));
        wallet.items[0].id = "38".into();
        assert!(!wallet.matches(&request, device, ACCOUNT));
    }

    #[test]
    fn separates_no_wallet_state_from_permission_and_transport_errors() {
        let device = Uuid::new_v4();
        let mut wallet = wallet(device);
        wallet.enterprise_id = None;
        wallet.enterprise_subscription = None;
        wallet.reviewer = Some(false);
        wallet.auto_renewal = AutoRenewal {
            enabled: false,
            quantity: None,
            max_amount_milli: None,
            last_attempt: None,
        };
        wallet.available_milli = "0".into();
        wallet.reserved_milli = "0".into();
        wallet.refund_reserved_milli = "0".into();
        wallet.items.clear();
        let request = Request {
            enterprise_id: None,
            before_id: None,
        };
        assert!(wallet.matches(&request, device, ACCOUNT));
        assert_eq!(status_error(StatusCode::UNAUTHORIZED), Some(PAIRING_LOST));
        assert_eq!(status_error(StatusCode::FORBIDDEN), Some(FORBIDDEN));
        assert_eq!(status_error(StatusCode::NOT_FOUND), Some(UNSUPPORTED));
        assert_eq!(
            status_error(StatusCode::TOO_MANY_REQUESTS),
            Some(RATE_LIMITED)
        );
        assert_eq!(
            status_error(StatusCode::SERVICE_UNAVAILABLE),
            Some(UNAVAILABLE)
        );
    }
}
