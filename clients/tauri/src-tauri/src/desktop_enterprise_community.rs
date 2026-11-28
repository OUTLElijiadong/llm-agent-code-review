use reqwest::{header, Client, Method, StatusCode, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::{Uuid, Version};

use super::desktop_device::{read_reply_body, RequestFailure, ORIGIN};
use super::desktop_enterprise_directory::{identifier, PAIRING_LOST};

const PAGE_SIZE: usize = 20;
const REPLY_PAGE_SIZE: usize = 8;
const MAX_REPLY_BYTES: usize = 1024 * 1024;
const INVALID_SCOPE: &str = "企业社区范围无效。";
const INVALID_INPUT: &str = "请核对标题和正文。";
const INVALID_REPLY: &str = "无法核对企业社区回执。";
const UNAVAILABLE: &str = "暂时无法连接企业社区，请重试。";

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum Request {
    Announcements {
        enterprise_id: String,
        before_id: Option<String>,
    },
    Announcement {
        enterprise_id: String,
        id: String,
    },
    CreateAnnouncement {
        enterprise_id: String,
        title: String,
        content: String,
        request_key: Uuid,
    },
    UpdateAnnouncement {
        enterprise_id: String,
        id: String,
        title: String,
        content: String,
    },
    DeleteAnnouncement {
        enterprise_id: String,
        id: String,
    },
    Posts {
        enterprise_id: String,
        before_id: Option<String>,
    },
    Post {
        enterprise_id: String,
        id: String,
        after_reply_id: Option<String>,
    },
    CreatePost {
        enterprise_id: String,
        title: String,
        content: String,
        request_key: Uuid,
    },
    UpdatePost {
        enterprise_id: String,
        id: String,
        title: String,
        content: String,
    },
    DeletePost {
        enterprise_id: String,
        id: String,
    },
    CreateReply {
        enterprise_id: String,
        post_id: String,
        content: String,
        request_key: Uuid,
    },
    DeleteReply {
        enterprise_id: String,
        post_id: String,
        id: String,
    },
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Community {
    device_id: Uuid,
    account_id: String,
    enterprise_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    items: Option<Vec<Entry>>,
    next_before_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    can_create: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    announcement: Option<Entry>,
    #[serde(skip_serializing_if = "Option::is_none")]
    post: Option<Entry>,
    #[serde(skip_serializing_if = "Option::is_none")]
    replies: Option<Vec<Reply>>,
    next_after_reply_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    can_reply: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reply: Option<Reply>,
    #[serde(skip_serializing_if = "Option::is_none")]
    deleted_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    post_id: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    id: String,
    title: String,
    author_id: String,
    author_name: String,
    created_at: Option<String>,
    updated_at: Option<String>,
    can_edit: bool,
    can_delete: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    content: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Reply {
    id: String,
    post_id: String,
    author_id: String,
    author_name: String,
    created_at: Option<String>,
    updated_at: Option<String>,
    can_delete: bool,
    content: String,
}

struct Prepared {
    method: Method,
    url: Url,
    body: Option<Value>,
}

impl Request {
    fn enterprise_id(&self) -> &str {
        match self {
            Self::Announcements { enterprise_id, .. }
            | Self::Announcement { enterprise_id, .. }
            | Self::CreateAnnouncement { enterprise_id, .. }
            | Self::UpdateAnnouncement { enterprise_id, .. }
            | Self::DeleteAnnouncement { enterprise_id, .. }
            | Self::Posts { enterprise_id, .. }
            | Self::Post { enterprise_id, .. }
            | Self::CreatePost { enterprise_id, .. }
            | Self::UpdatePost { enterprise_id, .. }
            | Self::DeletePost { enterprise_id, .. }
            | Self::CreateReply { enterprise_id, .. }
            | Self::DeleteReply { enterprise_id, .. } => enterprise_id,
        }
    }

    fn prepare(&self) -> Result<Prepared, String> {
        use Request::*;
        let enterprise = checked_id(self.enterprise_id())?;
        let (method, path, body) = match self {
            Announcements { .. } => (Method::GET, "/announcements".into(), None),
            Posts { .. } => (Method::GET, "/posts".into(), None),
            Announcement { id, .. } => (
                Method::GET,
                format!("/announcements/{}", checked_id(id)?),
                None,
            ),
            Post { id, .. } => (Method::GET, format!("/posts/{}", checked_id(id)?), None),
            CreateAnnouncement {
                title,
                content,
                request_key,
                ..
            } => (
                Method::POST,
                "/announcements".into(),
                Some(entry_body(title, content, Some(*request_key))?),
            ),
            CreatePost {
                title,
                content,
                request_key,
                ..
            } => (
                Method::POST,
                "/posts".into(),
                Some(entry_body(title, content, Some(*request_key))?),
            ),
            UpdateAnnouncement {
                id, title, content, ..
            } => (
                Method::PUT,
                format!("/announcements/{}", checked_id(id)?),
                Some(entry_body(title, content, None)?),
            ),
            UpdatePost {
                id, title, content, ..
            } => (
                Method::PUT,
                format!("/posts/{}", checked_id(id)?),
                Some(entry_body(title, content, None)?),
            ),
            DeleteAnnouncement { id, .. } => (
                Method::DELETE,
                format!("/announcements/{}", checked_id(id)?),
                None,
            ),
            DeletePost { id, .. } => (Method::DELETE, format!("/posts/{}", checked_id(id)?), None),
            CreateReply {
                post_id,
                content,
                request_key,
                ..
            } => {
                let path = format!("/posts/{}/replies", checked_id(post_id)?);
                if !valid_content(content) || request_key.get_version() != Some(Version::Random) {
                    return Err(INVALID_INPUT.into());
                }
                (
                    Method::POST,
                    path,
                    Some(json!({ "content": content, "request_key": request_key })),
                )
            }
            DeleteReply { post_id, id, .. } => (
                Method::DELETE,
                format!(
                    "/posts/{}/replies/{}",
                    checked_id(post_id)?,
                    checked_id(id)?
                ),
                None,
            ),
        };
        let mut url = Url::parse(&format!(
            "{ORIGIN}/api/desktop-devices/enterprises/{enterprise}/community{path}"
        ))
        .map_err(|_| INVALID_SCOPE)?;
        match self {
            Announcements { before_id, .. } | Posts { before_id, .. } => {
                configure_page(&mut url, "before_id", before_id.as_deref(), PAGE_SIZE)?;
            }
            Post { after_reply_id, .. } => {
                configure_page(
                    &mut url,
                    "after_reply_id",
                    after_reply_id.as_deref(),
                    REPLY_PAGE_SIZE,
                )?;
            }
            _ => {}
        }
        Ok(Prepared { method, url, body })
    }

    pub(super) async fn execute(
        self,
        client: &Client,
        proof: header::HeaderValue,
        device: Uuid,
        account: &str,
    ) -> Result<Community, String> {
        if device.is_nil() || identifier(account).is_none() {
            return Err(INVALID_SCOPE.into());
        }
        let prepared = self.prepare()?;
        let mut request = client
            .request(prepared.method, prepared.url)
            .header(header::AUTHORIZATION, proof);
        if let Some(body) = prepared.body {
            request = request.json(&body);
        }
        let response = request.send().await.map_err(|_| UNAVAILABLE)?;
        if let Some(error) = status_error(response.status()) {
            return Err(error.into());
        }
        let result: Community =
            read_reply_body(response, MAX_REPLY_BYTES)
                .await
                .map_err(|failure| match failure {
                    RequestFailure::InvalidReply => INVALID_REPLY,
                    _ => UNAVAILABLE,
                })?;
        if !result.matches(&self, device, account) {
            return Err(INVALID_REPLY.into());
        }
        Ok(result)
    }
}

fn checked_id(value: &str) -> Result<&str, &'static str> {
    if identifier(value).is_some() {
        Ok(value)
    } else {
        Err(INVALID_SCOPE)
    }
}

fn configure_page(
    url: &mut Url,
    key: &str,
    cursor: Option<&str>,
    limit: usize,
) -> Result<(), String> {
    let mut query = url.query_pairs_mut();
    query.append_pair("limit", &limit.to_string());
    if let Some(cursor) = cursor {
        query.append_pair(key, checked_id(cursor)?);
    }
    Ok(())
}

fn entry_body(title: &str, content: &str, key: Option<Uuid>) -> Result<Value, String> {
    if !line(title, 200)
        || !valid_content(content)
        || key.is_some_and(|value| value.get_version() != Some(Version::Random))
    {
        return Err(INVALID_INPUT.into());
    }
    let mut body = json!({ "title": title, "content": content });
    if let Some(key) = key {
        body["request_key"] = json!(key);
    }
    Ok(body)
}

fn status_error(status: StatusCode) -> Option<&'static str> {
    match status {
        StatusCode::OK => None,
        StatusCode::UNAUTHORIZED => Some(PAIRING_LOST),
        StatusCode::FORBIDDEN => Some("当前企业社区权限已变化。"),
        StatusCode::NOT_FOUND | StatusCode::GONE => Some("当前记录不可用，请返回列表。"),
        StatusCode::METHOD_NOT_ALLOWED => Some("当前主站暂未提供企业社区。"),
        StatusCode::CONFLICT => Some("内容已变化，请刷新后重试。"),
        StatusCode::BAD_REQUEST | StatusCode::UNPROCESSABLE_ENTITY => Some(INVALID_INPUT),
        StatusCode::TOO_MANY_REQUESTS => Some("请求过于频繁，请稍后重试。"),
        _ => Some(UNAVAILABLE),
    }
}

impl Community {
    fn matches(&self, request: &Request, device: Uuid, account: &str) -> bool {
        use Request::*;
        if self.device_id != device
            || self.account_id != account
            || self.enterprise_id != request.enterprise_id()
        {
            return false;
        }
        // Exactly one response surface is allowed. Auxiliary fields may only
        // accompany the corresponding list, thread, or reply deletion.
        if self.items.is_some() != self.can_create.is_some()
            || (self.items.is_none() && self.next_before_id.is_some())
            || self.replies.is_some() != self.can_reply.is_some()
            || (self.replies.is_none() && self.next_after_reply_id.is_some())
        {
            return false;
        }
        let surfaces = (
            self.items.as_deref(),
            &self.announcement,
            &self.post,
            &self.reply,
            self.deleted_id.as_deref(),
            self.post_id.as_deref(),
        );
        match (request, surfaces) {
            (
                Announcements { before_id, .. } | Posts { before_id, .. },
                (Some(items), None, None, None, None, None),
            ) => self.replies.is_none() && self.valid_entries(items, before_id.as_deref()),
            (
                Announcement { id, .. } | UpdateAnnouncement { id, .. },
                (None, Some(item), None, None, None, None),
            ) => self.replies.is_none() && item.valid_detail(Some(id)),
            (CreateAnnouncement { .. }, (None, Some(item), None, None, None, None)) => {
                self.replies.is_none() && item.author_id == account && item.valid_detail(None)
            }
            (
                Post {
                    id, after_reply_id, ..
                },
                (None, None, Some(item), None, None, None),
            ) => item.valid_detail(Some(id)) && self.valid_replies(id, after_reply_id.as_deref()),
            (UpdatePost { id, .. }, (None, None, Some(item), None, None, None)) => {
                self.replies.is_none() && item.valid_detail(Some(id))
            }
            (CreatePost { .. }, (None, None, Some(item), None, None, None)) => {
                self.replies.is_none() && item.author_id == account && item.valid_detail(None)
            }
            (CreateReply { post_id, .. }, (None, None, None, Some(reply), None, None)) => {
                self.replies.is_none() && reply.author_id == account && reply.valid(post_id)
            }
            (
                DeletePost { id, .. } | DeleteAnnouncement { id, .. },
                (None, None, None, None, Some(deleted), None),
            ) => self.replies.is_none() && id == deleted,
            (
                DeleteReply { id, post_id, .. },
                (None, None, None, None, Some(deleted), Some(parent)),
            ) => self.replies.is_none() && id == deleted && post_id == parent,
            _ => false,
        }
    }

    fn valid_entries(&self, items: &[Entry], before: Option<&str>) -> bool {
        if items.len() > PAGE_SIZE {
            return false;
        }
        let mut cursor = before.and_then(identifier);
        for entry in items {
            let Some(id) = identifier(&entry.id) else {
                return false;
            };
            if cursor.is_some_and(|previous| id >= previous)
                || entry.content.is_some()
                || !entry.valid_metadata()
            {
                return false;
            }
            cursor = Some(id);
        }
        self.next_before_id.as_ref().is_none_or(|next| {
            items.len() == PAGE_SIZE && items.last().is_some_and(|entry| &entry.id == next)
        })
    }

    fn valid_replies(&self, post: &str, after: Option<&str>) -> bool {
        let Some(replies) = self.replies.as_deref() else {
            return false;
        };
        if replies.len() > REPLY_PAGE_SIZE {
            return false;
        }
        let mut cursor = after.and_then(identifier).unwrap_or(0);
        for reply in replies {
            let Some(id) = identifier(&reply.id) else {
                return false;
            };
            if id <= cursor || !reply.valid(post) {
                return false;
            }
            cursor = id;
        }
        self.next_after_reply_id.as_ref().is_none_or(|next| {
            replies.len() == REPLY_PAGE_SIZE
                && replies.last().is_some_and(|reply| &reply.id == next)
        })
    }
}

impl Entry {
    fn valid_metadata(&self) -> bool {
        line(&self.title, 200)
            && valid_author(&self.author_id, &self.author_name)
            && valid_time(self.created_at.as_deref())
            && valid_time(self.updated_at.as_deref())
    }

    fn valid_detail(&self, expected_id: Option<&str>) -> bool {
        identifier(&self.id).is_some()
            && expected_id.is_none_or(|id| id == self.id)
            && self.valid_metadata()
            && self.content.as_deref().is_some_and(readable_content)
    }
}

impl Reply {
    fn valid(&self, post: &str) -> bool {
        identifier(&self.id).is_some()
            && self.post_id == post
            && valid_author(&self.author_id, &self.author_name)
            && valid_time(self.created_at.as_deref())
            && valid_time(self.updated_at.as_deref())
            && readable_content(&self.content)
    }
}

pub(super) fn line(value: &str, limit: usize) -> bool {
    !value.trim().is_empty()
        && value.chars().count() <= limit
        && !value.chars().any(char::is_control)
}

fn readable_content(value: &str) -> bool {
    value.chars().count() <= 20_000
        && !value
            .chars()
            .any(|ch| ch.is_control() && !matches!(ch, '\n' | '\r' | '\t'))
}

fn valid_content(value: &str) -> bool {
    !value.trim().is_empty() && readable_content(value)
}

fn valid_author(id: &str, name: &str) -> bool {
    identifier(id).is_some() && line(name, 120)
}

pub(super) fn valid_time(value: Option<&str>) -> bool {
    value.is_none_or(|time| {
        (20..=35).contains(&time.len())
            && time.contains('T')
            && time
                .bytes()
                .all(|byte| byte.is_ascii_digit() || b"TZ-:+.".contains(&byte))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const ACCOUNT: &str = "9007199254740993";
    const ENTERPRISE: &str = "9007199254740995";
    const POST: &str = "9007199254740997";
    const REPLY: &str = "9007199254740999";

    fn request(action: &str) -> Value {
        json!({ "action": action, "enterprise_id": ENTERPRISE })
    }

    fn parse(input: Value) -> Request {
        serde_json::from_value(input).unwrap()
    }

    fn response(device: Uuid) -> Value {
        json!({ "device_id": device, "account_id": ACCOUNT, "enterprise_id": ENTERPRISE })
    }

    fn post(id: &str) -> Value {
        json!({ "id": id, "title": "合成主题", "author_id": ACCOUNT, "author_name": "合成成员",
                "created_at": "2026-11-20T11:30:00Z", "updated_at": null, "can_edit": true,
                "can_delete": true })
    }

    fn reply(post_id: &str) -> Value {
        json!({ "id": REPLY, "post_id": post_id, "author_id": ACCOUNT, "author_name": "合成成员",
                "created_at": null, "updated_at": null, "can_delete": true, "content": "第一行\n第二行" })
    }

    #[test]
    fn known_methods_use_fixed_scoped_paths_with_bounded_cursors() {
        let mut list = request("posts");
        list["before_id"] = json!(POST);
        let prepared = parse(list.clone()).prepare().unwrap();
        assert_eq!(prepared.method, Method::GET);
        assert!(prepared
            .url
            .as_str()
            .ends_with(&format!("/community/posts?limit=20&before_id={POST}")));
        for invalid in [
            "0",
            "01",
            "9223372036854775808",
            "../announcements",
            "1?user=0",
        ] {
            list["before_id"] = json!(invalid);
            assert!(parse(list.clone()).prepare().is_err());
        }
        list["token"] = json!("unexpected");
        assert!(serde_json::from_value::<Request>(list).is_err());
        let mut remove = request("delete_reply");
        remove["post_id"] = json!(POST);
        remove["id"] = json!(REPLY);
        let prepared = parse(remove).prepare().unwrap();
        assert_eq!(prepared.method, Method::DELETE);
        assert!(prepared
            .url
            .as_str()
            .ends_with(&format!("/community/posts/{POST}/replies/{REPLY}")));
        assert!(prepared.body.is_none());
    }

    #[test]
    fn explicit_create_uses_the_supplied_key_and_preserves_text() {
        let key = Uuid::new_v4();
        let mut write = request("create_announcement");
        write["title"] = json!("合成公告");
        write["content"] = json!("正文\n第二行\t例子");
        write["request_key"] = json!(key);
        let prepared = parse(write.clone()).prepare().unwrap();
        assert_eq!(prepared.method, Method::POST);
        assert_eq!(prepared.body.as_ref().unwrap()["request_key"], json!(key));
        assert_eq!(prepared.body.unwrap()["content"], write["content"]);
        write["request_key"] = json!(Uuid::nil());
        assert!(parse(write.clone()).prepare().is_err());
        write["request_key"] = json!(key);
        write["content"] = json!("中".repeat(20001));
        assert!(parse(write).prepare().is_err());
    }

    #[test]
    fn list_and_thread_shape_and_scope_are_validated() {
        let device = Uuid::new_v4();
        let mut thread = request("post");
        thread["id"] = json!(POST);
        let mut data = response(device);
        data["post"] = post(POST);
        data["post"]["content"] = json!("隔离正文");
        data["replies"] = json!([reply(POST)]);
        data["next_after_reply_id"] = Value::Null;
        data["can_reply"] = json!(true);
        let thread = parse(thread);
        let valid: Community = serde_json::from_value(data.clone()).unwrap();
        assert!(valid.matches(&thread, device, ACCOUNT));
        assert!(!valid.matches(&thread, Uuid::new_v4(), ACCOUNT));
        assert!(!valid.matches(&thread, device, "9007199254740992"));
        data["replies"][0]["post_id"] = json!("2");
        assert!(!serde_json::from_value::<Community>(data)
            .unwrap()
            .matches(&thread, device, ACCOUNT));

        let mut list = response(device);
        list["items"] = json!([post(POST), post("2")]);
        list["can_create"] = json!(true);
        let request = parse(request("posts"));
        assert!(serde_json::from_value::<Community>(list.clone())
            .unwrap()
            .matches(&request, device, ACCOUNT));
        list["items"][1]["content"] = json!("unrequested body");
        assert!(!serde_json::from_value::<Community>(list.clone())
            .unwrap()
            .matches(&request, device, ACCOUNT));
        list["authorization"] = json!("unexpected");
        assert!(serde_json::from_value::<Community>(list).is_err());
    }

    #[test]
    fn mutation_reply_checks_original_author_and_deleted_identity() {
        let device = Uuid::new_v4();
        let mut data = response(device);
        let mut write = request("create_reply");
        write["post_id"] = json!(POST);
        write["content"] = json!("测试");
        write["request_key"] = json!(Uuid::new_v4());
        let write = parse(write);
        data["reply"] = reply(POST);
        assert!(serde_json::from_value::<Community>(data.clone())
            .unwrap()
            .matches(&write, device, ACCOUNT));
        data["reply"]["author_id"] = json!("99");
        assert!(!serde_json::from_value::<Community>(data)
            .unwrap()
            .matches(&write, device, ACCOUNT));
        let mut remove = request("delete_reply");
        remove["post_id"] = json!(POST);
        remove["id"] = json!(REPLY);
        let remove = parse(remove);
        let mut data = response(device);
        data["post_id"] = json!(POST);
        data["deleted_id"] = json!(REPLY);
        assert!(serde_json::from_value::<Community>(data.clone())
            .unwrap()
            .matches(&remove, device, ACCOUNT));
        data["deleted_id"] = json!("2");
        assert!(!serde_json::from_value::<Community>(data)
            .unwrap()
            .matches(&remove, device, ACCOUNT));
        assert_eq!(
            status_error(StatusCode::CONFLICT),
            Some("内容已变化，请刷新后重试。")
        );
    }
}
