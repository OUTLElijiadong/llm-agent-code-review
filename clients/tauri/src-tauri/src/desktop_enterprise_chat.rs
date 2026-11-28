use reqwest::{header, Client, Method, StatusCode, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::{Uuid, Version};

use super::desktop_device::{read_reply_body, RequestFailure, ORIGIN};
use super::desktop_enterprise_community::{line, valid_time};
use super::desktop_enterprise_directory::{identifier, PAIRING_LOST};

const DIRECTORY_SIZE: usize = 20;
const MESSAGE_PAGE_SIZE: usize = 12;
const MAX_REPLY_BYTES: usize = 2 * 1024 * 1024;
const MAX_MESSAGE_BYTES: usize = 65_535;
const INVALID_SCOPE: &str = "企业会话范围无效。";
const INVALID_INPUT: &str = "请填写有效的消息或会话。";
const INVALID_REPLY: &str = "无法核对企业会话回执。";
const UNAVAILABLE: &str = "暂时无法连接企业会话，请重试。";

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum Request {
    Conversations {
        enterprise_id: String,
        after_id: Option<String>,
    },
    Directory {
        enterprise_id: String,
        kind: DirectoryKind,
        after_id: Option<String>,
    },
    Open {
        enterprise_id: String,
        kind: RoomKind,
        target_id: Option<String>,
    },
    Messages {
        enterprise_id: String,
        conversation_id: String,
        before_id: Option<String>,
        after_id: Option<String>,
    },
    Send {
        enterprise_id: String,
        conversation_id: String,
        client_message_id: Uuid,
        content: String,
    },
}

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(super) enum DirectoryKind {
    Groups,
    Members,
}

impl DirectoryKind {
    fn query_value(self) -> &'static str {
        match self {
            Self::Groups => "groups",
            Self::Members => "members",
        }
    }
}

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(super) enum RoomKind {
    Company,
    Group,
    Direct,
}

impl RoomKind {
    fn accepts_target(self, target: Option<&str>, account: &str) -> bool {
        match self {
            Self::Company => target.is_none(),
            Self::Group => target.and_then(identifier).is_some(),
            Self::Direct => target.is_some_and(|id| id != account && identifier(id).is_some()),
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Chat {
    device_id: Uuid,
    account_id: String,
    enterprise_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    kind: Option<DirectoryKind>,
    #[serde(skip_serializing_if = "Option::is_none")]
    items: Option<Vec<Item>>,
    next_before_id: Option<String>,
    next_after_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    conversation_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    conversation: Option<Conversation>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<Message>,
}

#[derive(Deserialize, Serialize)]
#[serde(untagged)]
enum Item {
    Room(Conversation),
    Message(Message),
    Choice(Choice),
}

impl Item {
    fn id(&self) -> &str {
        match self {
            Self::Room(item) => &item.id,
            Self::Message(item) => &item.id,
            Self::Choice(item) => &item.id,
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Conversation {
    id: String,
    kind: RoomKind,
    name: String,
    target_id: Option<String>,
    created_at: Option<String>,
    last_message_id: Option<String>,
    last_message_at: Option<String>,
    last_message_preview: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Choice {
    id: String,
    name: String,
}

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Sender {
    Human,
    Assistant,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Message {
    id: String,
    conversation_id: String,
    sender_id: Option<String>,
    sender_type: Sender,
    sender_name: String,
    content: String,
    created_at: Option<String>,
    client_message_id: Option<String>,
}

struct Prepared {
    method: Method,
    url: Url,
    body: Option<Value>,
}

impl Request {
    fn enterprise_id(&self) -> &str {
        match self {
            Self::Conversations { enterprise_id, .. }
            | Self::Directory { enterprise_id, .. }
            | Self::Open { enterprise_id, .. }
            | Self::Messages { enterprise_id, .. }
            | Self::Send { enterprise_id, .. } => enterprise_id,
        }
    }

    fn prepare(&self, account: &str) -> Result<Prepared, String> {
        use Request::*;
        let enterprise = checked(self.enterprise_id())?;
        let (method, path, body) = match self {
            Conversations { .. } => (Method::GET, "/conversations".into(), None),
            Directory { .. } => (Method::GET, "/directory".into(), None),
            Open {
                kind, target_id, ..
            } => {
                if !kind.accepts_target(target_id.as_deref(), account) {
                    return Err(INVALID_INPUT.into());
                }
                (
                    Method::POST,
                    "/conversations".into(),
                    Some(json!({
                        "kind": kind, "target_id": target_id,
                    })),
                )
            }
            Messages {
                conversation_id, ..
            } => (
                Method::GET,
                format!("/conversations/{}/messages", checked(conversation_id)?),
                None,
            ),
            Send {
                conversation_id,
                client_message_id,
                content,
                ..
            } => {
                let room = checked(conversation_id)?;
                let normalized = normalize_lines(content);
                if normalized.trim().is_empty()
                    || normalized.chars().count() > 10_000
                    || !valid_message_content(&normalized)
                    || client_message_id.get_version() != Some(Version::Random)
                {
                    return Err(INVALID_INPUT.into());
                }
                (
                    Method::POST,
                    format!("/conversations/{room}/messages"),
                    Some(json!({
                        "client_message_id": client_message_id, "content": normalized,
                    })),
                )
            }
        };
        let mut url = Url::parse(&format!(
            "{ORIGIN}/api/desktop-devices/enterprises/{enterprise}/chat{path}"
        ))
        .map_err(|_| INVALID_SCOPE)?;
        match self {
            Conversations { after_id, .. } => {
                page(&mut url, DIRECTORY_SIZE, "after_id", after_id.as_deref())?;
            }
            Directory { kind, after_id, .. } => {
                url.query_pairs_mut()
                    .append_pair("kind", kind.query_value());
                page(&mut url, DIRECTORY_SIZE, "after_id", after_id.as_deref())?;
            }
            Messages {
                before_id,
                after_id,
                ..
            } => {
                let (parameter, cursor) = match (before_id.as_deref(), after_id.as_deref()) {
                    (Some(_), Some(_)) => return Err(INVALID_SCOPE.into()),
                    (Some(before), None) => ("before_id", Some(before)),
                    (None, after) => ("after_id", after),
                };
                page(&mut url, MESSAGE_PAGE_SIZE, parameter, cursor)?;
            }
            _ => {}
        }
        Ok(Prepared { method, url, body })
    }

    pub(super) async fn execute(
        self,
        http: &Client,
        proof: header::HeaderValue,
        device: Uuid,
        account: &str,
    ) -> Result<Chat, String> {
        if device.is_nil() || identifier(account).is_none() {
            return Err(INVALID_SCOPE.into());
        }
        let prepared = self.prepare(account)?;
        let mut request = http
            .request(prepared.method, prepared.url)
            .header(header::AUTHORIZATION, proof);
        if let Some(body) = prepared.body {
            request = request.json(&body);
        }
        let response = request.send().await.map_err(|_| UNAVAILABLE)?;
        if let Some(error) = status_error(response.status()) {
            return Err(error.into());
        }
        let data: Chat = read_reply_body(response, MAX_REPLY_BYTES)
            .await
            .map_err(|failure| match failure {
                RequestFailure::InvalidReply => INVALID_REPLY,
                _ => UNAVAILABLE,
            })?;
        if !data.matches(&self, device, account) {
            return Err(INVALID_REPLY.into());
        }
        Ok(data)
    }
}

fn checked(value: &str) -> Result<&str, &'static str> {
    identifier(value).map(|_| value).ok_or(INVALID_SCOPE)
}

fn page(url: &mut Url, limit: usize, cursor_key: &str, cursor: Option<&str>) -> Result<(), String> {
    let mut query = url.query_pairs_mut();
    query.append_pair("limit", &limit.to_string());
    if let Some(cursor) = cursor {
        query.append_pair(cursor_key, checked(cursor)?);
    }
    Ok(())
}

fn normalize_lines(value: &str) -> String {
    value.replace("\r\n", "\n").replace('\r', "\n")
}

fn valid_message_content(value: &str) -> bool {
    value.len() <= MAX_MESSAGE_BYTES
        && !value
            .chars()
            .any(|ch| ch.is_control() && !matches!(ch, '\n' | '\t'))
}

fn status_error(status: StatusCode) -> Option<&'static str> {
    match status {
        StatusCode::OK => None,
        StatusCode::UNAUTHORIZED => Some(PAIRING_LOST),
        StatusCode::FORBIDDEN => Some("当前企业会话权限已变化。"),
        StatusCode::NOT_FOUND | StatusCode::GONE => Some("该会话当前不可用。"),
        StatusCode::METHOD_NOT_ALLOWED => Some("当前主站暂未提供企业会话。"),
        StatusCode::CONFLICT => Some("此消息编号已用于其他内容。"),
        StatusCode::TOO_MANY_REQUESTS => Some("请求过于频繁，请稍后重试。"),
        StatusCode::BAD_REQUEST | StatusCode::UNPROCESSABLE_ENTITY => Some(INVALID_INPUT),
        _ => Some(UNAVAILABLE),
    }
}

impl Chat {
    fn matches(&self, request: &Request, device: Uuid, account: &str) -> bool {
        use Request::*;
        if self.device_id != device
            || self.account_id != account
            || self.enterprise_id != request.enterprise_id()
        {
            return false;
        }
        let surface = (
            self.kind,
            self.conversation_id.as_deref(),
            self.items.as_deref(),
            &self.conversation,
            &self.message,
        );
        match (request, surface) {
            (Conversations { after_id, .. }, (None, None, Some(items), None, None)) => self
                .page_matches(
                    items,
                    DIRECTORY_SIZE,
                    None,
                    after_id.as_deref(),
                    false,
                    |item| matches!(item, Item::Room(room) if room.valid(account)),
                ),
            (
                Directory { kind, after_id, .. },
                (Some(reply_kind), None, Some(items), None, None),
            ) => {
                *kind == reply_kind
                    && self.page_matches(
                        items,
                        DIRECTORY_SIZE,
                        None,
                        after_id.as_deref(),
                        false,
                        |item| {
                            matches!(item, Item::Choice(choice) if line(&choice.name, 120)
                             && (*kind != DirectoryKind::Members || choice.id != account))
                        },
                    )
            }
            (
                Open {
                    kind, target_id, ..
                },
                (None, None, None, Some(room), None),
            ) => {
                self.no_page()
                    && room.kind == *kind
                    && room.target_id == *target_id
                    && room.valid(account)
            }
            (
                Messages {
                    conversation_id,
                    before_id,
                    after_id,
                    ..
                },
                (None, Some(room), Some(items), None, None),
            ) => room == conversation_id
                && self.page_matches(
                    items,
                    MESSAGE_PAGE_SIZE,
                    before_id.as_deref(),
                    after_id.as_deref(),
                    after_id.is_none(),
                    |item| matches!(item, Item::Message(message) if message.valid(room, account)),
                ),
            (
                Send {
                    conversation_id,
                    client_message_id,
                    content,
                    ..
                },
                (None, Some(room), None, None, Some(message)),
            ) => {
                self.no_page()
                    && room == conversation_id
                    && message.valid(room, account)
                    && message.sender_type == Sender::Human
                    && message.sender_id.as_deref() == Some(account)
                    && message
                        .client_message_id
                        .as_deref()
                        .is_some_and(|key| Uuid::parse_str(key).ok() == Some(*client_message_id))
                    && message.content == normalize_lines(content)
            }
            _ => false,
        }
    }

    fn no_page(&self) -> bool {
        self.next_before_id.is_none() && self.next_after_id.is_none()
    }

    fn page_matches(
        &self,
        items: &[Item],
        limit: usize,
        before: Option<&str>,
        after: Option<&str>,
        historical: bool,
        valid: impl Fn(&Item) -> bool,
    ) -> bool {
        if items.len() > limit {
            return false;
        }
        let upper = before.and_then(identifier);
        let mut previous = after.and_then(identifier).unwrap_or(0);
        for item in items {
            let Some(id) = identifier(item.id()) else {
                return false;
            };
            if id <= previous || upper.is_some_and(|before| id >= before) || !valid(item) {
                return false;
            }
            previous = id;
        }
        let (next, unexpected, source) = if historical {
            (&self.next_before_id, &self.next_after_id, items.first())
        } else {
            (&self.next_after_id, &self.next_before_id, items.last())
        };
        unexpected.is_none()
            && next.as_deref().is_none_or(|cursor| {
                items.len() == limit && source.is_some_and(|item| item.id() == cursor)
            })
    }
}

impl Conversation {
    fn valid(&self, account: &str) -> bool {
        identifier(&self.id).is_some()
            && self.kind.accepts_target(self.target_id.as_deref(), account)
            && line(&self.name, 120)
            && valid_time(self.created_at.as_deref())
            && valid_time(self.last_message_at.as_deref())
            && self
                .last_message_id
                .as_deref()
                .is_none_or(|id| identifier(id).is_some())
            && self.last_message_preview.as_deref().is_none_or(|preview| {
                preview.chars().count() <= 160 && !preview.chars().any(char::is_control)
            })
    }
}

impl Message {
    pub(super) fn assistant_reply_id(&self, room: &str, account: &str) -> Option<&str> {
        (self.sender_type == Sender::Assistant
            && self.sender_id.is_none()
            && self.valid(room, account))
            .then_some(&self.id)
    }

    fn valid(&self, room: &str, account: &str) -> bool {
        identifier(&self.id).is_some()
            && self.conversation_id == room
            && match self.sender_type {
                Sender::Human => self.sender_id.as_deref().and_then(identifier).is_some(),
                Sender::Assistant => self
                    .sender_id
                    .as_deref()
                    .is_none_or(|id| identifier(id).is_some()),
            }
            && line(&self.sender_name, 120)
            && valid_time(self.created_at.as_deref())
            && valid_message_content(&self.content)
            && self.client_message_id.as_deref().is_none_or(|key| {
                self.sender_type == Sender::Human
                    && self.sender_id.as_deref() == Some(account)
                    && line(key, 80)
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ACCOUNT: &str = "9007199254740993";
    const ENTERPRISE: &str = "9007199254740995";
    const ROOM: &str = "9007199254740997";

    fn request(action: &str) -> Value {
        json!({"action": action, "enterprise_id": ENTERPRISE})
    }

    fn parse(value: Value) -> Request {
        serde_json::from_value(value).unwrap()
    }

    fn envelope(device: Uuid) -> Value {
        json!({"device_id": device, "account_id": ACCOUNT, "enterprise_id": ENTERPRISE})
    }

    fn message(id: &str) -> Value {
        json!({"id": id, "conversation_id": ROOM, "sender_id": ACCOUNT, "sender_type": "human",
            "sender_name": "合成员工", "created_at": null, "content": "第一行\n第二行", "client_message_id": null})
    }

    #[test]
    fn prepared_methods_validate_room_directory_targets_and_mutually_exclusive_cursors() {
        let mut input = request("messages");
        input["conversation_id"] = json!(ROOM);
        input["before_id"] = json!("9007199254741000");
        assert!(parse(input.clone())
            .prepare(ACCOUNT)
            .unwrap()
            .url
            .as_str()
            .ends_with(&format!(
                "/chat/conversations/{ROOM}/messages?limit=12&before_id=9007199254741000"
            )));
        input["after_id"] = json!("42");
        assert!(parse(input.clone()).prepare(ACCOUNT).is_err());
        input["server"] = json!("https://example.net");
        assert!(serde_json::from_value::<Request>(input).is_err());

        let mut open = request("open");
        open["kind"] = json!("direct");
        open["target_id"] = json!(ACCOUNT);
        assert!(parse(open.clone()).prepare(ACCOUNT).is_err());
        open["target_id"] = json!("9007199254741003");
        assert_eq!(parse(open).prepare(ACCOUNT).unwrap().method, Method::POST);
    }

    #[test]
    fn submission_reuses_uuid_and_normalizes_line_endings_without_rewriting_text() {
        let key = Uuid::new_v4();
        let mut input = request("send");
        input["conversation_id"] = json!(ROOM);
        input["client_message_id"] = json!(key);
        input["content"] = json!(" 第一行\r\n第二行 ");
        let body = parse(input.clone()).prepare(ACCOUNT).unwrap().body.unwrap();
        assert_eq!(body["client_message_id"], json!(key));
        assert_eq!(body["content"], json!(" 第一行\n第二行 "));
        input["content"] = json!("中".repeat(10_001));
        assert!(parse(input).prepare(ACCOUNT).is_err());
    }

    #[test]
    fn history_rejects_mismatched_identity_room_and_direction() {
        let device = Uuid::new_v4();
        let mut input = request("messages");
        input["conversation_id"] = json!(ROOM);
        input["before_id"] = json!("20");
        let request = parse(input);
        let mut body = envelope(device);
        body["conversation_id"] = json!(ROOM);
        body["items"] = json!((1..=12)
            .map(|id| message(&id.to_string()))
            .collect::<Vec<_>>());
        body["next_before_id"] = json!("1");
        let data: Chat = serde_json::from_value(body.clone()).unwrap();
        assert!(data.matches(&request, device, ACCOUNT));
        assert!(!data.matches(&request, device, "1"));
        let mut wrong_room = body.clone();
        wrong_room["items"][4]["conversation_id"] = json!("2");
        assert!(!serde_json::from_value::<Chat>(wrong_room)
            .unwrap()
            .matches(&request, device, ACCOUNT));
        body["next_after_id"] = json!("12");
        assert!(!serde_json::from_value::<Chat>(body)
            .unwrap()
            .matches(&request, device, ACCOUNT));
    }

    #[test]
    fn send_receipt_checks_sender_text_revision_and_uuid() {
        let device = Uuid::new_v4();
        let key = Uuid::new_v4();
        let mut input = request("send");
        input["conversation_id"] = json!(ROOM);
        input["client_message_id"] = json!(key);
        input["content"] = json!("第一行\n第二行");
        let request = parse(input);
        let mut response = envelope(device);
        response["conversation_id"] = json!(ROOM);
        response["message"] = message("5");
        response["message"]["client_message_id"] = json!(key);
        assert!(serde_json::from_value::<Chat>(response.clone())
            .unwrap()
            .matches(&request, device, ACCOUNT));
        let mut wrong_key = response.clone();
        wrong_key["message"]["client_message_id"] = json!(Uuid::new_v4());
        assert!(!serde_json::from_value::<Chat>(wrong_key)
            .unwrap()
            .matches(&request, device, ACCOUNT));
        response["message"]["content"] = json!("未确认的内容");
        assert!(!serde_json::from_value::<Chat>(response)
            .unwrap()
            .matches(&request, device, ACCOUNT));
    }
}
