//! Typed, account-scoped rate catalog operations. The API owns pricing and approval policy.
use crate::desktop_account::{DesktopAccount, EXPIRED};
use reqwest::{Method, StatusCode, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeSet;
const ADMIN: &str = "/api/billing/admin/rate-catalogs";
const REVIEWS: &str = "/api/billing/rate-reviews";
const LIMIT: usize = 4 * 1024 * 1024;
const INVALID: &str = "费率数据不完整，请重新核对。";
const UNCERTAIN: &str = "结果待核对。请刷新目录或读取回执，避免重复提交。";

#[derive(Deserialize, Serialize)]
#[serde(try_from = "String")]
struct Amount(i64);
impl TryFrom<String> for Amount {
    type Error = String;
    fn try_from(v: String) -> Result<Self, String> {
        if v.len() > 19 || v.is_empty() || !v.bytes().all(|c| c.is_ascii_digit()) {
            return Err(INVALID.into());
        }
        v.parse::<i64>().map(Self).map_err(|_| INVALID.into())
    }
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Item {
    model_name: String,
    input_rate_numerator: Amount,
    input_rate_denominator: Amount,
    output_rate_numerator: Amount,
    output_rate_denominator: Amount,
    provider_input_usd_micros_per_million: Amount,
    provider_output_usd_micros_per_million: Amount,
    provider_input_cny_micros_per_million: Amount,
    provider_output_cny_micros_per_million: Amount,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Draft {
    effective_at: String,
    source_url: String,
    source_checked_at: String,
    model_cny_source_url: String,
    model_cny_source_checked_at: String,
    fx_source_url: String,
    fx_source_checked_at: String,
    fx_cny_per_usd_scaled: Amount,
    change_note: String,
    tool_cny_source_url: Option<String>,
    tool_cny_source_checked_at: Option<String>,
    tool_usd_source_url: Option<String>,
    tool_usd_source_checked_at: Option<String>,
    tool_search_cost_cny_micros_per_success: Amount,
    tool_search_price_milli_per_success: Amount,
    tool_fetch_cost_cny_micros_per_success: Amount,
    tool_fetch_price_milli_per_success: Amount,
    items: Vec<Item>,
}
fn url_ok(s: &str) -> bool {
    s.len() <= 512
        && Url::parse(s).is_ok_and(|v| {
            v.scheme() == "https"
                && v.has_host()
                && v.username().is_empty()
                && v.password().is_none()
        })
}
fn date_ok(s: &str) -> bool {
    s.is_ascii() && (20..=28).contains(&s.len()) && s.ends_with('Z') && s.as_bytes()[10] == b'T'
}
fn note_ok(s: &str) -> bool {
    !s.trim().is_empty() && s.chars().count() <= 500
}
impl Draft {
    fn validate(&self, models: &[String]) -> Result<(), String> {
        let mut found = BTreeSet::new();
        for i in &self.items {
            if !found.insert(&i.model_name)
                || !models.contains(&i.model_name)
                || ![&i.input_rate_numerator, &i.output_rate_numerator]
                    .iter()
                    .all(|v| (1..=1_000_000_000).contains(&v.0))
                || ![&i.input_rate_denominator, &i.output_rate_denominator]
                    .iter()
                    .all(|v| (1..=1_000_000).contains(&v.0))
                || i.provider_input_cny_micros_per_million.0 == 0
                || i.provider_output_cny_micros_per_million.0 == 0
            {
                return Err(INVALID.into());
            }
        }
        if models.is_empty()
            || models.len() > 20
            || found.len() != models.len()
            || !note_ok(&self.change_note)
            || !(1..=1_000_000_000).contains(&self.fx_cny_per_usd_scaled.0)
            || ![
                &self.source_url,
                &self.model_cny_source_url,
                &self.fx_source_url,
            ]
            .iter()
            .all(|v| url_ok(v))
            || ![
                &self.effective_at,
                &self.source_checked_at,
                &self.model_cny_source_checked_at,
                &self.fx_source_checked_at,
            ]
            .iter()
            .all(|v| date_ok(v))
        {
            return Err(INVALID.into());
        }
        let tools = [
            &self.tool_search_cost_cny_micros_per_success,
            &self.tool_search_price_milli_per_success,
            &self.tool_fetch_cost_cny_micros_per_success,
            &self.tool_fetch_price_milli_per_success,
        ]
        .iter()
        .any(|v| v.0 > 0);
        for v in [&self.tool_cny_source_url, &self.tool_usd_source_url] {
            if v.as_ref().map_or(tools, |s| !url_ok(s)) {
                return Err(INVALID.into());
            }
        }
        for v in [
            &self.tool_cny_source_checked_at,
            &self.tool_usd_source_checked_at,
        ] {
            if v.as_ref().map_or(tools, |s| !date_ok(s)) {
                return Err(INVALID.into());
            }
        }
        Ok(())
    }
}
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Request {
    List,
    Detail {
        id: String,
    },
    Create {
        draft: Draft,
        confirmed: bool,
    },
    Decide {
        id: String,
        digest: String,
        decision: Decision,
        note: Option<String>,
        confirmed: bool,
    },
    Receipt {
        id: String,
    },
}
#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Decision {
    Approve,
    Reject,
}
fn identifier(s: &str) -> Result<i64, String> {
    s.parse::<i64>()
        .ok()
        .filter(|v| *v > 0 && v.to_string() == s)
        .ok_or_else(|| INVALID.into())
}
fn strings(v: Value) -> Value {
    match v {
        Value::Number(n) => Value::String(n.to_string()),
        Value::Array(a) => Value::Array(a.into_iter().map(strings).collect()),
        Value::Object(o) => Value::Object(o.into_iter().map(|(k, v)| (k, strings(v))).collect()),
        v => v,
    }
}
async fn get(a: &DesktopAccount, s: &str, path: &str) -> Result<Value, String> {
    a.authorized(s, Method::GET, path, None, LIMIT).await
}
async fn admin_list(a: &DesktopAccount, s: &str) -> Result<Option<Vec<Value>>, String> {
    let response = a
        .authorized_status::<Value>(s, Method::GET, &format!("{ADMIN}?limit=100"), None, LIMIT)
        .await;
    match response {
        Ok(v) => Ok(Some(rows(v)?)),
        Err((StatusCode::FORBIDDEN, _)) => Ok(None),
        Err((_, e)) => Err(e),
    }
}
fn rows(v: Value) -> Result<Vec<Value>, String> {
    match strings(v).get_mut("items").map(Value::take) {
        Some(Value::Array(a)) => Ok(a),
        _ => Err(INVALID.into()),
    }
}
async fn models(a: &DesktopAccount, s: &str) -> Result<Vec<String>, String> {
    let v = get(a, s, "/api/billing/pricing").await?;
    let names: Vec<String> =
        serde_json::from_value(v["billable_models"].clone()).map_err(|_| INVALID)?;
    if names.is_empty()
        || names.len() > 20
        || names.iter().any(|n| n.is_empty() || n.chars().count() > 80)
        || names.iter().collect::<BTreeSet<_>>().len() != names.len()
    {
        return Err(INVALID.into());
    }
    Ok(names)
}
fn item_by_id(v: Vec<Value>, id: &str) -> Result<Value, String> {
    v.into_iter()
        .find(|r| r["id"].as_str() == Some(id))
        .ok_or_else(|| "费率版本已移出目录，请刷新。".into())
}
async fn receipt(a: &DesktopAccount, s: &str, id: &str) -> Result<Value, String> {
    let v = strings(get(a, s, &format!("{REVIEWS}/{id}/receipt")).await?);
    if v["id"].as_str() != Some(id) {
        return Err(INVALID.into());
    }
    Ok(v)
}
fn same_version(v: &Value, id: &str, digest: &str) -> bool {
    digest.len() == 64
        && digest.bytes().all(|v| v.is_ascii_hexdigit())
        && v["id"].as_str() == Some(id)
        && v["source_sha256"].as_str() == Some(digest)
}
// Legacy catalogs can predate dual-currency source verification. Keep them readable.
fn complete_for_review(row: &Value) -> bool {
    let Some(items) = row["items"].as_array() else {
        return false;
    };
    (1..=20).contains(&items.len())
        && items
            .iter()
            .all(|v| serde_json::from_value::<Item>(v.clone()).is_ok())
        && ["source_url", "model_cny_source_url", "fx_source_url"]
            .iter()
            .all(|key| row[*key].as_str().is_some_and(url_ok))
        && [
            "version_key",
            "effective_at",
            "source_checked_at",
            "model_cny_source_checked_at",
            "fx_source_checked_at",
        ]
        .iter()
        .all(|key| row[*key].as_str().is_some_and(|s| !s.is_empty()))
}
async fn write(
    a: &DesktopAccount,
    s: &str,
    path: &str,
    body: Option<Value>,
) -> Result<Value, String> {
    a.authorized_status::<Value>(s, Method::POST, path, body, LIMIT)
        .await
        .map(strings)
        .map_err(|(status, e)| {
            if status.is_server_error()
                || status.is_success()
                || matches!(
                    status,
                    StatusCode::REQUEST_TIMEOUT | StatusCode::UNPROCESSABLE_ENTITY
                )
            {
                UNCERTAIN.to_string()
            } else {
                e
            }
        })
}
impl Request {
    pub(crate) async fn run(self, a: &DesktopAccount, s: &str) -> Result<Value, String> {
        let who = a.current().await.filter(|u| u.scope == s).ok_or(EXPIRED)?;
        // Serialize identity changes only for mutations, so an account switch cannot interleave a decision.
        let _guard = if matches!(&self, Self::Create { .. } | Self::Decide { .. }) {
            Some(a.identity_gate.lock().await)
        } else {
            None
        };
        match self {
            Self::List => {
                let admin = if who.is_platform_admin() {
                    admin_list(a, s).await?
                } else {
                    None
                };
                let create = admin.is_some();
                let names = if create {
                    models(a, s).await.unwrap_or_default()
                } else {
                    vec![]
                };
                let catalogs = match admin {
                    Some(v) => v,
                    None => rows(get(a, s, REVIEWS).await?)?,
                };
                a.current().await.filter(|u| u.scope == s).ok_or(EXPIRED)?;
                Ok(
                    json!({"items":catalogs,"models":names,"can_create":create && !names.is_empty(),"viewer":who.id,"is_unique_super_admin":who.is_unique_super_admin()}),
                )
            }
            Self::Detail { id } => {
                identifier(&id)?;
                let admin = if who.is_platform_admin() {
                    admin_list(a, s).await?
                } else {
                    None
                };
                let can_read_admin = admin.is_some();
                let row = match admin {
                    Some(v) => item_by_id(v, &id)?,
                    None => strings(get(a, s, &format!("{REVIEWS}/{id}")).await?),
                };
                let independent = who.is_unique_super_admin()
                    || row["created_by"]
                        .as_str()
                        .is_some_and(|creator| creator != who.id);
                let ready = row["status"] == "draft"
                    && independent
                    && complete_for_review(&row)
                    && same_version(&row, &id, row["source_sha256"].as_str().unwrap_or(""))
                    && (can_read_admin
                        || receipt(a, s, &id).await.is_ok_and(|r| {
                            r["catalog_status"] == "draft"
                                && r["source_sha256"] == row["source_sha256"]
                        }));
                a.current().await.filter(|u| u.scope == s).ok_or(EXPIRED)?;
                Ok(json!({"catalog":row,"can_decide":ready}))
            }
            Self::Create { draft, confirmed } => {
                if !confirmed || !who.is_platform_admin() || admin_list(a, s).await?.is_none() {
                    return Err("请使用具有创建权限的账号确认草案。".into());
                }
                draft.validate(&models(a, s).await?)?;
                let result = write(
                    a,
                    s,
                    ADMIN,
                    Some(serde_json::to_value(draft).map_err(|_| INVALID)?),
                )
                .await?;
                let id = result["id"]
                    .as_str()
                    .filter(|s| identifier(s).is_ok())
                    .ok_or(UNCERTAIN)?;
                let digest = result["source_sha256"].as_str().ok_or(UNCERTAIN)?;
                let row = item_by_id(
                    admin_list(a, s)
                        .await
                        .map_err(|_| UNCERTAIN)?
                        .ok_or(UNCERTAIN)?,
                    id,
                )
                .map_err(|_| UNCERTAIN)?;
                if !same_version(&row, id, digest)
                    || row["created_by"] != who.id
                    || row["version_key"] != result["version_key"]
                {
                    return Err(UNCERTAIN.into());
                }
                Ok(row)
            }
            Self::Decide {
                id,
                digest,
                decision,
                note,
                confirmed,
            } => {
                identifier(&id)?;
                if !confirmed {
                    return Err("请核对费率后确认本次决定。".into());
                }
                let is_admin = who.is_platform_admin() && admin_list(a, s).await?.is_some();
                let source = strings(get(a, s, &format!("{REVIEWS}/{id}")).await?);
                let actor_allowed = who.is_unique_super_admin()
                    || source["created_by"].as_str().is_some_and(|v| v != who.id);
                if !complete_for_review(&source)
                    || !same_version(&source, &id, &digest)
                    || source["status"] != "draft"
                    || !actor_allowed
                {
                    return Err("草案已改变，或当前账号无权复核本人草案。".into());
                }
                if !is_admin {
                    let evidence = receipt(a, s, &id).await?;
                    if evidence["catalog_status"] != "draft" || evidence["source_sha256"] != digest
                    {
                        return Err(INVALID.into());
                    }
                }
                let (verb, state, actor, body) = match decision {
                    Decision::Approve => ("approve", "approved", "approved_by", None),
                    Decision::Reject => {
                        let reason = note
                            .as_deref()
                            .filter(|v| note_ok(v))
                            .ok_or("请输入拒绝原因。")?
                            .trim();
                        (
                            "reject",
                            "rejected",
                            "rejected_by",
                            Some(json!({"note":reason})),
                        )
                    }
                };
                let result = write(a, s, &format!("{REVIEWS}/{id}/{verb}"), body).await?;
                if !same_version(&result, &id, &digest)
                    || result["status"] != state
                    || result[actor] != who.id
                {
                    return Err(UNCERTAIN.into());
                }
                if is_admin {
                    let row = item_by_id(
                        admin_list(a, s)
                            .await
                            .map_err(|_| UNCERTAIN)?
                            .ok_or(UNCERTAIN)?,
                        &id,
                    )
                    .map_err(|_| UNCERTAIN)?;
                    if same_version(&row, &id, &digest)
                        && row[actor] == who.id
                        && row["version_key"] == source["version_key"]
                    {
                        return Ok(
                            json!({"id":id,"decision":state,"decided_by":who.id,"catalog_status":row["status"],"decision_note":row["transition_note"]}),
                        );
                    }
                } else {
                    let e = receipt(a, s, &id).await.map_err(|_| UNCERTAIN)?;
                    if same_version(&e, &id, &digest)
                        && e["decision"] == state
                        && e["decided_by"] == who.id
                        && e["version_key"] == source["version_key"]
                    {
                        return Ok(e);
                    }
                }
                Err(UNCERTAIN.into())
            }
            Self::Receipt { id } => {
                identifier(&id)?;
                receipt(a, s, &id).await
            }
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn integers_cross_webview_without_rounding() {
        let wire = serde_json::from_value::<Amount>(json!("9223372036854775807")).unwrap();
        assert_eq!(serde_json::to_value(wire).unwrap(), json!(i64::MAX));
        for v in [
            json!(1),
            json!("9223372036854775808"),
            json!("-1"),
            json!("1.0"),
            json!("1e3"),
        ] {
            assert!(serde_json::from_value::<Amount>(v).is_err());
        }
        assert_eq!(
            strings(json!({"items":[{"cost":9007199254740993i64}]}))["items"][0]["cost"],
            "9007199254740993"
        );
    }
    #[test]
    fn identity_and_digest_must_be_exact() {
        let digest = "c".repeat(64);
        let row = json!({"id":"9","source_sha256":digest});
        assert!(same_version(&row, "9", &digest));
        assert!(!same_version(&row, "10", &digest));
        assert!(identifier("09").is_err());
        assert!(!url_ok("https://x@y.invalid/"));
    }
}
