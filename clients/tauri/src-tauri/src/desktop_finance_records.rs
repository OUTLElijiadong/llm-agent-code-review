use super::desktop_account::{DesktopAccount, EXPIRED};
use reqwest::Method;
use serde::Deserialize;
use serde_json::Value;

const PAGE: u32 = 25;
#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
enum View {
    Reservations,
    ReservationEvents,
    Statements,
    StatementRows,
    RowEvents,
    Catalogs,
    LedgerReviews,
    LedgerDetail,
    RateReviews,
    RateDetail,
    RateCancellations,
    RefundReviews,
}

#[derive(Deserialize)]
#[serde(untagged)]
pub(crate) enum FinanceRecordsRequest {
    Browse(FinanceReadRequest),
    Review(StatementReviewRequest),
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum ReviewAction { ReviewStatementRow }

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct StatementReviewRequest {
    action: ReviewAction,
    batch_id: String,
    row_id: String,
    expected_last_event_id: String,
    decision: String,
    note: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct FinanceReadRequest {
    view: View,
    billable_kind: Option<String>,
    status: Option<String>,
    id: Option<String>,
    offset: Option<u32>,
    cursor: Option<String>,
    channel: Option<String>,
    review_status: Option<String>,
    discrepancy_code: Option<String>,
}

fn positive(s: &str) -> Result<i64, String> {
    s.parse::<i64>()
        .ok()
        .filter(|v| *v > 0 && v.to_string() == s)
        .ok_or("无效的记录编号。".into())
}

impl FinanceReadRequest {
    fn route(&self) -> Result<String, String> {
        use View::*;
        let view = self.view;
        let offset = self.offset.unwrap_or(0);
        if offset > 100000
            || (self.offset.is_some()
                && !matches!(
                    view,
                    Reservations | Statements | StatementRows | LedgerReviews
                ))
            || self.id.is_some()
                != matches!(
                    view,
                    ReservationEvents | StatementRows | RowEvents | RateDetail | LedgerDetail
                )
            || (self.cursor.is_some() && !matches!(view, RefundReviews))
            || ((self.status.is_some() || self.billable_kind.is_some())
                && !matches!(view, Reservations))
            || (self.channel.is_some() && !matches!(view, Statements))
            || ((self.review_status.is_some() || self.discrepancy_code.is_some())
                && !matches!(view, StatementRows))
        {
            return Err("该视图不支持这些查询条件。".into());
        }
        let id = self.id.as_deref().map(positive).transpose()?.unwrap_or(0);
        let mut path = match view {
            Reservations => {
                format!("admin/reservations/reconciliation?limit={PAGE}&offset={offset}")
            }
            ReservationEvents => format!("admin/reservations/{id}/reconciliation/events"),
            Statements => format!("admin/statements?limit={PAGE}&offset={offset}"),
            StatementRows => format!("admin/statements/{id}/rows?limit={PAGE}&offset={offset}"),
            RowEvents => format!("admin/statements/rows/{id}/reviews"),
            Catalogs => "admin/rate-catalogs?limit=100".into(),
            LedgerReviews => format!("reconciliation/reviews?limit={}&offset={offset}", PAGE + 1),
            LedgerDetail => format!("reconciliation/reviews/{id}"),
            RateReviews => "rate-reviews".into(),
            RateDetail => format!("rate-reviews/{id}"),
            RateCancellations => "rate-cancel-requests".into(),
            RefundReviews => format!("refund-reviews?limit={PAGE}"),
        };
        if let Some(v) = self.status.as_deref() {
            if !matches!(v, "reserved" | "unknown" | "reviewed") {
                return Err("预占状态无效。".into());
            }
            path.push_str(&format!("&status={v}"));
        }
        if let Some(v) = self.billable_kind.as_deref() {
            if !matches!(v, "model" | "search" | "fetch") {
                return Err("计量种类无效。".into());
            }
            path.push_str(&format!("&billable_kind={v}"));
        }
        if let Some(v) = self.channel.as_deref() {
            if !matches!(v, "alipay" | "wechat") {
                return Err("渠道无效。".into());
            }
            path.push_str(&format!("&channel={v}"));
        }
        if let Some(v) = self.review_status.as_deref() {
            if !matches!(
                v,
                "unreviewed" | "acknowledge" | "investigating" | "resolved_external"
            ) {
                return Err("核对状态无效。".into());
            }
            path.push_str(&format!("&review_status={v}"));
        }
        if let Some(v) = self.discrepancy_code.as_deref() {
            if v.is_empty()
                || v.len() > 64
                || !v.bytes().all(|b| b.is_ascii_lowercase() || b == b'_')
            {
                return Err("匹配结果无效。".into());
            }
            path.push_str(&format!("&discrepancy_code={v}"));
        }
        if let Some(v) = self.cursor.as_deref() {
            path.push_str(&format!("&before_id={}", positive(v)?));
        }
        Ok(format!("/api/billing/{path}"))
    }
    pub(crate) async fn read(self, account: &DesktopAccount, scope: &str) -> Result<Value, String> {
        let who = account.current().await.ok_or(EXPIRED)?;
        if who.scope != scope {
            return Err(EXPIRED.into());
        }
        let platform = matches!(
            self.view,
            View::Reservations
                | View::ReservationEvents
                | View::Statements
                | View::StatementRows
                | View::RowEvents
                | View::Catalogs
        );
        if !who.is_finance_administrator() || (platform && !who.is_platform_admin()) {
            return Err("该页面需要相应的平台管理权限。".into());
        }
        // The server independently checks the active role, reviewer grant and record visibility for every GET.
        let route = self.route()?;
        let mut data: Value = account
            .authorized(scope, Method::GET, &route, None, 4 * 1024 * 1024)
            .await?;
        if !data.is_object()
            || (!matches!(self.view, View::LedgerDetail | View::RateDetail)
                && !data["items"].is_array())
        {
            return Err("财务接口返回格式异常。".into());
        }
        exact_integers(&mut data);
        Ok(data)
    }
}

impl FinanceRecordsRequest {
    pub(crate) async fn read(self, account: &DesktopAccount, scope: &str) -> Result<Value, String> {
        match self {
            Self::Browse(query) => query.read(account, scope).await,
            Self::Review(input) => input.submit(account, scope).await,
        }
    }
}

impl StatementReviewRequest {
    async fn submit(self, account: &DesktopAccount, scope: &str) -> Result<Value, String> {
        let ReviewAction::ReviewStatementRow = self.action;
        let batch = positive(&self.batch_id)?;
        let row = positive(&self.row_id)?;
        let previous = if self.expected_last_event_id == "0" { 0 } else { positive(&self.expected_last_event_id)? };
        let note = self.note.trim();
        if !matches!(self.decision.as_str(), "acknowledge" | "investigating" | "resolved_external")
            || note.is_empty() || note.chars().count() > 500 {
            return Err("请核对审阅状态及说明。".into());
        }
        let _gate = account.identity_gate.lock().await;
        let who = account.current().await.ok_or(EXPIRED)?;
        if who.scope != scope || !who.is_platform_admin() {
            return Err("审阅渠道账单需最高平台管理员权限。".into());
        }
        let actor = positive(&who.id)?;
        let path = format!("/api/billing/admin/statements/{batch}/rows/{row}/review");
        let payload = serde_json::json!({"decision": self.decision, "note": note, "expected_last_event_id": previous});
        let ack: Value = account.authorized_status(scope, Method::POST, &path, Some(payload), 64 * 1024)
            .await.map_err(|(status, message)| if status == reqwest::StatusCode::CONFLICT {
                "审阅记录已变化，请重新读取。".to_owned()
            } else { message })?;
        let uncertain = "审阅结果待核对，请重新读取审阅记录。";
        if ack["id"].as_i64() != Some(row) || ack["last_reviewed_by"].as_i64() != Some(actor)
            || ack["last_review_note"] != note || ack["review_status"] != self.decision {
            return Err(uncertain.into());
        }
        let history = format!("/api/billing/admin/statements/rows/{row}/reviews");
        let mut events: Value = account.authorized(scope, Method::GET, &history, None, 4 * 1024 * 1024)
            .await.map_err(|_| uncertain)?;
        let latest = events["items"].as_array().and_then(|items| items.last()).ok_or(uncertain)?;
        if !latest["id"].as_i64().is_some_and(|id| id > previous)
            || latest["actor_id"].as_i64() != Some(actor) || latest["decision"] != self.decision || latest["note"] != note {
            return Err(uncertain.into());
        }
        exact_integers(&mut events);
        Ok(events)
    }
}
// Keep identifiers, money and rate fractions exact when crossing the JavaScript boundary.
fn exact_integers(value: &mut Value) {
    match value {
        Value::Number(n) if n.is_i64() || n.is_u64() => *value = Value::String(n.to_string()),
        Value::Object(m) => m.values_mut().for_each(exact_integers),
        Value::Array(a) => a.iter_mut().for_each(exact_integers),
        _ => (),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn route(v: Value) -> Result<String, String> {
        serde_json::from_value::<FinanceReadRequest>(v)
            .map_err(|e| e.to_string())?
            .route()
    }
    #[test]
    fn bounded_read_only_filters() {
        assert_eq!(
            route(json!({"view":"statements","channel":"wechat","offset":25})).unwrap(),
            "/api/billing/admin/statements?limit=25&offset=25&channel=wechat"
        );
        assert!(route(json!({"view":"ledgerReviews","offset":100001})).is_err());
        assert!(route(json!({"view":"catalogs","channel":"wallet"})).is_err());
        assert!(route(json!({"view":"rateDetail","id":"1/approve"})).is_err());
        assert!(route(json!({"view":"refundReviews","url":"anything"})).is_err());
        assert!(route(json!({"view":"refundReviews","cursor":"01"})).is_err());
        assert!(
            route(json!({"view":"statementRows","id":"1","review_status":"a&overwrite"})).is_err()
        );
    }
    #[test]
    fn money_and_ids_do_not_round() {
        let mut v = json!({"items":[{"id":9007199254740997_i64,"amount_fen":9999999999999999_i64}],"fx":7.2});
        exact_integers(&mut v);
        assert_eq!(v["items"][0]["id"], "9007199254740997");
        assert_eq!(v["items"][0]["amount_fen"], "9999999999999999");
        assert_eq!(v["fx"], 7.2);
    }
}
