use super::desktop_account::DesktopAccount;
use reqwest::Method;
use serde::{Deserialize, Serialize, Serializer};

const DENIED: &str = "仅平台最高管理员可以查看计费与退款。";
const LIMIT: usize = 30;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
enum FinanceKind {
    Orders,
    Refunds,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct FinanceRequest {
    kind: FinanceKind,
    before_id: Option<String>,
    reference: Option<String>,
}

fn decimal<S: Serializer>(value: &Option<i64>, out: S) -> Result<S::Ok, S::Error> {
    value.map(|n| n.to_string()).serialize(out)
}
fn id<S: Serializer>(value: &i64, out: S) -> Result<S::Ok, S::Error> {
    out.collect_str(value)
}

#[derive(Serialize, Deserialize)]
pub(crate) struct FinanceRow {
    #[serde(serialize_with = "id")]
    id: i64,
    order_no: String,
    refund_no: Option<String>,
    product: Option<String>,
    channel: Option<String>,
    status: String,
    payment_status: Option<String>,
    provider_status: Option<String>,
    reason: Option<String>,
    review_note: Option<String>,
    #[serde(serialize_with = "decimal")]
    user_id: Option<i64>,
    #[serde(serialize_with = "decimal")]
    enterprise_id: Option<i64>,
    #[serde(serialize_with = "decimal")]
    amount_fen: Option<i64>,
    #[serde(serialize_with = "decimal")]
    amount_milli: Option<i64>,
    quantity: Option<i32>,
    created_at: String,
    updated_at: Option<String>,
    paid_at: Option<String>,
    completed_at: Option<String>,
}

impl FinanceRequest {
    fn endpoint(&self) -> Result<String, String> {
        let (route, field) = match self.kind {
            FinanceKind::Orders => ("/api/billing/admin/orders", "order_no"),
            FinanceKind::Refunds => ("/api/billing/admin/refunds", "refund_no"),
        };
        if self.reference.is_some() && self.before_id.is_some() {
            return Err("查询条件无效。".into());
        }
        let mut path = format!("{route}?limit={LIMIT}");
        if let Some(text) = &self.before_id {
            let n = text
                .parse::<i64>()
                .ok()
                .filter(|n| *n > 0 && text == &n.to_string())
                .ok_or("分页位置无效。")?;
            path.push_str(&format!("&before_id={n}"));
        }
        if let Some(reference) = &self.reference {
            if reference.is_empty()
                || reference.len() > 64
                || !reference
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
            {
                return Err("单号无效。".into());
            }
            path.push_str(&format!("&{field}={reference}"));
        }
        Ok(path)
    }
    pub(crate) async fn read(
        self,
        account: &DesktopAccount,
        scope: &str,
    ) -> Result<Vec<FinanceRow>, String> {
        let current = account
            .current()
            .await
            .ok_or(super::desktop_account::EXPIRED)?;
        if current.scope != scope {
            return Err(super::desktop_account::EXPIRED.into());
        }
        if !current.is_platform_admin() {
            return Err(DENIED.into());
        }
        let url = self.endpoint()?;
        let mut rows: Vec<FinanceRow> = account
            .authorized(scope, Method::GET, &url, None, 256 * 1024)
            .await?;
        // Earlier servers ignore the optional exact-reference query for refunds.
        if let Some(reference) = self.reference {
            rows.retain(|row| match self.kind {
                FinanceKind::Orders => row.order_no == reference,
                FinanceKind::Refunds => row.refund_no.as_deref() == Some(reference.as_str()),
            });
        }
        if rows.len() > LIMIT
            || rows.iter().any(|r| r.id <= 0)
            || rows.windows(2).any(|rows| rows[0].id <= rows[1].id)
        {
            return Err("主站账单分页无法核对。".into());
        }
        Ok(rows)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn fixed_routes_cursors_and_large_billing_ids_are_exact() {
        for (kind, leaf) in [("refunds", "refunds"), ("orders", "orders")] {
            let query: FinanceRequest =
                serde_json::from_value(json!({"kind":kind,"before_id":"9007199254740994"}))
                    .unwrap();
            assert_eq!(
                query.endpoint().unwrap(),
                format!("/api/billing/admin/{leaf}?limit=30&before_id=9007199254740994")
            );
        }
        let row:FinanceRow=serde_json::from_value(json!({"id":9007199254740995_i64,"order_no":"o1", "status":"paid","created_at":"2026-01-01T00:00:00Z","amount_milli":9007199254740994_i64})).unwrap();
        let out = serde_json::to_value(row).unwrap();
        assert_eq!(out["id"], "9007199254740995");
        assert_eq!(out["amount_milli"], "9007199254740994");
    }
    #[test]
    fn refuses_noncanonical_cursors_and_query_fragments() {
        for params in [
            json!({"kind":"orders","reference":"a&extra=1"}),
            json!({"kind":"orders","before_id":"-4"}),
            json!({"kind":"refunds","before_id":"2","reference":"r1"}),
        ] {
            assert!(serde_json::from_value::<FinanceRequest>(params)
                .unwrap()
                .endpoint()
                .is_err());
        }
    }
}
