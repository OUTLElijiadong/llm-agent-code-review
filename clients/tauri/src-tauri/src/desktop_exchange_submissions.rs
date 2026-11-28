//! Publish a frozen personal Agent definition through the existing owner-scoped screening service.
use crate::{
    desktop_account::DesktopAccount, desktop_enterprise_workspace::key,
    desktop_records::RecordsRequest,
};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use uuid::Uuid;
const MINE: &str = "/api/me/agent-exchange/submissions";
const PAGE: usize = 30;
const LIMIT: usize = 2 * 1024 * 1024;
const INVALID: &str = "共享快照与当前版本不一致，请重新预览。";
const VERIFY: &str = "申请结果待核对，请用原请求标识核对。";
#[derive(Clone, Copy, Serialize, Deserialize, PartialEq)]
pub(crate) enum License {
    #[serde(rename = "CC-BY-4.0")]
    Attribution,
    #[serde(rename = "CC0-1.0")]
    PublicDomain,
}
impl License {
    fn label(self) -> &'static str {
        match self {
            Self::Attribution => "CC-BY-4.0",
            Self::PublicDomain => "CC0-1.0",
        }
    }
}
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Request {
    Candidates {
        page: u32,
    },
    Mine {
        before: Option<String>,
    },
    Preview {
        agent: String,
        version: String,
        license: License,
    },
    Submit {
        agent: String,
        version: String,
        license: License,
        digest: String,
        request_key: Uuid,
        consent: bool,
    },
    Withdraw {
        id: String,
        digest: String,
        confirmed: bool,
    },
    Read {
        id: String,
    },
}
fn hash(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
fn id(v: &Value, field: &str) -> Result<i64, String> {
    v[field]
        .as_i64()
        .filter(|n| *n > 0)
        .ok_or_else(|| INVALID.into())
}
fn text<'a>(v: &'a Value, field: &str, max: usize) -> Result<&'a str, String> {
    v[field]
        .as_str()
        .filter(|s| !s.trim().is_empty() && s.chars().count() <= max)
        .ok_or_else(|| INVALID.into())
}
fn snapshot(raw: &Value, prompt: bool) -> Result<Value, String> {
    let digest = text(raw, "content_sha256", 64)?;
    if !hash(digest)
        || raw["source"] != "personal"
        || raw["scope"] != "global"
        || raw["schema_version"] != 1
        || !matches!(raw["license"].as_str(), Some("CC-BY-4.0" | "CC0-1.0"))
    {
        return Err(INVALID.into());
    }
    let mut v = json!({"id":Value::Null,"source":"personal","scope":"global","agent_id":id(raw,"agent_id")?.to_string(),
        "version_id":id(raw,"version_id")?.to_string(),"version_number":id(raw,"version_number")?.to_string(),
        "title":text(raw,"title",200)?,"attribution":text(raw,"attribution",240)?,"license":raw["license"],"content_sha256":digest});
    if prompt {
        let body = text(raw, "prompt", 50000)?;
        // Match Python's canonical UTF-8, sorted-key, compact serialization.
        let canonical: BTreeMap<&str, &Value> = [
            "schema_version",
            "source",
            "scope",
            "agent_id",
            "version_id",
            "version_number",
            "title",
            "prompt",
            "license",
            "attribution",
        ]
        .into_iter()
        .map(|field| (field, &raw[field]))
        .collect();
        let bytes = serde_json::to_vec(&canonical).map_err(|_| INVALID)?;
        if hex::encode(Sha256::digest(bytes)) != digest {
            return Err(INVALID.into());
        }
        v["prompt"] = Value::String(body.to_owned());
    } else {
        v["id"] = json!(id(raw, "id")?.to_string());
        if !matches!(
            raw["status"].as_str(),
            Some(
                "screening" | "pending_review" | "published" | "rejected" | "withdrawn" | "revoked"
            )
        ) {
            return Err(INVALID.into());
        }
        for k in [
            "status",
            "screening_verdict",
            "screening_reason_codes",
            "decision_reason",
            "created_at",
        ] {
            v[k] = raw[k].clone();
        }
    }
    Ok(v)
}
fn matches_preview(v: &Value, agent: &str, version: &str, license: License) -> bool {
    v["agent_id"] == agent && v["version_number"] == version && v["license"] == license.label()
}
async fn read_row(a: &DesktopAccount, s: &str, id: i64) -> Result<Value, String> {
    // A descending exclusive cursor can locate one specific receipt without scanning all history.
    let mut path = format!("{MINE}?limit=1");
    if let Some(cursor) = id.checked_add(1) {
        path.push_str(&format!("&before_id={cursor}"));
    }
    let rows: Vec<Value> = a.authorized(s, Method::GET, &path, None, LIMIT).await?;
    let [raw] = rows.as_slice() else {
        return Err("本账号没有这条个人共享申请。".into());
    };
    if raw["id"].as_i64() != Some(id) {
        return Err("本账号没有这条个人共享申请。".into());
    }
    snapshot(raw, false)
}
impl Request {
    pub(crate) async fn run(self, a: &DesktopAccount, s: &str) -> Result<Value, String> {
        let _guard = if matches!(&self, Self::Submit { .. } | Self::Withdraw { .. }) {
            Some(a.identity_gate.lock().await)
        } else {
            None
        };
        match self {
            Self::Candidates { page } => {
                let source = RecordsRequest::Agents { page }.read(a, s).await?;
                let rows = source["items"].as_array().ok_or(INVALID)?;
                let mut out = Vec::new();
                for raw in rows.iter().filter(|r| r["status"] == "active") {
                    let id = raw["id"].as_str().ok_or(INVALID)?;
                    key(id)?;
                    let version = raw["current_version"]
                        .as_i64()
                        .filter(|n| *n > 0)
                        .ok_or(INVALID)?;
                    out.push(json!({"id":id,"title":text(raw,"title",200)?,"version":version.to_string()}));
                }
                Ok(json!({"items":out,"more":source["more"]}))
            }
            Self::Mine { before } => {
                let cursor = before.as_deref().map(key).transpose()?;
                let mut path = format!("{MINE}?limit={}", PAGE + 1);
                if let Some(v) = cursor {
                    path.push_str(&format!("&before_id={v}"));
                }
                let list: Vec<Value> = a.authorized(s, Method::GET, &path, None, LIMIT).await?;
                if list.len() > PAGE + 1 {
                    return Err(INVALID.into());
                }
                let mut previous = cursor;
                let mut seen = HashSet::new();
                let mut result = Vec::new();
                for raw in list.iter().take(PAGE) {
                    let n = id(raw, "id")?;
                    if previous.is_some_and(|p| n >= p) || !seen.insert(n) {
                        return Err(INVALID.into());
                    }
                    previous = Some(n);
                    result.push(snapshot(raw, false)?);
                }
                let next = if list.len() > PAGE {
                    previous.map(|v| v.to_string())
                } else {
                    None
                };
                Ok(json!({"items":result,"next":next}))
            }
            Self::Read { id } => read_row(a, s, key(&id)?).await,
            Self::Preview {
                agent,
                version,
                license,
            } => {
                key(&version)?;
                let path = format!(
                    "/api/me/agents/{}/exchange-preview?license={}&scope=global",
                    key(&agent)?,
                    license.label()
                );
                let raw: Value = a.authorized(s, Method::GET, &path, None, LIMIT).await?;
                let view = snapshot(&raw, true)?;
                if !matches_preview(&view, &agent, &version, license) {
                    return Err(INVALID.into());
                }
                Ok(view)
            }
            Self::Submit {
                agent,
                version,
                license,
                digest,
                request_key,
                consent,
            } => {
                if !consent || !hash(&digest) {
                    return Err("请预览版本并确认公开许可。".into());
                }
                let path = format!(
                    "/api/me/agents/{}/exchange-submissions?scope=global",
                    key(&agent)?
                );
                let body = json!({"expected_version":key(&version)?,"content_sha256":digest,"request_key":request_key,
                    "license":license,"consent":true});
                let raw: Value = a
                    .authorized(s, Method::POST, &path, Some(body), LIMIT)
                    .await?;
                let result = snapshot(&raw, false).map_err(|_| VERIFY)?;
                if !matches_preview(&result, &agent, &version, license)
                    || result["content_sha256"] != digest
                {
                    return Err(VERIFY.into());
                }
                let row = read_row(a, s, id(&raw, "id")?).await.map_err(|_| VERIFY)?;
                if row["id"] != result["id"]
                    || row["content_sha256"] != digest
                    || !matches_preview(&row, &agent, &version, license)
                {
                    return Err(VERIFY.into());
                }
                Ok(row)
            }
            Self::Withdraw {
                id: reference,
                digest,
                confirmed,
            } => {
                if !confirmed || !hash(&digest) {
                    return Err("请核对申请并确认撤回或下架。".into());
                }
                let n = key(&reference)?;
                let old = read_row(a, s, n).await?;
                if old["content_sha256"] != digest {
                    return Err(INVALID.into());
                }
                if matches!(old["status"].as_str(), Some("revoked" | "withdrawn")) {
                    return Ok(old);
                }
                if !matches!(
                    old["status"].as_str(),
                    Some("screening" | "pending_review" | "published")
                ) {
                    return Err("当前状态不允许撤回。".into());
                }
                let raw: Value = a
                    .authorized(
                        s,
                        Method::POST,
                        &format!("{MINE}/{n}/withdraw"),
                        Some(json!({})),
                        LIMIT,
                    )
                    .await?;
                if id(&raw, "id")? != n {
                    return Err(VERIFY.into());
                }
                let saved = read_row(a, s, n).await.map_err(|_| VERIFY)?;
                if saved["content_sha256"] != digest
                    || !matches!(saved["status"].as_str(), Some("withdrawn" | "revoked"))
                {
                    return Err(VERIFY.into());
                }
                Ok(saved)
            }
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preview_digest_binds_unicode_license_and_identifiers() {
        let mut raw = json!({"schema_version":1,"source":"personal","scope":"global","agent_id":9007199254740993_i64,
        "version_id":21,"version_number":2,"title":"中文说明","prompt":"只做文字整理。","license":"CC0-1.0","attribution":"Prism"});
        let canonical: BTreeMap<_, _> = raw.as_object().unwrap().iter().collect();
        raw["content_sha256"] = json!(hex::encode(Sha256::digest(
            serde_json::to_vec(&canonical).unwrap()
        )));
        assert_eq!(
            snapshot(&raw, true).unwrap()["agent_id"],
            "9007199254740993"
        );
        raw["prompt"] = json!("改过");
        assert!(snapshot(&raw, true).is_err());
    }
    #[test]
    fn unknown_actions_and_fields_are_rejected() {
        assert!(serde_json::from_value::<Request>(json!({"action":"run"})).is_err());
        assert!(
            serde_json::from_value::<Request>(json!({"action":"mine","url":"elsewhere"})).is_err()
        );
    }
}
