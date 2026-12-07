use crate::{desktop_account::DesktopAccount, desktop_enterprise_workspace::key};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

const MAX: usize = 8 * 1024 * 1024;
const INVALID: &str = "企业资产参数无效。";
const MISMATCH: &str = "无法核对这项企业资产，请刷新后重试。";

#[derive(Deserialize, Serialize, Clone, Copy)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Kind { Agent, Skill }

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum List { Drafts, Mine, Pending }

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Request {
    List { list: List, offset: u32 },
    Draft { id: String },
    Publication { id: String },
    Create { kind: Kind, title: String, prompt: String, request_key: Uuid },
    Revise { id: String, expected_version: i64, title: String, prompt: String, request_key: Uuid },
    Submit { id: String, expected_version: i64, request_key: Uuid },
    Decide { id: String, content_sha256: String, approve: bool, reason: String },
    Withdraw(Withdrawal),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Withdrawal {
    id: String,
    version_id: String,
    expected_version: i64,
    content_sha256: String,
}

impl Withdrawal {
    fn receipt(&self, raw: &Value, enterprise: i64, actor: i64) -> Result<Value, String> {
        let row = project(raw, enterprise, actor, false)?;
        if row["id"] != self.id || row["scope"] != "enterprise" || row["requested_by"] != actor.to_string()
            || row["version_id"] != self.version_id || row["version"] != self.expected_version
            || row["content_sha256"] != self.content_sha256 || row["prompt"].is_null() {
            return Err(MISMATCH.into());
        }
        Ok(row)
    }
}

fn definition(kind: Kind, title: &str, prompt: &str) -> Result<Value, String> {
    if title.trim().is_empty() || title.trim().chars().count() > 120 || prompt.trim().is_empty()
        || prompt.len() > 4000 || prompt.contains('\0') { return Err(INVALID.into()); }
    Ok(match kind {
        Kind::Agent => json!({"schema_version":1,"runtime":"prompt","system_prompt":prompt}),
        Kind::Skill => json!({"schema_version":1,"skill_type":"llm_transform","prompt":prompt}),
    })
}

fn decimal(row: &Value, name: &str) -> Result<String, String> {
    row[name].as_i64().filter(|id| *id > 0).map(|id|id.to_string()).ok_or_else(||MISMATCH.into())
}

fn project(row: &Value, org: i64, actor: i64, draft: bool) -> Result<Value, String> {
    if row["enterprise_id"].as_i64() != Some(org) || !row["definition"].is_object() { return Err(MISMATCH.into()); }
    let kind: Kind = serde_json::from_value(row["kind"].clone()).map_err(|_| MISMATCH)?;
    let title = row["title"].as_str().ok_or(MISMATCH)?;
    let prompt_field = match kind { Kind::Agent => "system_prompt", Kind::Skill => "prompt" };
    let prompt = row["definition"][prompt_field].as_str().filter(|text|
        definition(kind, title, text).is_ok_and(|def|def == row["definition"]));
    let version = if draft { "current_version" } else { "version_number" };
    let mut out = json!({"id":decimal(row,"id")?,"title":title,"kind":kind,"definition":row["definition"],
        "prompt":prompt,"version":row[version].as_i64().filter(|v| *v>0).ok_or(MISMATCH)?,
        "status":row["status"].as_str().ok_or(MISMATCH)?});
    if draft {
        if row["creator_id"].as_i64()!=Some(actor) { return Err(MISMATCH.into()); }
    } else {
        let digest = row["content_sha256"].as_str().filter(|v|v.len()==64 && v.bytes().all(|b|b.is_ascii_hexdigit())).ok_or(MISMATCH)?;
        out["draft_id"] = json!(decimal(row,"draft_id")?);
        out["version_id"] = json!(decimal(row,"version_id")?);
        out["requested_by"] = json!(decimal(row,"requested_by")?);
        out["content_sha256"] = json!(digest);
        out["scope"] = row["scope"].clone();
        out["reason"] = row["decision_reason"].clone();
        if !row["decided_by"].is_null() { out["decided_by"] = json!(decimal(row,"decided_by")?); }
    }
    Ok(out)
}

impl Request {
    pub(crate) async fn execute(self, account: &DesktopAccount, scope: &str, org: i64) -> Result<Value,String> {
        let _gate = account.identity_gate.lock().await;
        let who = account.current().await.filter(|p|p.scope==scope).ok_or(MISMATCH)?;
        let actor = key(&who.id)?;
        let base = format!("/api/enterprises/{org}");
        let drafts = format!("{base}/asset-drafts");
        let publications = format!("{base}/asset-publications");
        let get = |path: String| async move { account.authorized::<Value>(scope,Method::GET,&path,None,MAX).await };
        let post = |path: String, body: Value| async move { account.authorized::<Value>(scope,Method::POST,&path,Some(body),MAX).await };
        match self {
            Self::List {list,offset} => {
                let draft = matches!(list,List::Drafts);
                let own = matches!(list,List::Mine);
                let pending = matches!(list,List::Pending);
                let path = match list { List::Drafts => drafts, List::Mine => format!("{publications}/mine"),
                                        List::Pending => format!("{publications}/pending") };
                let response = get(format!("{path}?offset={offset}&limit=30")).await?;
                let items = response.as_array().ok_or(MISMATCH)?.iter().map(|row|{
                    if (own && row["requested_by"].as_i64()!=Some(actor)) || (pending &&
                        (row["scope"]!="enterprise" || row["status"]!="pending" || row["requested_by"].as_i64()==Some(actor))) {
                        return Err(MISMATCH.into());
                    }
                    project(row,org,actor,draft)
                }).collect::<Result<Vec<_>,String>>()?;
                Ok(Value::Array(items))
            }
            ref operation @ (Self::Draft {ref id} | Self::Publication {ref id}) => {
                let n = key(&id)?;
                let draft = matches!(operation,Self::Draft{..});
                let resource = if draft {&drafts} else {&publications};
                let row = get(format!("{resource}/{n}")).await?;
                if row["id"].as_i64()!=Some(n) {return Err(MISMATCH.into());}
                project(&row,org,actor,draft)
            }
            Self::Create{kind,title,prompt,request_key} => {
                let def = definition(kind,&title,&prompt)?;
                let made = post(drafts.clone(),json!({"kind":kind,"title":title.trim(),"definition":def,"request_key":request_key})).await?;
                let n = decimal(&made,"id")?;
                let row = project(&get(format!("{drafts}/{n}")).await?,org,actor,true)?;
                if row["id"]!=n || row["kind"]!=json!(kind) || row["definition"]!=def || row["title"]!=title.trim() {
                    return Err(MISMATCH.into());
                }
                Ok(row)
            }
            Self::Revise{id,expected_version,title,prompt,request_key} => {
                let n = key(&id)?;
                let original = project(&get(format!("{drafts}/{n}")).await?,org,actor,true)?;
                if original["id"]!=id || original["prompt"].is_null() {return Err(MISMATCH.into());}
                let kind = serde_json::from_value(original["kind"].clone()).map_err(|_|MISMATCH)?;
                let def = definition(kind,&title,&prompt)?;
                let saved = post(format!("{drafts}/{n}/versions"),json!({"expected_version":expected_version,
                    "title":title.trim(),"definition":def,"request_key":request_key})).await?;
                let row = project(&get(format!("{drafts}/{n}")).await?,org,actor,true)?;
                if row["id"]!=id || saved["draft_id"].as_i64()!=Some(n) || row["version"]!=saved["version_number"]
                    || row["definition"]!=def || row["title"]!=title.trim() {return Err(MISMATCH.into());}
                Ok(row)
            }
            Self::Submit{id,expected_version,request_key} => {
                let n = key(&id)?;
                let draft = project(&get(format!("{drafts}/{n}")).await?,org,actor,true)?;
                if draft["id"]!=id || draft["version"]!=expected_version || draft["prompt"].is_null() {
                    return Err("请重新读取当前声明型草稿版本。".into());
                }
                let made = post(format!("{drafts}/{n}/publication-requests"),json!({"scope":"enterprise",
                    "expected_version":expected_version,"request_key":request_key})).await?;
                let pid = decimal(&made,"id")?;
                let row = project(&get(format!("{publications}/{pid}")).await?,org,actor,false)?;
                if row["id"]!=pid || row["draft_id"]!=id || row["version"]!=expected_version || row["scope"]!="enterprise"
                    || row["content_sha256"]!=made["content_sha256"] || row["requested_by"]!=who.id {return Err(MISMATCH.into());}
                Ok(row)
            }
            Self::Withdraw(snapshot) => {
                let id = key(&snapshot.id)?;
                let path = format!("{publications}/{id}");
                let original = snapshot.receipt(&get(path.clone()).await?, org, actor)?;
                match original["status"].as_str() {
                    Some("withdrawn") => return Ok(original),
                    Some("pending") => {},
                    _ => return Err("该申请已处理，请读取当前状态。".into()),
                }
                let sent = account.authorized::<Value>(scope, Method::POST, &format!("{path}/withdraw"), None, MAX).await;
                // A disconnected reply can still have committed. Only an independent GET proves the outcome.
                let receipt = snapshot.receipt(&get(path).await?, org, actor)?;
                if receipt["status"] == "withdrawn" {
                    return Ok(receipt);
                }
                sent?;
                Err("撤回尚未核实，请重新读取申请状态。".into())
            }
            Self::Decide{id,content_sha256,approve,reason} => {
                let n = key(&id)?;
                let path = format!("{publications}/{n}");
                let original = project(&get(path.clone()).await?,org,actor,false)?;
                if original["id"]!=id || original["scope"]!="enterprise" || original["requested_by"]==who.id
                    || original["content_sha256"]!=content_sha256
                    || reason.chars().count()>500 {return Err(MISMATCH.into());}
                let decision = if approve {"approve"} else {"reject"};
                let state = if approve {"approved"} else {"rejected"};
                post(format!("{path}/decision"),json!({"decision":decision,"reason":reason})).await?;
                let row = project(&get(path).await?,org,actor,false)?;
                if row["id"]!=id || row["status"]!=state || row["decided_by"]!=who.id || row["content_sha256"]!=content_sha256
                    || ["scope","draft_id","version_id","version","requested_by"].iter().any(|key| row[*key]!=original[*key]) {
                    return Err(MISMATCH.into());
                }
                Ok(row)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn withdrawal_is_bound_to_the_authors_exact_declarative_enterprise_version() {
        let version = 9_007_199_254_740_995_i64;
        let digest = "c".repeat(64);
        let snapshot = Withdrawal { id:"7".into(), version_id:version.to_string(),
            expected_version:2, content_sha256:digest.clone() };
        let row = json!({"id":7,"draft_id":8,"enterprise_id":10,"requested_by":22,"scope":"enterprise",
            "status":"pending","version_id":version,"version_number":2,"content_sha256":digest,
            "kind":"skill","title":"摘要","definition":definition(Kind::Skill,"摘要","整理文本").unwrap()});
        assert_eq!(snapshot.receipt(&row,10,22).unwrap()["version_id"],version.to_string());
        assert!(snapshot.receipt(&row,11,22).is_err());
        assert!(snapshot.receipt(&row,10,23).is_err());
        for (key, value) in [("id",json!(8)), ("scope",json!("global")), ("version_id",json!(version-1)),
                             ("version_number",json!(3)), ("content_sha256",json!("b".repeat(64))),
                             ("definition",json!({"schema_version":1,"skill_type":"other"}))] {
            let mut other = row.clone();
            other[key] = value;
            assert!(snapshot.receipt(&other,10,22).is_err(),"{key}");
        }
    }

    #[test]
    fn scoped_declarative_drafts_keep_exact_ids_and_existing_definitions() {
        let def = definition(Kind::Agent,"笔记","总结文本").unwrap();
        let mut draft = json!({"enterprise_id":1,"creator_id":2,"id":9007199254740995_i64,
            "kind":"agent","title":"笔记","current_version":2,"definition":def,"status":"active"});
        assert!(project(&draft,2,2,true).is_err());
        assert!(project(&draft,1,3,true).is_err());
        assert_eq!(project(&draft,1,2,true).unwrap()["id"],"9007199254740995");
        draft["definition"]["extra"] = json!(true);
        assert!(project(&draft,1,2,true).unwrap()["prompt"].is_null());
        assert!(definition(Kind::Skill,"x",&"字".repeat(1334)).is_err());
        assert!(serde_json::from_value::<Request>(json!({"action":"submit","id":"7","expected_version":1,
            "request_key":Uuid::new_v4(),"scope":"global"})).is_err());
    }
}
