use std::{collections::HashSet, num::NonZeroU32};

use reqwest::{header, Client, Method, StatusCode, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

use super::desktop_device::{read_reply_body, ORIGIN};
use super::desktop_enterprise_chat::Message;
use super::desktop_enterprise_community::valid_time;
use super::desktop_enterprise_directory::{identifier, PAIRING_LOST};

const MAX_RUNS: usize = 8;
const MAX_REPLY_BYTES: usize = 768 * 1024;
const INVALID_SCOPE: &str = "小菱运行范围无效。";
const INVALID_REPLY: &str = "无法核对小菱运行回执。";
const UNAVAILABLE: &str = "暂时无法连接企业小菱，请重试。";

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum Request {
    List {
        enterprise_id: String,
        conversation_id: String,
        source_message_id: Option<String>,
    },
    Start {
        enterprise_id: String,
        conversation_id: String,
        source_message_id: String,
    },

    Controls {
        enterprise_id: String,
        conversation_id: String,
        before_id: Option<String>,
    },
    Cancel {
        enterprise_id: String,
        conversation_id: String,
        run_id: String,
        expected_version: NonZeroU32,
    },
    Decide {
        enterprise_id: String,
        conversation_id: String,
        run_id: String,
        request_id: String,
        source_message_id: String,
        decision: Decision,
        expected_revision: String,
    },
    Resume {
        enterprise_id: String,
        conversation_id: String,
        run_id: String,
        request_id: String,
        expected_revision: String,
    },
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Runs {
    device_id: Uuid,
    account_id: String,
    enterprise_id: String,
    conversation_id: String,
    items: Vec<Run>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Run {
    run_id: String,
    source_message_id: String,
    status: RunStatus,
    version: Option<u32>,
    message: Option<Message>,
    updated_at: Option<String>,
    can_retry: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum RunStatus {
    Queued,
    Running,
    Approving,
    Answering,
    Rejecting,
    WaitingApproval,
    WaitingInput,
    AwaitingClarification,
    AwaitingReconciliation,
    Completed,
    Cancelled,
    Failed,
    Incomplete,
    MaxRoundsExceeded,
    Retryable,
    Suppressed,
    OutputReady,
    ChargedWithoutOutput,
    Unavailable,
}

#[derive(Serialize)]
#[serde(untagged)]
pub(super) enum Reply {
    Runs(Runs),
    Controls(Controls),
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Controls {
    device_id: Uuid,
    account_id: String,
    enterprise_id: String,
    conversation_id: String,
    stoppable: Vec<Stoppable>,
    clarifications: Vec<Clarification>,
    next_before_id: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Stoppable {
    run_id: String,
    version: NonZeroU32,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Clarification {
    run_id: String,
    source_message_id: String,
    request_id: String,
    version: NonZeroU32,
    run_version: NonZeroU32,
    status: ClarificationStatus,
    can_resume: bool,
    revision: String,
    candidates: Vec<Candidate>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum ClarificationStatus {
    Waiting,
    Complete,
    Denied,
    Expired,
    Stale,
    Cancelled,
    Superseded,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Candidate {
    message_id: String,
    author_id: String,
    content: String,
    decision: Decision,
    can_decide: bool,
    revision: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Decision {
    Pending,
    Allow,
    Deny,
    Unrelated,
}

impl Request {
    fn scope(&self) -> (&str, &str, Option<&str>) {
        match self {
            Self::List {
                enterprise_id,
                conversation_id,
                source_message_id,
            } => (enterprise_id, conversation_id, source_message_id.as_deref()),
            Self::Start {
                enterprise_id,
                conversation_id,
                source_message_id,
            } => (enterprise_id, conversation_id, Some(source_message_id)),
            Self::Controls {
                enterprise_id,
                conversation_id,
                ..
            }
            | Self::Cancel {
                enterprise_id,
                conversation_id,
                ..
            }
            | Self::Decide {
                enterprise_id,
                conversation_id,
                ..
            }
            | Self::Resume {
                enterprise_id,
                conversation_id,
                ..
            } => (enterprise_id, conversation_id, None),
        }
    }

    fn run_id(&self) -> Option<&str> {
        match self {
            Self::Cancel { run_id, .. }
            | Self::Decide { run_id, .. }
            | Self::Resume { run_id, .. } => Some(run_id),
            _ => None,
        }
    }

    fn prepare(&self) -> Result<(Method, Url, Option<Value>), String> {
        let (enterprise, conversation, source) = self.scope();
        let enterprise = checked_id(enterprise)?;
        let conversation = checked_id(conversation)?;
        if self.run_id().is_some_and(|id| !valid_run_id(id)) {
            return Err(INVALID_SCOPE.into());
        }
        let (method, route, body, query) = match self {
            Self::List { .. } => {
                let query = source
                    .map(checked_id)
                    .transpose()?
                    .map(|id| ("source_message_id", id));
                (Method::GET, "assistant-runs".to_owned(), None, query)
            }
            Self::Start {
                source_message_id, ..
            } => (
                Method::POST,
                "assistant-runs".to_owned(),
                Some(json!({ "source_message_id": checked_id(source_message_id)? })),
                None,
            ),
            Self::Controls { before_id, .. } => {
                let query = before_id
                    .as_deref()
                    .map(checked_id)
                    .transpose()?
                    .map(|id| ("before_id", id));
                (Method::GET, "assistant-controls".to_owned(), None, query)
            }
            Self::Cancel {
                run_id,
                expected_version,
                ..
            } => (
                Method::POST,
                format!("assistant-runs/{run_id}/cancel"),
                Some(json!({ "expected_version": expected_version })),
                None,
            ),
            Self::Decide {
                run_id,
                request_id,
                source_message_id,
                decision,
                expected_revision,
                ..
            } => {
                let request_id = checked_id(request_id)?;
                if matches!(decision, Decision::Pending) || !valid_revision(expected_revision) {
                    return Err(INVALID_SCOPE.into());
                }
                (
                    Method::POST,
                    format!("assistant-clarifications/{request_id}/decision"),
                    Some(json!({
                        "run_id": run_id,
                        "source_message_id": checked_id(source_message_id)?,
                        "decision": decision,
                        "expected_revision": expected_revision,
                    })),
                    None,
                )
            }
            Self::Resume {
                run_id,
                request_id,
                expected_revision,
                ..
            } => {
                let request_id = checked_id(request_id)?;
                if !valid_revision(expected_revision) {
                    return Err(INVALID_SCOPE.into());
                }
                (
                    Method::POST,
                    format!("assistant-clarifications/{request_id}/resume"),
                    Some(json!({
                        "run_id": run_id, "expected_revision": expected_revision,
                    })),
                    None,
                )
            }
        };
        let mut url = Url::parse(&format!(
            "{ORIGIN}/api/desktop-devices/enterprises/{enterprise}/chat/conversations/{conversation}/{route}"
        )).map_err(|_| INVALID_SCOPE)?;
        if let Some((key, value)) = query {
            url.query_pairs_mut().append_pair(key, value);
        }
        Ok((method, url, body))
    }

    pub(super) async fn execute(
        self,
        http: &Client,
        proof: header::HeaderValue,
        device: Uuid,
        account: &str,
    ) -> Result<Reply, String> {
        if device.is_nil() || identifier(account).is_none() {
            return Err(INVALID_SCOPE.into());
        }
        let (method, url, body) = self.prepare()?;
        let mut request = http
            .request(method, url)
            .header(header::AUTHORIZATION, proof);
        if let Some(body) = body {
            request = request.json(&body);
        }
        let response = request.send().await.map_err(|_| UNAVAILABLE)?;
        if let Some(error) = status_error(response.status()) {
            return Err(error.into());
        }
        if matches!(&self, Self::Controls { .. } | Self::Decide { .. }) {
            let controls: Controls = read_reply_body(response, MAX_REPLY_BYTES)
                .await
                .map_err(|_| INVALID_REPLY)?;
            if !controls.matches(&self, device, account) {
                return Err(INVALID_REPLY.into());
            }
            Ok(Reply::Controls(controls))
        } else {
            let page: Runs = read_reply_body(response, MAX_REPLY_BYTES)
                .await
                .map_err(|_| INVALID_REPLY)?;
            if !page.matches(&self, device, account) {
                return Err(INVALID_REPLY.into());
            }
            Ok(Reply::Runs(page))
        }
    }
}

impl Controls {
    fn matches(&self, request: &Request, device: Uuid, account: &str) -> bool {
        let (enterprise, conversation, _) = request.scope();
        if self.device_id != device
            || self.account_id != account
            || self.enterprise_id != enterprise
            || self.conversation_id != conversation
            || self.clarifications.len() > MAX_RUNS
            || self.stoppable.len() > MAX_RUNS
        {
            return false;
        }
        let mut stops = HashSet::new();
        if !self
            .stoppable
            .iter()
            .all(|item| valid_run_id(&item.run_id) && stops.insert(&item.run_id))
        {
            return false;
        }
        match request {
            Request::Controls { before_id, .. } => {
                let start = before_id.as_deref().and_then(identifier);
                let mut before = start;
                let mut runs = HashSet::new();
                if !self.clarifications.iter().all(|item| {
                    let Some(id) = identifier(&item.request_id) else {
                        return false;
                    };
                    if before.is_some_and(|cursor| id >= cursor)
                        || !item.valid()
                        || !runs.insert(&item.run_id)
                    {
                        return false;
                    }
                    before = Some(id);
                    true
                }) {
                    return false;
                }
                self.next_before_id.as_deref().is_none_or(|cursor| {
                    identifier(cursor).is_some_and(|next| {
                        start.is_none_or(|previous| next < previous)
                            && before.is_none_or(|last| next <= last)
                    })
                })
            }
            Request::Decide {
                run_id, request_id, source_message_id, ..
            } => {
                self.stoppable.is_empty()
                    && self.next_before_id.is_none()
                    && matches!(self.clarifications.as_slice(), [card] if card.run_id == *run_id
                        && card.request_id == *request_id && card.valid()
                        && card.candidates.iter().any(|item| item.message_id == *source_message_id))
            }
            _ => false,
        }
    }
}

impl Clarification {
    fn valid(&self) -> bool {
        let mut candidates = HashSet::new();
        valid_run_id(&self.run_id)
            && identifier(&self.request_id).is_some()
            && identifier(&self.source_message_id).is_some()
            && valid_revision(&self.revision)
            && (!self.can_resume || matches!(self.status, ClarificationStatus::Complete))
            && self.candidates.len() <= 30
            && self.candidates.iter().all(|item| {
                identifier(&item.message_id).is_some()
                    && identifier(&item.author_id).is_some()
                    && item.message_id != self.source_message_id
                    && candidates.insert(&item.message_id)
                    && item.content.chars().count() <= 480
                    && !item
                        .content
                        .chars()
                        .any(|ch| ch.is_control() && !matches!(ch, '\n' | '\t'))
                    && valid_revision(&item.revision)
                    && (!item.can_decide
                        || matches!(
                            self.status,
                            ClarificationStatus::Waiting
                                | ClarificationStatus::Complete
                                | ClarificationStatus::Denied
                        ))
            })
    }
}

fn checked_id(value: &str) -> Result<&str, &'static str> {
    identifier(value).map(|_| value).ok_or(INVALID_SCOPE)
}

fn valid_revision(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

impl Runs {
    fn matches(&self, request: &Request, device: Uuid, account: &str) -> bool {
        let (enterprise, conversation, source) = request.scope();
        let one = matches!(
            request,
            Request::Start { .. } | Request::Cancel { .. } | Request::Resume { .. }
        );
        if self.device_id != device
            || self.account_id != account
            || self.enterprise_id != enterprise
            || self.conversation_id != conversation
            || self.items.len() > if one || source.is_some() { 1 } else { MAX_RUNS }
            || (one && self.items.is_empty())
            || matches!(request, Request::Controls { .. } | Request::Decide { .. })
        {
            return false;
        }
        let mut runs = HashSet::new();
        let mut sources = HashSet::new();
        let mut messages = HashSet::new();
        self.items.iter().all(|item| {
            valid_run_id(&item.run_id)
                && request.run_id().is_none_or(|id| id == item.run_id)
                && identifier(&item.source_message_id).is_some()
                && source.is_none_or(|source| source == item.source_message_id)
                && item
                    .updated_at
                    .as_deref()
                    .is_none_or(|time| time.ends_with('Z') && valid_time(Some(time)))
                && item.version.is_none_or(|version| version > 0)
                && runs.insert(&item.run_id)
                && sources.insert(&item.source_message_id)
                && item.message.as_ref().is_none_or(|message| {
                    message
                        .assistant_reply_id(conversation, account)
                        .is_some_and(|id| id != item.source_message_id && messages.insert(id))
                })
        })
    }
}

fn valid_run_id(value: &str) -> bool {
    value.strip_prefix("ear_").is_some_and(|id| {
        id.len() == 32
            && id
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    })
}

fn status_error(status: StatusCode) -> Option<&'static str> {
    match status {
        StatusCode::OK => None,
        StatusCode::UNAUTHORIZED => Some(PAIRING_LOST),
        StatusCode::PAYMENT_REQUIRED => Some("请核对企业订阅、积分与额度。"),
        StatusCode::FORBIDDEN => Some("当前企业小菱不可用，请核对会话权限和计费小组。"),
        StatusCode::NOT_FOUND | StatusCode::GONE | StatusCode::METHOD_NOT_ALLOWED => {
            Some("当前主站或该会话未提供小菱运行。")
        }
        StatusCode::CONFLICT => Some("运行状态正在更新，请先刷新核对。"),
        StatusCode::TOO_MANY_REQUESTS => Some("请求过于频繁，请稍后重试。"),
        StatusCode::BAD_REQUEST | StatusCode::UNPROCESSABLE_ENTITY => Some(INVALID_SCOPE),
        _ => Some(UNAVAILABLE),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ACCOUNT: &str = "9007199254740993";
    const COMPANY: &str = "9007199254740995";
    const ROOM: &str = "9007199254740997";
    const SOURCE: &str = "9007199254740999";
    const RUN: &str = "ear_b3585e2a23e549a2aeef2b481950710e";

    fn start() -> Request {
        Request::Start {
            enterprise_id: COMPANY.into(),
            conversation_id: ROOM.into(),
            source_message_id: SOURCE.into(),
        }
    }

    fn payload(device: Uuid) -> Value {
        json!({
            "device_id": device, "account_id":ACCOUNT, "enterprise_id": COMPANY, "conversation_id": ROOM,
            "items": [{"run_id": RUN, "source_message_id": SOURCE, "status": "completed", "can_retry": false,
                "version": 2, "updated_at":"2026-11-20T12:00:00Z",
                "message":{"id":"9007199254741000", "conversation_id":ROOM, "sender_id":null,
                    "sender_type":"assistant", "sender_name":"小菱", "content":"这次讨论的要点。",
                    "created_at":null, "client_message_id":null}}]
        })
    }

    #[test]
    fn sends_one_canonical_source_and_limits_status_to_its_room() {
        let (method, url, body) = start().prepare().unwrap();
        assert_eq!(method, Method::POST);
        assert_eq!(url.origin().ascii_serialization(), ORIGIN);
        assert_eq!(url.path(), format!("/api/desktop-devices/enterprises/{COMPANY}/chat/conversations/{ROOM}/assistant-runs"));
        assert_eq!(body, Some(json!({ "source_message_id":SOURCE })));
        let list = Request::List {
            enterprise_id: COMPANY.into(),
            conversation_id: ROOM.into(),
            source_message_id: Some(SOURCE.into()),
        };
        let (method, url, body) = list.prepare().unwrap();
        assert_eq!(method, Method::GET);
        assert_eq!(url.query(), Some("source_message_id=9007199254740999"));
        assert!(body.is_none());
        for raw in [
            "0",
            "01",
            "../1",
            "9223372036854775808",
            "1&enterprise_id=3",
        ] {
            let invalid = Request::List {
                enterprise_id: COMPANY.into(),
                conversation_id: ROOM.into(),
                source_message_id: Some(raw.into()),
            };
            assert!(invalid.prepare().is_err());
        }
        assert!(serde_json::from_value::<Request>(json!({
            "action":"start", "enterprise_id":COMPANY, "conversation_id":ROOM, "source_message_id":SOURCE,
            "tool":"not_allowed",
        })).is_err());
    }

    #[test]
    fn accepts_the_persisted_assistant_reply_only_in_the_original_scope() {
        let device = Uuid::new_v4();
        let data = payload(device);
        let page: Runs = serde_json::from_value(data.clone()).unwrap();
        assert!(page.matches(&start(), device, ACCOUNT));
        assert!(!page.matches(&start(), Uuid::new_v4(), ACCOUNT));
        assert!(!page.matches(&start(), device, "42"));
        for (field, value) in [
            ("source_message_id", json!("44")),
            ("run_id", json!("https://example.invalid")),
            ("updated_at", json!("now")),
            ("version", json!(0)),
        ] {
            let mut other = data.clone();
            other["items"][0][field] = value;
            assert!(!serde_json::from_value::<Runs>(other).unwrap().matches(
                &start(),
                device,
                ACCOUNT
            ));
        }
        let mut other = data.clone();
        other["items"][0]["message"]["conversation_id"] = json!("83");
        assert!(!serde_json::from_value::<Runs>(other)
            .unwrap()
            .matches(&start(), device, ACCOUNT));
        let mut other = data;
        other["items"][0]["message"]["sender_type"] = json!("human");
        assert!(!serde_json::from_value::<Runs>(other)
            .unwrap()
            .matches(&start(), device, ACCOUNT));
    }

    #[test]
    fn readback_has_bounded_rows_and_distinguishes_missing_from_started() {
        let device = Uuid::new_v4();
        let mut data = payload(device);
        let list = Request::List {
            enterprise_id: COMPANY.into(),
            conversation_id: ROOM.into(),
            source_message_id: Some(SOURCE.into()),
        };
        data["items"] = json!([]);
        let empty: Runs = serde_json::from_value(data).unwrap();
        assert!(empty.matches(&list, device, ACCOUNT));
        assert!(!empty.matches(&start(), device, ACCOUNT));

        let mut duplicate = payload(device);
        let item = duplicate["items"][0].clone();
        duplicate["items"] = json!([item.clone(), item]);
        let list = Request::List {
            enterprise_id: COMPANY.into(),
            conversation_id: ROOM.into(),
            source_message_id: None,
        };
        assert!(!serde_json::from_value::<Runs>(duplicate)
            .unwrap()
            .matches(&list, device, ACCOUNT));
    }

    #[test]
    fn preserves_chat_for_a_billing_or_service_denial() {
        assert_eq!(status_error(StatusCode::UNAUTHORIZED), Some(PAIRING_LOST));
        assert_eq!(
            status_error(StatusCode::PAYMENT_REQUIRED),
            Some("请核对企业订阅、积分与额度。")
        );
        assert_eq!(
            status_error(StatusCode::FORBIDDEN),
            Some("当前企业小菱不可用，请核对会话权限和计费小组。")
        );
        assert_eq!(
            status_error(StatusCode::SERVICE_UNAVAILABLE),
            Some(UNAVAILABLE)
        );
    }

    const CLARIFICATION: &str = "9007199254748101";
    const OTHER_SOURCE: &str = "9007199254748102";
    const REVISION: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    fn mutation(action: &str) -> serde_json::Map<String, Value> {
        let value = json!({"action":action, "enterprise_id": COMPANY, "conversation_id": ROOM,
            "run_id":RUN, "request_id": CLARIFICATION, "expected_revision":REVISION});
        value.as_object().unwrap().clone()
    }

    #[test]
    fn prepares_only_fixed_scoped_control_routes_and_checks_versions() {
        let cancel: Request = serde_json::from_value(json!({
            "action":"cancel", "enterprise_id":COMPANY, "conversation_id":ROOM,
            "run_id":RUN, "expected_version":9,
        }))
        .unwrap();
        let (method, url, body) = cancel.prepare().unwrap();
        assert_eq!(method, Method::POST);
        assert!(url
            .path()
            .ends_with(&format!("/assistant-runs/{RUN}/cancel")));
        assert_eq!(body, Some(json!({"expected_version":9})));
        let mut resume = mutation("resume");
        let prepared: Request = serde_json::from_value(json!(resume)).unwrap();
        let (_, url, body) = prepared.prepare().unwrap();
        assert!(url
            .path()
            .ends_with(&format!("/assistant-clarifications/{CLARIFICATION}/resume")));
        assert_eq!(
            body,
            Some(json!({"run_id":RUN, "expected_revision":REVISION}))
        );
        resume.insert("expected_revision".into(), json!("ab"));
        assert!(serde_json::from_value::<Request>(json!(resume))
            .unwrap()
            .prepare()
            .is_err());
        let mut decide = mutation("decide");
        decide.insert("source_message_id".into(), json!(OTHER_SOURCE));
        decide.insert("decision".into(), json!("pending"));
        assert!(serde_json::from_value::<Request>(json!(decide))
            .unwrap()
            .prepare()
            .is_err());
        let mut decide = mutation("decide");
        decide.insert("source_message_id".into(), json!(OTHER_SOURCE));
        decide.insert("decision".into(), json!("unrelated"));
        let (_, url, body) = serde_json::from_value::<Request>(json!(decide))
            .unwrap()
            .prepare()
            .unwrap();
        assert!(url.path().ends_with(&format!(
            "/assistant-clarifications/{CLARIFICATION}/decision"
        )));
        assert_eq!(body.unwrap()["source_message_id"], OTHER_SOURCE);
    }

    fn control_payload(device: Uuid) -> Value {
        json!({"device_id":device, "account_id":ACCOUNT, "enterprise_id":COMPANY, "conversation_id":ROOM,
            "stoppable":[],"next_before_id":null,
            "clarifications":[{"run_id":RUN,"source_message_id":SOURCE,"request_id":CLARIFICATION,
                "version":1,"run_version":4,"status":"waiting","can_resume":false,"revision":REVISION,
                "candidates":[{"message_id":OTHER_SOURCE,"author_id":ACCOUNT,"content":"本会话的候选内容",
                    "decision":"pending","can_decide":true,"revision":REVISION}]}]})
    }

    #[test]
    fn rejects_out_of_scope_decisions_and_invalid_candidate_controls() {
        let device = Uuid::new_v4();
        let mut decide = mutation("decide");
        decide.insert("source_message_id".into(), json!(OTHER_SOURCE));
        decide.insert("decision".into(), json!("allow"));
        let request: Request = serde_json::from_value(json!(decide)).unwrap();
        let data = control_payload(device);
        assert!(serde_json::from_value::<Controls>(data.clone())
            .unwrap()
            .matches(&request, device, ACCOUNT));
        let mut wrong_request = data.clone();
        wrong_request["clarifications"][0]["request_id"] = json!("3");
        assert!(!serde_json::from_value::<Controls>(wrong_request)
            .unwrap()
            .matches(&request, device, ACCOUNT));
        let mut invalid_content = data.clone();
        invalid_content["clarifications"][0]["candidates"][0]["content"] = json!("a".repeat(481));
        assert!(!serde_json::from_value::<Controls>(invalid_content)
            .unwrap()
            .matches(&request, device, ACCOUNT));
        let mut cross = data.clone();
        cross["conversation_id"] = json!("22");
        assert!(!serde_json::from_value::<Controls>(cross)
            .unwrap()
            .matches(&request, device, ACCOUNT));
        let mut stale = data;
        stale["clarifications"][0]["status"] = json!("expired");
        assert!(!serde_json::from_value::<Controls>(stale)
            .unwrap()
            .matches(&request, device, ACCOUNT));
    }

    #[test]
    fn checks_paging_order_owned_stop_and_exact_run_receipt() {
        let device = Uuid::new_v4();
        let page: Request = serde_json::from_value(json!({
            "action":"controls", "enterprise_id":COMPANY, "conversation_id":ROOM,
            "before_id": "9007199254748103",
        }))
        .unwrap();
        let (method, url, body) = page.prepare().unwrap();
        assert_eq!(method, Method::GET);
        assert_eq!(url.query(), Some("before_id=9007199254748103"));
        assert!(body.is_none());
        let mut data = control_payload(device);
        data["stoppable"] = json!([{"run_id":RUN,"version":2}]);
        assert!(serde_json::from_value::<Controls>(data.clone())
            .unwrap()
            .matches(&page, device, ACCOUNT));
        data["clarifications"] = json!([]);
        data["next_before_id"] = json!("9007199254748100");
        assert!(serde_json::from_value::<Controls>(data.clone())
            .unwrap()
            .matches(&page, device, ACCOUNT));
        data["next_before_id"] = json!("9007199254748103");
        assert!(!serde_json::from_value::<Controls>(data)
            .unwrap()
            .matches(&page, device, ACCOUNT));

        let stop: Request = serde_json::from_value(json!({
            "action":"cancel", "enterprise_id":COMPANY, "conversation_id":ROOM,
            "run_id":RUN, "expected_version":1,
        }))
        .unwrap();
        assert!(serde_json::from_value::<Runs>(payload(device))
            .unwrap()
            .matches(&stop, device, ACCOUNT));
        let mut bad = payload(device);
        bad["items"][0]["run_id"] = json!("ear_00000000000000000000000000000002");
        assert!(!serde_json::from_value::<Runs>(bad)
            .unwrap()
            .matches(&stop, device, ACCOUNT));
    }
}
