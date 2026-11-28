use crate::desktop_account::DesktopAccount;
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

const BASE: &str = "/api/reports/templates";
const LIMIT: usize = 8 << 20;
const CHANGED: &str = "模板已变化，请重新读取后再操作。";
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Kind {
    Simple,
    Detailed,
    Compliance,
    Custom,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Draft {
    name: String,
    #[serde(rename = "type")]
    kind: Kind,
    content: String,
    description: String,
}
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Request {
    List,
    Create {
        draft: Draft,
    },
    Update {
        id: String,
        revision: String,
        draft: Draft,
    },
    Delete {
        id: String,
        revision: String,
        confirmed: bool,
    },
}
fn validate(d: &Draft) -> Result<(), String> {
    if d.name.trim().is_empty()
        || d.name.chars().count() > 128
        || d.content.trim().is_empty()
        || d.content.chars().count() > 262_144
        || d.description.chars().count() > 255
    {
        return Err("请核对模板名称、正文与说明。".into());
    }
    Ok(())
}
fn row(mut r: Value) -> Result<Value, String> {
    let id = r["id"].as_u64().filter(|v| *v > 0).ok_or(CHANGED)?;
    if !r["content"].is_string()
        || !r["name"].is_string()
        || !matches!(r["is_builtin"].as_u64(), Some(0 | 1))
    {
        return Err(CHANGED.into());
    }
    let hash = Sha256::digest(serde_json::to_vec(&r).map_err(|_| CHANGED)?);
    r["id"] = id.to_string().into();
    if let Some(creator) = r["creator_id"].as_u64() {
        r["creator_id"] = creator.to_string().into()
    }
    r["revision"] = hex::encode(hash).into();
    Ok(r)
}
async fn list(a: &DesktopAccount, s: &str) -> Result<Vec<Value>, String> {
    let rows: Vec<Value> = a.authorized(s, Method::GET, BASE, None, LIMIT).await?;
    let user = a.current().await.filter(|u| u.scope == s).ok_or(CHANGED)?;
    rows.into_iter()
        .map(|original| {
            let mut r = row(original)?;
            r["owned"] =
                json!(r["is_builtin"] == 0 && r["creator_id"].as_str() == Some(user.id.as_str()));
            Ok(r)
        })
        .collect()
}
fn canonical(raw: &str) -> Result<u64, String> {
    raw.parse::<u64>()
        .ok()
        .filter(|n| *n > 0 && n.to_string() == raw)
        .ok_or_else(|| CHANGED.into())
}
async fn existing(a: &DesktopAccount, s: &str, id: &str, rev: &str) -> Result<Value, String> {
    canonical(id)?;
    list(a, s)
        .await?
        .into_iter()
        .find(|v| v["id"] == id && v["revision"] == rev && v["owned"] == true)
        .ok_or_else(|| CHANGED.into())
}
impl Request {
    pub(crate) async fn run(self, a: &DesktopAccount, s: &str) -> Result<Value, String> {
        match self {
            Self::List => Ok(json!({"items":list(a,s).await?})),
            Self::Delete {
                id,
                revision,
                confirmed,
            } => {
                if !confirmed {
                    return Err("请确认删除自建模板。".into());
                }
                let prior = existing(a, s, &id, &revision).await?;
                let receipt: Value = a
                    .authorized(
                        s,
                        Method::DELETE,
                        &format!("{BASE}/{id}/owned"),
                        Some(json!({"expected": snapshot(&prior)})),
                        LIMIT,
                    )
                    .await?;
                if receipt["id"].as_u64() != Some(canonical(&id)?) {
                    return Err("删除回执与模板不符，请重新读取。".into());
                }
                Ok(json!({"id":id,"deleted":true}))
            }
            Self::Create { draft } => save(a, s, None, draft).await,
            Self::Update {
                id,
                revision,
                draft,
            } => {
                let prior = existing(a, s, &id, &revision).await?;
                save(a, s, Some((id, prior)), draft).await
            }
        }
    }
}
fn snapshot(row: &Value) -> Value {
    json!({"name":row["name"], "type":row["type"], "content":row["content"], "description":row["description"]})
}
async fn save(
    a: &DesktopAccount,
    s: &str,
    prior: Option<(String, Value)>,
    draft: Draft,
) -> Result<Value, String> {
    validate(&draft)?;
    let payload = serde_json::to_value(&draft).map_err(|_| CHANGED)?;
    let (method, path, body) = match &prior {
        Some((id, old)) => (
            Method::PUT,
            format!("{BASE}/{id}/owned"),
            json!({"expected":snapshot(old), "draft":payload}),
        ),
        None => (Method::POST, BASE.to_owned(), payload.clone()),
    };
    let response = row(a.authorized(s, method, &path, Some(body), LIMIT).await?)?;
    let user = a.current().await.filter(|u| u.scope == s).ok_or(CHANGED)?;
    if response["creator_id"].as_str() != Some(user.id.as_str())
        || response["is_builtin"] != 0
        || prior
            .as_ref()
            .is_some_and(|(id, _)| response["id"].as_str() != Some(id.as_str()))
        || snapshot(&response) != payload
    {
        return Err("模板写入回执无法核对，请重新读取。".into());
    }
    Ok(json!({"id":response["id"],"revision":response["revision"]}))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn template_receipt_ids_stay_exact_and_revision_changes() {
        let r =
            json!({"id":9007199254740993_u64,"name":"模板","content":"<p>文字</p>","is_builtin":0});
        let a = row(r.clone()).unwrap();
        assert_eq!(a["id"], "9007199254740993");
        let mut newer = r;
        newer["content"] = json!("新文字");
        assert_ne!(a["revision"], row(newer).unwrap()["revision"]);
        assert!(canonical("2/unsafe").is_err());
        assert!(serde_json::from_value::<Request>(
            json!({"action":"delete","id":"1","revision":"","confirmed":true,"path":"/other"})
        )
        .is_err());
    }
}
