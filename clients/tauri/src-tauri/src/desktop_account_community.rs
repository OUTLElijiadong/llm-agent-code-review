use super::desktop_account::DesktopAccount;
use reqwest::Method;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use uuid::Uuid;

const INVALID: &str = "企业、会话或内容参数无效。";
const MISMATCH: &str = "无法核对当前账号的企业记录，请刷新后重试。";
const MAX_BYTES: usize = 8 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    enterprise: String,
    operation: Operation,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum Operation {
    Assets { request: super::desktop_account_assets::Request },
    Rooms,
    Messages { room: String, before: Option<String> },
    OpenCompany,
    OpenGroup { group: String },
    OpenDirect { member: String },
    Directory { offset: u32 },
    Groups,
    GroupMembers { group: String },
    Posts { before: Option<String> },
    Replies { post: String, after: Option<String> },
    Announcements { before: Option<String> },
    Send { room: String, content: String, key: Uuid },
    AssistantReceipt { room: String, source: String, key: String },
    AssistantBilling { room: String },
    StartAssistant { room: String, source: String, key: String, billing_group: Option<String> },
    PublishPost { title: String, content: String, key: Uuid },
    Reply { post: String, content: String, key: Uuid },
    EditAnnouncement { target:String, title:String, content:String },
    DeleteAnnouncement { target:String },
    PublishAnnouncement { title: String, content: String, key: Uuid },
}

fn id(raw: &str) -> Result<i64,String> {
    raw.parse::<i64>().ok().filter(|n| *n > 0 && n.to_string() == raw).ok_or_else(|| INVALID.into())
}

fn content(value: &str, max: usize) -> Result<&str,String> {
    if value.trim().is_empty() || value.chars().count() > max { Err(INVALID.into()) } else { Ok(value) }
}

fn page(path: &str, cursor: Option<&str>, key: &str) -> Result<String,String> {
    let mut url = format!("{path}?limit=30");
    if let Some(c) = cursor { url.push_str(&format!("&{key}={}",id(c)?)); }
    Ok(url)
}

// These integer fields use decimal strings across the WebView boundary.
const ID_FIELDS: &[&str] = &["id","enterprise_id","conversation_id","sender_id","author_id","group_id","user_id","post_id","participant_low_id","participant_high_id"];
const ROOM: &[&str] = &["id","enterprise_id","kind","group_id","participant_low_id","participant_high_id","last_message_preview","last_message_at"];
const MESSAGE: &[&str] = &["id","conversation_id","sender_id","sender_type","content","client_message_id","create_time"];
const STORY: &[&str] = &["id","enterprise_id","author_id","post_id","title","content","create_time","update_time"];

fn project(row: &Value, fields: &[&str], expected: Option<(&str,i64)>) -> Result<Value,String> {
    if !row.is_object() || expected.is_some_and(|(f,n)| row[f].as_i64() != Some(n)) { return Err(MISMATCH.into()); }
    let mut result = Map::new();
    for &key in fields {
        if let Some(value) = row.get(key).filter(|v| !v.is_null()) {
            if ID_FIELDS.contains(&key) {
                let n = value.as_i64().filter(|n| *n > 0).ok_or(MISMATCH)?;
                result.insert(key.into(), Value::String(n.to_string()));
            } else if value.is_string() {
                result.insert(key.into(), value.clone());
            } else { return Err(MISMATCH.into()); }
        }
    }
    if !result.contains_key("id") && !result.contains_key("user_id") { return Err(MISMATCH.into()); }
    Ok(Value::Object(result))
}
fn rows(value: &Value, fields: &[&str], parent: Option<(&str,i64)>) -> Result<Value,String> {
    let items = value.as_array().ok_or(MISMATCH)?.iter()
        .map(|row| project(row,fields,parent)).collect::<Result<Vec<_>,_>>()?;
    Ok(Value::Array(items))
}

fn receipt_path(base: &str, key: &str) -> Result<String, String> {
    if key.is_empty() || key.len() > 80 || !key.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_.:".contains(&b)) {
        return Err(INVALID.into());
    }
    Ok(format!("{base}/assistant-runs?source_client_message_id={key}"))
}

fn billing_preview(value: &Value) -> Result<Value, String> {
    let enabled = value["enabled"].as_bool().ok_or(MISMATCH)?;
    let status = value["status"].as_str().ok_or(MISMATCH)?;
    let (group, name) = match status {
        "group" => {
            let n = value["group_id"].as_i64().filter(|n| *n > 0).ok_or(MISMATCH)?;
            let name = value["group_name"].as_str().filter(|s| !s.trim().is_empty()).ok_or(MISMATCH)?;
            (Some(n.to_string()), Some(name))
        }
        "default_group_required" | "unassigned" if value["group_id"].is_null() && value["group_name"].is_null() => (None, None),
        _ => return Err(MISMATCH.into()),
    };
    Ok(json!({"enabled":enabled,"status":status,"group_id":group,"group_name":name}))
}

async fn assistant_receipt(account: &DesktopAccount, scope: &str, base: &str, room: i64, source: i64,
                           actor: i64, key: &str) -> Result<Value, String> {
    let result: Value = account.authorized(scope, Method::GET, &receipt_path(base, key)?, None, MAX_BYTES).await?;
    if result["source_message_id"].as_i64() != Some(source) || result["assistant_mode"] != "enterprise_agent_runtime" {
        return Err(MISMATCH.into());
    }
    let items = result["items"].as_array().ok_or(MISMATCH)?;
    let run = match items.as_slice() {
        [] => return Ok(json!({"status":"not_started"})),
        [run] if run["source_message_id"].as_i64() == Some(source)
            && (run["initiator_user_id"].is_null() || run["initiator_user_id"].as_i64() == Some(actor)) => run,
        _ => return Err(MISMATCH.into()),
    };
    let status = run["status"].as_str().ok_or(MISMATCH)?;
    let mut receipt = json!({"status":status, "run_id":run["run_id"].as_str().ok_or(MISMATCH)?});
    if !run["message"].is_null() {
        let reply = &run["message"];
        let n = reply["id"].as_i64().filter(|n| *n > 0).ok_or(MISMATCH)?;
        let page: Value = account.authorized(scope, Method::GET,
            &format!("{base}/messages?after_id={}&limit=1", n-1), None, MAX_BYTES).await?;
        let saved = &page["items"][0];
        if saved["id"].as_i64() != Some(n) || saved["sender_type"] != "assistant" || saved["content"] != reply["content"]
            || saved["assistant_run_id"] != reply["assistant_run_id"] || !saved["sender_id"].is_null() {
            return Err(MISMATCH.into());
        }
        receipt["message"] = project(saved, MESSAGE, Some(("conversation_id", room)))?;
    } else if status == "completed" {
        return Err("助手已完成，回复尚未核实，请重新查询。".into());
    }
    Ok(receipt)
}

impl Request {
    pub(crate) async fn execute(self, account: &DesktopAccount, scope: &str) -> Result<Value,String> {
        let org = id(&self.enterprise)?;
        let base = format!("/api/enterprises/{org}");
        let conversations = format!("{base}/conversations");
        let forum = format!("{base}/forum/posts");
        let announcements = format!("{base}/announcements");
        let company = Some(("enterprise_id",org));
        let read = |path: String| async move {
            account.authorized::<Value>(scope,Method::GET,&path,None,MAX_BYTES).await
        };
        use Operation::*;
        match self.operation {
            Assets {request} => request.execute(account, scope, org).await,
            Rooms => rows(&read(conversations).await?["items"],ROOM,company),
            Messages {room,before} => {
                let room = id(&room)?;
                let path = page(&format!("{conversations}/{room}/messages"),before.as_deref(),"before_id")?;
                rows(&read(path).await?["items"],MESSAGE,Some(("conversation_id",room)))
            }
            Posts {before} => rows(&read(page(&forum,before.as_deref(),"before_id")?).await?["items"],STORY,company),
            Announcements {before} => rows(&read(page(&announcements,before.as_deref(),"before_id")?).await?["items"],STORY,company),
            Replies {post,after} => {
                let target = id(&post)?;
                let cursor = after.as_deref().map(id).transpose()?.unwrap_or(0);
                let response = read(format!("{forum}/{target}?after_reply_id={cursor}")).await?;
                let parent = project(&response["post"],STORY,company)?;
                if parent["id"].as_str() != Some(post.as_str()) { return Err(MISMATCH.into()); }
                let replies = rows(&response["replies"],STORY,Some(("post_id",target)))?;
                Ok(json!({"post":parent,"replies":replies}))
            }
            Directory {offset} => rows(&read(format!("{base}/directory?offset={offset}&limit=30")).await?,&["user_id","display_name"],None),
            GroupMembers {group} => rows(&read(format!("{base}/groups/{}/members",id(&group)?)).await?,&["user_id"],None),
            Groups => rows(&read(format!("{base}/groups")).await?,&["id","enterprise_id","name","my_role"],company),
            operation => {
                let _gate = account.identity_gate.lock().await;
                let identity = account.current().await.filter(|p| p.scope == scope).ok_or(MISMATCH)?;
                let actor = id(&identity.id)?;
                if let AssistantBilling {room} = &operation {
                    let n = id(room)?;
                    return billing_preview(&read(format!("{conversations}/{n}/assistant-billing-context?mode=text")).await?);
                }
                if let AssistantReceipt {room, source, key} | StartAssistant {room, source, key, ..} = &operation {
                    let n = id(room)?;
                    let source_id = id(source)?;
                    let base = format!("{conversations}/{n}");
                    let observed = assistant_receipt(account, scope, &base, n, source_id, actor, key).await?;
                    if let StartAssistant {billing_group, ..} = &operation {
                        if observed["status"] == "not_started" {
                            let group_id = billing_group.as_deref().map(id).transpose()?;
                            let body = json!({"source_message_id":source_id,"mode":"text","expected_billing_group_id":group_id});
                            account.authorized::<Value>(scope, Method::POST, &format!("{base}/assistant-runs"), Some(body), MAX_BYTES).await?;
                            let created = assistant_receipt(account, scope, &base, n, source_id, actor, key).await?;
                            if created["status"] == "not_started" { return Err(MISMATCH.into()); }
                            return Ok(created);
                        }
                    }
                    return Ok(observed);
                }
                if matches!(&operation, OpenCompany | OpenGroup{..} | OpenDirect{..}) {
                    let body = match operation {
                        OpenCompany => json!({"kind":"company"}),
                        OpenGroup{group} => json!({"kind":"group","group_id":id(&group)?}),
                        OpenDirect{member} => json!({"kind":"direct","other_user_id":id(&member)?}),
                        _ => unreachable!(),
                    };
                    let reply: Value = account.authorized(scope,Method::POST,&conversations,Some(body),MAX_BYTES).await?;
                    return project(&reply,ROOM,company);
                }
                if let EditAnnouncement{target,..}|DeleteAnnouncement{target}=&operation {
                    let n=id(target)?;
                    let allowed=super::desktop_enterprise_workspace::companies(account,scope).await?
                        .iter().any(|c|c.id==org && c.status=="active" && matches!(c.role.as_str(),"owner"|"admin"));
                    if !allowed {return Err("需要当前企业的管理权限。".into());}
                    let resource=format!("{announcements}/{n}");
                    let list=match n.checked_add(1) {
                        Some(next)=>format!("{announcements}?before_id={next}&limit=1"),
                        None=>format!("{announcements}?limit=1"),
                    };
                    if let EditAnnouncement{title,content:text,..}=&operation {
                        let title=content(title,200)?;let text=content(text,20000)?;
                        let sent=json!({"title":title,"content":text});
                        let reply:Value=account.authorized(scope,Method::PUT,&resource,Some(sent),MAX_BYTES).await?;
                        let persisted=read(list).await?;let item=&persisted["items"][0];
                        if reply["id"].as_i64()!=Some(n) || item["id"].as_i64()!=Some(n) || item["title"]!=title || item["content"]!=text {
                            return Err(MISMATCH.into());
                        }
                        return project(item,STORY,company);
                    }
                    account.authorized::<Value>(scope,Method::DELETE,&resource,None,MAX_BYTES).await?;
                    let remaining=read(list).await?;let items=remaining["items"].as_array().ok_or(MISMATCH)?;
                    if items.iter().any(|r|r["id"].as_i64().is_none_or(|v|v==n) || r["enterprise_id"].as_i64()!=Some(org)){
                        return Err(MISMATCH.into());
                    }
                    return Ok(json!({"removed":true}));
                }
                enum ReadBack { Chat(i64), Post, Reply(i64), Announcement }
                let (resource, body, intent, expected_content) = match &operation {
                    Send {room,content: text,key} => {
                        let n = id(room)?;
                        (format!("{conversations}/{n}/messages"), json!({"content":content(text,10000)?,"client_message_id":key}),ReadBack::Chat(n),text)
                    }
                    PublishPost {title,content:text,key} | PublishAnnouncement {title,content:text,key} => {
                        let (url,target) = if matches!(&operation, PublishPost{..}) { (&forum,ReadBack::Post) } else { (&announcements,ReadBack::Announcement) };
                        (url.clone(),json!({"title":content(title,200)?,"content":content(text,20000)?,"request_key":key}),target,text)
                    }
                    Reply {post,content:text,key} => {
                        let n = id(post)?;
                        (format!("{forum}/{n}/replies"),json!({"content":content(text,20000)?,"request_key":key}),ReadBack::Reply(n),text)
                    }
                    _ => unreachable!(),
                };
                let response: Value = account.authorized(scope,Method::POST,&resource,Some(body.clone()),MAX_BYTES).await?;
                let receipt = if matches!(intent,ReadBack::Chat(_)) { &response["message"] } else { &response };
                let row_id = receipt["id"].as_i64().filter(|n| *n > 0).ok_or(MISMATCH)?;
                let (found,fields,parent,author) = match intent {
                    ReadBack::Chat(room) => {
                        let data = read(format!("{resource}?after_id={}&limit=1",row_id-1)).await?;
                        if data["items"][0]["client_message_id"] != body["client_message_id"] { return Err(MISMATCH.into()); }
                        (data["items"][0].clone(),MESSAGE,Some(("conversation_id",room)),"sender_id")
                    }
                    ReadBack::Post => (read(format!("{forum}/{row_id}")).await?["post"].clone(),STORY,company,"author_id"),
                    ReadBack::Reply(n) => (read(format!("{forum}/{n}?after_reply_id={}",row_id-1)).await?["replies"][0].clone(),STORY,Some(("post_id",n)),"author_id"),
                    ReadBack::Announcement => {
                        let url = match row_id.checked_add(1) {
                            Some(next) => format!("{announcements}?before_id={next}&limit=1"),
                            None => format!("{announcements}?limit=1"),
                        };
                        (read(url).await?["items"][0].clone(),STORY,company,"author_id")
                    }
                };
                if found["id"].as_i64()!=Some(row_id) || found[author].as_i64()!=Some(actor)
                    || found["content"].as_str()!=Some(expected_content.as_str())
                    || body.get("title").is_some_and(|t| *t != found["title"]) { return Err(MISMATCH.into()); }
                project(&found,fields,parent)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn text_confirmation_preserves_billing_ids_and_source_keys() {
        let group = json!({"enabled":true,"status":"group","group_id":9007199254740993_i64,"group_name":"研发"});
        assert_eq!(billing_preview(&group).unwrap()["group_id"], "9007199254740993");
        assert!(billing_preview(&json!({"enabled":true,"status":"group","group_id":null})).is_err());
        assert!(billing_preview(&json!({"enabled":true,"status":"unassigned","group_id":1})).is_err());
        assert!(receipt_path("/rooms/1", "web:message-1").unwrap().ends_with("=web:message-1"));
        assert!(receipt_path("/rooms/1", "message&source=2").is_err());
        let op = json!({"enterprise":"4","operation":{"action":"start_assistant","room":"22",
            "source":"44","key":"web:message-1","billing_group":"9007199254740993"}});
        assert!(serde_json::from_value::<Request>(op).is_ok());
    }
    #[test]
    fn rejects_cross_scope_rows_and_keeps_large_ids_exact() {
        let item=json!({"id":9007199254740993_i64,"enterprise_id":2,"content":"正文","secret":"private"});
        assert!(project(&item,STORY,Some(("enterprise_id",1))).is_err());
        let safe=project(&item,STORY,Some(("enterprise_id",2))).unwrap();
        assert_eq!(safe["id"],"9007199254740993");
        assert!(safe.get("secret").is_none());
    }
    #[test]
    fn validates_command_shape_and_cursor() {
        let cmd=json!({"enterprise":"2","operation":{"action":"rooms"}});
        assert!(serde_json::from_value::<Request>(cmd).is_ok());
        assert!(serde_json::from_value::<Request>(json!({"enterprise":"2","operation":{"action":"send","path":"x"}})).is_err());
        assert!(page("ignored",Some("-1"),"before_id").is_err());
        assert!(page("ignored",Some("01"),"before_id").is_err());
        assert!(content(" ",10000).is_err());
    }
}
