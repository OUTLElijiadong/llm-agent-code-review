use super::{
    desktop_account::{DesktopAccount, EXPIRED},
    desktop_library::audit_actor,
};
use reqwest::Method;
use serde::{Deserialize, Serialize, Serializer};
use serde_json::{json, Value};
use std::collections::HashSet;

const PAGE_SIZE: u32 = 20;
const INVALID: &str = "服务器记录无法核对，请重新加载。";

#[derive(Deserialize)]
#[serde(tag = "view", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum RecordsRequest {
    Agents { page: u32 },
    CreateAgent { title: String, prompt: String, key: uuid::Uuid },
    ReviseAgent { id: String, expected: u64, title: String, prompt: String, key: uuid::Uuid },
    AgentVersions { id: String, page: u32 },
    Agent { id: String },
    Audit { page: u32 },
    Profile,
}

fn as_string<S: Serializer>(id: &u64, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.collect_str(id)
}
fn optional_string<S: Serializer>(id: &Option<u64>, serializer: S) -> Result<S::Ok, S::Error> {
    id.map(|v| v.to_string()).serialize(serializer)
}
fn validated_id(id: &str) -> Result<u64, String> {
    id.parse::<i64>()
        .ok()
        .filter(|n| *n > 0 && n.to_string() == id)
        .map(|id| id as u64)
        .ok_or_else(|| INVALID.to_string())
}
fn valid_page(page: u32) -> Result<u32, String> {
    if (1..=1_000_000).contains(&page) {
        Ok(page)
    } else {
        Err("页码无效。".into())
    }
}

#[derive(Deserialize, Serialize)]
struct Agent {
    #[serde(serialize_with = "as_string")]
    id: u64,
    title: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    prompt: String,
    current_version: u64,
    status: String,
    create_time: String,
    update_time: String,
}

#[derive(Deserialize, Serialize)]
struct Audit {
    #[serde(serialize_with = "as_string")]
    id: u64,
    #[serde(serialize_with = "optional_string")]
    actor_id: Option<u64>,
    actor_name: Option<String>,
    action: String,
    target_type: Option<String>,
    target_id: Option<String>,
    detail: Option<String>,
    #[serde(default)]
    content_redacted: bool,
    status: String,
    create_time: String,
    ip: Option<String>,
}
#[derive(Deserialize)]
struct AuditPage {
    items: Vec<Audit>,
    page: u32,
    page_size: u32,
    pages: u64,
    total: u64,
}
#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
struct BehaviorSummary {
    top_focus_types: Vec<String>,
    tolerated_types: Vec<String>,
    top_languages: Vec<String>,
    #[serde(serialize_with = "optional_string")]
    forum_posts: Option<u64>,
}

#[derive(Deserialize, Serialize)]
struct Profile {
    #[serde(serialize_with = "as_string")]
    user_id: u64,
    hobbies: String,
    goals: String,
    tech_stack: String,
    focus_areas: Vec<String>,
    preferred_language: String,
    experience_level: String,
    auto_learn: bool,
    derived_summary: String,
    derived_stats: BehaviorSummary,
    last_learned_at: Option<String>,
}

fn audit_page(mut data: AuditPage, page: u32, actor: Option<u64>) -> Result<Value, String> {
    if data.page != page
        || data.page_size != PAGE_SIZE
        || data.items.len() > PAGE_SIZE as usize
        || data.pages != data.total.div_ceil(u64::from(PAGE_SIZE))
            && !(data.total == 0 && data.pages == 1)
    {
        return Err(INVALID.into());
    }
    let mut seen = HashSet::new();
    for item in &mut data.items {
        if item.id == 0 || !seen.insert(item.id) || actor.is_some() && actor != item.actor_id {
            return Err(INVALID.into());
        }
        if item.content_redacted {
            item.detail = None;
        }
    }
    Ok(
        json!({"items":data.items,"more":u64::from(page)<data.pages,"total":data.total.to_string(),"own":actor.is_some()}),
    )
}
async fn save_agent(account: &DesktopAccount, scope: &str, target: Option<(u64,u64)>,
    title: String, prompt: String, key: uuid::Uuid) -> Result<Value, String> {
    let title = title.trim();
    let prompt = prompt.trim();
    if title.is_empty() || title.chars().count() > 120 || title.chars().any(char::is_control)
        || prompt.is_empty() || prompt.chars().count() > 30_000 { return Err("请核对 Agent 名称和指令长度。".into()); }
    let mut body = json!({"title":title,"prompt":prompt,"request_key":key.to_string()});
    let (method, url) = if let Some((id,version)) = target {
        if version == 0 { return Err(INVALID.into()); }
        body["expected_version"] = json!(version);
        (Method::PUT, format!("/api/me/agents/{id}"))
    } else { (Method::POST, "/api/me/agents".into()) };
    let saved: Agent = account.authorized(scope,method,&url,Some(body),512*1024).await?;
    if saved.id == 0 || target.is_some_and(|(id,_)|id!=saved.id) { return Err(INVALID.into()); }
    Ok(json!({"id":saved.id.to_string(),"version":saved.current_version}))
}
impl RecordsRequest {
    pub(crate) async fn read(self, account: &DesktopAccount, scope: &str) -> Result<Value, String> {
        match self {
            Self::CreateAgent { title, prompt, key } => save_agent(account,scope,None,title,prompt,key).await,
            Self::ReviseAgent { id, expected, title, prompt, key } =>
                save_agent(account,scope,Some((validated_id(&id)?,expected)),title,prompt,key).await,
            Self::AgentVersions { id, page } => {
                let id = validated_id(&id)?;
                let offset = (valid_page(page)? - 1) * PAGE_SIZE;
                let url = format!("/api/me/agents/{id}/versions?offset={offset}&limit={}", PAGE_SIZE+1);
                #[derive(Deserialize, Serialize)]
                struct Version { version_number: u64, title: String, prompt: String, create_time: String }
                let mut rows: Vec<Version> = account.authorized(scope,Method::GET,&url,None,8*1024*1024).await?;
                if rows.len()>PAGE_SIZE as usize+1 || rows.iter().any(|v|v.version_number==0) {return Err(INVALID.into());}
                let more=rows.len()>PAGE_SIZE as usize; rows.truncate(PAGE_SIZE as usize);
                Ok(json!({"items":rows,"more":more}))
            }
            Self::Agents { page } => {
                let offset = (valid_page(page)? - 1) * PAGE_SIZE;
                let url = format!("/api/me/agents?offset={offset}&limit={}", PAGE_SIZE + 1);
                let mut rows: Vec<Agent> = account
                    .authorized(scope, Method::GET, &url, None, 8 * 1024 * 1024)
                    .await?;
                let mut seen = HashSet::new();
                if rows.len() > PAGE_SIZE as usize + 1
                    || rows.iter().any(|r| r.id == 0 || !seen.insert(r.id))
                {
                    return Err(INVALID.into());
                }
                let more = rows.len() > PAGE_SIZE as usize;
                rows.truncate(PAGE_SIZE as usize);
                for row in &mut rows {
                    row.prompt.clear();
                }
                Ok(json!({"items":rows,"more":more}))
            }
            Self::Agent { id } => {
                let id = validated_id(&id)?;
                let row: Agent = account
                    .authorized(
                        scope,
                        Method::GET,
                        &format!("/api/me/agents/{id}"),
                        None,
                        512 * 1024,
                    )
                    .await?;
                if row.id != id || row.prompt.is_empty() {
                    return Err(INVALID.into());
                }
                Ok(json!(row))
            }
            Self::Audit { page } => {
                let page = valid_page(page)?;
                let actor = audit_actor(account, scope).await?;
                let mut url = format!("/api/admin/audit?page={page}&page_size={PAGE_SIZE}");
                if let Some(id) = actor {
                    url.push_str(&format!("&actor_id={id}"));
                }
                let data: AuditPage = account
                    .authorized(scope, Method::GET, &url, None, 4 * 1024 * 1024)
                    .await?;
                audit_page(data, page, actor)
            }
            Self::Profile => {
                let who = account.current().await.ok_or(EXPIRED)?;
                if who.scope != scope {
                    return Err(EXPIRED.into());
                }
                let profile: Profile = account
                    .authorized(scope, Method::GET, "/api/me/profile", None, 128 * 1024)
                    .await?;
                if profile.user_id.to_string() != who.id {
                    return Err(INVALID.into());
                }
                Ok(json!(profile))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn sample(actor: u64) -> AuditPage {
        serde_json::from_value(json!({"items":[{"id":9007199254740997u64,"actor_id":actor,"action":"update","status":"ok","create_time":"now","content_redacted":true,"detail":"private"}],"page":1,"page_size":20,"pages":1,"total":1})).unwrap()
    }
    #[test]
    fn audit_menu_requires_reviewer_and_permission_or_admin() {
        use crate::desktop_library::audit_visible;
        let permission = vec!["audit:view".to_string()];
        assert!(!audit_visible(false, false, &permission));
        assert!(!audit_visible(false, true, &[]));
        assert!(audit_visible(false, true, &permission));
        assert!(audit_visible(true, false, &[]));
    }
    #[test]
    fn bind_actor_and_redact_detail() {
        assert!(audit_page(sample(7), 1, Some(8)).is_err());
        let v = audit_page(sample(7), 1, Some(7)).unwrap();
        assert_eq!(v["items"][0]["id"], "9007199254740997");
        assert!(v["items"][0]["detail"].is_null());
        assert_eq!(v["items"][0]["actor_id"], "7");
        assert_eq!(audit_page(sample(7), 1, None).unwrap()["own"], false);
    }
    #[test]
    fn reject_forged_keys_requests_and_pagination() {
        for s in ["0", "01", "-1", "../../", "9223372036854775808"] {
            assert!(validated_id(s).is_err());
        }
        assert!(valid_page(0).is_err());
        assert!(valid_page(u32::MAX).is_err());
        assert!(audit_page(sample(7), 2, None).is_err());
        assert!(serde_json::from_value::<RecordsRequest>(
            json!({"view":"audit","page":1,"actor_id":"8"})
        )
        .is_err());
        assert!(serde_json::from_value::<RecordsRequest>(json!({"view":"run","id":"7"})).is_err());
    }
}
