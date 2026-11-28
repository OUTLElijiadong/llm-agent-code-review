use reqwest::{header, Client, Method, StatusCode, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::{Uuid, Version};

use super::desktop_billing::{valid_amount, valid_utc};
use super::desktop_device::{read_reply_body, ORIGIN};
use super::desktop_enterprise_directory::{identifier, PAIRING_LOST};

const CHECKOUT_PATH: &str = "/api/desktop-devices/billing/checkout";
const PAGE_SIZE: usize = 20;
const MAX_REPLY_BYTES: usize = 64 * 1024;
const MAX_ERROR_BYTES: usize = 4 * 1024;
const INVALID_SCOPE: &str = "请核对订阅数量、企业信息或本人密码。";
const INVALID_REPLY: &str = "无法核对钱包交易回执。";
const FORBIDDEN: &str = "当前钱包权限已变化。";
const WRONG_PASSWORD: &str = "当前账户密码不正确。";
const PRICE_CHANGED: &str = "积分价格已更新，请重新报价。";
const INSUFFICIENT: &str = "可用积分不足。";
const REQUEST_CONFLICT: &str = "请求编号已有订单，请先核对。";
const UNAVAILABLE: &str = "暂时无法连接钱包交易，请重试。";

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum Request {
    Quote {
        product: Product,
        quantity: u32,
        enterprise_id: Option<String>,
        enterprise_name: Option<String>,
    },
    Purchase {
        product: Product,
        quantity: u32,
        enterprise_id: Option<String>,
        enterprise_name: Option<String>,
        client_request_id: Uuid,
        expected_pricing_version: String,
        expected_amount_milli: String,
        password: String,
    },
    Orders {
        enterprise_id: Option<String>,
        before_id: Option<String>,
        client_request_id: Option<Uuid>,
    },
}

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(super) enum Product {
    ReviewerMonth,
    EnterpriseCreate,
    EnterpriseRenew,
}

#[derive(Serialize)]
struct Selection<'a> {
    product: Product,
    quantity: u32,
    enterprise_id: Option<&'a str>,
    enterprise_name: Option<&'a str>,
}

#[derive(Serialize)]
struct Purchase<'a> {
    #[serde(flatten)]
    selection: Selection<'a>,
    client_request_id: Uuid,
    expected_pricing_version: &'a str,
    expected_amount_milli: &'a str,
    password: &'a str,
}

#[derive(Serialize)]
#[serde(untagged)]
pub(super) enum Reply {
    Quote(QuoteEnvelope),
    Orders(OrdersEnvelope),
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct QuoteEnvelope {
    device_id: Uuid,
    account_id: String,
    enterprise_id: Option<String>,
    quote: Quote,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Quote {
    product: Product,
    quantity: u32,
    enterprise_name: Option<String>,
    pricing_version: String,
    amount_milli: String,
    available_milli: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct OrdersEnvelope {
    device_id: Uuid,
    account_id: String,
    enterprise_id: Option<String>,
    client_request_id: Option<Uuid>,
    items: Vec<Order>,
    next_before_id: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Order {
    id: String,
    order_no: String,
    product: Product,
    quantity: u32,
    amount_milli: String,
    enterprise_id: Option<String>,
    enterprise_name: Option<String>,
    starts_at: String,
    ends_at: String,
    created_at: String,
    status: OrderStatus,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum OrderStatus {
    Paid,
    Refunded,
}

struct Prepared {
    method: Method,
    url: Url,
    body: Option<Value>,
}

impl Request {
    fn enterprise(&self) -> Option<&str> {
        match self {
            Self::Quote { enterprise_id, .. }
            | Self::Purchase { enterprise_id, .. }
            | Self::Orders { enterprise_id, .. } => enterprise_id.as_deref(),
        }
    }

    fn selection(&self) -> Option<Selection<'_>> {
        match self {
            Self::Quote {
                product,
                quantity,
                enterprise_id,
                enterprise_name,
            }
            | Self::Purchase {
                product,
                quantity,
                enterprise_id,
                enterprise_name,
                ..
            } => Some(Selection {
                product: *product,
                quantity: *quantity,
                enterprise_id: enterprise_id.as_deref(),
                enterprise_name: enterprise_name.as_deref().map(str::trim),
            }),
            Self::Orders { .. } => None,
        }
    }

    fn prepare(&self) -> Result<Prepared, String> {
        let selection = self.selection();
        if self.enterprise().is_some_and(|id| identifier(id).is_none())
            || selection
                .as_ref()
                .is_some_and(|selection| !selection.valid())
        {
            return Err(INVALID_SCOPE.into());
        }
        let (method, path, body) = match self {
            Self::Quote { .. } => (Method::POST, "quote", Some(json!(selection))),
            Self::Purchase {
                client_request_id,
                expected_pricing_version,
                expected_amount_milli,
                password,
                ..
            } => {
                if !valid_request_id(client_request_id)
                    || !valid_version(expected_pricing_version)
                    || !positive_amount(expected_amount_milli)
                    || password.is_empty()
                    || password.len() > 72
                    || password.contains('\0')
                {
                    return Err(INVALID_SCOPE.into());
                }
                let purchase = Purchase {
                    selection: selection.ok_or(INVALID_SCOPE)?,
                    client_request_id: *client_request_id,
                    expected_pricing_version,
                    expected_amount_milli,
                    password,
                };
                (Method::POST, "purchase", Some(json!(purchase)))
            }
            Self::Orders { .. } => (Method::GET, "orders", None),
        };
        let mut url =
            Url::parse(&format!("{ORIGIN}{CHECKOUT_PATH}/{path}")).map_err(|_| INVALID_SCOPE)?;
        if let Self::Orders {
            enterprise_id,
            before_id,
            client_request_id,
        } = self
        {
            if before_id
                .as_deref()
                .is_some_and(|id| identifier(id).is_none())
                || client_request_id
                    .as_ref()
                    .is_some_and(|id| !valid_request_id(id))
                || (client_request_id.is_some() && before_id.is_some())
            {
                return Err(INVALID_SCOPE.into());
            }
            let mut query = url.query_pairs_mut();
            if let Some(enterprise) = enterprise_id {
                query.append_pair("enterprise_id", enterprise);
            }
            if let Some(before) = before_id {
                query.append_pair("before_id", before);
            }
            if let Some(request_id) = client_request_id {
                query.append_pair("client_request_id", &request_id.to_string());
            }
        }
        Ok(Prepared { method, url, body })
    }

    pub(super) async fn execute(
        self,
        http: &Client,
        proof: header::HeaderValue,
        device: Uuid,
        account: &str,
    ) -> Result<Reply, String> {
        if device.is_nil() || identifier(account).is_none() {
            return Err(INVALID_SCOPE.into());
        }
        let prepared = self.prepare()?;
        let mut request = http
            .request(prepared.method, prepared.url)
            .header(header::AUTHORIZATION, proof);
        if let Some(body) = prepared.body {
            request = request.json(&body);
        }
        let response = request.send().await.map_err(|_| UNAVAILABLE)?;
        let status = response.status();
        if status != StatusCode::OK {
            let code = if matches!(status, StatusCode::FORBIDDEN | StatusCode::CONFLICT) {
                error_code(response).await
            } else {
                None
            };
            return Err(status_error(status, code).into());
        }
        if matches!(self, Self::Quote { .. }) {
            let quote: QuoteEnvelope = read_reply_body(response, MAX_REPLY_BYTES)
                .await
                .map_err(|_| INVALID_REPLY)?;
            if !quote.matches(&self, device, account) {
                return Err(INVALID_REPLY.into());
            }
            Ok(Reply::Quote(quote))
        } else {
            let orders: OrdersEnvelope = read_reply_body(response, MAX_REPLY_BYTES)
                .await
                .map_err(|_| INVALID_REPLY)?;
            if !orders.matches(&self, device, account) {
                return Err(INVALID_REPLY.into());
            }
            Ok(Reply::Orders(orders))
        }
    }
}

impl Selection<'_> {
    fn valid(&self) -> bool {
        (1..=10000).contains(&self.quantity)
            && match self.product {
                Product::ReviewerMonth => {
                    self.quantity == 1
                        && self.enterprise_id.is_none()
                        && self.enterprise_name.is_none()
                }
                Product::EnterpriseCreate => {
                    self.enterprise_id.is_none() && self.enterprise_name.is_some_and(valid_name)
                }
                Product::EnterpriseRenew => {
                    self.enterprise_id.and_then(identifier).is_some()
                        && self.enterprise_name.is_none()
                }
            }
    }
}

impl QuoteEnvelope {
    fn matches(&self, request: &Request, device: Uuid, account: &str) -> bool {
        let Some(selection) = request.selection() else {
            return false;
        };
        matches!(request, Request::Quote { .. })
            && self.device_id == device
            && self.account_id == account
            && self.enterprise_id.as_deref() == selection.enterprise_id
            && self.quote.product == selection.product
            && self.quote.quantity == selection.quantity
            && self.quote.enterprise_name.as_deref() == selection.enterprise_name
            && valid_version(&self.quote.pricing_version)
            && positive_amount(&self.quote.amount_milli)
            && valid_amount(&self.quote.available_milli)
    }
}

impl OrdersEnvelope {
    fn matches(&self, request: &Request, device: Uuid, account: &str) -> bool {
        let scope = request.enterprise();
        if self.device_id != device
            || self.account_id != account
            || self.enterprise_id.as_deref() != scope
            || self.items.len() > PAGE_SIZE
            || !self.items.iter().all(|item| item.valid(scope))
        {
            return false;
        }
        match request {
            Request::Quote { .. } => false,
            Request::Purchase {
                client_request_id,
                expected_amount_milli,
                ..
            } => {
                let Some(selection) = request.selection() else {
                    return false;
                };
                self.client_request_id == Some(*client_request_id)
                    && self.next_before_id.is_none()
                    && matches!(self.items.as_slice(), [item]
                        if item.product == selection.product && item.quantity == selection.quantity
                        && item.amount_milli == *expected_amount_milli
                        && (item.product != Product::EnterpriseCreate
                            || item.enterprise_name.as_deref() == selection.enterprise_name))
            }
            Request::Orders {
                before_id,
                client_request_id,
                ..
            } => {
                if self.client_request_id != *client_request_id {
                    return false;
                }
                if client_request_id.is_some() {
                    return self.items.len() <= 1 && self.next_before_id.is_none();
                }
                let mut previous = before_id.as_deref().and_then(identifier);
                for item in &self.items {
                    let Some(id) = identifier(&item.id) else {
                        return false;
                    };
                    if previous.is_some_and(|before| id >= before) {
                        return false;
                    }
                    previous = Some(id);
                }
                self.next_before_id.as_ref().is_none_or(|next| {
                    self.items.len() == PAGE_SIZE
                        && self.items.last().is_some_and(|last| last.id == *next)
                })
            }
        }
    }
}

impl Order {
    fn valid(&self, scope: Option<&str>) -> bool {
        let company = self.enterprise_id.as_deref();
        identifier(&self.id).is_some()
            && (1..=64).contains(&self.order_no.len())
            && self
                .order_no
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"-_".contains(&byte))
            && (1..=10000).contains(&self.quantity)
            && positive_amount(&self.amount_milli)
            && self.enterprise_name.as_deref().is_none_or(valid_name)
            && [
                self.starts_at.as_str(),
                self.ends_at.as_str(),
                self.created_at.as_str(),
            ]
            .into_iter()
            .all(valid_utc)
            && match self.product {
                Product::ReviewerMonth => {
                    scope.is_none() && company.is_none() && self.quantity == 1
                }
                Product::EnterpriseCreate => {
                    scope.is_none() && company.and_then(identifier).is_some()
                }
                Product::EnterpriseRenew => scope.is_some() && company == scope,
            }
    }
}

fn valid_request_id(id: &Uuid) -> bool {
    id.get_version() == Some(Version::Random)
}

fn valid_name(value: &str) -> bool {
    (1..=120).contains(&value.chars().count()) && !value.chars().any(char::is_control)
}

fn valid_version(value: &str) -> bool {
    (1..=64).contains(&value.chars().count())
        && !value.trim().is_empty()
        && !value.chars().any(char::is_control)
}

fn positive_amount(value: &str) -> bool {
    valid_amount(value) && value.parse::<i64>().is_ok_and(|milli| milli > 0)
}

async fn error_code(mut response: reqwest::Response) -> Option<u32> {
    #[derive(Deserialize)]
    struct ErrorCode {
        code: u32,
    }
    let mut raw = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if raw.len() + chunk.len() > MAX_ERROR_BYTES {
            return None;
        }
        raw.extend_from_slice(&chunk);
    }
    serde_json::from_slice::<ErrorCode>(&raw)
        .ok()
        .map(|error| error.code)
}

fn status_error(status: StatusCode, code: Option<u32>) -> &'static str {
    match (status, code) {
        (StatusCode::UNAUTHORIZED, _) => PAIRING_LOST,
        (StatusCode::FORBIDDEN, Some(40382)) => WRONG_PASSWORD,
        (StatusCode::FORBIDDEN, _) => FORBIDDEN,
        (StatusCode::CONFLICT, Some(40981)) => PRICE_CHANGED,
        (StatusCode::CONFLICT, Some(40982)) => INSUFFICIENT,
        (StatusCode::CONFLICT, Some(40983)) => REQUEST_CONFLICT,
        (StatusCode::CONFLICT, _) => "钱包交易状态已变化，请重新核对。",
        (StatusCode::NOT_FOUND | StatusCode::METHOD_NOT_ALLOWED, _) => "当前主站暂未提供钱包交易。",
        (StatusCode::TOO_MANY_REQUESTS, _) => "操作频繁，请稍后再试。",
        (StatusCode::BAD_REQUEST | StatusCode::UNPROCESSABLE_ENTITY, _) => INVALID_SCOPE,
        _ => UNAVAILABLE,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ACCOUNT: &str = "9007199254740993";
    const COMPANY: &str = "9007199254740997";
    const UUID: &str = "c45e85d9-6739-4ae1-9974-4b196a6ee187";
    const AT: &str = "2026-11-20T13:12:03Z";
    const END: &str = "2026-12-20T13:12:03Z";

    fn input() -> Value {
        json!({"action":"purchase", "product":"enterprise_create", "quantity":7,
            "enterprise_id":null,"enterprise_name":" 合成团队 ",
            "client_request_id":UUID,"expected_pricing_version":"verified-v1",
            "expected_amount_milli":"9007199254740995","password":"测试密码-OnlySynthetic9"})
    }

    fn request(data: Value) -> Request {
        serde_json::from_value(data).unwrap()
    }

    fn purchase() -> Request {
        request(input())
    }

    fn orders(device: Uuid) -> Value {
        json!({"device_id":device,"account_id":ACCOUNT,"enterprise_id":null,
            "client_request_id":UUID,"next_before_id":null,
            "items":[{"id":"19", "order_no":"prAAABBBCCCDDDEEEFFF22233344",
              "product":"enterprise_create","quantity":7,"amount_milli":"9007199254740995",
              "enterprise_id":COMPANY,"enterprise_name":"合成团队","starts_at":AT,"ends_at":END,
              "created_at":AT,"status":"paid"}]})
    }

    #[test]
    fn sends_only_a_valid_selection_and_preserves_canonical_amount() {
        let prepared = purchase().prepare().unwrap();
        assert_eq!(prepared.url.origin().ascii_serialization(), ORIGIN);
        assert_eq!(
            prepared.url.path(),
            "/api/desktop-devices/billing/checkout/purchase"
        );
        assert_eq!(prepared.method, Method::POST);
        let body = prepared.body.unwrap();
        assert_eq!(body["enterprise_name"], "合成团队");
        assert_eq!(body["expected_amount_milli"], "9007199254740995");
        for (field, invalid) in [
            ("quantity", json!(10001)),
            ("expected_amount_milli", json!("01")),
            ("enterprise_id", json!(COMPANY)),
            ("enterprise_name", json!(" ")),
            ("expected_amount_milli", json!("9223372036854775808")),
            ("password", json!("界".repeat(25))),
            (
                "client_request_id",
                json!("31fb5ad8-6b7d-5770-b4e7-76bb9733e462"),
            ),
        ] {
            let mut value = input();
            value[field] = invalid;
            assert!(request(value).prepare().is_err());
        }
    }

    #[test]
    fn quote_response_must_match_the_selection_and_use_decimal_balance() {
        let query = request(
            json!({"action":"quote","product":"enterprise_renew","quantity":12,
            "enterprise_id":COMPANY,"enterprise_name":null}),
        );
        let device = Uuid::new_v4();
        let agreed = json!({"device_id":device,"account_id":ACCOUNT,"enterprise_id":COMPANY,
          "quote":{"product":"enterprise_renew","quantity":12,"enterprise_name":null,
                   "pricing_version":"verified-v1","amount_milli":"9007199254740993",
                   "available_milli":"18446744073709551614"}});
        let quote: QuoteEnvelope = serde_json::from_value(agreed.clone()).unwrap();
        assert!(quote.matches(&query, device, ACCOUNT));
        let mut modified = agreed;
        modified["quote"]["quantity"] = json!(13);
        assert!(!serde_json::from_value::<QuoteEnvelope>(modified)
            .unwrap()
            .matches(&query, device, ACCOUNT));
        assert!(!quote.matches(&query, device, "7"));
    }

    #[test]
    fn purchase_receipt_binds_request_charge_scope_and_target_values() {
        let device = Uuid::new_v4();
        let data = orders(device);
        assert!(serde_json::from_value::<OrdersEnvelope>(data.clone())
            .unwrap()
            .matches(&purchase(), device, ACCOUNT));
        for (field, next) in [
            ("product", json!("reviewer_month")),
            ("enterprise_id", Value::Null),
            ("enterprise_name", json!("不同名称")),
            ("amount_milli", json!("9007199254740994")),
        ] {
            let mut modified = data.clone();
            modified["items"][0][field] = next;
            assert!(!serde_json::from_value::<OrdersEnvelope>(modified)
                .unwrap()
                .matches(&purchase(), device, ACCOUNT));
        }
        let mut changed = data;
        changed["client_request_id"] = json!("31fb5ad8-6b7d-4770-b4e7-76bb9733e462");
        assert!(!serde_json::from_value::<OrdersEnvelope>(changed)
            .unwrap()
            .matches(&purchase(), device, ACCOUNT));
    }

    #[test]
    fn exact_receipt_lookup_never_creates_orders_and_preserves_indeterminate_absence() {
        let get = request(
            json!({"action":"orders","enterprise_id":null,"before_id":null,"client_request_id":UUID}),
        );
        let prepared = get.prepare().unwrap();
        assert_eq!(prepared.method, Method::GET);
        assert!(prepared.body.is_none());
        assert_eq!(
            prepared.url.query(),
            Some("client_request_id=c45e85d9-6739-4ae1-9974-4b196a6ee187")
        );
        let device = Uuid::new_v4();
        let mut data = orders(device);
        data["items"] = json!([]);
        let empty: OrdersEnvelope = serde_json::from_value(data).unwrap();
        assert!(empty.matches(&get, device, ACCOUNT));
        assert!(!empty.matches(&purchase(), device, ACCOUNT));
        let invalid = request(
            json!({"action":"orders","enterprise_id":null,"before_id":"14","client_request_id":UUID}),
        );
        assert!(invalid.prepare().is_err());
    }

    #[test]
    fn returned_status_never_exposes_provider_or_password_data() {
        assert_eq!(
            status_error(StatusCode::FORBIDDEN, Some(40382)),
            WRONG_PASSWORD
        );
        assert_eq!(status_error(StatusCode::FORBIDDEN, Some(40981)), FORBIDDEN);
        assert_eq!(
            status_error(StatusCode::CONFLICT, Some(40981)),
            PRICE_CHANGED
        );
        assert_eq!(
            status_error(StatusCode::CONFLICT, Some(40982)),
            INSUFFICIENT
        );
        assert_eq!(
            status_error(StatusCode::CONFLICT, Some(40983)),
            REQUEST_CONFLICT
        );
        assert_eq!(status_error(StatusCode::UNAUTHORIZED, None), PAIRING_LOST);
    }
}
