use super::desktop_account::{DesktopAccount, EXPIRED};
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{Method, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const LIMIT: usize = 4 * 1024 * 1024;
const PROFILE: &str = "/api/me/profile";
const AVATAR: &str = "/api/me/avatar";
const ME: &str = "/api/auth/me";
const INVALID: &str = "无法核对服务器记录，请刷新。";
const VERIFY: &str = "主站已接收修改，尚未核对最终记录，请刷新原详情。";
const OWN: &str = "只能修改本人创建的记录。";
const BUILTINS: &[&str] = &[
    "cat", "fox", "panda", "bunny", "shiba", "penguin", "owl", "dino", "chick", "jelly", "robot",
    "astro",
];

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ForumCategory {
    #[default]
    Qa,
    Tech,
    Share,
    Announce,
    Other,
}

#[derive(Deserialize, Serialize, Default)]
#[serde(deny_unknown_fields)]
pub(crate) struct PreferencesPatch {
    #[serde(skip_serializing_if = "Option::is_none")]
    hobbies: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    goals: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tech_stack: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    focus_areas: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    preferred_language: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    experience_level: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    auto_learn: Option<bool>,
}
impl PreferencesPatch {
    fn body(self) -> Result<Value, String> {
        for field in [&self.hobbies, &self.goals, &self.tech_stack]
            .into_iter()
            .flatten()
        {
            if field.chars().count() > 2000 {
                return Err("资料字段最多 2000 字。".into());
            }
        }
        if self
            .preferred_language
            .as_ref()
            .is_some_and(|v| v.chars().count() > 50)
            || self
                .experience_level
                .as_deref()
                .is_some_and(|v| !matches!(v, "" | "beginner" | "intermediate" | "advanced"))
            || self
                .focus_areas
                .as_ref()
                .is_some_and(|v| v.len() > 50 || v.iter().map(String::len).sum::<usize>() > 50_000)
        {
            return Err("请核对语言、经验水平和关注领域。".into());
        }
        let body = serde_json::to_value(self).map_err(|_| INVALID)?;
        if body.as_object().is_none_or(|obj| obj.is_empty()) {
            return Err("尚未修改资料。".into());
        }
        Ok(body)
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Request {
    SavePreferences {
        changes: PreferencesPatch,
    },
    SetAvatar {
        key: String,
    },
    ClearAvatar {},
    UploadAvatar {
        image: String,
    },
    UpdatePost {
        id: String,
        title: String,
        content: String,
        category: ForumCategory,
    },
    DeletePost {
        id: String,
    },
    DeleteReply {
        post: String,
        reply: String,
    },
    CloseTicket {
        id: String,
    },
}
fn record_id(id: &str) -> Result<i64, String> {
    id.parse::<i64>()
        .ok()
        .filter(|n| *n > 0 && n.to_string() == id)
        .ok_or_else(|| "记录编号无效。".into())
}
pub(crate) fn safe_avatar(value: Option<&str>) -> Option<&str> {
    value.filter(|v| {
        *v == "upload"
            || v.strip_prefix("builtin:")
                .is_some_and(|key| BUILTINS.contains(&key))
    })
}
fn avatar_upload(image: &str) -> Result<Vec<u8>, String> {
    const MAX: usize = 512 * 1024;
    if image.is_empty() || image.len() > MAX.div_ceil(3) * 4 {
        return Err("头像须为 512 KB 以内的图片。".into());
    }
    let bytes = STANDARD.decode(image).map_err(|_| "图片数据无效。")?;
    if bytes.is_empty() || bytes.len() > MAX {
        return Err("头像须为 512 KB 以内的图片。".into());
    }
    Ok(bytes)
}
fn owned(record: &Value, id: i64, user: i64) -> Result<(), String> {
    if record["id"].as_i64() != Some(id) {
        return Err(INVALID.into());
    }
    if record["user_id"].as_i64() != Some(user) {
        return Err(OWN.into());
    }
    Ok(())
}
fn own_reply(record: &Value, post: i64, reply: i64, user: i64) -> Result<(), String> {
    if record["id"].as_i64() != Some(post) {
        return Err(INVALID.into());
    }
    let entry = record["replies"]
        .as_array()
        .ok_or(INVALID)?
        .iter()
        .find(|v| v["id"].as_i64() == Some(reply) && v["post_id"].as_i64() == Some(post))
        .ok_or(INVALID)?;
    owned(entry, reply, user)
}
fn matches_write(fields: &Value, data: &Value) -> bool {
    fields
        .as_object()
        .is_some_and(|obj| obj.iter().all(|(key, val)| data.get(key) == Some(val)))
}
async fn read(account: &DesktopAccount, scope: &str, path: &str) -> Result<Value, String> {
    account
        .authorized(scope, Method::GET, path, None, LIMIT)
        .await
}
async fn write(
    account: &DesktopAccount,
    scope: &str,
    path: &str,
    method: Method,
    body: Option<Value>,
) -> Result<(), String> {
    account
        .authorized::<Value>(scope, method, path, body, LIMIT)
        .await
        .map(|_| ())
}
async fn readback(account: &DesktopAccount, scope: &str, path: &str) -> Result<Value, String> {
    read(account, scope, path).await.map_err(|error| {
        if error == EXPIRED {
            error
        } else {
            VERIFY.into()
        }
    })
}
async fn check_avatar(
    account: &DesktopAccount,
    scope: &str,
    user: i64,
    expected: Option<&str>,
) -> Result<(), String> {
    let me = readback(account, scope, ME).await?;
    if me["id"].as_i64() != Some(user)
        || me.get("avatar").is_none()
        || me["avatar"] != json!(expected)
    {
        return Err(VERIFY.into());
    }
    Ok(())
}
pub(crate) async fn execute(
    account: &DesktopAccount,
    scope: &str,
    request: Request,
) -> Result<Value, String> {
    let _gate = account.identity_gate.lock().await;
    let me = account
        .current()
        .await
        .filter(|me| me.scope == scope)
        .ok_or(EXPIRED)?;
    let user = record_id(&me.id)?;
    match request {
        Request::SavePreferences { changes } => {
            let body = changes.body()?;
            write(account, scope, PROFILE, Method::PUT, Some(body.clone())).await?;
            let row = readback(account, scope, PROFILE).await?;
            if row["user_id"].as_i64() != Some(user) || !matches_write(&body, &row) {
                return Err(VERIFY.into());
            }
        }
        Request::SetAvatar { key } => {
            if !BUILTINS.contains(&key.as_str()) {
                return Err("请选择内置头像。".into());
            }
            write(
                account,
                scope,
                AVATAR,
                Method::PUT,
                Some(json!({"avatar":key})),
            )
            .await?;
            check_avatar(account, scope, user, Some(&format!("builtin:{key}"))).await?;
        }
        Request::ClearAvatar {} => {
            write(account, scope, AVATAR, Method::DELETE, None).await?;
            check_avatar(account, scope, user, None).await?;
        }
        Request::UploadAvatar { image } => {
            account.upload_avatar(scope, avatar_upload(&image)?).await?;
            check_avatar(account, scope, user, Some("upload")).await?;
        }
        Request::UpdatePost {
            id,
            title,
            content,
            category,
        } => {
            let id = record_id(&id)?;
            let path = format!("/api/forum/posts/{id}");
            if title.trim().is_empty()
                || title.chars().count() > 200
                || content.trim().is_empty()
                || content.chars().count() > 100_000
            {
                return Err("请核对标题和正文长度。".into());
            }
            owned(&read(account, scope, &path).await?, id, user)?;
            let body = json!({"title":title.trim(),"content":content.trim(),"category":category});
            let saved: Value = account
                .authorized(scope, Method::PUT, &path, Some(body), LIMIT)
                .await?;
            owned(&saved, id, user)?;
            let canonical = json!({"title":saved["title"],"content":saved["content"],"category":saved["category"]});
            if canonical
                .as_object()
                .is_none_or(|o| o.values().any(|v| !v.is_string()))
            {
                return Err(VERIFY.into());
            }
            let row = readback(account, scope, &path).await?;
            owned(&row, id, user)?;
            if !matches_write(&canonical, &row) {
                return Err(VERIFY.into());
            }
        }
        Request::DeletePost { id } => {
            let id = record_id(&id)?;
            let path = format!("/api/forum/posts/{id}");
            owned(&read(account, scope, &path).await?, id, user)?;
            write(account, scope, &path, Method::DELETE, None).await?;
            match account
                .authorized_status::<Value>(scope, Method::GET, &path, None, LIMIT)
                .await
            {
                Err((StatusCode::NOT_FOUND, _)) => (),
                Err((StatusCode::UNAUTHORIZED, e)) => return Err(e),
                _ => return Err(VERIFY.into()),
            }
        }
        Request::DeleteReply { post, reply } => {
            let post = record_id(&post)?;
            let reply = record_id(&reply)?;
            let path = format!("/api/forum/posts/{post}");
            own_reply(&read(account, scope, &path).await?, post, reply, user)?;
            write(
                account,
                scope,
                &format!("/api/forum/replies/{reply}"),
                Method::DELETE,
                None,
            )
            .await?;
            let row = readback(account, scope, &path).await?;
            let replies = row["replies"].as_array().ok_or(VERIFY)?;
            if row["id"].as_i64() != Some(post)
                || replies.iter().any(|v| v["id"].as_i64() == Some(reply))
            {
                return Err(VERIFY.into());
            }
        }
        Request::CloseTicket { id } => {
            let id = record_id(&id)?;
            let path = format!("/api/maintenance/{id}");
            owned(&read(account, scope, &path).await?, id, user)?;
            write(account, scope, &format!("{path}/close"), Method::POST, None).await?;
            let row = readback(account, scope, &path).await?;
            owned(&row, id, user)?;
            if row["status"] != "closed" {
                return Err(VERIFY.into());
            }
        }
    }
    Ok(json!({"verified":true}))
}

#[cfg(test)]
#[path = "desktop_personal_actions_tests.rs"]
mod tests;
