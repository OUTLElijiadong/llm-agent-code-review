use super::desktop_account::{DesktopAccount, EXPIRED};
use super::desktop_assistant::{build_grounded_prompt, retrieve_for_tiers};
use reqwest::{header, Method, StatusCode};
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::ipc::Channel;
use std::time::Duration;

const LIMIT: usize = 2 * 1024 * 1024;
const STREAM_TIMEOUT: Duration = Duration::from_secs(900);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct StaticReviewSource {
    project_id: String,
    file_id: String,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum AgentRuntimeRequest {
    ListCatalog {},
    ListConversations {
        surface: String,
    },
    GetSession {
        surface: String,
        session_id: String,
    },
    Heartbeat {
        surface: String,
        session_id: String,
        title: String,
    },
    PullInbox {
        surface: String,
        session_id: String,
    },
    AckMessage {
        surface: String,
        session_id: String,
        message_id: String,
        #[serde(default)]
        status: Option<String>,
        #[serde(default)]
        summary: Option<String>,
    },
    ListTeams {
        #[serde(default)]
        surface: Option<String>,
        #[serde(default)]
        session_id: Option<String>,
    },
    CreateTeam {
        payload: Value,
    },
    GetTeam {
        team_id: String,
    },
    TeamEvents {
        team_id: String,
        #[serde(default)]
        after_id: Option<u64>,
    },
    CancelTeam {
        team_id: String,
    },
    StreamRun {
        #[serde(default)]
        static_review_plan: bool,
        static_review_source: Option<StaticReviewSource>,
        #[serde(default)]
        run_id: Option<String>,
        surface: String,
        session_id: String,
        #[serde(default)]
        text: Option<String>,
        #[serde(default)]
        mesh_message_id: Option<String>,
        #[serde(default)]
        knowledge_scopes: Vec<String>,
        #[serde(default)]
        enterprise_id: Option<String>,
        #[serde(default)]
        group_id: Option<String>,
        #[serde(default)]
        page_path: Option<String>,
        #[serde(default)]
        page_section: Option<String>,
        #[serde(default)]
        butler_prefs: Option<Value>,
    },
    SteerTeam {
        team_id: String,
        surface: String,
        session_id: String,
        text: String,
        request_id: String,
    },
    AnswerRun {
        surface: String,
        session_id: String,
        run_id: String,
        call_id: String,
        answer: String,
    },
    CancelRun {
        surface: String,
        session_id: String,
        run_id: String,
    },
    ApproveAction {
        surface: String,
        session_id: String,
        run_id: String,
        call_id: String,
        decision: String,
        #[serde(default)]
        confirmation: Option<String>,
    },
    ScanPromotions {},
    ListJobs {},
    CreateJob {
        job_code: String,
        job_type: String,
        #[serde(default)]
        agent_code: Option<String>,
        schedule: String,
        #[serde(default)]
        status: Option<String>,
        #[serde(default)]
        description: Option<String>,
    },
    UpdateJob {
        job_id: String,
        #[serde(default)]
        schedule: Option<String>,
        #[serde(default)]
        status: Option<String>,
        #[serde(default)]
        description: Option<String>,
    },
    RunJob {
        job_id: String,
    },
    SuperAdminInbox {},
    MarkAlertRead {
        alert_id: String,
    },
    DecideApproval {
        item_id: String,
        approve: bool,
        #[serde(default)]
        note: String,
    },
    BulkDecideApprovals {
        item_ids: Vec<String>,
        approve: bool,
        #[serde(default)]
        note: String,
    },
    AutoLoopStatus {},
    AutoLoopConfigure {
        payload: Value,
    },
    AutoLoopRunCycle {},
    AutoLoopTestWechat {
        payload: Value,
    },
    AutoLoopWechatBindQr {
        #[serde(default)]
        provider: Option<String>,
    },
    AutoLoopUpsertProgram {
        payload: Value,
        #[serde(default)]
        program_id: Option<String>,
    },
    NotifyNative {
        title: String,
        body: String,
    },
    SecOpsDefense {
        op: String,
        #[serde(default)]
        ip: Option<String>,
        #[serde(default)]
        reason: Option<String>,
    },
}

fn valid_id(raw: &str) -> Result<&str, String> {
    if !raw.is_empty()
        && raw.len() <= 20
        && !raw.starts_with('0')
        && raw.bytes().all(|b| b.is_ascii_digit())
    {
        Ok(raw)
    } else {
        Err("团队编号无效。".into())
    }
}

fn valid_key(raw: &str, max_len: usize) -> bool {
    !raw.is_empty()
        && raw.len() <= max_len
        && raw.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

async fn optional_get(
    account: &DesktopAccount,
    scope: &str,
    path: &str,
) -> Result<Option<Value>, String> {
    match account
        .authorized_status::<Value>(scope, Method::GET, path, None, LIMIT)
        .await
    {
        Ok(value) => Ok(Some(value)),
        Err((StatusCode::UNAUTHORIZED, _)) => Err(EXPIRED.into()),
        Err(_) => Ok(None),
    }
}

fn qr_svg_data_uri(content: &str) -> Result<String, String> {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    let code = qrcode::QrCode::new(content.as_bytes())
        .map_err(|_| "微信绑定二维码生成失败。".to_string())?;
    let svg = code
        .render::<qrcode::render::svg::Color>()
        .min_dimensions(240, 240)
        .dark_color(qrcode::render::svg::Color("#151827"))
        .light_color(qrcode::render::svg::Color("#ffffff"))
        .build();
    Ok(format!("data:image/svg+xml;base64,{}", STANDARD.encode(svg.as_bytes())))
}

#[derive(Default)]
pub(crate) struct ParsedSseTrace {
    pub(crate) run_id: String,
    pub(crate) status: String,
    pub(crate) answer: String,
    pub(crate) error: Option<String>,
    pub(crate) tool_calls: Vec<Value>,
    pub(crate) browser_actions: Vec<Value>,
    pub(crate) team_ids: Vec<i64>,
    pub(crate) approvals: Vec<Value>,
    pub(crate) pending_input: Option<Value>,
    pub(crate) deferred: bool,
    pub(crate) retry_after_seconds: u64,
    pub(crate) tool_knowledge_hits: Vec<Value>,
}

fn parse_pos_i64(v: &Value) -> Option<i64> {
    v.as_i64()
        .filter(|n| *n > 0)
        .or_else(|| v.as_str().and_then(|s| s.trim().parse::<i64>().ok()).filter(|n| *n > 0))
}

fn extract_team_id_from_text(text: &str) -> Option<i64> {
    for pat in ["team_id=", "team_id\":", "team_id\": ", "团队 #", "团队 "] {
        let mut rest = text;
        while let Some(pos) = rest.find(pat) {
            let after = rest[pos + pat.len()..].trim_start();
            let digits: String = after.chars().take_while(|c| c.is_ascii_digit()).collect();
            if let Ok(n) = digits.parse::<i64>() {
                if n > 0 {
                    return Some(n);
                }
            }
            rest = &rest[pos + pat.len()..];
        }
    }
    None
}

fn extract_team_id_from_value(v: &Value) -> Option<i64> {
    for candidate in [
        &v["team_id"],
        &v["data"]["team_id"],
        &v["output"]["team_id"],
        &v["output"]["data"]["team_id"],
        &v["result"]["team_id"],
        &v["payload"]["team_id"],
        &v["context"]["team_id"],
    ] {
        if let Some(tid) = parse_pos_i64(candidate) {
            return Some(tid);
        }
    }
    if v.get("member_count").is_some()
        || v.get("members").is_some()
        || v.get("tasks").is_some()
        || v.get("team_status").is_some()
    {
        if let Some(tid) = parse_pos_i64(&v["id"]) {
            return Some(tid);
        }
    }
    if let Some(s) = v.as_str() {
        if let Ok(parsed) = serde_json::from_str::<Value>(s) {
            if let Some(tid) = extract_team_id_from_value(&parsed) {
                return Some(tid);
            }
        }
        return extract_team_id_from_text(s);
    }
    None
}

fn push_team_id(ids: &mut Vec<i64>, tid: i64) {
    if tid > 0 && !ids.contains(&tid) {
        ids.push(tid);
    }
}

fn normalize_tool_kb_hit(item: &Value) -> Option<Value> {
    let content = item["content"]
        .as_str()
        .or_else(|| item["excerpt"].as_str())
        .or_else(|| item["summary"].as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())?;
    let title = item["title"]
        .as_str()
        .or_else(|| item["doc_title"].as_str())
        .or_else(|| item["name"].as_str())
        .unwrap_or("知识库检索条目");
    let owner_type = item["owner_type"].as_str().unwrap_or("");
    let src_type = item["source_type"].as_str().unwrap_or("");
    let tier = item["tier"].as_str().unwrap_or_else(|| {
        if owner_type == "user" || src_type == "personal" {
            "personal"
        } else if src_type.contains("enterprise") {
            "enterprise"
        } else if src_type.contains("group") {
            "group"
        } else {
            "system"
        }
    });
    let tier_label = item["tier_label"].as_str().unwrap_or_else(|| match tier {
        "personal" => "个人知识库",
        "enterprise" => "企业知识库",
        "group" => "小组知识库",
        _ => "系统知识库",
    });
    let excerpt: String = content.chars().take(480).collect();
    Some(json!({
        "tier": tier,
        "tier_label": tier_label,
        "title": title,
        "excerpt": excerpt,
        "source": item["source"].as_str().or_else(|| item["source_ref"].as_str()).unwrap_or(src_type)
    }))
}

fn extract_knowledge_hits_from_value(v: &Value) -> Vec<Value> {
    if let Some(s) = v.as_str() {
        if let Ok(parsed) = serde_json::from_str::<Value>(s) {
            return extract_knowledge_hits_from_value(&parsed);
        }
        return Vec::new();
    }
    let arr = v["hits"]
        .as_array()
        .or_else(|| v["data"]["hits"].as_array())
        .or_else(|| v["items"].as_array())
        .or_else(|| v.as_array());
    arr.into_iter()
        .flatten()
        .filter_map(normalize_tool_kb_hit)
        .collect()
}

// Older servers can return provider-only fields in stored activity or tool receipts.
fn remove_private_trace(value: &mut Value) {
    match value {
        Value::Object(object) => {
            object.retain(|key, _| !matches!(key.as_str(), "reasoning" | "reasoning_content"
                | "thinking" | "thinking_log" | "reasoning_text" | "encrypted_content"));
            for child in object.values_mut() { remove_private_trace(child); }
        }
        Value::Array(items) => {
            items.retain(|item| !matches!(item.get("type").and_then(Value::as_str),
                Some("reasoning" | "reasoning_text" | "thinking" | "redacted_thinking")));
            for item in items { remove_private_trace(item); }
        }
        _ => {}
    }
}

fn event_error_message(event: &Value) -> Option<&str> {
    [&event["response"]["error"]["message"], &event["response"]["error"],
     &event["error"]["message"], &event["error"], &event["message"]]
        .into_iter().filter_map(Value::as_str).map(str::trim).find(|message| !message.is_empty())
}

pub(crate) fn parse_agent_sse_stream(raw_text: &str) -> ParsedSseTrace {
    let mut trace = ParsedSseTrace {
        status: "unconfirmed".into(),
        ..Default::default()
    };

    for line in raw_text.lines() {
        let trimmed = line.trim();
        if !trimmed.starts_with("data:") {
            continue;
        }
        let payload_str = trimmed[5..].trim();
        if payload_str.is_empty() || payload_str == "[DONE]" {
            continue;
        }
        let Ok(mut ev) = serde_json::from_str::<Value>(payload_str) else {
            continue;
        };
        remove_private_trace(&mut ev);
        if trace.run_id.is_empty() {
            if let Some(rid) = ev["run_id"]
                .as_str()
                .or_else(|| ev["response"]["id"].as_str())
            {
                trace.run_id = rid.to_owned();
            }
        }
        let kind = ev["type"].as_str().unwrap_or("");
        match kind {
            "response.output_text.delta" => {
                if let Some(delta) = ev["delta"].as_str() {
                    trace.answer.push_str(delta);
                }
            }
            "response.tool.started" | "response.tool.completed" | "response.tool.failed" | "response.tool.rejected" => {
                let call_id = ev["call_id"].as_str().or_else(|| ev["tool_call_id"].as_str()).unwrap_or("");
                let name = ev["tool_name"].as_str().or_else(|| ev["name"].as_str()).unwrap_or("tool");
                let status = if kind == "response.tool.started" {
                    "running"
                } else if kind == "response.tool.failed" || kind == "response.tool.rejected" {
                    "failed"
                } else {
                    "completed"
                };
                let summary_val = if !ev["output_summary"].is_null() {
                    ev["output_summary"].clone()
                } else if !ev["summary"].is_null() {
                    ev["summary"].clone()
                } else if !ev["preview"].is_null() {
                    ev["preview"].clone()
                } else {
                    Value::Null
                };
                if let Some(existing) = trace
                    .tool_calls
                    .iter_mut()
                    .find(|t| !call_id.is_empty() && t["call_id"] == call_id)
                {
                    if existing["name"] == "tool" && name != "tool" {
                        existing["name"] = json!(name);
                    }
                    existing["status"] = json!(status);
                    if !summary_val.is_null() {
                        existing["summary"] = summary_val.clone();
                    }
                    if !ev["output"].is_null() {
                        existing["output"] = ev["output"].clone();
                    }
                    if !ev["error"].is_null() {
                        existing["error"] = ev["error"].clone();
                    }
                    if !ev["team_id"].is_null() {
                        existing["team_id"] = ev["team_id"].clone();
                    }
                    if !ev["agent_code"].is_null() {
                        existing["agent_code"] = ev["agent_code"].clone();
                    }
                    if !ev["denial_recovery"].is_null() {
                        existing["denial_recovery"] = ev["denial_recovery"].clone();
                    }
                } else {
                    trace.tool_calls.push(json!({
                        "call_id": call_id,
                        "name": name,
                        "status": status,
                        "summary": summary_val,
                        "arguments": ev["arguments"],
                        "agent_code": ev["agent_code"],
                        "team_id": ev["team_id"],
                        "error": ev["error"],
                        "denial_recovery": ev["denial_recovery"],
                    }));
                }
                for candidate in [&ev["team_id"], &ev["output"], &ev["output_summary"], &ev["result"], &ev["preview"], &ev] {
                    if let Some(tid) = extract_team_id_from_value(candidate) {
                        push_team_id(&mut trace.team_ids, tid);
                    }
                }
                if kind == "response.tool.completed"
                    && matches!(name, "recall_knowledge" | "retrieve_knowledge" | "search_knowledge")
                {
                    for src in [&ev["output"], &ev["output_summary"], &ev["result"]] {
                        for h in extract_knowledge_hits_from_value(src) {
                            trace.tool_knowledge_hits.push(h);
                        }
                    }
                }
            }
            "response.output_item.done" | "response.output_item.added" => {
                if let Some(tid) = extract_team_id_from_value(&ev["item"]) {
                    push_team_id(&mut trace.team_ids, tid);
                }
            }
            "response.browser.required" => {
                trace.browser_actions.push(ev.clone());
            }
            "response.input.required" => {
                trace.status = "waiting_input".into();
                trace.pending_input = Some(ev.clone());
            }
            "response.approval.required" => {
                trace.approvals.push(ev.clone());
                trace.status = "waiting_approval".into();
            }
            "response.deferred" => {
                trace.deferred = true;
                trace.status = "deferred".into();
                trace.retry_after_seconds = ev["retry_after_seconds"].as_u64().unwrap_or(4);
            }
            "response.completed" | "response.failed" | "response.incomplete" | "response.cancelled" => {
                trace.status = kind.trim_start_matches("response.").to_owned();
                if trace.answer.is_empty() {
                    if let Some(output) = ev["response"]["output_text"].as_str().or_else(|| ev["output_text"].as_str()) {
                        trace.answer = output.to_owned();
                    }
                }
                if matches!(kind, "response.failed" | "response.incomplete") {
                    if let Some(message) = event_error_message(&ev) {
                        trace.error = Some(message.to_owned());
                    }
                }
            }
            "error" | "auth_expired" => {
                trace.status = "failed".into();
                if let Some(message) = event_error_message(&ev) {
                    trace.error = Some(message.to_owned());
                }
            }
            _ => {}
        }
    }
    trace
}

fn decide_allowed(is_admin: bool, is_super_admin: bool) -> Result<(), String> {
    if !is_admin {
        return Err("仅管理员可审批。".into());
    }
    // 真正的数据边界在后端 decide_item/_can_access；这里只放行管理员角色。
    let _ = is_super_admin;
    Ok(())
}

fn inbox_scope(is_admin: bool, is_super_admin: bool) -> Result<(bool, bool), String> {
    if !is_admin {
        return Err("仅管理员可读取审批收件箱。".into());
    }
    Ok((true, is_super_admin))
}

fn http_error_kind(status: u16) -> &'static str {
    if matches!(status, 401 | 403) {
        "auth"
    } else if status == 426 {
        "version"
    } else {
        "other"
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SseFrame {
    pub(crate) event: String,
    pub(crate) data: String,
}

#[derive(Default)]
pub(crate) struct IncrementalSse {
    buffer: Vec<u8>,
    event: String,
    data: Vec<String>,
}

impl IncrementalSse {
    fn handle_line(&mut self, line: &[u8], output: &mut Vec<SseFrame>) {
        let text = String::from_utf8_lossy(line);
        let text = text.trim_end_matches('\r');
        if text.is_empty() {
            if !self.data.is_empty() || !self.event.is_empty() {
                output.push(SseFrame {
                    event: std::mem::take(&mut self.event),
                    data: self.data.join("\n"),
                });
                self.data.clear();
            }
            return;
        }
        if text.starts_with(':') {
            return;
        }
        if let Some(value) = text.strip_prefix("event:") {
            self.event = value.trim_start().to_string();
        } else if let Some(value) = text.strip_prefix("data:") {
            self.data.push(value.trim_start().to_string());
        }
    }

    pub(crate) fn push(&mut self, chunk: &[u8]) -> Vec<SseFrame> {
        self.buffer.extend_from_slice(chunk);
        let mut output = Vec::new();
        while let Some(position) = self.buffer.iter().position(|byte| *byte == b'\n') {
            let line: Vec<u8> = self.buffer.drain(..=position).collect();
            self.handle_line(&line[..line.len() - 1], &mut output);
        }
        output
    }

    pub(crate) fn finish(&mut self) -> Vec<SseFrame> {
        let mut output = Vec::new();
        if !self.buffer.is_empty() {
            let line = std::mem::take(&mut self.buffer);
            self.handle_line(&line, &mut output);
        }
        if !self.data.is_empty() || !self.event.is_empty() {
            output.push(SseFrame {
                event: std::mem::take(&mut self.event),
                data: std::mem::take(&mut self.data).join("\n"),
            });
        }
        output
    }
}

#[cfg(test)]
pub(crate) fn parse_sse_frames(text: &str) -> Vec<SseFrame> {
    let mut parser = IncrementalSse::default();
    let mut frames = parser.push(text.as_bytes());
    frames.extend(parser.finish());
    frames
}

// 首可见前留出高于服务端 180 秒首可见限时的余量，避免客户端先杀。
const FIRST_VISIBLE_IDLE: std::time::Duration = std::time::Duration::from_secs(240);
// 服务端工具执行期间每 15 秒发一次 keep-alive；300 秒是保守值，待真机实测后收紧。
const VISIBLE_IDLE: std::time::Duration = std::time::Duration::from_secs(300);

fn emit_progress(channel: &Option<Channel<Value>>, phase: &str, text: &str) {
    if let Some(channel) = channel {
        let _ = channel.send(serde_json::json!({ "phase": phase, "text": text }));
    }
}

fn progress_for_frame(frame: &SseFrame) -> Option<(&'static str, String)> {
    let data = serde_json::from_str::<Value>(&frame.data).ok();
    let kind = data
        .as_ref()
        .and_then(|value| value.get("type"))
        .and_then(Value::as_str)
        .unwrap_or(frame.event.as_str());
    match kind {
        // 服务端在等待期唯一会透传的进度类事件；只取工具/Agent 标签，不显示参数或输出。
        "response.tool.started" | "response.tool.completed" | "response.tool.failed" => {
            let label = data
                .as_ref()
                .and_then(|value| value.get("tool_name").or_else(|| value.get("agent_code")))
                .and_then(Value::as_str)
                .filter(|value| !value.trim().is_empty())
                .unwrap_or("工具执行");
            Some(("tool", label.chars().take(80).collect()))
        }
        // 服务端阶段白名单事件；label 由服务端固定，不含模型原文。
        "response.progress" => {
            let label = data
                .as_ref()
                .and_then(|value| value.get("label"))
                .and_then(Value::as_str)
                .unwrap_or("处理中");
            Some(("progress", label.chars().take(80).collect()))
        }
        // 以下内部事件不会出现在公开流（_public_stream_event 有意过滤），保留兼容但不应依赖。
        "response.output_text.delta" => data
            .as_ref()
            .and_then(|value| value.get("delta"))
            .and_then(Value::as_str)
            .map(|text| ("answering", text.chars().take(160).collect())),
        "response.function_call_arguments.delta" => Some(("tool", "正在准备工具调用".to_string())),
        _ => None,
    }
}

fn emit_frame_progress(channel: &Option<Channel<Value>>, frame: &SseFrame) {
    if frame.event == "response.created" {
        if let Some(id) = serde_json::from_str::<Value>(&frame.data).ok()
            .and_then(|event| event["response"]["id"].as_str().map(str::to_owned))
            .filter(|id| valid_key(id, 80))
        {
            if let Some(channel) = channel {
                let _ = channel.send(json!({"phase":"created", "run_id":id}));
            }
        }
    } else if let Some((phase, text)) = progress_for_frame(frame) {
        emit_progress(channel, phase, &text);
    }
}

fn frame_is_visible(frame: &SseFrame) -> bool {
    matches!(
        frame.event.as_str(),
        "response.output_text.delta" | "response.function_call_arguments.delta"
    )
}

async fn read_stream_with_progress(
    mut response: reqwest::Response,
    on_event: &Option<Channel<Value>>,
) -> Result<String, String> {
    let mut raw = Vec::new();
    let mut parser = IncrementalSse::default();
    let mut visible = false;
    loop {
        let idle = if visible { VISIBLE_IDLE } else { FIRST_VISIBLE_IDLE };
        let chunk = tokio::time::timeout(idle, response.chunk())
            .await
            .map_err(|_| {
                if visible {
                    "timeout|模型已产生输出，但后续数据长时间中断；正在尝试恢复。".to_string()
                } else {
                    "timeout|模型长时间未产生可见输出；正在尝试恢复。".to_string()
                }
            })?
            .map_err(|_| "network|读取智能体响应流失败，正在尝试恢复。".to_string())?;
        let Some(chunk) = chunk else { break };
        raw.extend_from_slice(&chunk);
        for frame in parser.push(&chunk) {
            visible = frame_is_visible(&frame) || visible;
            emit_frame_progress(on_event, &frame);
        }
    }
    for frame in parser.finish() {
        visible = frame_is_visible(&frame) || visible;
        emit_frame_progress(on_event, &frame);
    }
    Ok(String::from_utf8_lossy(&raw).into_owned())
}

fn response_surface(requested: &str, is_admin: bool) -> Result<&'static str, String> {
    if is_admin {
        // 管理员账号永远只能进入管理面小菱，不能通过传 user 降级到用户面。
        return Ok("admin");
    }
    if requested == "admin" {
        return Err("仅管理员可进入管理小菱。".into());
    }
    Ok("user")
}

fn stream_start_body(requested_surface: &str, is_admin: bool, session_id: &str, text: &str,
                     mesh_id: Option<&str>, static_review_plan: bool, source: Option<&StaticReviewSource>)
                     -> Result<(&'static str, Value), String> {
    let surface = response_surface(requested_surface, is_admin)?;
    if static_review_plan && (requested_surface != "user" || surface != "user" || mesh_id.is_some()) {
        return Err("手工静态审查仅支持用户直接发起。".into());
    }
    let mut body = json!({"action":"start","surface":surface,"session_id":session_id,"use_server_history":true});
    if let Some(id) = mesh_id {
        body["mesh_message_id"] = json!(id);
        body["messages"] = json!([]);
    } else {
        body["messages"] = json!([{"role":"user","content":text}]);
    }
    if static_review_plan {
        body["static_review_plan"] = json!(true);
    }
    if let Some(source) = source {
        if !static_review_plan {
            return Err("只有手工静态审查可以指定源码。".into());
        }
        // Native lists keep 64-bit keys as strings until Rust serializes the API request.
        let id = |raw: &str| valid_id(raw).ok().and_then(|s| s.parse::<i64>().ok())
            .ok_or_else(|| "请选择有效的项目和源码文件。".to_string());
        body["static_review_source"] = json!({
            "project_id": id(&source.project_id)?, "file_id": id(&source.file_id)?,
        });
    }
    Ok((surface, body))
}

impl AgentRuntimeRequest {
    pub(crate) async fn execute(
        self,
        account: &DesktopAccount,
        scope: &str,
        device_token: &str,
        on_event: Option<Channel<Value>>,
    ) -> Result<Value, String> {
        let me: Value = account
            .authorized(scope, Method::GET, "/api/auth/me", None, 256 * 1024)
            .await?;
        let role = me["role"].as_str().unwrap_or("user");
        let is_admin = matches!(role, "admin" | "super_admin");
        let is_super_admin = role == "super_admin";

        match self {
            Self::ListCatalog {} => {
                let catalog = optional_get(account, scope, "/api/agent-catalog").await?;
                let personal = optional_get(account, scope, "/api/me/agents").await?;
                let governance = if is_admin {
                    optional_get(account, scope, "/api/admin/governance/agents").await?
                } else {
                    None
                };
                let promotions = if is_admin {
                    optional_get(account, scope, "/api/admin/governance/temporary-promotions")
                        .await?
                } else {
                    None
                };
                Ok(json!({
                    "role": role,
                    "is_admin": is_admin,
                    "catalog": catalog.unwrap_or_else(|| json!([])),
                    "personal_agents": personal.unwrap_or_else(|| json!([])),
                    "governance_agents": governance.unwrap_or_else(|| json!([])),
                    "promotions": promotions,
                }))
            }
            Self::ListConversations { surface } => {
                let s = response_surface(&surface, is_admin)?;
                let path = format!("/api/agent-mesh/conversations?surface={s}&status=active&limit=20&offset=0");
                let data = optional_get(account, scope, &path)
                    .await?
                    .unwrap_or_else(|| json!({ "items": [], "total": 0 }));
                Ok(data)
            }
            Self::GetSession { surface, session_id } => {
                if !valid_key(&session_id, 128) {
                    return Err("会话编号无效。".into());
                }
                let s = response_surface(&surface, is_admin)?;
                let path = format!("/api/agent-responses/session?surface={s}&session_id={session_id}&include_run_ids=true");
                let mut session = account.authorized::<Value>(scope, Method::GET, &path, None, LIMIT).await?;
                remove_private_trace(&mut session);
                Ok(session)
            }
            Self::Heartbeat { surface, session_id, title } => {
                if !valid_key(&session_id, 128) {
                    return Err("会话编号无效。".into());
                }
                let s = response_surface(&surface, is_admin)?;
                let clean_title: String = title.trim().chars().take(60).collect();
                let body = json!({
                    "surface": s,
                    "session_id": session_id,
                    "title": if clean_title.is_empty() { "新对话".to_owned() } else { clean_title },
                });
                match account
                    .authorized_status::<Value>(scope, Method::POST, "/api/agent-mesh/conversations/heartbeat", Some(body), LIMIT)
                    .await
                {
                    Ok(v) => Ok(v),
                    Err((StatusCode::UNAUTHORIZED, _)) => Err(EXPIRED.into()),
                    Err((StatusCode::CONFLICT, _)) => Ok(json!({ "ok": true, "conflict": true })),
                    Err(_) => Ok(json!({ "ok": false })),
                }
            }
            Self::PullInbox { surface, session_id } => {
                if !valid_key(&session_id, 128) {
                    return Err("会话编号无效。".into());
                }
                let s = response_surface(&surface, is_admin)?;
                let path = format!("/api/agent-mesh/inbox/pull?surface={s}&session_id={session_id}&limit=20");
                match account
                    .authorized_status::<Value>(scope, Method::POST, &path, Some(json!({})), LIMIT)
                    .await
                {
                    Ok(v) => Ok(v),
                    Err((StatusCode::UNAUTHORIZED, _)) => Err(EXPIRED.into()),
                    Err(_) => Ok(json!([])),
                }
            }
            Self::AckMessage { surface, session_id, message_id, status, summary } => {
                if !valid_key(&session_id, 128) || !valid_key(&message_id, 128) {
                    return Err("消息或会话编号无效。".into());
                }
                let s = response_surface(&surface, is_admin)?;
                let ack_status = match status.as_deref() {
                    Some(st @ ("acknowledged" | "processing" | "completed" | "failed" | "cancelled")) => st,
                    _ => "completed",
                };
                let body = json!({
                    "status": ack_status,
                    "summary": summary.unwrap_or_else(|| "桌面客户端已自动接收并汇总结果".into()),
                    "error": "",
                });
                let path = format!("/api/agent-mesh/messages/{message_id}/ack?surface={s}&session_id={session_id}");
                match account
                    .authorized_status::<Value>(scope, Method::POST, &path, Some(body), LIMIT)
                    .await
                {
                    Ok(v) => Ok(v),
                    Err((StatusCode::UNAUTHORIZED, _)) => Err(EXPIRED.into()),
                    Err(_) => Ok(json!({ "ok": true })),
                }
            }
            Self::ListTeams { surface, session_id } => {
                let s = match surface.as_deref() {
                    Some("admin") if is_admin => "admin",
                    _ => "user",
                };
                let url = match session_id.as_deref().filter(|id| valid_key(id, 128)) {
                    Some(sid) => format!("/api/agent-teams?surface={s}&session_id={sid}&limit=20"),
                    None => format!("/api/agent-teams?surface={s}&limit=20"),
                };
                let data = account
                    .authorized::<Value>(scope, Method::GET, &url, None, LIMIT)
                    .await?;
                Ok(data)
            }
            Self::CreateTeam { payload } => {
                let data = account
                    .authorized::<Value>(scope, Method::POST, "/api/agent-teams", Some(payload), LIMIT)
                    .await?;
                Ok(data)
            }
            Self::GetTeam { team_id } => {
                let tid = valid_id(&team_id)?;
                account
                    .authorized::<Value>(scope, Method::GET, &format!("/api/agent-teams/{tid}"), None, LIMIT)
                    .await
            }
            Self::TeamEvents { team_id, after_id } => {
                let tid = valid_id(&team_id)?;
                let after = after_id.unwrap_or(0);
                account
                    .authorized::<Value>(
                        scope,
                        Method::GET,
                        &format!("/api/agent-teams/{tid}/events?after_id={after}&limit=200"),
                        None,
                        LIMIT,
                    )
                    .await
            }
            Self::CancelTeam { team_id } => {
                let tid = valid_id(&team_id)?;
                account
                    .authorized::<Value>(
                        scope,
                        Method::POST,
                        &format!("/api/agent-teams/{tid}/cancel"),
                        Some(json!({})),
                        LIMIT,
                    )
                    .await
            }
            Self::StreamRun {
                static_review_plan,
                static_review_source,
                run_id,
                surface,
                session_id,
                text,
                mesh_message_id,
                knowledge_scopes,
                enterprise_id,
                group_id,
                page_path,
                page_section,
                butler_prefs,
            } => {
                let mesh_id = mesh_message_id.as_deref().filter(|m| !m.trim().is_empty());
                let has_mesh = mesh_id.is_some();
                let raw_text = text.as_deref().map(str::trim).unwrap_or("");
                if !valid_key(&session_id, 128) || (!has_mesh && (raw_text.is_empty() || raw_text.len() > 8000)) {
                    return Err("智能体会话或输入内容无效。".into());
                }
                if let Some(mid) = mesh_id {
                    if !valid_key(mid, 80) {
                        return Err("协作消息编号无效。".into());
                    }
                }

                let mut grounded_hits: Vec<Value> = Vec::new();
                let mut applied_scopes: Vec<String> = Vec::new();
                let mut browsed_kbs: Vec<Value> = Vec::new();
                let (s, mut body) = stream_start_body(&surface, is_admin, &session_id, raw_text, mesh_id,
                    static_review_plan, static_review_source.as_ref())?;
                if !has_mesh && !knowledge_scopes.is_empty() {
                    if let Ok(search) = retrieve_for_tiers(
                        account,
                        scope,
                        raw_text,
                        &knowledge_scopes,
                        enterprise_id.as_deref(),
                        group_id.as_deref(),
                    )
                    .await
                    {
                        grounded_hits = search["hits"].as_array().cloned().unwrap_or_default();
                        applied_scopes = search["applied_scopes"]
                            .as_array()
                            .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect())
                            .unwrap_or_default();
                        browsed_kbs = search["browsed_kbs"].as_array().cloned().unwrap_or_default();
                        if !grounded_hits.is_empty() {
                            body["messages"][0]["content"] = json!(build_grounded_prompt(raw_text, &grounded_hits));
                        }
                    }
                }
                let mut page_ctx = page_path
                    .as_deref()
                    .filter(|p| p.starts_with('/') && !p.contains(".."))
                    .map(|p| {
                        json!({
                            "path": p,
                            "section": page_section.as_deref().unwrap_or("")
                        })
                    });
                if let Some(Value::Object(map)) = butler_prefs {
                    let mut clean_prefs = serde_json::Map::new();
                    for k in ["reply_style", "review_focus", "cursor_mode", "custom_note"] {
                        if let Some(v) = map.get(k) {
                            if !v.is_null() {
                                clean_prefs.insert(k.to_string(), v.clone());
                            }
                        }
                    }
                    if !clean_prefs.is_empty() {
                        let mut ctx = page_ctx.unwrap_or_else(|| {
                            json!({
                                "path": "/desktop",
                                "section": page_section.as_deref().unwrap_or("workspace")
                            })
                        });
                        if let Some(obj) = ctx.as_object_mut() {
                            obj.insert("butler_prefs".into(), Value::Object(clean_prefs));
                        }
                        page_ctx = Some(ctx);
                    }
                }
                if let Some(id) = run_id {
                    if has_mesh || !id.starts_with("run_") || id.len() != 36
                        || !id[4..].bytes().all(|c| c.is_ascii_hexdigit()) {
                        return Err("新运行编号无效。".into());
                    }
                    body["run_id"] = json!(id);
                }
                if let Some(ctx) = page_ctx {
                    body["page_context"] = ctx;
                }

                let token = account.proof(scope).await?;
                let origin = account.api_origin();
                let resp = account
                    .client()?
                    .post(format!("{origin}/api/agent-responses/stream"))
                    .header(header::AUTHORIZATION, token)
                    .header("x-prism-device", device_token)
                    .timeout(STREAM_TIMEOUT)
                    .json(&body)
                    .send()
                    .await
                    .map_err(|error| {
                        if error.is_timeout() {
                            "timeout|智能体流式服务超时，正在尝试恢复。".to_owned()
                        } else {
                            "network|无法连接智能体流式服务，正在尝试恢复。".to_owned()
                        }
                    })?;
                account.proof(scope).await?;
                let http_status = resp.status();
                let raw = read_stream_with_progress(resp, &on_event).await?;
                if !http_status.is_success() {
                    let kind = http_error_kind(http_status.as_u16());
                    if let Ok(err_json) = serde_json::from_str::<Value>(&raw) {
                        if let Some(msg) = err_json["message"].as_str().or_else(|| err_json["detail"].as_str()) {
                            return Err(format!("{kind}|智能体服务拒绝 ({}): {}", http_status.as_u16(), msg));
                        }
                    }
                    return Err(format!("{kind}|智能体服务返回状态 {}。", http_status.as_u16()));
                }
                let mut trace = parse_agent_sse_stream(&raw);
                if trace.status == "unconfirmed" {
                    return Err("network|连接已关闭，尚未取得运行结果。".into());
                }

                // Merge any hits returned from tool calls (e.g. recall_knowledge) with grounded retrieval hits
                for th in &trace.tool_knowledge_hits {
                    let dup = grounded_hits.iter().any(|g| {
                        g["tier"] == th["tier"] && g["title"] == th["title"]
                    });
                    if !dup {
                        grounded_hits.push(th.clone());
                    }
                }
                for (idx, h) in grounded_hits.iter_mut().enumerate() {
                    if let Some(obj) = h.as_object_mut() {
                        obj.insert("citation_index".into(), json!(idx + 1));
                    }
                }
                if !trace.tool_knowledge_hits.is_empty() {
                    for h in &trace.tool_knowledge_hits {
                        let tier = h["tier"].as_str().unwrap_or("system");
                        let label = h["tier_label"].as_str().unwrap_or("系统知识库");
                        if !applied_scopes.iter().any(|x| x == tier) {
                            applied_scopes.push(tier.to_owned());
                        }
                        if let Some(entry) = browsed_kbs.iter_mut().find(|b| b["tier"].as_str() == Some(tier)) {
                            let cnt = grounded_hits.iter().filter(|g| g["tier"].as_str() == Some(tier)).count();
                            entry["searched"] = json!(true);
                            entry["hit_count"] = json!(cnt);
                        } else {
                            let cnt = grounded_hits.iter().filter(|g| g["tier"].as_str() == Some(tier)).count();
                            browsed_kbs.push(json!({
                                "tier": tier,
                                "tier_label": label,
                                "searched": true,
                                "hit_count": cnt,
                            }));
                        }
                    }
                }

                let mentioned_team_tool = trace.tool_calls.iter().any(|t| {
                    t["name"].as_str().is_some_and(|n| {
                        n.contains("team")
                            || matches!(
                                n,
                                "create_agent_team"
                                    | "retry_agent_team"
                                    | "user_execute_capability"
                                    | "admin_execute_capability"
                                    | "send_message"
                            )
                    })
                });
                let looks_like_team_dispatch = !trace.team_ids.is_empty()
                    || mentioned_team_tool
                    || trace.answer.contains("任务已派发给团队成员执行")
                    || trace.answer.contains("完成后我会核验并汇总")
                    || trace.answer.contains("核验完成后我会汇总结论");

                let teams = if looks_like_team_dispatch {
                    optional_get(
                        account,
                        scope,
                        &format!("/api/agent-teams?surface={s}&session_id={session_id}&limit=10"),
                    )
                    .await
                    .ok()
                    .flatten()
                } else {
                    None
                };
                let owned_teams: Vec<&Value> = teams.as_ref()
                    .and_then(|value| value["items"].as_array().or_else(|| value.as_array()))
                    .into_iter().flatten()
                    .filter(|team| !trace.run_id.is_empty() && team["parent_run_id"].as_str() == Some(trace.run_id.as_str()))
                    .collect();
                for team in &owned_teams {
                    if let Some(id) = parse_pos_i64(&team["team_id"]) {
                        push_team_id(&mut trace.team_ids, id);
                    }
                }
                let primary_team = if let Some(&ptid) = trace.team_ids.first() {
                    optional_get(account, scope, &format!("/api/agent-teams/{ptid}"))
                        .await
                        .ok()
                        .flatten()
                } else {
                    None
                };

                Ok(json!({
                    "run_id": trace.run_id,
                    "status": trace.status,
                    "deferred": trace.deferred,
                    "retry_after_seconds": trace.retry_after_seconds,
                    "answer": trace.answer,
                    "error": trace.error,
                    "tool_calls": trace.tool_calls,
                    "browser_actions": trace.browser_actions,
                    "team_ids": trace.team_ids,
                    "teams": {"items":owned_teams},
                    "primary_team": primary_team,
                    "approvals": trace.approvals,
                    "pending_input": trace.pending_input,
                    "knowledge_hits": if grounded_hits.is_empty() { Value::Null } else { json!(grounded_hits) },
                    "browsed_kbs": if browsed_kbs.is_empty() { Value::Null } else { json!(browsed_kbs) },
                    "applied_scopes": if applied_scopes.is_empty() { Value::Null } else { json!(applied_scopes) },
                }))
            }
            Self::SteerTeam { team_id, surface, session_id, text, request_id } => {
                let team_id = valid_id(&team_id)?;
                let surface = response_surface(&surface, is_admin)?;
                if !valid_key(&session_id, 128) || !valid_key(&request_id, 80)
                    || text.trim().is_empty() || text.len() > 4096
                {
                    return Err("团队补充说明参数无效。".into());
                }
                account.authorized::<Value>(scope, Method::POST, &format!("/api/agent-teams/{team_id}/steering"),
                    Some(json!({"surface":surface, "session_id":session_id, "text":text, "request_id":request_id})), LIMIT).await
            }
            Self::CancelRun { ref surface, ref session_id, ref run_id }
            | Self::ApproveAction { ref surface, ref session_id, ref run_id, .. }
            | Self::AnswerRun { ref surface, ref session_id, ref run_id, .. } => {
                let s = response_surface(surface, is_admin)?;
                if !valid_key(session_id, 128) || !valid_key(run_id, 80) {
                    return Err("会话或运行编号无效。".into());
                }
                let mut body = json!({"surface":s, "session_id":session_id, "run_id":run_id});
                let mut timeout = STREAM_TIMEOUT;
                match &self {
                    Self::CancelRun { .. } => {
                        body["action"] = json!("cancel");
                        timeout = Duration::from_secs(30);
                    }
                    Self::AnswerRun { call_id, answer, .. } if valid_key(call_id, 160)
                        && !answer.trim().is_empty() && answer.len() <= 20_000 => {
                        body["action"] = json!("answer");
                        body["call_id"] = json!(call_id);
                        body["answer"] = json!(answer);
                    }
                    Self::ApproveAction { call_id, decision, confirmation, .. } if valid_key(call_id, 160)
                        && matches!(decision.as_str(), "approve" | "reject") => {
                        body["action"] = json!(decision);
                        body["call_id"] = json!(call_id);
                        body["confirmation"] = json!(confirmation.as_deref().unwrap_or("确认"));
                    }
                    _ => return Err("运行操作参数无效。".into()),
                }
                let resp = account.client()?.post(format!("{}/api/agent-responses/stream", account.api_origin()))
                    .header(header::AUTHORIZATION, account.proof(scope).await?)
                    .header("x-prism-device", device_token)
                    .timeout(timeout).json(&body).send().await
                    .map_err(|_| "操作未确认，请重新读取会话。".to_owned())?;
                let status = resp.status();
                let raw = read_stream_with_progress(resp, &on_event).await?;
                if !status.is_success() {
                    let reply: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
                    let message = reply["message"].as_str().or_else(|| reply["detail"].as_str())
                        .unwrap_or("请重新读取会话。");
                    return Err(format!("操作未通过 ({}): {message}", status.as_u16()));
                }
                let trace = parse_agent_sse_stream(&raw);
                if trace.run_id != *run_id || trace.status == "unconfirmed" {
                    return Err("未收到本次运行的有效回执，请重新读取会话。".into());
                }
                Ok(json!({
                    "run_id": trace.run_id, "status": trace.status, "answer": trace.answer, "error": trace.error,
                    "tool_calls": trace.tool_calls,
                    "pending_input": trace.pending_input, "approvals": trace.approvals
                }))
            }
            Self::ScanPromotions {} => {
                if !is_admin {
                    return Err("仅管理员可执行常驻 Agent 巡检固化。".into());
                }
                account
                    .authorized::<Value>(
                        scope,
                        Method::POST,
                        "/api/admin/governance/temporary-promotions/scan",
                        Some(json!({})),
                        LIMIT,
                    )
                    .await
            }
            Self::ListJobs {} => {
                if !is_admin {
                    return Err("仅管理员可查看运维调度任务。".into());
                }
                let jobs = account
                    .authorized::<Value>(scope, Method::GET, "/api/admin/jobs", None, LIMIT)
                    .await?;
                let runs = optional_get(account, scope, "/api/admin/jobs/runs")
                    .await?
                    .unwrap_or_else(|| json!([]));
                Ok(json!({ "jobs": jobs, "runs": runs }))
            }
            Self::CreateJob {
                job_code,
                job_type,
                agent_code,
                schedule,
                status,
                description,
            } => {
                if !is_admin {
                    return Err("仅管理员可发布运维定时或监控任务。".into());
                }
                if !valid_key(&job_code, 80) || schedule.trim().is_empty() || schedule.len() > 120 {
                    return Err("任务编码或调度表达式格式无效。".into());
                }
                let mut body = json!({
                    "job_code": job_code,
                    "job_type": job_type,
                    "agent_code": agent_code.as_deref().filter(|s| valid_key(s, 80)).unwrap_or("monitor"),
                    "schedule": schedule.trim(),
                    "status": if status.as_deref() == Some("disabled") { "disabled" } else { "enabled" },
                });
                if let Some(desc) = description.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    body["config_json"] = json!({ "note": desc.chars().take(200).collect::<String>(), "via": "desktop_ops_chat" });
                }
                account
                    .authorized::<Value>(scope, Method::POST, "/api/admin/jobs", Some(body), LIMIT)
                    .await
            }
            Self::UpdateJob {
                job_id,
                schedule,
                status,
                description,
            } => {
                if !is_admin {
                    return Err("仅管理员可修改运维调度任务。".into());
                }
                let jid = valid_id(&job_id)?;
                let mut body = serde_json::Map::new();
                if let Some(sc) = schedule.as_deref().map(str::trim).filter(|s| !s.is_empty() && s.len() <= 120) {
                    body.insert("schedule".into(), json!(sc));
                }
                if let Some(st) = status.as_deref().filter(|s| matches!(*s, "enabled" | "disabled")) {
                    body.insert("status".into(), json!(st));
                }
                if let Some(desc) = description.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    body.insert("config_json".into(), json!({ "note": desc.chars().take(200).collect::<String>() }));
                }
                if body.is_empty() {
                    return Err("请至少提供调度周期或启停状态的修改内容。".into());
                }
                account
                    .authorized::<Value>(
                        scope,
                        Method::PUT,
                        &format!("/api/admin/jobs/{jid}"),
                        Some(Value::Object(body)),
                        LIMIT,
                    )
                    .await
            }
            Self::RunJob { job_id } => {
                if !is_admin {
                    return Err("仅管理员可执行运维调度任务。".into());
                }
                let jid = valid_id(&job_id)?;
                account
                    .authorized::<Value>(
                        scope,
                        Method::POST,
                        &format!("/api/admin/jobs/{jid}/run"),
                        Some(json!({})),
                        LIMIT,
                    )
                    .await
            }
            Self::SuperAdminInbox {} => {
                let (_approvals, privileged) = inbox_scope(is_admin, is_super_admin)?;
                // 审批对第二管理员开放；告警、AutoLoop、SecOps 仍只给最高管理员。
                let pending_approvals = optional_get(
                    account,
                    scope,
                    "/api/admin/approvals?status=pending&limit=1000",
                )
                .await?
                .unwrap_or_else(|| json!([]));
                let unread_alerts = if privileged {
                    optional_get(account, scope, "/api/admin/observability/alerts/unread")
                        .await?
                        .unwrap_or_else(|| json!([]))
                } else {
                    json!([])
                };
                let autoloop = if privileged {
                    optional_get(account, scope, "/api/admin/autoloop/status").await?
                } else {
                    None
                };
                let secops_patrol = if privileged {
                    optional_get(account, scope, "/api/admin/secops/patrol").await?
                } else {
                    None
                };
                let alert_count = unread_alerts.as_array().map(|a| a.len()).unwrap_or(0);
                let app_count = pending_approvals.as_array().map(|a| a.len()).unwrap_or(0);
                Ok(json!({
                    "unread_alerts": unread_alerts,
                    "pending_approvals": pending_approvals,
                    "autoloop": autoloop,
                    "secops_patrol": secops_patrol,
                    "major_count": alert_count + app_count,
                }))
            }
            Self::MarkAlertRead { alert_id } => {
                if !is_super_admin {
                    return Err("仅平台最高管理员可标记重大运维告警。".into());
                }
                let aid = valid_id(&alert_id)?;
                account
                    .authorized::<Value>(
                        scope,
                        Method::POST,
                        &format!("/api/admin/observability/alerts/{aid}/read"),
                        Some(json!({})),
                        LIMIT,
                    )
                    .await
            }
            Self::DecideApproval { item_id, approve, note } => {
                decide_allowed(is_admin, is_super_admin)?;
                let iid = valid_id(&item_id)?;
                let verb = if approve { "approve" } else { "reject" };
                let clean_note: String = note.trim().chars().take(500).collect();
                let final_note = if clean_note.is_empty() {
                    if approve { "最高管理员客户端审批通过".to_owned() } else { "最高管理员客户端审批驳回".to_owned() }
                } else {
                    clean_note
                };
                account
                    .authorized::<Value>(
                        scope,
                        Method::POST,
                        &format!("/api/admin/approvals/{iid}/{verb}"),
                        Some(json!({ "note": final_note })),
                        LIMIT,
                    )
                    .await
            }
            Self::BulkDecideApprovals { item_ids, approve, note } => {
                if !is_admin {
                    return Err("仅管理员可批量审批。".into());
                }
                if item_ids.is_empty() || item_ids.len() > 200 {
                    return Err("批量审批事项数量无效。".into());
                }
                let ids: Vec<i64> = item_ids
                    .iter()
                    .map(|raw| valid_id(raw).and_then(|text| text.parse::<i64>().map_err(|_| "审批编号无效。".to_string())))
                    .collect::<Result<_, _>>()?;
                let verb = if approve { "approve" } else { "reject" };
                let clean_note: String = note.trim().chars().take(500).collect();
                let final_note = if clean_note.is_empty() {
                    if approve { "最高管理员一键审批通过".to_owned() } else { "最高管理员一键驳回".to_owned() }
                } else {
                    clean_note
                };
                account
                    .authorized::<Value>(
                        scope,
                        Method::POST,
                        &format!("/api/admin/approvals/bulk/{verb}"),
                        Some(json!({ "item_ids": ids, "note": final_note })),
                        LIMIT,
                    )
                    .await
            }
            Self::AutoLoopStatus {} => {
                if !is_super_admin {
                    return Err("仅平台最高管理员可查看 7×24 AutoLoop 状态。".into());
                }
                if let Some(st) = optional_get(account, scope, "/api/admin/autoloop/status").await? {
                    return Ok(st);
                }
                let jobs = optional_get(account, scope, "/api/admin/jobs").await?.unwrap_or_else(|| json!([]));
                let runs = optional_get(account, scope, "/api/admin/jobs/runs").await?.unwrap_or_else(|| json!([]));
                let secops_patrol = optional_get(account, scope, "/api/admin/secops/patrol").await?;
                let secops_digest = optional_get(account, scope, "/api/admin/secops/digest").await?;
                let sec_status = optional_get(account, scope, "/api/admin/observability/security/status").await?;
                Ok(json!({
                    "framework": "github-agent-autoloop-compat",
                    "backend_deployed": false,
                    "enabled": true,
                    "interval_seconds": 300,
                    "max_iterations_per_cycle": 3,
                    "auto_remediate_ops": true,
                    "auto_secops_defense": true,
                    "major_only_notify": true,
                    "desktop_popup_enabled": true,
                    "wechat_push": {
                        "enabled": false,
                        "provider": "wecom_webhook",
                        "target_configured": false,
                        "target_masked": "",
                        "topic_or_uid": ""
                    },
                    "stats": {
                        "cycles_total": runs.as_array().map(|r| r.len()).unwrap_or(0),
                        "auto_resolved_total": 0,
                        "auto_blocked_total": 0,
                        "major_escalated_total": 0,
                        "last_cycle_status": "compat"
                    },
                    "jobs": jobs,
                    "runs": runs,
                    "secops_patrol": secops_patrol,
                    "secops_digest": secops_digest,
                    "security_status": sec_status,
                    "programs": [],
                    "ledger": []
                }))
            }
            Self::AutoLoopConfigure { payload } => {
                if !is_super_admin {
                    return Err("仅平台最高管理员可配置 7×24 AutoLoop 与微信推送。".into());
                }
                account
                    .authorized::<Value>(scope, Method::PUT, "/api/admin/autoloop/config", Some(payload), LIMIT)
                    .await
            }
            Self::AutoLoopRunCycle {} => {
                if !is_super_admin {
                    return Err("仅平台最高管理员可执行 AutoLoop 循环。".into());
                }
                match account
                    .authorized_status::<Value>(scope, Method::POST, "/api/admin/autoloop/run-cycle", Some(json!({})), LIMIT)
                    .await
                {
                    Ok(v) => Ok(v),
                    Err((StatusCode::UNAUTHORIZED, _)) => Err(EXPIRED.into()),
                    Err((StatusCode::NOT_FOUND, _)) => {
                        let res = account
                            .authorized::<Value>(
                                scope,
                                Method::POST,
                                "/api/admin/observability/security/run-monitor",
                                Some(json!({})),
                                LIMIT,
                            )
                            .await?;
                        Ok(json!({ "compat": true, "monitor": res }))
                    }
                    Err((_, msg)) => Err(msg),
                }
            }
            Self::AutoLoopTestWechat { payload } => {
                if !is_super_admin {
                    return Err("仅平台最高管理员可测试微信告警推送。".into());
                }
                account
                    .authorized::<Value>(scope, Method::POST, "/api/admin/autoloop/test-wechat", Some(payload), LIMIT)
                    .await
            }
            Self::AutoLoopWechatBindQr { provider } => {
                if !is_super_admin {
                    return Err("仅平台最高管理员可绑定微信推送。".into());
                }
                let provider = provider.unwrap_or_else(|| "wecom_webhook".into());
                if !matches!(
                    provider.as_str(),
                    "wecom_webhook" | "serverchan" | "pushplus" | "wxpusher" | "webhook"
                ) {
                    return Err("不支持的微信推送通道。".into());
                }
                let reply = account
                    .authorized::<Value>(
                        scope,
                        Method::POST,
                        "/api/admin/autoloop/wechat/bind-qr",
                        Some(json!({ "provider": provider })),
                        LIMIT,
                    )
                    .await?;
                let data = reply.get("data").unwrap_or(&reply);
                let content = data
                    .get("qr_content")
                    .and_then(Value::as_str)
                    .ok_or_else(|| "主站未返回微信绑定二维码。".to_string())?;
                Ok(json!({
                    "provider": data.get("provider").cloned().unwrap_or_else(|| json!(provider)),
                    "qr_content": content,
                    "expires_at": data.get("expires_at").cloned().unwrap_or(Value::Null),
                    "qr_image_data": qr_svg_data_uri(content)?,
                }))
            }
            Self::AutoLoopUpsertProgram { payload, program_id } => {
                if !is_super_admin {
                    return Err("仅平台最高管理员可配置 AutoLoop 自主运维程序。".into());
                }
                if let Some(pid) = program_id.as_deref() {
                    let trimmed = pid.trim();
                    if !valid_key(trimmed, 64) {
                        return Err("AutoLoop 程序编码无效。".into());
                    }
                    let path = format!("/api/admin/autoloop/programs/{trimmed}");
                    account
                        .authorized::<Value>(scope, Method::PUT, &path, Some(payload), LIMIT)
                        .await
                } else {
                    account
                        .authorized::<Value>(scope, Method::POST, "/api/admin/autoloop/programs", Some(payload), LIMIT)
                        .await
                }
            }
            Self::NotifyNative { title, body } => {
                if !is_super_admin {
                    return Ok(json!({ "sent": false, "skipped": true }));
                }
                let clean_title: String = title
                    .chars()
                    .filter(|c| !c.is_control())
                    .take(100)
                    .collect();
                let clean_body: String = body
                    .chars()
                    .map(|c| if c == '\n' || c == '\r' || c == '\t' { ' ' } else { c })
                    .filter(|c| !c.is_control())
                    .take(240)
                    .collect();
                if clean_title.trim().is_empty() || clean_body.trim().is_empty() {
                    return Ok(json!({ "sent": false, "skipped": true }));
                }
                #[cfg(target_os = "macos")]
                {
                    let res = tokio::task::spawn_blocking(move || {
                        std::process::Command::new("/usr/bin/osascript")
                            .arg("-e")
                            .arg("on run argv\ndisplay notification (item 2 of argv) with title (item 1 of argv) sound name \"Glass\"\nend run")
                            .arg("--")
                            .arg(&clean_title)
                            .arg(&clean_body)
                            .output()
                    })
                    .await
                    .map_err(|_| "原生通知线程异常。".to_string())?;
                    match res {
                        Ok(out) if out.status.success() => return Ok(json!({ "sent": true })),
                        _ => return Ok(json!({ "sent": false })),
                    }
                }
                #[cfg(not(target_os = "macos"))]
                {
                    let _ = (clean_title, clean_body);
                    Ok(json!({ "sent": false, "unsupported": true }))
                }
            }
            Self::SecOpsDefense { op, ip, reason } => {
                if !is_super_admin {
                    return Err("仅平台最高管理员可执行 SecOps 攻防处置。".into());
                }
                match op.as_str() {
                    "digest" => {
                        account
                            .authorized::<Value>(scope, Method::GET, "/api/admin/secops/digest", None, LIMIT)
                            .await
                    }
                    "candidates" => {
                        account
                            .authorized::<Value>(scope, Method::GET, "/api/admin/secops/candidates", None, LIMIT)
                            .await
                    }
                    "block" | "release" => {
                        let target_ip = ip.as_deref().map(str::trim).filter(|s| !s.is_empty() && s.len() <= 64).ok_or("请提供有效 IP 地址。")?;
                        let clean_reason: String = reason.as_deref().unwrap_or("最高管理员从 AutoLoop 控制台发起处置").trim().chars().take(200).collect();
                        let path = format!("/api/admin/secops/{op}");
                        account
                            .authorized::<Value>(
                                scope,
                                Method::POST,
                                &path,
                                Some(json!({ "ip": target_ip, "reason": clean_reason, "confirm": true })),
                                LIMIT,
                            )
                            .await
                    }
                    _ => Err("不支持的 SecOps 攻防动作。".into()),
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paused_input_and_early_stream_end_never_become_completed() {
        let event = json!({
            "type":"response.input.required", "run_id":"r123", "call_id":"choice1",
            "question":"哪个模块？", "options":[{"label":"文件","value":"file"}],
            "allow_free_text":false
        });
        let trace = parse_agent_sse_stream(&format!("data: {event}\n"));
        assert_eq!(trace.run_id, "r123");
        assert_eq!(trace.status, "waiting_input");
        assert_eq!(trace.pending_input, Some(event));
        let early = parse_agent_sse_stream(r#"data: {"type":"response.created","response":{"id":"r123"}}"#);
        assert_eq!(early.status, "unconfirmed");
        assert_eq!(parse_agent_sse_stream("").status, "unconfirmed");
    }

    #[test]
    fn history_keeps_public_messages_without_private_provider_fields() {
        let mut session = json!({"messages":[
            {"role":"assistant","content":"公开结论","reasoning":"private-sentinel"},
            {"type":"reasoning","content":"private-sentinel"}],
            "runs":[{"activity":[{"thinking_log":["private-sentinel"],"status":"completed"}]}]});
        remove_private_trace(&mut session);
        assert_eq!(session["messages"], json!([{"role":"assistant","content":"公开结论"}]));
        assert_eq!(session["runs"][0]["activity"][0], json!({"status":"completed"}));
        assert!(!session.to_string().contains("private-sentinel"));
    }

    #[test]
    fn skips_private_deltas_and_keeps_visible_tool_receipts() {
        let sse = concat!(
            "data: {\"type\":\"response.reasoning.delta\",\"delta\":\"1. 先检索企业与个人知识库\"}\n",
            "data: {\"type\":\"response.tool.started\",\"call_id\":\"c1\",\"name\":\"create_agent_team\"}\n",
            "data: {\"type\":\"response.tool.completed\",\"call_id\":\"c1\",\"name\":\"create_agent_team\",\"output\":{\"team_id\":88}}\n",
            "data: {\"type\":\"response.browser.required\",\"action_id\":9,\"kind\":\"click\",\"label\":\"系统全景大屏\"}\n",
            "data: {\"type\":\"response.output_text.delta\",\"delta\":\"已完成多团队协作排查。\"}\n",
            "data: {\"type\":\"response.completed\",\"run_id\":\"run_123\"}\n"
        );
        let parsed = parse_agent_sse_stream(sse);
        assert_eq!(parsed.run_id, "run_123");
        assert_eq!(parsed.status, "completed");
        assert_eq!(parsed.answer, "已完成多团队协作排查。");
        assert_eq!(parsed.tool_calls.len(), 1);
        assert_eq!(parsed.tool_calls[0]["status"], "completed");
        assert_eq!(parsed.team_ids, vec![88]);
        assert_eq!(parsed.browser_actions.len(), 1);
    }

    #[test]
    fn parses_nested_response_completed_stringified_team_and_errors() {
        let sse = concat!(
            "data: {\"type\":\"response.tool.completed\",\"call_id\":\"c2\",\"name\":\"create_agent_team\",\"output\":\"{\\\"team_id\\\":99}\"}\n",
            "data: {\"type\":\"response.supervisor.reviewed\",\"decision\":\"allow\",\"reason\":\"低风险\"}\n",
            "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"run_xyz\",\"output_text\":\"最终汇总完成。\"}}\n"
        );
        let parsed = parse_agent_sse_stream(sse);
        assert_eq!(parsed.run_id, "run_xyz");
        assert_eq!(parsed.status, "completed");
        assert_eq!(parsed.answer, "最终汇总完成。");
        assert_eq!(parsed.team_ids, vec![99]);

        let err_sse = "data: {\"type\":\"error\",\"error\":{\"message\":\"服务暂时繁忙\"}}\n";
        let err_parsed = parse_agent_sse_stream(err_sse);
        assert_eq!(err_parsed.status, "failed");
        assert_eq!(err_parsed.error.as_deref(), Some("服务暂时繁忙"));
        assert!(err_parsed.answer.is_empty());
    }

    #[test]
    fn manual_static_review_uses_only_a_boolean_at_start() {
        let mut request = json!({"action":"stream_run","surface":"user","session_id":"test-session","text":"检查命名",
            "static_review_plan":true});
        assert!(serde_json::from_value::<AgentRuntimeRequest>(request.clone()).is_ok());
        let mut with_token_limit = request.clone();
        with_token_limit["max_output_tokens"] = json!(8192);
        assert!(serde_json::from_value::<AgentRuntimeRequest>(with_token_limit).is_err());
        let (_, manual) = stream_start_body("user", false, "test-session", "检查命名", None, true, None).unwrap();
        assert_eq!(manual, json!({"action":"start","surface":"user","session_id":"test-session","use_server_history":true,
            "messages":[{"role":"user","content":"检查命名"}],"static_review_plan":true}));
        let (_, ordinary) = stream_start_body("user", false, "test-session", "你好", None, false, None).unwrap();
        assert!(ordinary.get("static_review_plan").is_none());
        let (_, mesh) = stream_start_body("admin", true, "test-session", "", Some("inbox"), false, None).unwrap();
        assert!(mesh.get("static_review_plan").is_none());
        assert_eq!(mesh["messages"], json!([]));
        assert_eq!(mesh["mesh_message_id"], "inbox");
        assert!(stream_start_body("user", true, "test-session", "检查命名", None, true, None).is_err());
        assert!(stream_start_body("other", false, "test-session", "检查命名", None, true, None).is_err());
        assert!(stream_start_body("user", false, "test-session", "", Some("inbox"), true, None).is_err());
        request["static_review_plan"] = json!(1024);
        assert!(serde_json::from_value::<AgentRuntimeRequest>(request).is_err());
        for action in ["answer_run", "cancel_run", "approve_action"] {
            let mut continuation = json!({"action":action,"surface":"user","session_id":"test-session","run_id":"r1"});
            if action == "answer_run" { continuation["call_id"] = json!("c1"); continuation["answer"] = json!("继续"); }
            if action == "approve_action" { continuation["call_id"] = json!("c1"); continuation["decision"] = json!("approve"); }
            assert!(serde_json::from_value::<AgentRuntimeRequest>(continuation.clone()).is_ok());
            continuation["static_review_plan"] = json!(true);
            assert!(serde_json::from_value::<AgentRuntimeRequest>(continuation).is_err());
        }
    }

    #[test]
    fn manual_review_source_binds_two_exact_native_ids() {
        let mut source = StaticReviewSource { project_id: "17".into(), file_id: "9007199254740993".into() };
        let build = |plan, src: &StaticReviewSource| {
            stream_start_body("user", false, "test-session", "检查可读性", None, plan, Some(src))
        };
        let (_, body) = build(true, &source).unwrap();
        assert_eq!(body["static_review_source"], json!({"project_id":17,"file_id":9_007_199_254_740_993_i64}));
        assert!(build(false, &source).is_err());
        source.file_id = "9223372036854775808".into();
        assert!(build(true, &source).is_err());
    }

    #[test]
    fn terminal_error_remains_separate_from_empty_or_partial_output() {
        for error in [json!("平台模型调用未进入可信计费作用域，未计量兼容调用默认关闭"),
                      json!({"message":"平台模型调用未进入可信计费作用域，未计量兼容调用默认关闭","debug":"private"})] {
            for partial in ["", "此前的输出"] {
                let event = json!({"type":"response.failed","response":{"id":"r1","output_text":"","error":error}});
                let delta = json!({"type":"response.output_text.delta","delta":partial});
                let trace = parse_agent_sse_stream(&format!("data: {delta}\ndata: {event}\n"));
                assert_eq!(trace.error.as_deref(), Some("平台模型调用未进入可信计费作用域，未计量兼容调用默认关闭"));
                assert_eq!(trace.answer, partial);
            }
        }
    }

    #[test]
    fn validates_ids_and_keys() {
        assert!(valid_id("123").is_ok());
        assert!(valid_id("0").is_err());
        assert!(valid_id("12a").is_err());
        assert!(valid_key("sess_abc-123", 128));
        assert!(!valid_key("../bad", 128));
        assert!(serde_json::from_value::<AgentRuntimeRequest>(json!({
            "action": "create_job",
            "job_code": "watch_errors_5m",
            "job_type": "custom_monitor",
            "schedule": "interval@5m"
        }))
        .is_ok());
        assert!(serde_json::from_value::<AgentRuntimeRequest>(json!({
            "action": "update_job",
            "job_id": "12",
            "status": "disabled",
            "unknown": true
        }))
        .is_err());
    }

    #[test]
    fn acl_manifest_allows_analytics_and_agent_runtime() {
        let build_rs = include_str!("../build.rs");
        assert!(build_rs.contains("\"workspace_analytics\""));
        assert!(build_rs.contains("\"workspace_agent_runtime\""));

        let conf = include_str!("../tauri.conf.json");
        assert!(conf.contains("\"allow-workspace-analytics\""));
        assert!(conf.contains("\"allow-workspace-agent-runtime\""));
    }

    #[test]
    fn parses_backend_tool_name_recall_knowledge_and_deferred() {
        let sse = concat!(
            "data: {\"type\":\"response.audit.phase\",\"phase\":\"think\",\"label\":\"意图分析\",\"message\":\"检索授权知识并创建专家团队\"}\n",
            "data: {\"type\":\"response.tool.started\",\"tool_call_id\":\"tc1\",\"tool_name\":\"recall_knowledge\"}\n",
            "data: {\"type\":\"response.tool.completed\",\"tool_call_id\":\"tc1\",\"tool_name\":\"recall_knowledge\",\"output\":{\"hits\":[{\"title\":\"OWASP 越权清单\",\"content\":\"必须校验租户与角色边界\",\"owner_type\":\"system\"}]}}\n",
            "data: {\"type\":\"response.tool.completed\",\"tool_call_id\":\"tc2\",\"tool_name\":\"create_agent_team\",\"team_id\":404,\"output_summary\":\"team_id=404 created\"}\n",
            "data: {\"type\":\"response.output_text.delta\",\"delta\":\"任务已派发给团队成员执行，当前进行中。完成后我会核验并汇总。\"}\n",
            "data: {\"type\":\"response.completed\",\"run_id\":\"run_real_1\"}\n"
        );
        let parsed = parse_agent_sse_stream(sse);
        assert_eq!(parsed.tool_calls.len(), 2);
        assert_eq!(parsed.tool_calls[0]["name"], "recall_knowledge");
        assert_eq!(parsed.tool_calls[1]["name"], "create_agent_team");
        assert_eq!(parsed.team_ids, vec![404]);
        assert_eq!(parsed.tool_knowledge_hits.len(), 1);
        assert_eq!(parsed.tool_knowledge_hits[0]["title"], "OWASP 越权清单");
        assert!(!parsed.deferred);

        let def_sse = "data: {\"type\":\"response.deferred\",\"message_id\":\"m-1\",\"retry_after_seconds\":5}\n";
        let def_parsed = parse_agent_sse_stream(def_sse);
        assert!(def_parsed.deferred);
        assert_eq!(def_parsed.status, "deferred");
        assert_eq!(def_parsed.retry_after_seconds, 5);
    }

    #[test]
    fn validates_autoloop_and_secops_requests() {
        assert!(serde_json::from_value::<AgentRuntimeRequest>(json!({
            "action": "super_admin_inbox"
        })).is_ok());
        assert!(serde_json::from_value::<AgentRuntimeRequest>(json!({
            "action": "decide_approval",
            "item_id": "42",
            "approve": true,
            "note": "批准执行"
        })).is_ok());
        assert!(serde_json::from_value::<AgentRuntimeRequest>(json!({
            "action": "auto_loop_configure",
            "payload": { "enabled": true, "interval_seconds": 180 }
        })).is_ok());
        assert!(serde_json::from_value::<AgentRuntimeRequest>(json!({
            "action": "auto_loop_upsert_program",
            "program_id": "custom_watch_1",
            "payload": { "name": "自定义巡检", "goal": "巡检端口", "enabled": false }
        })).is_ok());
        assert!(serde_json::from_value::<AgentRuntimeRequest>(json!({
            "action": "auto_loop_wechat_bind_qr",
            "provider": "wecom_webhook"
        })).is_ok());
        assert!(qr_svg_data_uri("https://example.com/api/public/wechat-bind/test")
            .unwrap()
            .starts_with("data:image/svg+xml;base64,"));
        assert!(serde_json::from_value::<AgentRuntimeRequest>(json!({
            "action": "notify_native",
            "title": "重大运维审批",
            "body": "审批单 #12 待确认"
        })).is_ok());
        assert!(serde_json::from_value::<AgentRuntimeRequest>(json!({
            "action": "sec_ops_defense",
            "op": "block",
            "ip": "203.0.113.5",
            "reason": "暴力爆破"
        })).is_ok());
    }
    #[test]
    fn stream_http_error_kinds_are_structured() {
        assert_eq!(http_error_kind(401), "auth");
        assert_eq!(http_error_kind(403), "auth");
        assert_eq!(http_error_kind(426), "version");
        assert_eq!(http_error_kind(500), "other");
    }

    #[test]
    fn inbox_scope_opens_approvals_but_not_privileged_sections_for_admin() {
        assert_eq!(inbox_scope(true, false).unwrap(), (true, false));
        assert_eq!(inbox_scope(true, true).unwrap(), (true, true));
        assert!(inbox_scope(false, false).is_err());
    }

    #[test]
    fn decide_allowed_only_requires_admin_role() {
        assert!(decide_allowed(true, false).is_ok());
        assert!(decide_allowed(true, true).is_ok());
        assert!(decide_allowed(false, false).is_err());
    }

    #[test]
    fn incremental_sse_matches_whole_parse_across_chunkings() {
        let full = "event: response.reasoning_text.delta\r\ndata: {\"delta\":\"思考中\"}\r\n\r\nevent: response.output_text.delta\r\ndata: {\"delta\":\"你好\"}\r\n\r\n: tail comment\r\n";
        let expected = parse_sse_frames(full);
        assert_eq!(expected.len(), 2);
        for size in [1usize, 2, 3, 5, 7, 64, full.len()] {
            let mut parser = IncrementalSse::default();
            let mut frames = Vec::new();
            for chunk in full.as_bytes().chunks(size) {
                frames.extend(parser.push(chunk));
            }
            frames.extend(parser.finish());
            assert_eq!(frames, expected, "chunk size {size}");
        }
    }

    #[test]
    fn incremental_sse_handles_crlf_split_and_utf8_boundary() {
        let full = "event: response.output_text.delta\r\ndata: {\"delta\":\"汉字\"}\r\n\r\n";
        let bytes = full.as_bytes();
        let cr = bytes.iter().position(|b| *b == b'\r').unwrap();
        let text_start = bytes.iter().position(|b| *b == b'\xe6').unwrap();
        let mut parser = IncrementalSse::default();
        let mut frames = Vec::new();
        for chunk in [&bytes[..cr + 1], &bytes[cr + 1..text_start + 1], &bytes[text_start + 1..]] {
            frames.extend(parser.push(chunk));
        }
        frames.extend(parser.finish());
        assert_eq!(frames, parse_sse_frames(full));
    }

    #[test]
    fn incremental_sse_covers_empty_comments_and_unterminated_line() {
        assert!(parse_sse_frames("").is_empty());
        assert!(parse_sse_frames(": keep-alive\r\n\r\n").is_empty());
        let mut parser = IncrementalSse::default();
        assert!(parser.push(b"event: response.output_text.delta\r\ndata: {\"delta\":\"tail\"}").is_empty());
        let frames = parser.finish();
        assert_eq!(frames.len(), 1);
        assert_eq!(frames[0].data, "{\"delta\":\"tail\"}");
    }

    #[test]
    fn accumulated_bytes_decode_matches_full_text() {
        let full = "event: response.output_text.delta\r\ndata: {\"delta\":\"汉字\"}\r\n\r\n";
        let mut raw = Vec::new();
        for chunk in full.as_bytes().chunks(2) {
            raw.extend_from_slice(chunk);
        }
        assert_eq!(String::from_utf8_lossy(&raw), full);
    }

    #[test]
    fn incremental_sse_matches_whole_parse_with_pseudorandom_chunks() {
        let full = "event: response.reasoning_text.delta\r\ndata: {\"delta\":\"推理\"}\r\n\r\nevent: response.output_text.delta\r\ndata: {\"delta\":\"答案\"}\r\n\r\n";
        let expected = parse_sse_frames(full);
        let mut parser = IncrementalSse::default();
        let mut frames = Vec::new();
        let bytes = full.as_bytes();
        let mut offset = 0;
        let mut seed = 17u32;
        while offset < bytes.len() {
            seed = seed.wrapping_mul(1103515245).wrapping_add(12345);
            let size = 1 + (seed as usize % 9);
            let end = (offset + size).min(bytes.len());
            frames.extend(parser.push(&bytes[offset..end]));
            offset = end;
        }
        frames.extend(parser.finish());
        assert_eq!(frames, expected);
    }

    #[test]
    fn progress_uses_tool_labels_and_ignores_unknown_events() {
        let started = SseFrame {
            event: "response.tool.started".into(),
            data: serde_json::json!({"type":"response.tool.started","tool_name":"code_reviewer","arguments":{"secret":"x"}}).to_string(),
        };
        assert_eq!(progress_for_frame(&started), Some(("tool", "code_reviewer".to_string())));
        let completed = SseFrame {
            event: "response.tool.completed".into(),
            data: serde_json::json!({"type":"response.tool.completed","agent_code":"security"}).to_string(),
        };
        assert_eq!(progress_for_frame(&completed), Some(("tool", "security".to_string())));
        assert_eq!(progress_for_frame(&SseFrame { event: "response.unknown".into(), data: "{}".into() }), None);
    }

    #[test]
    fn progress_falls_back_to_event_line_when_data_has_no_type() {
        let frame = SseFrame {
            event: "response.tool.failed".into(),
            data: serde_json::json!({"tool_name":"planner"}).to_string(),
        };
        assert_eq!(progress_for_frame(&frame), Some(("tool", "planner".to_string())));
    }

    #[test]
    fn progress_maps_server_progress_label() {
        let frame = SseFrame {
            event: "response.progress".into(),
            data: serde_json::json!({"type":"response.progress","phase":"model_round","label":"模型正在推理"}).to_string(),
        };
        assert_eq!(progress_for_frame(&frame), Some(("progress", "模型正在推理".to_string())));
    }

}
