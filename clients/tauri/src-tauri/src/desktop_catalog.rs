use super::desktop_account::DesktopAccount;
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const PAGE: usize = 20;
const BOUND: usize = 4 * 1024 * 1024;
const INVALID: &str = "公开版本数据无法核对，请刷新目录。";

#[derive(Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Source { Exchange, Enterprise, Personal }
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum CatalogRequest {
    List { source: Source, cursor: Option<String> },
    Installations { cursor: Option<String> },
    Install { id: String, version_id: String, digest: String },
    Bind { id: String, version_id: String, digest: String },
    Unbind { id: String },
    Uninstall { id: String },
    Detail { source: Source, cursor: Option<String>, id: String, version: u64, digest: Option<String> },
}
#[derive(Serialize)]
pub(crate) struct Item {
    id: String,
    title: String,
    kind: String,
    version: u64,
    version_id: Option<String>,
    digest: Option<String>,
    license: Option<String>,
    attribution: Option<String>,
    description: Option<String>,
}
#[derive(Serialize)]
#[serde(untagged)]
pub(crate) enum CatalogReply {
    List { items: Vec<Item>, next: Option<String> },
    Detail(Item),
    Installations { items: Vec<InstalledItem>, next: Option<String> },
    Changed { installed: bool, bound_to_xiaoling: bool },
}

const INSTALLATIONS: &str = "/api/me/agent-exchange/installations";

#[derive(Serialize)]
pub(crate) struct InstalledItem {
    id: String,
    available: bool,
    bound_to_xiaoling: bool,
    title: Option<String>,
    version: Option<u64>,
    version_id: Option<String>,
    digest: Option<String>,
}

fn digest_string(value: &str) -> Result<&str, String> {
    if value.len() == 64 && value.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        Ok(value)
    } else {
        Err(INVALID.into())
    }
}

fn installed_item(row: &Value) -> Result<InstalledItem, String> {
    let id = row["publication_id"].as_i64().filter(|x| *x > 0).ok_or(INVALID)?.to_string();
    let available = row["available"].as_bool().ok_or(INVALID)?;
    let bound_to_xiaoling = row["bound_to_xiaoling"].as_bool().ok_or(INVALID)?;
    let mut item = InstalledItem { id, available, bound_to_xiaoling, title: None, version: None,
                                   version_id: None, digest: None };
    if available {
        item.title = Some(short(row.get("title"), 240).ok_or(INVALID)?);
        item.version = Some(row["version_number"].as_u64().filter(|v| *v > 0 && *v <= 9_007_199_254_740_991).ok_or(INVALID)?);
        item.version_id = Some(row["version_id"].as_i64().filter(|x| *x > 0).ok_or(INVALID)?.to_string());
        item.digest = Some(digest_string(row["content_sha256"].as_str().ok_or(INVALID)?)?.into());
    } else if bound_to_xiaoling {
        return Err(INVALID.into());
    }
    Ok(item)
}

async fn change_installation(account: &DesktopAccount, scope: &str, id: &str, binding: bool,
                             version: Option<(String, String)>) -> Result<CatalogReply, String> {
    let publication_id = positive(id)?;
    let suffix = if binding { "/binding" } else { "" };
    let path = format!("{INSTALLATIONS}/{publication_id}{suffix}");
    let (method, body) = match version {
        Some((version_id, digest)) => (Method::PUT, Some(json!({"version_id": positive(&version_id)?,
                                                                 "content_sha256": digest_string(&digest)?}))),
        None => (Method::DELETE, None),
    };
    let row: Value = account.authorized(scope, method, &path, body, 4096).await?;
    if row["publication_id"].as_i64() != Some(publication_id) { return Err(INVALID.into()); }
    Ok(CatalogReply::Changed { installed: row["installed"].as_bool().ok_or(INVALID)?,
                               bound_to_xiaoling: row["bound_to_xiaoling"].as_bool().ok_or(INVALID)? })
}

fn positive(input: &str) -> Result<i64,String> {
    input.parse::<i64>().ok().filter(|n| *n > 0 && n.to_string() == input).ok_or_else(|| INVALID.into())
}
impl Source {
    fn page_url(self, cursor: Option<&str>) -> Result<String,String> {
        let value = cursor.map(positive).transpose()?;
        let base = match self {
            Self::Exchange => "/api/agent-exchange/packages",
            Self::Enterprise => "/api/enterprise-asset-catalog",
            Self::Personal => "/api/personal-agent-catalog",
        };
        if self == Self::Personal {
            let offset = value.unwrap_or(0);
            if offset > i64::from(i32::MAX) || offset % PAGE as i64 != 0 { return Err(INVALID.into()); }
            Ok(format!("{base}?limit={PAGE}&offset={offset}"))
        } else {
            Ok(match value { Some(before) => format!("{base}?limit={PAGE}&before_id={before}"), None => format!("{base}?limit={PAGE}") })
        }
    }
}
fn short(v: Option<&Value>, max: usize) -> Option<String> {
    let text=v.and_then(Value::as_str)?.trim();
    if text.is_empty(){None}else{Some(text.chars().take(max).collect())}
}
fn public_item(source: Source, value: &Value, detail: bool) -> Result<Item,String> {
    let id_key = if source == Source::Exchange && detail {"publication_id"} else {"id"};
    let id = value.get(id_key).and_then(Value::as_i64).filter(|n| *n > 0).ok_or(INVALID)?.to_string();
    let title = short(value.get("title"), 240).ok_or(INVALID)?;
    let version = value.get("version_number").and_then(Value::as_u64).filter(|n| *n > 0 && *n <= 9_007_199_254_740_991).ok_or(INVALID)?;
    let kind = match source {
        Source::Enterprise => value.get("kind").and_then(Value::as_str).filter(|s| matches!(*s, "agent" | "skill")).ok_or(INVALID)?,
        _ => "agent",
    };
    let digest=if source == Source::Personal { None } else {
        if value.get("scope").and_then(Value::as_str) != Some("global"){return Err(INVALID.into());}
        Some(value.get("content_sha256").and_then(Value::as_str).filter(|s| s.len()==64 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))).ok_or(INVALID)?.to_string())
    };
    let license = if source == Source::Exchange { Some(value.get("license").and_then(Value::as_str)
        .filter(|s| matches!(*s, "CC0-1.0" | "CC-BY-4.0")).ok_or(INVALID)?.to_string()) } else {None};
    let attribution = if source == Source::Exchange {short(value.get("attribution"),512)} else {None};
    let description=if !detail {None} else {match source {
        Source::Exchange => short(value.get("prompt"), 16_384),
        Source::Enterprise => short(value.pointer("/definition/description"), 16_384).or_else(||short(value.pointer("/definition/summary"), 16_384)),
        Source::Personal => None,
    }};
    let version_id = if source == Source::Exchange {
        Some(value["version_id"].as_i64().filter(|n| *n > 0).ok_or(INVALID)?.to_string())
    } else { None };
    Ok(Item{id,title,kind:kind.into(),version,version_id,digest,license,attribution,description})
}

impl CatalogRequest {
    pub(crate) async fn read(self, account:&DesktopAccount, scope:&str) -> Result<CatalogReply,String> {
        match self {
            Self::Installations { cursor } => {
                let mut last = cursor.as_deref().map(positive).transpose()?;
                let mut url = format!("{INSTALLATIONS}?limit={PAGE}");
                if let Some(before) = last { url.push_str(&format!("&before_id={before}")); }
                let rows: Vec<Value> = account.authorized(scope, Method::GET, &url, None, BOUND).await?;
                if rows.len() > PAGE { return Err(INVALID.into()); }
                let items = rows.iter().map(installed_item).collect::<Result<Vec<_>, _>>()?;
                for item in &items {
                    let id = positive(&item.id)?;
                    if last.is_some_and(|higher| id >= higher) { return Err(INVALID.into()); }
                    last = Some(id);
                }
                let next = if items.len() == PAGE { last.map(|n| n.to_string()) } else { None };
                Ok(CatalogReply::Installations { items, next })
            }
            Self::Install { id, version_id, digest } =>
                change_installation(account, scope, &id, false, Some((version_id, digest))).await,
            Self::Bind { id, version_id, digest } =>
                change_installation(account, scope, &id, true, Some((version_id, digest))).await,
            Self::Unbind { id } => change_installation(account, scope, &id, true, None).await,
            Self::Uninstall { id } => change_installation(account, scope, &id, false, None).await,
            Self::List{source,cursor} => {
                let url=source.page_url(cursor.as_deref())?;
                let rows:Vec<Value>=account.authorized(scope,Method::GET,&url,None,BOUND).await?;
                if rows.len()>PAGE {return Err(INVALID.into());}
                let items:Vec<_>=rows.iter().map(|row|public_item(source,row,false)).collect::<Result<_,_>>()?;
                let mut last=if source==Source::Personal { None } else {cursor.as_deref().map(positive).transpose()?};
                for item in &items {
                    let id=positive(&item.id)?;
                    if last.is_some_and(|n|id>=n){return Err(INVALID.into());}
                    last=Some(id);
                }
                let next=if items.len()<PAGE { None } else if source==Source::Personal {
                    Some((cursor.as_deref().map(positive).transpose()?.unwrap_or(0)+PAGE as i64).to_string())
                } else {last.map(|n|n.to_string())};
                Ok(CatalogReply::List{items,next})
            }
            Self::Detail{source,cursor,id,version,digest} => {
                let wanted=positive(&id)?;
                let url=source.page_url(cursor.as_deref())?;
                let item=if source==Source::Exchange {
                    let url=format!("/api/agent-exchange/packages/{wanted}/configuration");
                    let value:Value=account.authorized(scope,Method::GET,&url,None,BOUND).await?;
                    public_item(source,&value,true)?
                } else {
                    // Both catalog-only APIs recheck publication visibility and the digest on each GET.
                    let rows:Vec<Value>=account.authorized(scope,Method::GET,&url,None,BOUND).await?;
                    if rows.len()>PAGE {return Err(INVALID.into());}
                    let row=rows.iter().find(|row|row.get("id").and_then(Value::as_i64)==Some(wanted))
                        .ok_or("该版本已离开当前目录页，请刷新后重选。")?;
                    public_item(source,row,true)?
                };
                if item.id!=id || item.version!=version || item.digest!=digest {return Err(INVALID.into());}
                Ok(CatalogReply::Detail(item))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn pagination_is_fixed_to_public_read_endpoints() {
        assert_eq!(Source::Personal.page_url(Some("20")).unwrap(),"/api/personal-agent-catalog?limit=20&offset=20");
        assert!(Source::Personal.page_url(Some("3")).is_err());
        assert!(Source::Enterprise.page_url(Some("../drafts")).is_err());
        assert_eq!(Source::Exchange.page_url(Some("9007199254741000")).unwrap(),"/api/agent-exchange/packages?limit=20&before_id=9007199254741000");
    }
    #[test]
    fn exposes_only_public_text_and_rejects_private_scope() {
        let mut skill=json!({"id":123,"title":"技能","scope":"global","version_number":2,"kind":"skill","content_sha256":"a".repeat(64),"definition":{"description":"说明","tools":[{"secret":"never"}]}});
        let details=serde_json::to_value(public_item(Source::Enterprise,&skill,true).unwrap()).unwrap();
        assert_eq!(details["description"],"说明");
        assert!(!details.to_string().contains("never"));
        skill["scope"]=json!("enterprise");
        assert!(public_item(Source::Enterprise,&skill,false).is_err());
        assert!(serde_json::from_value::<CatalogRequest>(json!({"action":"list","source":"exchange","url":"file:///etc"})).is_err());
    }
}
