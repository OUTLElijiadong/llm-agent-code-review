use super::{
    desktop_account::DesktopAccount,
    desktop_library::access,
};
use reqwest::Method;
use serde::Deserialize;
use serde_json::{json, Value};

const LIMIT: usize = 4 * 1024 * 1024;
const INVALID: &str = "主站返回的业务回执无法核对，请刷新后重试。";

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Request {
    // 1. Cloud Review Start & Rerun
    ReviewSetup,
    ProjectFiles {
        project_id: String,
    },
    StartReview {
        project_id: String,
        file_ids: Vec<u64>,
        #[serde(default = "default_review_type")]
        review_type: String,
        #[serde(default)]
        task_name: String,
    },
    RerunReview {
        task_id: String,
    },

    // 2. Domain Report Reader
    DomainReport {
        id: String,
    },

    // 3. Cloud Code File Online Edit & Delete
    ReadCloudFile {
        file_id: String,
    },
    UpdateCloudFile {
        file_id: String,
        expected_version: u64,
        content: String,
        #[serde(default)]
        change_desc: String,
    },
    DeleteCloudFile {
        file_id: String,
        confirmed: bool,
    },

    // 4. Security Posture Scan & Custom Review Rules CRUD
    SecurityOverview,
    ScanProjectSecurity {
        project_id: String,
        #[serde(default = "default_scan_mode")]
        scan_mode: String,
    },
    CreateRule {
        rule_code: String,
        rule_name: String,
        rule_type: String,
        severity: String,
        #[serde(default = "default_wildcard")]
        language: String,
        rule_content: String,
    },
    ToggleRule {
        rule_id: String,
        enabled: u8,
    },
    DeleteRule {
        rule_id: String,
        confirmed: bool,
    },

    // 5. Pentest & Remote Website Assessment + Dual-Person Authorization
    PentestOverview,
    CreateRemotePentest {
        #[serde(default)]
        task_name: String,
        target_url: String,
        authorization_basis: String,
        #[serde(default)]
        scope_notes: String,
    },
    SubmitRemoteAuth {
        public_id: String,
        #[serde(default = "default_window_hours")]
        window_hours: u32,
    },
    AuthorizeRemotePentest {
        public_id: String,
        confirmed: bool,
    },
    StartRemotePentest {
        public_id: String,
    },
    AuthorizeEngagement {
        public_id: String,
        confirmed: bool,
    },

    // 6. Admin Governance, Agent Releases, Enterprise Publications & Copilot Policy
    GovernanceOverview,
    DecideProposal {
        proposal_id: String,
        approve: bool,
        #[serde(default)]
        reason: String,
    },
    AgentReleases,
    DecideAgentRelease {
        approval_id: String,
        approve: bool,
        #[serde(default)]
        note: String,
    },
    EnterprisePublications {
        #[serde(default = "default_pending")]
        status: String,
    },
    DecideEnterprisePublication {
        publication_id: String,
        approve: bool,
        #[serde(default)]
        reason: String,
    },
    CopilotPolicy,
    ApplyCopilotPreset {
        preset: String,
        confirmed: bool,
    },
    ToggleCopilotKillSwitch {
        enabled: bool,
        #[serde(default)]
        reason: String,
        confirmed: bool,
    },
}

fn default_review_type() -> String {
    "standard".into()
}
fn default_scan_mode() -> String {
    "static_full".into()
}
fn default_wildcard() -> String {
    "*".into()
}
fn default_window_hours() -> u32 {
    4
}
fn default_pending() -> String {
    "pending".into()
}

fn parse_id(raw: &str, label: &str) -> Result<u64, String> {
    raw.parse::<u64>()
        .ok()
        .filter(|n| *n > 0 && n.to_string() == raw)
        .ok_or_else(|| format!("{label}编号无效。"))
}

fn valid_public_id(raw: &str) -> bool {
    !raw.is_empty()
        && raw.len() <= 80
        && raw
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn preserve_precision(value: &mut Value) {
    match value {
        Value::Object(obj) => obj.values_mut().for_each(preserve_precision),
        Value::Array(items) => items.iter_mut().for_each(preserve_precision),
        Value::Number(n)
            if n.as_u64().is_some_and(|v| v > (1u64 << 53) - 1)
                || n.as_i64().is_some_and(|v| v < -((1i64 << 53) - 1)) =>
        {
            *value = Value::String(n.to_string())
        }
        _ => {}
    }
}

fn stringify_id_fields(value: &mut Value) {
    match value {
        Value::Object(map) => {
            for (k, v) in map.iter_mut() {
                if matches!(
                    k.as_str(),
                    "id" | "project_id" | "file_id" | "task_id" | "owner_id" | "approval_id"
                ) {
                    if let Some(n) = v.as_i64() {
                        *v = Value::String(n.to_string());
                        continue;
                    }
                    if let Some(n) = v.as_u64() {
                        *v = Value::String(n.to_string());
                        continue;
                    }
                }
                stringify_id_fields(v);
            }
        }
        Value::Array(arr) => arr.iter_mut().for_each(stringify_id_fields),
        _ => {}
    }
}

impl Request {
    pub(crate) async fn run(self, account: &DesktopAccount, scope: &str) -> Result<Value, String> {
        let rights = access(account, scope).await?;

        match self {
            Self::ReviewSetup => {
                if !rights.allows("review:start") && !rights.allows("review:rerun") {
                    return Err("当前账号没有发起审查权限（review:start）。".into());
                }
                let mut projects: Value = account
                    .authorized(
                        scope,
                        Method::GET,
                        "/api/projects?page=1&page_size=100",
                        None,
                        LIMIT,
                    )
                    .await?;
                preserve_precision(&mut projects);
                stringify_id_fields(&mut projects);
                Ok(json!({
                    "projects": projects.get("items").cloned().unwrap_or_else(|| json!([])),
                    "can_start": rights.allows("review:start"),
                    "can_rerun": rights.allows("review:rerun"),
                }))
            }

            Self::ProjectFiles { project_id } => {
                if !rights.allows("file:view") && !rights.allows("review:start") {
                    return Err("当前账号无权读取项目代码文件。".into());
                }
                let pid = parse_id(&project_id, "项目")?;
                let path = format!("/api/code-files?project_id={pid}&page=1&page_size=100");
                let mut files: Value = account
                    .authorized(scope, Method::GET, &path, None, LIMIT)
                    .await?;
                preserve_precision(&mut files);
                stringify_id_fields(&mut files);
                Ok(json!({
                    "items": files.get("items").cloned().unwrap_or_else(|| json!([])),
                }))
            }

            Self::StartReview {
                project_id,
                file_ids,
                review_type,
                task_name,
            } => {
                if !rights.allows("review:start") {
                    return Err("当前账号没有发起云端代码审查权限（review:start）。".into());
                }
                let pid = parse_id(&project_id, "项目")?;
                if file_ids.is_empty() || file_ids.len() > 500 || file_ids.contains(&0) {
                    return Err("请至少勾选 1 个有效代码文件（上限 500 个）。".into());
                }
                if !matches!(
                    review_type.as_str(),
                    "quick" | "standard" | "security" | "performance" | "full"
                ) {
                    return Err("审查类型无效。".into());
                }
                let clean_name = task_name.trim();
                if clean_name.chars().count() > 100 {
                    return Err("任务名称不能超过 100 个字符。".into());
                }
                let mut payload = json!({
                    "project_id": pid,
                    "file_ids": file_ids,
                    "review_type": review_type,
                });
                if !clean_name.is_empty() {
                    payload["task_name"] = json!(clean_name);
                }
                let mut created: Value = account
                    .authorized(
                        scope,
                        Method::POST,
                        "/api/review/start",
                        Some(payload),
                        LIMIT,
                    )
                    .await?;
                preserve_precision(&mut created);
                stringify_id_fields(&mut created);
                Ok(created)
            }

            Self::RerunReview { task_id } => {
                if !rights.allows("review:rerun") {
                    return Err("当前账号没有重跑审查权限（review:rerun）。".into());
                }
                let tid = parse_id(&task_id, "任务")?;
                let task: Value = account
                    .authorized(
                        scope,
                        Method::GET,
                        &format!("/api/review/tasks/{tid}"),
                        None,
                        LIMIT,
                    )
                    .await?;
                let pid = task["project_id"]
                    .as_u64()
                    .filter(|n| *n > 0)
                    .ok_or(INVALID)?;
                let rtype = match task["review_type"].as_str().unwrap_or("standard") {
                    t @ ("quick" | "standard" | "security" | "performance" | "full") => t,
                    _ => "standard",
                };
                let mut fids: Vec<u64> = task["files"]
                    .as_array()
                    .map(|arr| arr.iter().filter_map(|f| f["file_id"].as_u64()).collect())
                    .unwrap_or_default();
                if fids.is_empty() {
                    let files_page: Value = account
                        .authorized(
                            scope,
                            Method::GET,
                            &format!("/api/code-files?project_id={pid}&page=1&page_size=100"),
                            None,
                            LIMIT,
                        )
                        .await?;
                    if let Some(arr) = files_page["items"].as_array() {
                        fids = arr
                            .iter()
                            .filter(|f| f["is_binary"].as_i64() != Some(1))
                            .filter_map(|f| f["id"].as_u64())
                            .collect();
                    }
                }
                if fids.is_empty() {
                    return Err("原审查任务未关联可重跑的文本代码文件。".into());
                }
                let base_name = task["task_name"].as_str().unwrap_or("代码审查");
                let rerun_name: String = format!("{base_name} (重跑)").chars().take(100).collect();
                let mut created: Value = account
                    .authorized(
                        scope,
                        Method::POST,
                        "/api/review/start",
                        Some(json!({
                            "project_id": pid,
                            "file_ids": fids,
                            "review_type": rtype,
                            "task_name": rerun_name,
                        })),
                        LIMIT,
                    )
                    .await?;
                preserve_precision(&mut created);
                stringify_id_fields(&mut created);
                Ok(created)
            }

            Self::DomainReport { id } => {
                if !rights.allows("report:view") {
                    return Err("当前账号无权查看报告（report:view）。".into());
                }
                let rid = parse_id(&id, "报告")?;
                let mut report: Value = account
                    .authorized(
                        scope,
                        Method::GET,
                        &format!("/api/reports/{rid}"),
                        None,
                        LIMIT,
                    )
                    .await?;
                let domain_type = report
                    .pointer("/source/type")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                if matches!(domain_type, "security_scan" | "fullchain_audit" | "sandbox_test")
                    && !rights.allows("security:view")
                {
                    return Err("查看安全审计领域报告需要 security:view 权限。".into());
                }
                if domain_type == "pentest" && !rights.allows("pentest:view") {
                    return Err("查看渗透测试领域报告需要 pentest:view 权限。".into());
                }
                preserve_precision(&mut report);
                stringify_id_fields(&mut report);
                Ok(report)
            }

            Self::ReadCloudFile { file_id } => {
                if !rights.allows("file:view") {
                    return Err("当前账号无权查看云端代码文件（file:view）。".into());
                }
                let fid = parse_id(&file_id, "文件")?;
                let mut file: Value = account
                    .authorized(
                        scope,
                        Method::GET,
                        &format!("/api/code-files/{fid}"),
                        None,
                        LIMIT,
                    )
                    .await?;
                preserve_precision(&mut file);
                stringify_id_fields(&mut file);
                file["can_edit"] = json!(rights.allows("file:edit"));
                file["can_delete"] = json!(rights.allows("file:delete"));
                Ok(file)
            }

            Self::UpdateCloudFile {
                file_id,
                expected_version,
                content,
                change_desc,
            } => {
                if !rights.allows("file:edit") {
                    return Err("当前账号没有编辑云端文件权限（file:edit）。".into());
                }
                let fid = parse_id(&file_id, "文件")?;
                if expected_version == 0 || content.len() > 2 * 1024 * 1024 {
                    return Err("文件版本号或内容长度超出限制。".into());
                }
                if change_desc.chars().count() > 255 {
                    return Err("变更说明不能超过 255 个字符。".into());
                }
                let path = format!("/api/code-files/{fid}");
                let mut saved: Value = account
                    .authorized(
                        scope,
                        Method::PUT,
                        &path,
                        Some(json!({
                            "content": content,
                            "expected_version": expected_version,
                            "change_desc": if change_desc.trim().is_empty() { "Mac 原生客户端在线编辑" } else { change_desc.trim() },
                        })),
                        LIMIT,
                    )
                    .await?;
                preserve_precision(&mut saved);
                stringify_id_fields(&mut saved);
                Ok(saved)
            }

            Self::DeleteCloudFile { file_id, confirmed } => {
                if !confirmed {
                    return Err("请先确认删除该云端代码文件。".into());
                }
                if !rights.allows("file:delete") {
                    return Err("当前账号没有删除云端文件权限（file:delete）。".into());
                }
                let fid = parse_id(&file_id, "文件")?;
                let _: Value = account
                    .authorized(
                        scope,
                        Method::DELETE,
                        &format!("/api/code-files/{fid}"),
                        None,
                        LIMIT,
                    )
                    .await?;
                Ok(json!({ "file_id": file_id, "deleted": true }))
            }

            Self::SecurityOverview => {
                if !rights.allows("security:view") && !rights.allows("rule:view") {
                    return Err("需要 security:view 或 rule:view 权限。".into());
                }
                let summary: Option<Value> = if rights.allows("security:view") {
                    account
                        .authorized(
                            scope,
                            Method::GET,
                            "/api/security/dashboard-summary",
                            None,
                            LIMIT,
                        )
                        .await
                        .ok()
                } else {
                    None
                };
                let mut rules: Value = if rights.allows("rule:view") {
                    account
                        .authorized(scope, Method::GET, "/api/rules", None, LIMIT)
                        .await
                        .unwrap_or_else(|_| json!([]))
                } else {
                    json!([])
                };
                let mut projects: Value = account
                    .authorized(
                        scope,
                        Method::GET,
                        "/api/projects?page=1&page_size=50",
                        None,
                        LIMIT,
                    )
                    .await
                    .ok()
                    .and_then(|v: Value| v.get("items").cloned())
                    .unwrap_or_else(|| json!([]));

                preserve_precision(&mut rules);
                preserve_precision(&mut projects);
                stringify_id_fields(&mut rules);
                stringify_id_fields(&mut projects);

                Ok(json!({
                    "summary": summary,
                    "rules": rules,
                    "projects": projects,
                    "can_scan": rights.allows("security:scan"),
                    "can_create_rule": rights.allows("rule:create"),
                    "can_update_rule": rights.allows("rule:update"),
                    "can_delete_rule": rights.allows("rule:delete"),
                }))
            }

            Self::ScanProjectSecurity {
                project_id,
                scan_mode,
            } => {
                if !rights.allows("security:scan") {
                    return Err("当前账号没有发起安全扫描权限（security:scan）。".into());
                }
                let pid = parse_id(&project_id, "项目")?;
                if !matches!(scan_mode.as_str(), "full" | "static_full" | "triage") {
                    return Err("安全扫描模式无效。".into());
                }
                let mut result: Value = account
                    .authorized(
                        scope,
                        Method::POST,
                        "/api/security/scan-project",
                        Some(json!({
                            "project_id": pid,
                            "scan_mode": scan_mode,
                            "top_n": 50,
                            "trace_dataflow": true,
                        })),
                        LIMIT,
                    )
                    .await?;
                preserve_precision(&mut result);
                stringify_id_fields(&mut result);
                Ok(result)
            }

            Self::CreateRule {
                rule_code,
                rule_name,
                rule_type,
                severity,
                language,
                rule_content,
            } => {
                if !rights.allows("rule:create") {
                    return Err("当前账号没有新建审查规则权限（rule:create）。".into());
                }
                if rule_code.trim().is_empty()
                    || rule_name.trim().is_empty()
                    || rule_content.trim().is_empty()
                {
                    return Err("请完整填写规则编码、名称与检测内容。".into());
                }
                if !matches!(
                    rule_type.as_str(),
                    "security"
                        | "correctness"
                        | "performance"
                        | "robustness"
                        | "maintainability"
                        | "style"
                        | "documentation"
                ) || !matches!(severity.as_str(), "严重" | "高" | "中" | "低")
                {
                    return Err("规则分类或严重度无效。".into());
                }
                let mut created: Value = account
                    .authorized(
                        scope,
                        Method::POST,
                        "/api/rules",
                        Some(json!({
                            "rule_code": rule_code.trim(),
                            "rule_name": rule_name.trim(),
                            "rule_type": rule_type,
                            "severity": severity,
                            "language": if language.trim().is_empty() { "*" } else { language.trim() },
                            "rule_content": rule_content.trim(),
                        })),
                        LIMIT,
                    )
                    .await?;
                preserve_precision(&mut created);
                stringify_id_fields(&mut created);
                Ok(created)
            }

            Self::ToggleRule { rule_id, enabled } => {
                if !rights.allows("rule:update") {
                    return Err("当前账号没有修改规则状态权限（rule:update）。".into());
                }
                let rid = parse_id(&rule_id, "规则")?;
                if enabled > 1 {
                    return Err("规则启用状态无效。".into());
                }
                let _: Value = account
                    .authorized(
                        scope,
                        Method::POST,
                        &format!("/api/rules/{rid}/toggle"),
                        Some(json!({ "enabled": enabled })),
                        LIMIT,
                    )
                    .await?;
                Ok(json!({ "rule_id": rule_id, "enabled": enabled }))
            }

            Self::DeleteRule { rule_id, confirmed } => {
                if !confirmed {
                    return Err("请先确认删除该自定义审查规则。".into());
                }
                if !rights.allows("rule:delete") {
                    return Err("当前账号没有删除规则权限（rule:delete）。".into());
                }
                let rid = parse_id(&rule_id, "规则")?;
                let _: Value = account
                    .authorized(
                        scope,
                        Method::DELETE,
                        &format!("/api/rules/{rid}"),
                        None,
                        LIMIT,
                    )
                    .await?;
                Ok(json!({ "rule_id": rule_id, "deleted": true }))
            }

            Self::PentestOverview => {
                if !rights.allows("pentest:view") {
                    return Err("当前账号没有渗透测试查看权限（pentest:view）。".into());
                }
                let scope_param = if rights.allows("pentest:authorize") || rights.admin {
                    "all"
                } else {
                    "own"
                };
                let mut remote: Value = account
                    .authorized(
                        scope,
                        Method::GET,
                        &format!("/api/remote-pentest/tasks?scope={scope_param}&limit=30&offset=0"),
                        None,
                        LIMIT,
                    )
                    .await
                    .unwrap_or_else(|_| json!({ "items": [] }));
                let mut engagements: Value = account
                    .authorized(
                        scope,
                        Method::GET,
                        "/api/pentest/engagements",
                        None,
                        LIMIT,
                    )
                    .await
                    .unwrap_or_else(|_| json!({ "items": [] }));
                preserve_precision(&mut remote);
                preserve_precision(&mut engagements);
                stringify_id_fields(&mut remote);
                stringify_id_fields(&mut engagements);
                Ok(json!({
                    "remote_tasks": remote.get("items").cloned().unwrap_or_else(|| json!([])),
                    "engagements": engagements.get("items").cloned().unwrap_or_else(|| engagements),
                    "can_start": rights.allows("pentest:start"),
                    "can_authorize": rights.allows("pentest:authorize"),
                    "user_id": rights.user_id.to_string(),
                }))
            }

            Self::CreateRemotePentest {
                task_name,
                target_url,
                authorization_basis,
                scope_notes,
            } => {
                if !rights.allows("pentest:start") {
                    return Err("当前账号没有登记远程安全评估权限（pentest:start）。".into());
                }
                if authorization_basis.trim().chars().count() < 12 {
                    return Err("资产授权依据至少需要 12 个字符。".into());
                }
                let mut created: Value = account
                    .authorized(
                        scope,
                        Method::POST,
                        "/api/remote-pentest/tasks",
                        Some(json!({
                            "task_name": task_name.trim(),
                            "target_url": target_url.trim(),
                            "authorization_basis": authorization_basis.trim(),
                            "scope_notes": scope_notes.trim(),
                        })),
                        LIMIT,
                    )
                    .await?;
                preserve_precision(&mut created);
                stringify_id_fields(&mut created);
                Ok(created)
            }

            Self::SubmitRemoteAuth {
                public_id,
                window_hours,
            } => {
                if !rights.allows("pentest:start") {
                    return Err("需要 pentest:start 权限。".into());
                }
                if !valid_public_id(&public_id) || !(1..=24).contains(&window_hours) {
                    return Err("任务编号或授权窗口（1–24 小时）无效。".into());
                }
                let mut res: Value = account
                    .authorized(
                        scope,
                        Method::POST,
                        &format!("/api/remote-pentest/tasks/{public_id}/submit-authorization"),
                        Some(json!({
                            "window_hours": window_hours,
                            "ack_rules": true,
                        })),
                        LIMIT,
                    )
                    .await?;
                preserve_precision(&mut res);
                stringify_id_fields(&mut res);
                Ok(res)
            }

            Self::AuthorizeRemotePentest {
                public_id,
                confirmed,
            } => {
                if !confirmed {
                    return Err("请先确认已核验资产授权依据。".into());
                }
                if !rights.allows("pentest:authorize") {
                    return Err("当前账号没有双人独立授权权限（pentest:authorize）。".into());
                }
                if !valid_public_id(&public_id) {
                    return Err("远程评估任务编号无效。".into());
                }
                let mut res: Value = account
                    .authorized(
                        scope,
                        Method::POST,
                        &format!("/api/remote-pentest/tasks/{public_id}/authorize"),
                        Some(json!({})),
                        LIMIT,
                    )
                    .await?;
                preserve_precision(&mut res);
                stringify_id_fields(&mut res);
                Ok(res)
            }

            Self::StartRemotePentest { public_id } => {
                if !rights.allows("pentest:start") {
                    return Err("当前账号没有启动远程评估权限（pentest:start）。".into());
                }
                if !valid_public_id(&public_id) {
                    return Err("远程评估任务编号无效。".into());
                }
                let mut res: Value = account
                    .authorized(
                        scope,
                        Method::POST,
                        &format!("/api/remote-pentest/tasks/{public_id}/start"),
                        Some(json!({})),
                        LIMIT,
                    )
                    .await?;
                preserve_precision(&mut res);
                stringify_id_fields(&mut res);
                Ok(res)
            }

            Self::AuthorizeEngagement {
                public_id,
                confirmed,
            } => {
                if !confirmed {
                    return Err("请先确认已核验渗透测试委托范围。".into());
                }
                if !rights.allows("pentest:authorize") {
                    return Err("当前账号没有渗透测试授权权限（pentest:authorize）。".into());
                }
                if !valid_public_id(&public_id) {
                    return Err("渗透委托编号无效。".into());
                }
                let mut res: Value = account
                    .authorized(
                        scope,
                        Method::POST,
                        &format!("/api/pentest/engagements/{public_id}/authorize"),
                        Some(json!({})),
                        LIMIT,
                    )
                    .await?;
                preserve_precision(&mut res);
                stringify_id_fields(&mut res);
                Ok(res)
            }

            Self::GovernanceOverview => {
                if !rights.admin {
                    return Err("此功能需要管理员权限。".into());
                }
                let mut approvals: Value = account
                    .authorized(scope, Method::GET, "/api/admin/approvals", None, LIMIT)
                    .await
                    .unwrap_or_else(|_| json!([]));
                let mut proposals: Value = account
                    .authorized(
                        scope,
                        Method::GET,
                        "/api/evolution/proposals?limit=50",
                        None,
                        LIMIT,
                    )
                    .await
                    .unwrap_or_else(|_| json!([]));
                preserve_precision(&mut approvals);
                preserve_precision(&mut proposals);
                stringify_id_fields(&mut approvals);
                stringify_id_fields(&mut proposals);
                Ok(json!({
                    "approvals": approvals,
                    "proposals": proposals,
                }))
            }

            Self::DecideProposal {
                proposal_id,
                approve,
                reason,
            } => {
                if !rights.admin {
                    return Err("此功能需要管理员权限。".into());
                }
                let pid = parse_id(&proposal_id, "演化提案")?;
                let (url, body) = if approve {
                    (format!("/api/evolution/proposals/{pid}/approve"), json!({}))
                } else {
                    (
                        format!("/api/evolution/proposals/{pid}/reject"),
                        json!({ "reason": if reason.trim().is_empty() { "管理员驳回" } else { reason.trim() } }),
                    )
                };
                let mut res: Value = account
                    .authorized(scope, Method::POST, &url, Some(body), LIMIT)
                    .await?;
                preserve_precision(&mut res);
                stringify_id_fields(&mut res);
                Ok(res)
            }

            Self::AgentReleases => {
                if !rights.admin || !rights.allows("agent_asset:approve") {
                    return Err("需要管理员及 agent_asset:approve 权限。".into());
                }
                let mut releases: Value = account
                    .authorized(
                        scope,
                        Method::GET,
                        "/api/admin/agent-releases",
                        None,
                        LIMIT,
                    )
                    .await?;
                preserve_precision(&mut releases);
                stringify_id_fields(&mut releases);
                Ok(json!({
                    "items": releases,
                    "can_publish": rights.allows("agent_asset:publish"),
                }))
            }

            Self::DecideAgentRelease {
                approval_id,
                approve,
                note,
            } => {
                if !rights.admin {
                    return Err("需要管理员权限。".into());
                }
                if approve && !rights.allows("agent_asset:publish") {
                    return Err("批准发布智能体需要 agent_asset:publish 权限。".into());
                }
                if !approve && !rights.allows("agent_asset:approve") {
                    return Err("驳回智能体发布申请需要 agent_asset:approve 权限。".into());
                }
                let aid = parse_id(&approval_id, "发布审批")?;
                let verb = if approve { "approve" } else { "reject" };
                let mut res: Value = account
                    .authorized(
                        scope,
                        Method::POST,
                        &format!("/api/admin/agent-releases/{aid}/{verb}"),
                        Some(json!({ "note": note.trim() })),
                        LIMIT,
                    )
                    .await?;
                preserve_precision(&mut res);
                stringify_id_fields(&mut res);
                Ok(res)
            }

            Self::EnterprisePublications { status } => {
                if !rights.super_admin {
                    return Err("仅超级管理员可审阅企业全局共享资产发布。".into());
                }
                if !matches!(
                    status.as_str(),
                    "pending" | "approved" | "rejected" | "revoked"
                ) {
                    return Err("状态筛选值无效。".into());
                }
                let path = format!(
                    "/api/admin/enterprise-asset-publications?status={status}&limit=50&offset=0"
                );
                let mut rows: Value = account
                    .authorized(scope, Method::GET, &path, None, LIMIT)
                    .await?;
                preserve_precision(&mut rows);
                stringify_id_fields(&mut rows);
                Ok(json!({ "items": rows }))
            }

            Self::DecideEnterprisePublication {
                publication_id,
                approve,
                reason,
            } => {
                if !rights.super_admin {
                    return Err("仅超级管理员可审批企业全局共享资产。".into());
                }
                let pid = parse_id(&publication_id, "资产发布申请")?;
                let mut res: Value = account
                    .authorized(
                        scope,
                        Method::POST,
                        &format!("/api/admin/enterprise-asset-publications/{pid}/decision"),
                        Some(json!({
                            "decision": if approve { "approve" } else { "reject" },
                            "reason": reason.trim(),
                        })),
                        LIMIT,
                    )
                    .await?;
                preserve_precision(&mut res);
                stringify_id_fields(&mut res);
                Ok(res)
            }

            Self::CopilotPolicy => {
                if !rights.admin || !rights.allows("security:view") {
                    return Err("需要管理员与 security:view 权限。".into());
                }
                let policy: Value = account
                    .authorized(
                        scope,
                        Method::GET,
                        "/api/admin/copilot-security/policy",
                        None,
                        LIMIT,
                    )
                    .await?;
                let posture: Value = account
                    .authorized(
                        scope,
                        Method::GET,
                        "/api/admin/copilot-security/posture",
                        None,
                        LIMIT,
                    )
                    .await
                    .unwrap_or_else(|_| json!({}));
                Ok(json!({
                    "policy": policy,
                    "posture": posture,
                    "can_write": rights.super_admin,
                }))
            }

            Self::ApplyCopilotPreset { preset, confirmed } => {
                if !confirmed {
                    return Err("请先确认切换小菱安全策略预设。".into());
                }
                if !rights.super_admin {
                    return Err("仅超级管理员可切换小菱全局安全预设。".into());
                }
                if !matches!(preset.as_str(), "monitor" | "balanced" | "strict" | "max") {
                    return Err("安全预设名称无效。".into());
                }
                let res: Value = account
                    .authorized(
                        scope,
                        Method::POST,
                        "/api/admin/copilot-security/policy/preset",
                        Some(json!({ "preset": preset, "confirm": true })),
                        LIMIT,
                    )
                    .await?;
                Ok(res)
            }

            Self::ToggleCopilotKillSwitch {
                enabled,
                reason,
                confirmed,
            } => {
                if !confirmed {
                    return Err("请先确认操作小菱紧急停机开关。".into());
                }
                if !rights.super_admin {
                    return Err("仅超级管理员可操作小菱紧急停机开关。".into());
                }
                let res: Value = account
                    .authorized(
                        scope,
                        Method::POST,
                        "/api/admin/copilot-security/kill-switch",
                        Some(json!({
                            "enabled": enabled,
                            "reason": reason.trim(),
                        })),
                        LIMIT,
                    )
                    .await?;
                Ok(res)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parity_ops_validates_public_and_numeric_ids() {
        assert_eq!(parse_id("19", "项目").unwrap(), 19);
        assert!(parse_id("0", "项目").is_err());
        assert!(parse_id("../19", "项目").is_err());
        assert!(valid_public_id("rp_2026_alpha-01"));
        assert!(!valid_public_id("../escape"));
        assert!(!valid_public_id(""));
    }

    #[test]
    fn parity_ops_denies_unknown_payload_fields() {
        let bad = json!({
            "action": "start_review",
            "project_id": "1",
            "file_ids": [1],
            "extra_field": "nope"
        });
        assert!(serde_json::from_value::<Request>(bad).is_err());
    }
}
