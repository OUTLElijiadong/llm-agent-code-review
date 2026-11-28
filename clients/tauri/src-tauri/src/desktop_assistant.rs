use std::{
    collections::{HashSet, VecDeque},
    io,
    path::Path,
    sync::Mutex,
    time::Duration,
};

use cap_std::fs::Dir;
use reqwest::{header, Client, Method, RequestBuilder, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

use super::{
    desktop_account::{DesktopAccount, EXPIRED},
    desktop_device::{read_assistant_reply, RequestFailure, RunnerProof, ORIGIN},
    local_workspace_snapshot::{
        forget_private_json, load_private_json, lock_private_file, private_app_directory,
        save_private_json,
    },
};

const API: &str = "/api/desktop-assistant/sessions";
const ACCOUNT_API: &str = "/api/me/desktop-assistant/sessions";
const MAX_TEXT_BYTES: usize = 4096;
const MAX_ANSWER_BYTES: usize = 8192;
const MAX_ERROR_BYTES: usize = 512;
const MAX_SESSIONS: usize = 30;
const MAX_TURNS: usize = 24;
const SEND_TIMEOUT: Duration = Duration::from_secs(35);
const RESUME_DIRECTORY: &str = "assistant-session";
const RESUME_FILE: &str = "last.json";
const RESUME_LOCK: &str = "last.lock";
const RESUME_VERSION: u8 = 1;
const MAX_RESUME_BYTES: u64 = 512;
const RESUME_UNAVAILABLE: &str = "暂时无法保存小菱会话的位置。";

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum AssistantRequest {
    List {},
    Session {
        session_id: Uuid,
    },
    Send {
        session_id: Uuid,
        turn_id: Uuid,
        text: String,
        #[serde(default)]
        knowledge_scopes: Vec<String>,
        #[serde(default)]
        enterprise_id: Option<String>,
        #[serde(default)]
        group_id: Option<String>,
        #[serde(default)]
        mode: Option<String>,
    },
    Cancel {
        session_id: Uuid,
        turn_id: Uuid,
    },
    KnowledgeContext {},
    KnowledgeSearch {
        query: String,
        #[serde(default)]
        scopes: Vec<String>,
        #[serde(default)]
        enterprise_id: Option<String>,
        #[serde(default)]
        group_id: Option<String>,
    },
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum AssistantResumeRequest {
    Load {},
    Remember { session_id: Uuid },
    Clear { session_id: Option<Uuid> },
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq, Serialize)]
#[serde(deny_unknown_fields)]
struct PairedScope {
    device_id: Uuid,
    pairing_sha256: [u8; 32],
}

impl PairedScope {
    fn from_proof(proof: &RunnerProof) -> Self {
        Self { device_id: proof.device_id(), pairing_sha256: proof.fingerprint() }
    }
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq, Serialize)]
#[serde(deny_unknown_fields)]
struct AssistantReference {
    version: u8,
    scope: PairedScope,
    session_id: Uuid,
}

#[derive(Default)]
pub(crate) struct AssistantResume {
    // These capabilities exist only after a GET validated by the device transport.
    verified_reads: Mutex<VecDeque<AssistantReference>>,
}

impl AssistantResume {
    pub fn handle(
        &self,
        root: &Path,
        expected_device_id: Uuid,
        request: AssistantResumeRequest,
    ) -> Result<Option<Uuid>, String> {
        if expected_device_id.is_nil() {
            return Err(feedback(RequestFailure::Unauthorized));
        }
        let mut verified = self.verified_reads.lock().map_err(|_| RESUME_UNAVAILABLE.to_owned())?;
        let Some(proof) = RunnerProof::load(root)? else {
            return Ok(None);
        };
        if proof.device_id() != expected_device_id {
            return Err(feedback(RequestFailure::Unauthorized));
        }
        let scope = PairedScope::from_proof(&proof);
        let storage_unavailable = |_| RESUME_UNAVAILABLE.to_owned();
        match request {
            AssistantResumeRequest::Load {} => {
                let Some(directory) = resume_directory(root).map_err(storage_unavailable)? else {
                    return Ok(None);
                };
                let _lock = lock_private_file(&directory, RESUME_LOCK).map_err(storage_unavailable)?;
                let Some(reference) = read_reference(&directory).map_err(storage_unavailable)? else {
                    return Ok(None);
                };
                if !proof.is_current(root) {
                    return Err(feedback(RequestFailure::Unauthorized));
                }
                if reference.scope != scope {
                    forget_private_json(&directory, RESUME_FILE).map_err(storage_unavailable)?;
                    return Ok(None);
                }
                Ok(Some(reference.session_id))
            }
            AssistantResumeRequest::Remember { session_id } => {
                let reference = AssistantReference { version: RESUME_VERSION, scope, session_id };
                if !verified.contains(&reference) || !proof.is_current(root) {
                    return Err("请先打开该小菱会话。".into());
                }
                let directory = private_app_directory(root, RESUME_DIRECTORY, true)
                    .map_err(storage_unavailable)?;
                let _lock = lock_private_file(&directory, RESUME_LOCK).map_err(storage_unavailable)?;
                let saved = read_reference(&directory).map_err(storage_unavailable)?;
                if !proof.is_current(root) {
                    return Err(feedback(RequestFailure::Unauthorized));
                }
                if saved != Some(reference) {
                    save_private_json(&directory, RESUME_FILE, &reference, MAX_RESUME_BYTES)
                        .map_err(storage_unavailable)?;
                }
                Ok(None)
            }
            AssistantResumeRequest::Clear { session_id } => {
                verified.retain(|reference| reference.scope != scope
                    || session_id.is_some_and(|id| id != reference.session_id));
                forget_matching(root, Some(&proof), |reference| reference.scope == scope
                    && session_id.is_none_or(|id| id == reference.session_id))
                    .map_err(|_| RESUME_UNAVAILABLE.to_owned())?;
                Ok(None)
            }
        }
    }

    pub fn observe(
        &self,
        root: &Path,
        expected_device_id: Uuid,
        proof: Option<&RunnerProof>,
        result: &Result<AssistantResponse, String>,
        session_read_id: Option<Uuid>,
    ) {
        let Some(proof) = proof.filter(|proof| proof.device_id() == expected_device_id) else { return; };
        if result.as_ref().err().is_some_and(|problem| {
            *problem == feedback(RequestFailure::Unauthorized)
                || *problem == feedback(RequestFailure::Forbidden)
        }) {
            self.revoke(root, proof);
            return;
        }
        let (Some(session_id), Ok(AssistantResponse::Session(session))) = (session_read_id, result) else {
            return;
        };
        let Ok(mut verified) = self.verified_reads.lock() else { return; };
        if !proof.is_current(root) {
            return;
        }
        let scope = PairedScope::from_proof(proof);
        let reference = AssistantReference { version: RESUME_VERSION, scope, session_id };
        verified.retain(|previous| *previous != reference);
        match session {
            Some(session) if !session_id.is_nil() && session.id == session_id => {
                if verified.len() == MAX_SESSIONS {
                    verified.pop_front();
                }
                verified.push_back(reference);
            }
            None => {
                let _ = forget_matching(root, None, |saved| *saved == reference);
            }
            _ => {}
        }
    }

    pub fn revoke(&self, root: &Path, proof: &RunnerProof) {
        let Ok(mut verified) = self.verified_reads.lock() else { return; };
        let scope = PairedScope::from_proof(proof);
        verified.retain(|reference| reference.scope != scope);
        let _ = forget_matching(root, None, |reference| reference.scope == scope);
    }
}

fn resume_directory(root: &Path) -> io::Result<Option<Dir>> {
    match private_app_directory(root, RESUME_DIRECTORY, false) {
        Ok(directory) => Ok(Some(directory)),
        Err(problem) if problem.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(problem) => Err(problem),
    }
}

fn read_reference(directory: &Dir) -> io::Result<Option<AssistantReference>> {
    match load_private_json(directory, RESUME_FILE, MAX_RESUME_BYTES) {
        Ok(reference) => {
            let reference: AssistantReference = reference;
            Ok((reference.version == RESUME_VERSION && !reference.scope.device_id.is_nil()
                && !reference.session_id.is_nil()).then_some(reference))
        }
        Err(problem) if matches!(problem.kind(), io::ErrorKind::NotFound | io::ErrorKind::InvalidData) => Ok(None),
        Err(problem) => Err(problem),
    }
}

fn forget_matching(
    root: &Path,
    current_proof: Option<&RunnerProof>,
    matches: impl FnOnce(&AssistantReference) -> bool,
) -> io::Result<()> {
    let Some(directory) = resume_directory(root)? else { return Ok(()); };
    let _lock = lock_private_file(&directory, RESUME_LOCK)?;
    if read_reference(&directory)?.as_ref().is_some_and(matches) {
        if current_proof.is_some_and(|proof| !proof.is_current(root)) {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, "device pairing changed"));
        }
        forget_private_json(&directory, RESUME_FILE)?;
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(tag = "kind", content = "data", rename_all = "snake_case")]
pub(crate) enum AssistantResponse {
    Sessions(AssistantSessions),
    Session(Option<AssistantSession>),
    Turn(AssistantTurn),
    KnowledgeContext(Value),
    KnowledgeHits(Value),
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct AssistantSessions {
    sessions: Vec<SessionSummary>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct SessionSummary {
    id: Uuid,
    title: String,
    updated_at: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct AssistantSession {
    id: Uuid,
    turns: Vec<AssistantTurn>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct AssistantTurn {
    id: Uuid,
    user_text: String,
    answer: Option<String>,
    status: TurnStatus,
    error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    knowledge_hits: Option<Vec<Value>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    applied_scopes: Option<Vec<String>>,
}

impl AssistantTurn {
    pub(crate) fn attach_knowledge(
        &mut self,
        hits: Option<Vec<Value>>,
        scopes: Option<Vec<String>>,
    ) {
        self.knowledge_hits = hits;
        self.applied_scopes = scopes;
    }

    pub(crate) fn set_user_text(&mut self, text: String) {
        self.user_text = text;
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum TurnStatus {
    Running,
    Completed,
    Failed,
    Cancelled,
}

fn valid_scope_list(scopes: &[String]) -> bool {
    scopes.len() <= 4
        && scopes
            .iter()
            .all(|s| matches!(s.as_str(), "system" | "personal" | "group" | "enterprise"))
}

fn valid_opt_numeric_id(id: &Option<String>) -> bool {
    match id {
        None => true,
        Some(s) if s.is_empty() => true,
        Some(s) => {
            s.len() <= 20
                && !s.starts_with('0')
                && s.bytes().all(|b| b.is_ascii_digit())
        }
    }
}

impl AssistantRequest {
    pub(super) fn validate(&self) -> Result<(), String> {
        match self {
            Self::List {} | Self::KnowledgeContext {} => {}
            Self::Session { session_id } if !session_id.is_nil() => {}
            Self::Send {
                session_id,
                turn_id,
                text,
                knowledge_scopes,
                enterprise_id,
                group_id,
                ..
            } if !session_id.is_nil() && !turn_id.is_nil() => {
                if !valid_user_text(text) {
                    return Err("请输入有效消息，最多 4096 字节。".into());
                }
                if !valid_scope_list(knowledge_scopes)
                    || !valid_opt_numeric_id(enterprise_id)
                    || !valid_opt_numeric_id(group_id)
                {
                    return Err("知识库范围参数无效。".into());
                }
            }
            Self::KnowledgeSearch {
                query,
                scopes,
                enterprise_id,
                group_id,
            } => {
                let q = query.trim();
                if q.is_empty() || q.len() > 200 || !valid_scope_list(scopes)
                    || !valid_opt_numeric_id(enterprise_id)
                    || !valid_opt_numeric_id(group_id)
                {
                    return Err("知识库检索参数无效。".into());
                }
            }
            Self::Cancel {
                session_id,
                turn_id,
            } if !session_id.is_nil() && !turn_id.is_nil() => {}
            _ => return Err("小菱会话或消息编号无效。".into()),
        }
        Ok(())
    }

    fn build(&self, client: &Client, proof: header::HeaderValue, origin: &str, api: &str) -> RequestBuilder {
        let request = match self {
            Self::List {} | Self::KnowledgeContext {} | Self::KnowledgeSearch { .. } => {
                client.get(format!("{origin}{api}"))
            }
            Self::Session { session_id } => client.get(format!("{origin}{api}/{session_id}")),
            Self::Send {
                session_id,
                turn_id,
                text,
                ..
            } => client
                .put(format!("{origin}{api}/{session_id}/turns/{turn_id}"))
                .json(&serde_json::json!({ "text": text }))
                .timeout(SEND_TIMEOUT),
            Self::Cancel {
                session_id,
                turn_id,
            } => client.post(format!("{origin}{api}/{session_id}/turns/{turn_id}/cancel")),
        };
        request.header(header::AUTHORIZATION, proof)
    }

    pub(super) async fn execute(
        self,
        client: &Client,
        proof: header::HeaderValue,
    ) -> Result<AssistantResponse, RequestFailure> {
        self.execute_at(client, proof, ORIGIN, API).await
    }

    pub(super) async fn execute_account(
        self, client: &Client, proof: header::HeaderValue, origin: &str,
    ) -> Result<AssistantResponse, RequestFailure> {
        self.execute_at(client, proof, origin, ACCOUNT_API).await
    }

    async fn execute_at(
        self, client: &Client, proof: header::HeaderValue, origin: &str, api: &str,
    ) -> Result<AssistantResponse, RequestFailure> {
        let request = self.build(client, proof, origin, api);
        // Body ceilings include up to six bytes of JSON escaping per UTF-8 byte.
        match self {
            Self::List {} => {
                let entries: AssistantSessions = read_assistant_reply(request, 48 * 1024)
                    .await?
                    .ok_or(RequestFailure::InvalidReply)?;
                if !entries.valid() {
                    return Err(RequestFailure::InvalidReply);
                }
                Ok(AssistantResponse::Sessions(entries))
            }
            Self::Session { session_id } => {
                let entries: Option<AssistantSession> =
                    read_assistant_reply(request, 2 * 1024 * 1024).await?;
                if entries
                    .as_ref()
                    .is_some_and(|history| !history.valid(session_id))
                {
                    return Err(RequestFailure::InvalidReply);
                }
                Ok(AssistantResponse::Session(entries))
            }
            Self::Send { turn_id, .. } | Self::Cancel { turn_id, .. } => {
                let turn: AssistantTurn = read_assistant_reply(request, 80 * 1024)
                    .await?
                    .ok_or(RequestFailure::Gone)?;
                if turn.id != turn_id || !turn.valid() {
                    return Err(RequestFailure::InvalidReply);
                }
                Ok(AssistantResponse::Turn(turn))
            }
            Self::KnowledgeContext {} | Self::KnowledgeSearch { .. } => {
                Err(RequestFailure::InvalidReply)
            }
        }
    }
}

fn truncate_utf8_chars(text: &str, max_bytes: usize) -> String {
    let trimmed = text.trim();
    if trimmed.len() <= max_bytes {
        return trimmed.to_owned();
    }
    let mut end = 0;
    for (idx, ch) in trimmed.char_indices() {
        let next = idx + ch.len_utf8();
        if next + 3 > max_bytes {
            break;
        }
        end = next;
    }
    format!("{}…", &trimmed[..end])
}

fn encode_query_param(key: &str, val: &str) -> Option<String> {
    let url = reqwest::Url::parse_with_params("https://localhost", &[(key, val)]).ok()?;
    url.query().map(str::to_owned)
}

async fn optional_get(
    account: &DesktopAccount,
    scope: &str,
    path: &str,
    max_bytes: usize,
) -> Result<Option<Value>, String> {
    match account
        .authorized_status::<Value>(scope, Method::GET, path, None, max_bytes)
        .await
    {
        Ok(value) => Ok(Some(value)),
        Err((StatusCode::UNAUTHORIZED, _)) => Err(EXPIRED.into()),
        Err((status, _))
            if matches!(
                status,
                StatusCode::FORBIDDEN | StatusCode::NOT_FOUND | StatusCode::GONE
            ) =>
        {
            Ok(None)
        }
        Err(_) => Ok(None),
    }
}

fn text_matches_query(haystack: &str, query: &str) -> bool {
    let q = query.trim().to_lowercase();
    if q.is_empty() {
        return true;
    }
    let lower = haystack.to_lowercase();
    if lower.contains(&q) {
        return true;
    }
    q.split_whitespace().any(|tok| tok.chars().count() >= 2 && lower.contains(tok))
}

async fn authorized_companies(
    account: &DesktopAccount,
    scope: &str,
) -> Result<Vec<(String, String, String, Vec<Value>)>, String> {
    let mines = optional_get(account, scope, "/api/enterprises/mine", 256 * 1024)
        .await?
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default();
    let mut result = Vec::new();
    for item in mines.into_iter().take(12) {
        let id = item["id"]
            .as_i64()
            .filter(|n| *n > 0)
            .map(|n| n.to_string())
            .or_else(|| item["id"].as_str().map(str::to_owned));
        let Some(eid) = id.filter(|s| s.bytes().all(|b| b.is_ascii_digit())) else {
            continue;
        };
        let status = item["status"].as_str().unwrap_or("active");
        if status == "suspended" || status == "deleted" {
            continue;
        }
        let name = item["name"].as_str().unwrap_or("企业").to_owned();
        let role = item["my_role"]
            .as_str()
            .or_else(|| item["role"].as_str())
            .unwrap_or("member")
            .to_owned();
        let groups_path = format!("/api/enterprises/{eid}/groups");
        let groups = optional_get(account, scope, &groups_path, 256 * 1024)
            .await?
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default();
        result.push((eid, name, role, groups));
    }
    Ok(result)
}

pub(crate) async fn load_knowledge_context(
    account: &DesktopAccount,
    scope: &str,
) -> Result<Value, String> {
    let me: Value = account
        .authorized(scope, Method::GET, "/api/auth/me", None, 128 * 1024)
        .await?;
    let role = me["role"].as_str().unwrap_or("user");
    let is_admin = matches!(role, "admin" | "super_admin");

    let personal_stats = optional_get(account, scope, "/api/knowledge/stats", 128 * 1024).await?;
    let personal_docs = personal_stats
        .as_ref()
        .and_then(|v| v["doc_count"].as_u64())
        .unwrap_or(0);
    let personal_chunks = personal_stats
        .as_ref()
        .and_then(|v| v["chunk_count"].as_u64())
        .unwrap_or(0);

    let rules = optional_get(account, scope, "/api/rules", 256 * 1024).await?;
    let checklist = optional_get(account, scope, "/api/security/checklist", 256 * 1024).await?;
    let admin_reviewer_kb = if is_admin {
        optional_get(
            account,
            scope,
            "/api/admin/governance/agents/code_reviewer/knowledge",
            512 * 1024,
        )
        .await?
    } else {
        None
    };
    let admin_copilot_kb = if is_admin {
        optional_get(
            account,
            scope,
            "/api/admin/governance/agents/admin_copilot/knowledge",
            512 * 1024,
        )
        .await?
    } else {
        None
    };
    let system_count = admin_reviewer_kb.as_ref().and_then(Value::as_array).map(|a| a.len()).unwrap_or(0)
        + admin_copilot_kb.as_ref().and_then(Value::as_array).map(|a| a.len()).unwrap_or(0)
        + rules.as_ref().and_then(Value::as_array).map(|a| a.len()).unwrap_or(0)
        + usize::from(checklist.is_some());

    let companies = authorized_companies(account, scope).await?;
    let mut enterprises_out = Vec::new();
    let mut groups_out = Vec::new();
    for (eid, ename, erole, groups) in &companies {
        enterprises_out.push(json!({
            "id": eid,
            "name": ename,
            "role": erole,
            "group_count": groups.len(),
        }));
        for g in groups {
            let gid = g["id"]
                .as_i64()
                .filter(|n| *n > 0)
                .map(|n| n.to_string())
                .or_else(|| g["id"].as_str().map(str::to_owned));
            let Some(gid) = gid else { continue; };
            groups_out.push(json!({
                "id": gid,
                "name": g["name"].as_str().unwrap_or("工作小组"),
                "enterprise_id": eid,
                "enterprise_name": ename,
                "my_role": g["my_role"].as_str().unwrap_or(erole.as_str()),
            }));
        }
    }

    Ok(json!({
        "role": role,
        "can_admin_mode": is_admin,
        "scopes": {
            "system": {
                "allowed": true,
                "label": "系统知识库",
                "count": system_count,
                "mode": if is_admin { "admin_full" } else { "rules_and_guides" },
                "reason": if is_admin {
                    "已启用系统 Agent 治理知识、规则库与操作规范"
                } else {
                    "按账号权限读取系统审查规范与安全基线"
                }
            },
            "personal": {
                "allowed": true,
                "label": "个人知识库",
                "count": personal_docs,
                "chunks": personal_chunks,
                "reason": "严格隔离当前登录账号的个人文档与历史知识"
            },
            "group": {
                "allowed": !groups_out.is_empty(),
                "label": "小组知识库",
                "count": groups_out.len(),
                "groups": groups_out,
                "reason": if groups_out.is_empty() {
                    Value::String("当前账号暂未分配所属企业工作小组".into())
                } else {
                    Value::Null
                }
            },
            "enterprise": {
                "allowed": !enterprises_out.is_empty(),
                "label": "企业知识库",
                "count": enterprises_out.len(),
                "enterprises": enterprises_out,
                "reason": if enterprises_out.is_empty() {
                    Value::String("当前账号未加入激活的企业空间".into())
                } else {
                    Value::Null
                }
            }
        }
    }))
}

pub(crate) async fn retrieve_for_tiers(
    account: &DesktopAccount,
    scope: &str,
    query: &str,
    scopes: &[String],
    requested_enterprise: Option<&str>,
    requested_group: Option<&str>,
) -> Result<Value, String> {
    let me: Value = account
        .authorized(scope, Method::GET, "/api/auth/me", None, 128 * 1024)
        .await?;
    let role = me["role"].as_str().unwrap_or("user");
    let is_admin = matches!(role, "admin" | "super_admin");
    let query_clean: String = query.trim().chars().take(100).collect();

    let mut hits: Vec<Value> = Vec::new();
    let mut denied: Vec<Value> = Vec::new();
    let mut applied: Vec<String> = Vec::new();

    let requested_set: Vec<&str> = if scopes.is_empty() {
        vec!["system", "personal"]
    } else {
        scopes.iter().map(String::as_str).collect()
    };

    let need_company = requested_set.iter().any(|s| matches!(*s, "enterprise" | "group"));
    let companies = if need_company {
        authorized_companies(account, scope).await?
    } else {
        Vec::new()
    };

    if requested_set.contains(&"system") {
        applied.push("system".into());
        if is_admin {
            for agent_code in ["code_reviewer", "admin_copilot", "security_sentinel"] {
                let path = format!("/api/admin/governance/agents/{agent_code}/knowledge");
                if let Some(arr) = optional_get(account, scope, &path, 512 * 1024)
                    .await?
                    .and_then(|v| v.as_array().cloned())
                {
                    for row in arr.into_iter().filter(|r| {
                        let title = r["title"].as_str().unwrap_or("");
                        let stype = r["source_type"].as_str().unwrap_or("");
                        text_matches_query(&format!("{title} {stype} {agent_code}"), &query_clean)
                    }).take(2) {
                        let raw_body = row["content"]
                            .as_str()
                            .or_else(|| row["excerpt"].as_str())
                            .or_else(|| row["summary"].as_str())
                            .or_else(|| row["description"].as_str())
                            .unwrap_or("");
                        let excerpt = if raw_body.trim().is_empty() {
                            format!(
                                "Agent={agent_code} 来源={} 风险={}",
                                row["source_type"].as_str().unwrap_or("system"),
                                row["risk_level"].as_str().unwrap_or("low")
                            )
                        } else {
                            truncate_utf8_chars(raw_body.trim(), 480)
                        };
                        hits.push(json!({
                            "tier": "system",
                            "tier_label": "系统知识库",
                            "title": row["title"].as_str().unwrap_or("系统治理知识"),
                            "excerpt": excerpt,
                            "source": format!("agent:{agent_code}")
                        }));
                    }
                }
            }
        }
        if let Some(rules) = optional_get(account, scope, "/api/rules", 256 * 1024)
            .await?
            .and_then(|v| v.as_array().cloned())
        {
            for rule in rules
                .into_iter()
                .filter(|r| {
                    let hay = format!(
                        "{} {} {}",
                        r["name"].as_str().unwrap_or(""),
                        r["description"].as_str().unwrap_or(""),
                        r["category"].as_str().unwrap_or("")
                    );
                    text_matches_query(&hay, &query_clean)
                })
                .take(2)
            {
                hits.push(json!({
                    "tier": "system",
                    "tier_label": "系统知识库",
                    "title": rule["name"].as_str().unwrap_or("平台规则"),
                    "excerpt": truncate_utf8_chars(rule["description"].as_str().unwrap_or("系统代码审查与安全基线规则"), 480),
                    "source": "system:rules"
                }));
            }
        }
        if hits.iter().filter(|h| h["tier"] == "system").count() == 0 {
            if let Some(cl) = optional_get(account, scope, "/api/security/checklist", 256 * 1024).await? {
                if let Some(cats) = cl["categories"].as_array().or_else(|| cl["items"].as_array()) {
                    for cat in cats.iter().take(2) {
                        let name = cat["name"].as_str().or_else(|| cat["title"].as_str()).unwrap_or("OWASP 安全核对清单");
                        hits.push(json!({
                            "tier": "system",
                            "tier_label": "系统知识库",
                            "title": name,
                            "excerpt": truncate_utf8_chars(cat["description"].as_str().unwrap_or(name), 480),
                            "source": "system:security_checklist"
                        }));
                    }
                }
            }
        }
    }

    if requested_set.contains(&"personal") {
        applied.push("personal".into());
        if !query_clean.is_empty() {
            match account
                .authorized_status::<Value>(
                    scope,
                    Method::POST,
                    "/api/knowledge/search",
                    Some(json!({ "query": query_clean, "top_k": 3 })),
                    256 * 1024,
                )
                .await
            {
                Ok(v) => {
                    for row in v.as_array().into_iter().flatten().take(3) {
                        hits.push(json!({
                            "tier": "personal",
                            "tier_label": "个人知识库",
                            "title": row["title"].as_str().unwrap_or("个人文档"),
                            "excerpt": truncate_utf8_chars(row["content"].as_str().unwrap_or(""), 480),
                            "source": row["source_type"].as_str().unwrap_or("personal")
                        }));
                    }
                }
                Err((StatusCode::UNAUTHORIZED, _)) => return Err(EXPIRED.into()),
                Err(_) => {}
            }
        }
    }

    if requested_set.contains(&"enterprise") {
        let target_company = match requested_enterprise.filter(|s| !s.is_empty()) {
            Some(eid) => companies.iter().find(|(id, ..)| id == eid),
            None => companies.first(),
        };
        if let Some((eid, ename, ..)) = target_company {
            applied.push("enterprise".into());
            if let Some(q) = encode_query_param("q", &query_clean) {
                let entry_path = format!("/api/enterprises/{eid}/knowledge/search?{q}&limit=3");
                if let Some(res) = optional_get(account, scope, &entry_path, 256 * 1024).await? {
                    for item in res["items"].as_array().into_iter().flatten().take(2) {
                        hits.push(json!({
                            "tier": "enterprise",
                            "tier_label": "企业知识库",
                            "title": format!("{ename} · {}", item["title"].as_str().unwrap_or("企业条目")),
                            "excerpt": truncate_utf8_chars(item["content"].as_str().unwrap_or(""), 480),
                            "source": format!("enterprise:{eid}")
                        }));
                    }
                }
                let att_path = format!("/api/enterprises/{eid}/knowledge/attachments/search?{q}&limit=2");
                if let Some(res) = optional_get(account, scope, &att_path, 256 * 1024).await? {
                    for item in res["items"].as_array().into_iter().flatten().take(2) {
                        hits.push(json!({
                            "tier": "enterprise",
                            "tier_label": "企业知识库",
                            "title": format!("{ename} · 附件 {}", item["file_name"].as_str().unwrap_or("")),
                            "excerpt": truncate_utf8_chars(item["excerpt"].as_str().unwrap_or(""), 480),
                            "source": format!("enterprise_attachment:{eid}")
                        }));
                    }
                }
            }
        } else {
            denied.push(json!({ "tier": "enterprise", "reason": "当前账号无权访问所选企业知识库" }));
        }
    }

    if requested_set.contains(&"group") {
        let matched_group = companies.iter().find_map(|(eid, ename, _, groups)| {
            if let Some(req_e) = requested_enterprise.filter(|s| !s.is_empty()) {
                if eid != req_e {
                    return None;
                }
            }
            for g in groups {
                let gid = g["id"]
                    .as_i64()
                    .filter(|n| *n > 0)
                    .map(|n| n.to_string())
                    .or_else(|| g["id"].as_str().map(str::to_owned))?;
                if requested_group.filter(|s| !s.is_empty()).is_some_and(|want| gid != want) {
                    continue;
                }
                return Some((eid.clone(), ename.clone(), gid, g["name"].as_str().unwrap_or("工作小组").to_owned()));
            }
            None
        });
        if let Some((eid, ename, gid, gname)) = matched_group {
            applied.push("group".into());
            let proj_path = format!("/api/enterprises/{eid}/projects?group_id={gid}");
            if let Some(projects) = optional_get(account, scope, &proj_path, 256 * 1024)
                .await?
                .and_then(|v| v.as_array().cloned())
            {
                for proj in projects.into_iter().take(2) {
                    let pname = proj["project_name"].as_str().or_else(|| proj["name"].as_str()).unwrap_or("小组项目");
                    hits.push(json!({
                        "tier": "group",
                        "tier_label": "小组知识库",
                        "title": format!("{ename}/{gname} · 项目 {pname}"),
                        "excerpt": truncate_utf8_chars(proj["description"].as_str().unwrap_or("小组专属绑定项目"), 480),
                        "source": format!("group:{eid}:{gid}:project")
                    }));
                }
            }
            let conv_path = format!("/api/enterprises/{eid}/conversations?limit=30");
            if let Some(convs) = optional_get(account, scope, &conv_path, 256 * 1024).await? {
                let group_conv_id = convs["items"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .find(|c| {
                        c["kind"] == "group"
                            && c["group_id"]
                                .as_i64()
                                .map(|n| n.to_string())
                                .as_deref()
                                == Some(gid.as_str())
                    })
                    .and_then(|c| c["id"].as_i64());
                if let Some(cid) = group_conv_id {
                    let msg_path = format!("/api/enterprises/{eid}/conversations/{cid}/messages?limit=10");
                    if let Some(msgs) = optional_get(account, scope, &msg_path, 256 * 1024).await? {
                        for m in msgs["items"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .filter(|m| text_matches_query(m["content"].as_str().unwrap_or(""), &query_clean))
                            .take(2)
                        {
                            hits.push(json!({
                                "tier": "group",
                                "tier_label": "小组知识库",
                                "title": format!("{gname} · 群组讨论沉淀"),
                                "excerpt": truncate_utf8_chars(m["content"].as_str().unwrap_or(""), 480),
                                "source": format!("group:{eid}:{gid}:conversation")
                            }));
                        }
                    }
                }
            }
        } else {
            denied.push(json!({ "tier": "group", "reason": "当前账号未加入所选小组或无小组知识库访问权限" }));
        }
    }

    for (idx, hit) in hits.iter_mut().enumerate() {
        if let Some(obj) = hit.as_object_mut() {
            obj.insert("citation_index".into(), json!(idx + 1));
        }
    }
    let browsed_kbs: Vec<Value> = requested_set
        .iter()
        .map(|tier| {
            let tier_label = match *tier {
                "system" => "系统知识库",
                "personal" => "个人知识库",
                "group" => "小组知识库",
                "enterprise" => "企业知识库",
                _ => "知识库",
            };
            let hit_count = hits.iter().filter(|h| h["tier"].as_str() == Some(*tier)).count();
            json!({
                "tier": *tier,
                "tier_label": tier_label,
                "searched": applied.iter().any(|a| a == tier),
                "hit_count": hit_count,
            })
        })
        .collect();

    Ok(json!({
        "hits": hits,
        "denied": denied,
        "applied_scopes": applied,
        "browsed_kbs": browsed_kbs
    }))
}

pub(crate) fn build_grounded_prompt(original: &str, hits: &[Value]) -> String {
    if hits.is_empty() {
        return original.to_owned();
    }
    let footer = format!("\n\n【用户提问】\n{}", original.trim());
    let budget = MAX_TEXT_BYTES.saturating_sub(footer.len() + 180);
    if budget < 96 {
        return truncate_utf8_chars(original, MAX_TEXT_BYTES - 16);
    }
    let mut header = String::from("【授权知识参考（请结合对应层级原文作答，在引用处像论文一样用 [1]、[2] 标明对应引用编号，禁止编造未列出的编号）】\n");
    for (idx, hit) in hits.iter().take(8).enumerate() {
        let num = hit["citation_index"].as_u64().unwrap_or((idx + 1) as u64);
        let tier = hit["tier_label"].as_str().unwrap_or("知识库");
        let title = hit["title"].as_str().unwrap_or("参考条目");
        let excerpt = hit["excerpt"].as_str().unwrap_or("");
        let line = format!(
            "[{}] [{}] {}: {}\n",
            num,
            tier,
            truncate_utf8_chars(title, 90),
            truncate_utf8_chars(excerpt, 280)
        );
        if header.len() + line.len() > budget {
            break;
        }
        header.push_str(&line);
    }
    let combined = format!("{header}{footer}");
    if combined.len() <= MAX_TEXT_BYTES - 32 {
        combined
    } else {
        truncate_utf8_chars(&combined, MAX_TEXT_BYTES - 32)
    }
}

fn valid_user_text(text: &str) -> bool {
    text.len() <= MAX_TEXT_BYTES
        && !text.trim().is_empty()
        && !text
            .chars()
            .any(|ch| ch.is_control() && !matches!(ch, '\n' | '\r' | '\t'))
}

fn unique(id: Uuid, seen: &mut HashSet<Uuid>) -> bool {
    !id.is_nil() && seen.insert(id)
}

impl AssistantSessions {
    fn valid(&self) -> bool {
        let mut seen = HashSet::new();
        self.sessions.len() <= MAX_SESSIONS
            && self.sessions.iter().all(|summary| {
                unique(summary.id, &mut seen)
                    && !summary.title.is_empty()
                    && summary.title.len() <= 160
                    && !summary.updated_at.is_empty()
                    && summary.updated_at.len() <= 64
                    && summary.updated_at.is_ascii()
            })
    }
}

impl AssistantSession {
    fn valid(&self, expected_id: Uuid) -> bool {
        let mut seen = HashSet::new();
        self.id == expected_id
            && self.turns.len() <= MAX_TURNS
            && self
                .turns
                .iter()
                .all(|turn| unique(turn.id, &mut seen) && turn.valid())
    }
}

impl AssistantTurn {
    fn valid(&self) -> bool {
        !self.id.is_nil()
            && valid_user_text(&self.user_text)
            && self
                .answer
                .as_ref()
                .is_none_or(|text| text.len() <= MAX_ANSWER_BYTES)
            && self
                .error
                .as_ref()
                .is_none_or(|text| text.len() <= MAX_ERROR_BYTES)
    }
}

pub(super) fn feedback(failure: RequestFailure) -> String {
    match failure {
        RequestFailure::Unavailable => "暂时无法核对小菱会话，请刷新后查看消息状态。",
        RequestFailure::Unauthorized => "这台电脑的配对已变化，请返回账户重新连接。",
        RequestFailure::Forbidden => "当前账号没有小菱对话权限。",
        RequestFailure::Gone => "这条小菱消息不存在或无法访问。",
        RequestFailure::Conflict => "小菱消息状态已有变化，请刷新会话。",
        RequestFailure::RateLimited => "请求过于频繁，请稍后重试。",
        RequestFailure::InvalidReply => "小菱会话或消息回执无法核对。",
    }
    .into()
}

#[cfg(test)]
mod tests {
    use super::*;
    use reqwest::Method;
    use serde_json::{json, Value};

    fn decode(value: Value) -> AssistantRequest {
        serde_json::from_value(value).unwrap()
    }

    fn pair_fixture(root: &Path, device_id: Uuid, seed: u8) -> RunnerProof {
        use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
        use std::io::Write;

        let mut credential = tempfile::NamedTempFile::new_in(root).unwrap();
        write!(credential, "{}", json!({
            "device_id": device_id,
            "secret": URL_SAFE_NO_PAD.encode([seed; 32]),
        })).unwrap();
        credential.persist(root.join(".desktop-pairing.json")).unwrap();
        RunnerProof::load(root).unwrap().unwrap()
    }

    fn verify_fixture(resume: &AssistantResume, root: &Path, proof: &RunnerProof, session_id: Uuid) {
        let session = AssistantSession {
            id: session_id,
            turns: vec![AssistantTurn {
                id: Uuid::new_v4(),
                user_text: "synthetic request".into(),
                answer: Some("synthetic answer".into()),
                status: TurnStatus::Completed,
                error: None,
                knowledge_hits: None,
                applied_scopes: None,
            }],
        };
        resume.observe(root, proof.device_id(), Some(proof),
            &Ok(AssistantResponse::Session(Some(session))), Some(session_id));
    }

    #[test]
    fn resume_writes_only_a_reference_from_a_verified_read_and_loads_after_restart() {
        let root = tempfile::tempdir().unwrap();
        let device_id = Uuid::new_v4();
        let session_id = Uuid::new_v4();
        let proof = pair_fixture(root.path(), device_id, 11);
        let resume = AssistantResume::default();
        assert_eq!(resume.handle(root.path(), device_id, AssistantResumeRequest::Load {}).unwrap(), None);
        assert!(resume.handle(root.path(), device_id, AssistantResumeRequest::Remember { session_id }).is_err());
        assert!(!root.path().join(RESUME_DIRECTORY).exists());

        verify_fixture(&resume, root.path(), &proof, session_id);
        resume.handle(root.path(), device_id, AssistantResumeRequest::Remember { session_id }).unwrap();
        let saved: Value = serde_json::from_slice(
            &std::fs::read(root.path().join(RESUME_DIRECTORY).join(RESUME_FILE)).unwrap(),
        ).unwrap();
        assert_eq!(saved, json!({
            "version": RESUME_VERSION,
            "scope": {"device_id": device_id, "pairing_sha256": proof.fingerprint()},
            "session_id": session_id,
        }));
        let restarted = AssistantResume::default();
        assert_eq!(restarted.handle(root.path(), device_id, AssistantResumeRequest::Load {}).unwrap(), Some(session_id));
        assert!(restarted.handle(root.path(), device_id, AssistantResumeRequest::Remember {session_id: Uuid::nil()}).is_err());
        assert!(serde_json::from_value::<AssistantResumeRequest>(json!({"action":"load","transcript":"unexpected"})).is_err());
        assert!(serde_json::from_value::<AssistantResumeRequest>(json!({"action":"send","session_id":session_id})).is_err());
    }

    #[test]
    fn missing_history_only_clears_the_matching_reference_and_network_failure_retains_it() {
        let root = tempfile::tempdir().unwrap();
        let device_id = Uuid::new_v4();
        let proof = pair_fixture(root.path(), device_id, 12);
        let resume = AssistantResume::default();
        let old_session = Uuid::new_v4();
        let session_id = Uuid::new_v4();
        verify_fixture(&resume, root.path(), &proof, old_session);
        resume.handle(root.path(), device_id, AssistantResumeRequest::Remember { session_id: old_session }).unwrap();
        verify_fixture(&resume, root.path(), &proof, session_id);
        resume.handle(root.path(), device_id, AssistantResumeRequest::Remember { session_id }).unwrap();

        resume.observe(root.path(), device_id, Some(&proof),
            &Ok(AssistantResponse::Session(None)), Some(old_session));
        resume.observe(root.path(), device_id, Some(&proof),
            &Err(feedback(RequestFailure::Unavailable)), Some(session_id));
        assert_eq!(resume.handle(root.path(), device_id, AssistantResumeRequest::Load {}).unwrap(), Some(session_id));
        resume.observe(root.path(), device_id, Some(&proof),
            &Ok(AssistantResponse::Session(None)), Some(session_id));
        assert_eq!(resume.handle(root.path(), device_id, AssistantResumeRequest::Load {}).unwrap(), None);
        assert!(resume.handle(root.path(), device_id, AssistantResumeRequest::Remember { session_id }).is_err());
    }

    #[test]
    fn new_pairing_ignores_an_old_reference_and_stale_rejection_cannot_clear_the_new_one() {
        let root = tempfile::tempdir().unwrap();
        let first_id = Uuid::new_v4();
        let next_id = Uuid::new_v4();
        let first = pair_fixture(root.path(), first_id, 13);
        let resume = AssistantResume::default();
        let first_session = Uuid::new_v4();
        let next_session = Uuid::new_v4();
        verify_fixture(&resume, root.path(), &first, first_session);
        resume.handle(root.path(), first_id, AssistantResumeRequest::Remember { session_id: first_session }).unwrap();

        let next = pair_fixture(root.path(), next_id, 14);
        assert!(resume.handle(root.path(), first_id, AssistantResumeRequest::Load {}).is_err());
        assert_eq!(resume.handle(root.path(), next_id, AssistantResumeRequest::Load {}).unwrap(), None);
        verify_fixture(&resume, root.path(), &next, next_session);
        resume.handle(root.path(), next_id, AssistantResumeRequest::Remember { session_id: next_session }).unwrap();
        resume.observe(root.path(), first_id, Some(&next),
            &Err(feedback(RequestFailure::Unauthorized)), Some(first_session));
        resume.revoke(root.path(), &first);
        assert_eq!(resume.handle(root.path(), next_id, AssistantResumeRequest::Load {}).unwrap(), Some(next_session));

        resume.observe(root.path(), next_id, Some(&next),
            &Err(feedback(RequestFailure::Forbidden)), Some(next_session));
        assert_eq!(resume.handle(root.path(), next_id, AssistantResumeRequest::Load {}).unwrap(), None);
        assert!(resume.handle(root.path(), next_id, AssistantResumeRequest::Remember { session_id: next_session }).is_err());
    }

    #[test]
    fn selection_clear_obeys_the_shared_file_lock_and_never_removes_another_selection() {
        let root = tempfile::tempdir().unwrap();
        let device_id = Uuid::new_v4();
        let session_id = Uuid::new_v4();
        let other_session = Uuid::new_v4();
        let proof = pair_fixture(root.path(), device_id, 16);
        let first = AssistantResume::default();
        verify_fixture(&first, root.path(), &proof, session_id);
        first.handle(root.path(), device_id, AssistantResumeRequest::Remember { session_id }).unwrap();
        let second = AssistantResume::default();
        let directory = resume_directory(root.path()).unwrap().unwrap();
        let lock = lock_private_file(&directory, RESUME_LOCK).unwrap();
        assert!(second.handle(root.path(), device_id, AssistantResumeRequest::Clear { session_id: None }).is_err());
        drop(lock);
        second.handle(root.path(), device_id, AssistantResumeRequest::Clear { session_id: Some(other_session) }).unwrap();
        assert_eq!(first.handle(root.path(), device_id, AssistantResumeRequest::Load {}).unwrap(), Some(session_id));
        second.handle(root.path(), device_id, AssistantResumeRequest::Clear { session_id: None }).unwrap();
        assert_eq!(first.handle(root.path(), device_id, AssistantResumeRequest::Load {}).unwrap(), None);
    }

    #[test]
    fn request_rejects_unknown_actions_fields_and_nil_keys() {
        for value in [
            json!({"action":"open","path":"some-file"}),
            json!({"action":"list","text":"unexpected"}),
            json!({"action":"session","session_id":Uuid::new_v4(),"token":"unexpected"}),
            json!({"action":"send","session_id":Uuid::new_v4(),"turn_id":Uuid::new_v4(),"text":"ok","endpoint":"/unexpected"}),
        ] {
            assert!(serde_json::from_value::<AssistantRequest>(value).is_err());
        }
        assert!(decode(json!({"action":"session","session_id":Uuid::nil()}))
            .validate()
            .is_err());
        assert!(decode(
            json!({"action":"cancel","session_id":Uuid::new_v4(),"turn_id":Uuid::nil()})
        )
        .validate()
        .is_err());
    }

    #[test]
    fn text_limits_are_bytes_and_allow_plain_multiline_input() {
        for text in [
            String::new(),
            " \n\t".to_owned(),
            "戳".repeat(1366),
            "one\0two".into(),
        ] {
            assert!(!valid_user_text(&text));
        }
        assert!(valid_user_text(&"x".repeat(MAX_TEXT_BYTES)));
        assert!(valid_user_text("第一行\n第二行\t缩进"));
    }

    #[test]
    fn transport_constructs_only_fixed_origin_routes_and_single_text_body() {
        let session_id = Uuid::new_v4();
        let turn_id = Uuid::new_v4();
        let request = AssistantRequest::Send {
            session_id,
            turn_id,
            text: "测试".into(),
            knowledge_scopes: Vec::new(),
            enterprise_id: None,
            group_id: None,
            mode: None,
        };
        let mut proof = header::HeaderValue::from_static("Prism-Device test-fixture");
        proof.set_sensitive(true);
        let client = Client::builder()
            .https_only(true)
            .no_proxy()
            .build()
            .unwrap();
        let prepared = request.build(&client, proof.clone(), ORIGIN, API).build().unwrap();
        assert_eq!(prepared.method(), Method::PUT);
        assert_eq!(
            prepared.url().as_str(),
            format!("{ORIGIN}{API}/{session_id}/turns/{turn_id}")
        );
        assert!(prepared.headers()[header::AUTHORIZATION].is_sensitive());
        let body = prepared.body().and_then(reqwest::Body::as_bytes).unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(body).unwrap(),
            json!({"text":"测试"})
        );

        for (request, method, path) in [
            (AssistantRequest::List {}, Method::GET, API.to_owned()),
            (
                AssistantRequest::Session { session_id },
                Method::GET,
                format!("{API}/{session_id}"),
            ),
            (
                AssistantRequest::Cancel {
                    session_id,
                    turn_id,
                },
                Method::POST,
                format!("{API}/{session_id}/turns/{turn_id}/cancel"),
            ),
        ] {
            let prepared = request.build(&client, proof.clone(), ORIGIN, API).build().unwrap();
            assert_eq!(prepared.method(), method);
            assert_eq!(prepared.url().as_str(), format!("{ORIGIN}{path}"));
            assert!(prepared.body().is_none());
        }
    }

    #[test]
    fn history_rejects_unknown_data_wrong_session_duplicates_and_large_replies() {
        let id = Uuid::new_v4();
        let turn = json!({
            "id":Uuid::new_v4(),"user_text":"测试","answer":"完成","status":"completed","error":null
        });
        let history: AssistantSession =
            serde_json::from_value(json!({"id":id,"turns":[turn]})).unwrap();
        assert!(history.valid(id));
        assert!(!history.valid(Uuid::new_v4()));
        let duplicate: AssistantSession =
            serde_json::from_value(json!({"id":id,"turns":[turn,turn]})).unwrap();
        assert!(!duplicate.valid(id));
        let full = AssistantSession {
            id,
            turns: (0..=MAX_TURNS)
                .map(|_| AssistantTurn {
                    id: Uuid::new_v4(),
                    user_text: "text".into(),
                    answer: None,
                    status: TurnStatus::Running,
                    error: None,
                    knowledge_hits: None,
                    applied_scopes: None,
                })
                .collect(),
        };
        assert!(!full.valid(id));
        let mut oversize = turn.clone();
        oversize["answer"] = json!("x".repeat(MAX_ANSWER_BYTES + 1));
        assert!(!serde_json::from_value::<AssistantTurn>(oversize)
            .unwrap()
            .valid());
        for (key, value) in [
            ("secret", json!("unexpected")),
            ("status", json!("pending")),
        ] {
            let mut invalid = turn.clone();
            invalid[key] = value;
            assert!(serde_json::from_value::<AssistantTurn>(invalid).is_err());
        }
        assert_eq!(
            serde_json::to_value(AssistantResponse::Session(None)).unwrap(),
            json!({"kind":"session","data":null})
        );
    }

    #[test]
    fn four_tier_knowledge_requests_validate_and_cap_utf8_bytes() {
        assert!(decode(json!({"action":"knowledge_context"})).validate().is_ok());
        assert!(decode(json!({
            "action":"knowledge_search",
            "query":"SQL 注入 鉴权",
            "scopes":["system","personal","group","enterprise"],
            "enterprise_id":"12",
            "group_id":"34"
        }))
        .validate()
        .is_ok());
        assert!(decode(json!({
            "action":"knowledge_search",
            "query":"x",
            "scopes":["system","root_secret"]
        }))
        .validate()
        .is_err());
        assert!(decode(json!({
            "action":"knowledge_search",
            "query":"x",
            "enterprise_id":"../1"
        }))
        .validate()
        .is_err());

        let long_hits = vec![json!({
            "tier_label": "企业知识库",
            "title": "安全开发规范".repeat(12),
            "excerpt": "严禁直接拼接 SQL 字符串，必须使用参数化查询与权限隔离校验。".repeat(30),
        }); 6];
        let prompt = build_grounded_prompt("请审查当前模块的越权问题", &long_hits);
        assert!(prompt.len() <= MAX_TEXT_BYTES);
        assert!(prompt.contains("请审查当前模块的越权问题"));
    }
}
