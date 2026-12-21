use super::desktop_account::{DesktopAccount, EXPIRED};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const LIMIT: usize = 4 * 1024 * 1024;
const INVALID: &str = "无法核对服务器记录，请刷新。";

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Section {
    Projects,
    Tasks,
    Reports,
    Issues,
    Forum,
    Tickets,
    Feedback,
}

impl Section {
    fn route(self) -> &'static str {
        match self {
            Self::Projects => "/api/projects",
            Self::Tasks => "/api/review/tasks",
            Self::Reports => "/api/reports",
            Self::Issues => "/api/issues",
            Self::Forum => "/api/forum/posts",
            Self::Tickets => "/api/maintenance",
            Self::Feedback => "/api/feedback",
        }
    }
    fn permission(self) -> Option<&'static str> {
        match self {
            Self::Projects => Some("project:view"),
            Self::Tasks => Some("review:view"),
            Self::Reports => Some("report:view"),
            Self::Issues => Some("issue:view"),
            _ => None,
        }
    }
    fn list(self, page: u32) -> Result<String, String> {
        if !(1..=1_000_000).contains(&page) {
            return Err("页码无效。".into());
        }
        let mine = if matches!(self, Self::Tickets | Self::Feedback) {
            "&scope=mine"
        } else {
            ""
        };
        Ok(format!("{}?page={page}&page_size=20{mine}", self.route()))
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum LibraryRequest {
    Menu,
    Overview,
    Dashboard,
    ReviewInbox { #[serde(default)] offset: u32 },
    FinancialSummary,
    Source { query: super::desktop_sources::SourceQuery },
    List {
        section: Section,
        page: u32,
        #[serde(default)]
        keyword: String,
        #[serde(default)]
        category: String,
        #[serde(default)]
        sort: String,
        #[serde(default)]
        status: String,
    },
    Detail {
        section: Section,
        id: String,
    },
    PinPost {
        id: String,
        pinned: bool,
    },
    RecordPostView {
        id: String,
    },
    TaskStatus { id: String },
    CancelTask { id: String },
    DeleteTask { id: String },
    UpdateProject { id: String, changes: ProjectChanges },
    DeleteProject { id: String, confirmed_name: String },
    CreateProject {
        title: String,
        description: String,
        language: String,
    },
    CreatePost {
        title: String,
        content: String,
        #[serde(default)]
        category: super::desktop_personal_actions::ForumCategory,
    },
    Reply {
        id: String,
        content: String,
    },
    ForumAssist {
        #[serde(default)]
        title: String,
        #[serde(default)]
        draft: String,
    },
    CreateTicket {
        title: String,
        description: String,
        category: Option<String>,
        priority: Option<String>,
    },
    CreateFeedback {
        content: String,
        feedback_type: Option<String>,
        contact: Option<String>,
    },
}

#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ProjectChanges {
    #[serde(skip_serializing_if = "Option::is_none")]
    project_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    language: Option<String>,
}
impl ProjectChanges {
    fn body(self) -> Result<Value,String> {
        if let Some(name) = &self.project_name { form_text(name,100)?; }
        if self.description.as_ref().is_some_and(|s|s.chars().count()>500)
            || self.language.as_ref().is_some_and(|s|s.chars().count()>50) { return Err(INVALID.into()); }
        let value=serde_json::to_value(self).map_err(|_|INVALID)?;
        if value.as_object().is_none_or(|obj|obj.is_empty()) {return Err("请先修改项目资料。".into());}
        Ok(value)
    }
}
#[derive(Deserialize)]
struct Profile {
    id: i64,
    username: String,
    role: String,
}
#[derive(Deserialize)]
struct Page {
    items: Vec<Value>,
    page: u32,
    pages: u32,
    total: u64,
}
#[derive(Deserialize)]
struct Created {
    id: i64,
}

fn text_at<'a>(v: &'a Value, field: &str) -> Option<&'a str> {
    v.pointer(field)
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
}
fn key(s: &str) -> Result<i64, String> {
    s.parse::<i64>()
        .ok()
        .filter(|n| *n > 0 && n.to_string() == s)
        .ok_or_else(|| INVALID.into())
}

fn can_open_quality_report(task: &Value) -> bool {
    task["can_view_report"].as_bool() == Some(true)
        && matches!(task["review_type"].as_str(), Some("quick" | "standard"))
        && matches!(task["status"].as_str(), Some("success" | "partial" | "failed" | "cancelled" | "expired" | "stopped"))
}

fn project_row(section: Section, record: &Value, detail: bool) -> Result<Value, String> {
    use Section::*;
    let identity = match (section, detail) {
        (Reports, true) => "/task/id",
        (Reports, false) => "/task_id",
        _ => "/id",
    };
    let id = record
        .pointer(identity)
        .and_then(Value::as_i64)
        .filter(|n| *n > 0)
        .ok_or(INVALID)?;
    let title_field = match (section, detail) {
        (Projects, _) => "/project_name",
        (Tasks, _) | (Reports, false) => "/task_name",
        (Reports, true) => "/task/task_name",
        (Feedback, _) => "/content",
        _ => "/title",
    };
    let title = text_at(record, title_field)
        .map(|s| s.chars().take(160).collect::<String>())
        .unwrap_or_else(|| {
            format!(
                "{} #{id}",
                match section {
                    Reports => "报告",
                    Tasks => "任务",
                    Issues => "问题",
                    _ => "记录",
                }
            )
        });
    let specs: &[(&str, &str)] = match section {
        Projects => &[
            ("语言", "/language"),
            ("文件", "/file_count"),
            ("状态", "/status"),
            ("描述", "/description"),
            ("更新时间", "/update_time"),
        ],
        Tasks => &[
            ("项目", "/project_name"),
            ("状态", "/status"),
            ("已审文件", "/processed_files"),
            ("文件总数", "/total_files"),
            ("问题数", "/total_issues"),
            ("创建时间", "/create_time"),
        ],
        Reports if detail => &[
            ("项目", "/project/project_name"),
            ("状态", "/task/status"),
            ("文件数", "/stats/total_files"),
            ("问题数", "/stats/total_issues"),
            ("评分", "/stats/score"),
            ("摘要", "/summary"),
        ],
        Reports => &[
            ("项目", "/project_name"),
            ("状态", "/status"),
            ("评分", "/score"),
            ("问题数", "/total_issues"),
            ("创建时间", "/create_time"),
            ("任务号", "/task_id"),
        ],
        Issues => &[
            ("严重度", "/severity"),
            ("状态", "/status"),
            ("文件", "/file_name"),
            ("行号", "/line_number"),
            ("问题说明", "/description"),
            ("修复建议", "/suggestion"),
        ],

        Forum => &[
            ("分类", "/category"),
            ("作者", "/author_name"),
            ("回复数", "/reply_count"),
            ("内容", "/content"),
            ("更新时间", "/update_time"),
        ],
        Tickets => &[
            ("分类", "/category"),
            ("优先级", "/priority"),
            ("状态", "/status"),
            ("问题描述", "/description"),
            ("处理回复", "/admin_reply"),
            ("更新时间", "/update_time"),
        ],
        Feedback => &[
            ("类型", "/feedback_type"),
            ("联系方式", "/contact"),
            ("状态", "/status"),
            ("反馈内容", "/content"),
            ("处理回复", "/admin_reply"),
            ("更新时间", "/update_time"),
        ],
    };
    let facts: Vec<_> = specs
        .iter()
        .filter_map(|(label, path)| {
            let value = record.pointer(path)?;
            if value.is_number() || value.as_str().is_some_and(|s| !s.trim().is_empty()) {
                Some(json!([label, value]))
            } else {
                None
            }
        })
        .collect();
    // Domain-specific reports have their own readers and permission checks on the website.
    let readable = match section {
        Reports if !detail => {
            record.get("can_view_report").and_then(Value::as_bool) == Some(true)
                && !matches!(
                    text_at(record, "/source/type"),
                    Some("security_scan" | "fullchain_audit" | "pentest" | "sandbox_test")
                )
                && record
                    .pointer("/source/security_report")
                    .is_none_or(Value::is_null)
        }
        _ => true,
    };
    let replies = if section == Forum && detail {
        let items = record
            .get("replies")
            .and_then(Value::as_array)
            .ok_or(INVALID)?;
        items
            .iter()
            .map(|item| {
                let author = text_at(item, "/author_name").unwrap_or("用户");
                let text = text_at(item, "/content").ok_or(INVALID)?;
                let mut reply_obj = json!({"author":author,"text":text});
                if let Some(created_at) = text_at(item, "/create_time") {
                    reply_obj["created_at"] = json!(created_at);
                }
                Ok::<_, String>(reply_obj)
            })
            .collect::<Result<Vec<_>, _>>()?
    } else {
        Vec::new()
    };
    let mut row = json!({"id":id.to_string(),"title":title,"facts":facts,"readable":readable,"replies":replies});
    if section == Forum {
        if let Some(cat) = text_at(record, "/category") {
            row["category"] = json!(cat);
        }
        row["author"] = json!(text_at(record, "/author_name").unwrap_or("社区成员"));
        if let Some(v) = record.get("view_count").and_then(Value::as_u64) {
            row["view_count"] = json!(v);
        }
        if let Some(r) = record.get("reply_count").and_then(Value::as_u64) {
            row["reply_count"] = json!(r);
        }
        if let Some(pinned) = record.get("is_pinned").and_then(Value::as_bool) {
            row["is_pinned"] = json!(pinned);
        }
        if let Some(created_at) = text_at(record, "/create_time") {
            row["created_at"] = json!(created_at);
        }
        if let Some(updated_at) = text_at(record, "/update_time") {
            row["updated_at"] = json!(updated_at);
        }
        if detail {
            if let Some(content) = record.get("content").and_then(Value::as_str) {
                row["content"] = json!(content);
            }
        }
    }
    if section == Reports && record.pointer("/source/overview_only") == Some(&Value::Bool(true)) {
        row["overview_only"] = Value::Bool(true);
    }
    Ok(row)
}

#[derive(Deserialize)]
struct Role {
    code: String,
}
pub(crate) struct Access {
    pub(crate) reviewer: bool,
    pub(crate) admin: bool,
    pub(crate) user_id: u64,
    audit: bool,
    pub(crate) platform_owner: bool,
    pub(crate) super_admin: bool,
    pub(crate) permissions: Vec<String>,
    partial: bool,
}
impl Access {
    pub(crate) fn permits_section(&self, key: &str, rule: &str) -> bool {
        if key.starts_with("/admin/") && !self.admin { return false; }
        if key == "/agents?section=studio" && !self.admin && !self.reviewer { return false; }
        match rule {
            "signed" => true,
            "admin" => self.admin,
            "super" => self.super_admin,
            permission => self.allows(permission),
        }
    }
    pub(crate) fn allows(&self, p: &str) -> bool {
        if p.starts_with("server_ops:") {
            return self.super_admin;
        }
        self.admin || self.permissions.iter().any(|value| value == p)
    }
}

pub(crate) async fn access(account: &DesktopAccount, scope: &str) -> Result<Access, String> {
    let me: Profile = account
        .authorized(scope, Method::GET, "/api/auth/me", None, LIMIT)
        .await?;
    if me.id <= 0 {
        return Err(INVALID.into());
    }
    let roles: Result<Vec<Role>, String> = account
        .authorized(
            scope,
            Method::GET,
            &format!("/api/rbac/users/{}/roles", me.id),
            None,
            LIMIT,
        )
        .await;
    let mut partial = roles.is_err();
    let roles = optional_read(roles)?.unwrap_or_default();
    let super_admin = me.role == "super_admin" || roles.iter().any(|r| r.code == "super_admin");
    let admin = super_admin || me.role == "admin" || roles.iter().any(|r| r.code == "admin");
    let permissions = if admin {
        Vec::new()
    } else {
        let confirmed = optional_read(
            account
                .authorized(
                    scope,
                    Method::GET,
                    &format!("/api/rbac/users/{}/permissions", me.id),
                    None,
                    LIMIT,
                )
                .await,
        )?;
        partial |= confirmed.is_none();
        confirmed.unwrap_or_default()
    };
    let reviewer = me.role == "reviewer" || roles.iter().any(|r| r.code == "reviewer");
    let audit = audit_visible(admin, reviewer, &permissions);
    Ok(Access {
        reviewer,
        admin,
        user_id: me.id as u64,
        audit,
        platform_owner: me.username == "admin" && me.role == "super_admin" && roles.iter().any(|r|r.code=="super_admin"),
        super_admin,
        permissions,
        partial,
    })
}

pub(crate) fn audit_visible(admin: bool, reviewer: bool, permissions: &[String]) -> bool {
    admin || reviewer && permissions.iter().any(|p| p == "audit:view")
}

pub(crate) async fn audit_actor(account: &DesktopAccount, scope: &str) -> Result<Option<u64>, String> {
    let rights = access(account, scope).await?;
    if !rights.audit { return Err("此账号没有操作审计权限。".into()); }
    Ok((!rights.admin).then_some(rights.user_id))
}

fn optional_read<T>(value: Result<T, String>) -> Result<Option<T>, String> {
    match value {
        Ok(data) => Ok(Some(data)),
        Err(error) if error == EXPIRED => Err(error),
        Err(_) => Ok(None),
    }
}

async fn change_task_state(account:&DesktopAccount, scope:&str, id:&str, deleting:bool) -> Result<Value,String> {
    let id = key(id)?;
    if !access(account,scope).await?.allows("review:cancel") { return Err("无权管理此审查任务。".into()); }
    let path = format!("/api/review/tasks/{id}");
    let latest:Value = account.authorized(scope,Method::GET,&path,None,LIMIT).await?;
    if latest["id"].as_i64() != Some(id) || latest["can_cancel"] != true
        || latest["status"] == "deleted" || (!deleting && latest["status"] != "running") {
        return Err("任务状态或权限已变化，请重新读取。".into());
    }
    let (method,url) = if deleting { (Method::DELETE,path.clone()) } else { (Method::POST,format!("{path}/cancel")) };
    let _:Value = account.authorized(scope,method,&url,None,LIMIT).await?;
    let check=account.authorized_status::<Value>(scope,Method::GET,&path,None,LIMIT).await;
    match check {
        Ok(row) if row["id"].as_i64() == Some(id) && row["status"] == if deleting {"deleted"} else {"cancelled"} => Ok(json!({"id":id.to_string()})),
        Err((reqwest::StatusCode::NOT_FOUND,_)) if deleting => Ok(json!({"id":id.to_string()})),
        _ => Err("请求已提交，请重新读取任务核对状态。".into()),
    }
}

async fn menu(account: &DesktopAccount, scope: &str) -> Result<Value, String> {
    use Section::*;
    let rights = access(account, scope).await?;
    let companies = optional_read(super::desktop_enterprise_workspace::companies(account,scope).await)?;
    let refund_review = if rights.admin {
        optional_read(account.authorized::<serde::de::IgnoredAny>(
            scope, Method::GET, "/api/billing/refund-reviews?limit=1", None, LIMIT,
        ).await)?.is_some()
    } else { false };
    let rate_review = if rights.platform_owner {
        true
    } else if rights.admin {
        optional_read(account.authorized::<serde::de::IgnoredAny>(
            scope, Method::GET, "/api/billing/rate-reviews", None, LIMIT,
        ).await)?.is_some()
    } else { false };
    let sections: Vec<_> = [Projects, Tasks, Reports, Issues, Forum, Tickets, Feedback]
        .into_iter()
        .filter(|s| *s != Forum || companies.as_ref().is_some_and(Vec::is_empty))
        .filter(|s| s.permission().is_none_or(|p| rights.allows(p)))
        .collect();
    Ok(
        json!({"role": if rights.super_admin {"super_admin"} else if rights.admin {"admin"} else if rights.reviewer {"reviewer"} else {"user"},
            "super_admin": rights.super_admin,
            "admin": rights.admin,
            "reviewer": rights.reviewer,
            "permissions": rights.permissions,
            "exchange_submissions":rights.admin || rights.reviewer,
            "report_templates":rights.allows("report:template_manage"), "rate_review":rate_review,
            "review_queue":rights.allows("pentest:authorize") && rights.allows("pentest:view"), "refund_review":refund_review,
            "agent_studio":rights.permits_section("/agents?section=studio", "agent_asset:create"),
            "companies":companies.as_deref().unwrap_or_default(),
            "enterprise_member":companies.as_ref().map(|rows| !rights.admin && !rows.is_empty()),
            "sections":sections,"overview":rights.admin,"audit":rights.audit,"finance":rights.platform_owner,"create_project":rights.allows("project:create"),"view_files":rights.allows("file:view"),"partial":rights.partial || companies.is_none()}),
    )
}

async fn overview(account: &DesktopAccount, scope: &str) -> Result<Value, String> {
    let rights = access(account, scope).await?;
    if !rights.admin {
        return Err("此账号无权查看管理总览。".into());
    }
    let activity: Value = account
        .authorized(
            scope,
            Method::GET,
            "/api/admin/overview/security",
            None,
            LIMIT,
        )
        .await?;
    let mut facts = Vec::new();
    let mut partial = false;
    fn numbers(facts: &mut Vec<Value>, source: &Value, fields: &[(&str, &str)]) {
        for (name, path) in fields {
            if let Some(val) = source.pointer(path).filter(|v| v.is_number()) {
                facts.push(json!([name, val.to_string()]));
            }
        }
    }
    numbers(
        &mut facts,
        &activity,
        &[
            ("近 24 小时登录成功", "/login_success_24h"),
            ("近 24 小时登录失败", "/login_failed_24h"),
            ("近 24 小时感染文件", "/malware_infected_24h"),
        ],
    );
    if rights.super_admin {
        let usage: Option<Value> = optional_read(
            account
                .authorized(
                    scope,
                    Method::GET,
                    "/api/admin/overview/token-usage?days=7",
                    None,
                    LIMIT,
                )
                .await,
        )?;
        partial = usage.is_none();
        if let Some(usage) = usage {
            numbers(
                &mut facts,
                &usage,
                &[
                    ("近 7 日已统计 Token", "/total_tokens"),
                    ("用量未知的调用", "/unknown_calls"),
                    ("平台承担的调用", "/platform_cost/calls"),
                    (
                        "平台已记成本（微元）",
                        "/platform_cost/actual_cost_cny_micros",
                    ),
                ],
            );
        }
    }
    Ok(json!({"facts":facts,"partial":partial}))
}

fn form_text(value: &str, max: usize) -> Result<&str, String> {
    let text = value.trim();
    if text.is_empty() || text.chars().count() > max {
        Err("请核对输入内容的长度。".into())
    } else {
        Ok(text)
    }
}

pub(crate) async fn handle(
    account: &DesktopAccount,
    scope: &str,
    request: LibraryRequest,
) -> Result<Value, String> {
    match request {
        LibraryRequest::Menu => menu(account, scope).await,
        LibraryRequest::Overview => overview(account, scope).await,
        LibraryRequest::Source { query } => super::desktop_sources::read(account, scope, query).await,
        LibraryRequest::ReviewInbox { offset } => {
            let rights = access(account, scope).await?;
            if !rights.allows("pentest:authorize") || !rights.allows("pentest:view") { return Err("此账号无权读取待授权记录。".into()); }
            if offset > 5_000_000 { return Err(INVALID.into()); }
            let url = format!("/api/remote-pentest/tasks?scope=all&status=pending_authorization&exclude_own=true&limit=5&offset={offset}");
            let data: Value = account.authorized(scope, Method::GET, &url, None, LIMIT).await?;
            let rows = data["items"].as_array().ok_or(INVALID)?;
            if rows.len() > 5 { return Err(INVALID.into()); }
            let mut items = Vec::new();
            for row in rows {
                let owner = row["owner_id"].as_u64().filter(|id| *id > 0).ok_or(INVALID)?;
                if owner != rights.user_id && row["status"] == "pending_authorization" {
                    let mut entry = json!({"title":row["task_name"].as_str().ok_or(INVALID)?, "created":row["create_time"]});
                    if let Some(pid) = row["public_id"].as_str().filter(|s| !s.is_empty()) {
                        entry["id"] = json!(pid);
                    }
                    items.push(entry);
                }
            }
            let more = !rows.is_empty() && data["total"].as_u64().ok_or(INVALID)? > u64::from(offset) + rows.len() as u64;
            Ok(json!({"items":items,"more":more}))
        }
        LibraryRequest::FinancialSummary => {
            let rights = access(account, scope).await?;
            if !rights.platform_owner { return Err("此账号无权读取平台财务数据。".into()); }
            let data: Value = account.authorized(scope, Method::GET, "/api/billing/admin/overview?days=30", None, LIMIT).await?;
            let mut facts = serde_json::Map::new();
            for (key, pointer) in [("gross_fen", "/payments/gross_fen"), ("net_fen", "/payments/net_fen"),
                ("refunds_fen", "/payments/refunds_fen"), ("personal_milli", "/wallet/personal_available_milli"),
                ("enterprise_milli", "/wallet/enterprise_available_milli"), ("platform_micros", "/cost/platform_cny_micros")] {
                let number = data.pointer(pointer).filter(|n| n.is_i64() || n.is_u64()).ok_or(INVALID)?;
                facts.insert(key.to_owned(), Value::String(number.to_string()));
            }
            Ok(Value::Object(facts))
        }
        LibraryRequest::Dashboard => {
            let summary: Value = account
                .authorized(
                    scope,
                    Method::GET,
                    "/api/dashboard/summary?scope=mine",
                    None,
                    LIMIT,
                )
                .await?;
            let mut facts = Vec::new();
            for (name, field) in [
                ("项目", "project_count"),
                ("文件", "file_count"),
                ("审查", "review_count"),
                ("问题", "total_issues"),
            ] {
                let count = summary.get(field).and_then(Value::as_u64).ok_or(INVALID)?;
                facts.push(json!([name, count.to_string()]));
            }
            let mut recent = Vec::new();
            if let Some(tasks) = summary["recent_tasks"].as_array() {
                for task in tasks.iter().take(5) {
                    recent.push(json!({"id":task["id"].as_u64().filter(|n| *n > 0).ok_or(INVALID)?.to_string(),
                        "title":task["task_name"].as_str().ok_or(INVALID)?, "project":task["project_name"],
                        "status":task["status"].as_str().ok_or(INVALID)?}));
                }
            }
            Ok(json!({"facts":facts,"recent":recent}))
        }
        LibraryRequest::List {
            section,
            page,
            keyword,
            category,
            sort,
            status,
        } => {
            let mut path = section.list(page)?;
            let keyword = keyword.trim();
            let category = category.trim();
            let sort = sort.trim();
            let status = status.trim();
            let mut params: Vec<(&str, &str)> = Vec::new();
            if !keyword.is_empty() {
                if !matches!(
                    section,
                    Section::Projects | Section::Issues | Section::Forum | Section::Reports
                ) || keyword.chars().count() > 128
                {
                    return Err("此查询条件无效。".into());
                }
                params.push(("keyword", keyword));
            }
            if !status.is_empty() {
                if section != Section::Reports
                    || !matches!(status, "success" | "partial" | "failed")
                {
                    return Err("报告状态筛选参数无效。".into());
                }
                params.push(("status", status));
            }
            if !category.is_empty() {
                if section != Section::Forum
                    || !matches!(category, "qa" | "tech" | "share" | "announce" | "other")
                {
                    return Err("论坛分类参数无效。".into());
                }
                params.push(("category", category));
            }
            if !sort.is_empty() {
                if section != Section::Forum || !matches!(sort, "default" | "newest") {
                    return Err("论坛排序参数无效。".into());
                }
                params.push(("sort", sort));
            }
            if !params.is_empty() {
                let encoded =
                    reqwest::Url::parse_with_params("https://localhost", &params)
                        .map_err(|_| INVALID)?;
                if let Some(query) = encoded.query() {
                    path.push('&');
                    path.push_str(query);
                }
            }
            let data: Page = account
                .authorized(scope, Method::GET, &path, None, LIMIT)
                .await?;
            if data.page != page || data.items.len() > 20 {
                return Err(INVALID.into());
            }
            let can_open_report =
                section != Section::Reports || access(account, scope).await?.allows("report:view");
            let mut items = data
                .items
                .iter()
                .map(|v| {
                    let mut row = project_row(section, v, false)?;
                    if section == Section::Reports
                        && can_open_report
                        && row["readable"] == false
                        && v.get("can_view_report").and_then(Value::as_bool) == Some(true)
                    {
                        row["domain_report"] = Value::Bool(true);
                    }
                    Ok(row)
                })
                .collect::<Result<Vec<_>, String>>()?;
            if !can_open_report {
                for item in &mut items {
                    item["readable"] = Value::Bool(false);
                }
            }
            Ok(json!({"items":items,"page":page,"pages":data.pages,"total":data.total}))
        }
        LibraryRequest::TaskStatus { id } => {
            let id = key(&id)?;
            let path = format!("{}/{id}", Section::Tasks.route());
            let data: Value = account.authorized(scope, Method::GET, &path, None, LIMIT).await?;
            let done = data["processed_files"].as_u64().ok_or(INVALID)?;
            let total = data["total_files"].as_u64().ok_or(INVALID)?;
            if data["id"].as_i64() != Some(id) || done > total || data["status"].as_str().is_none_or(str::is_empty) {
                return Err(INVALID.into());
            }
            let row = project_row(Section::Tasks, &data, false)?;
            let mut summary = json!({"id":row["id"], "title":row["title"], "facts":row["facts"]});
            if can_open_quality_report(&data) {
                summary["can_open_report"] = Value::Bool(true);
            }
            Ok(summary)
        }
        LibraryRequest::Detail { section, id } => {
            let id = key(&id)?;
            if section == Section::Reports && !access(account, scope).await?.allows("report:view") {
                return Err("无权查看报告详情。".into());
            }
            let data: Value = account
                .authorized(
                    scope,
                    Method::GET,
                    &format!("{}/{id}", section.route()),
                    None,
                    LIMIT,
                )
                .await?;
            let mut row = project_row(section, &data, true)?;
            if section == Section::Tasks {
                if can_open_quality_report(&data) {
                    row["can_open_report"] = Value::Bool(true);
                }
                let can_manage = data["can_cancel"] == true && access(account,scope).await?.allows("review:cancel");
                row["delete_task"] = json!(can_manage && data["status"] != "deleted");
                row["cancel_task"] = json!(can_manage && data["status"] == "running");
            }
            if section == Section::Projects {
                let rights=access(account,scope).await?;
                row["edit_project"]=json!(data["can_update"]==true && rights.allows("project:update"));
                row["delete_project"]=json!(data["can_delete"]==true && rights.allows("project:delete"));
                row["description"]=data["description"].clone();
                row["language"]=data["language"].clone();
            }
            if matches!(section, Section::Forum | Section::Tickets) {
                let who = account
                    .current()
                    .await
                    .filter(|me| me.scope == scope)
                    .ok_or(EXPIRED)?;
                let user = key(&who.id)?;
                row["own"] = json!(data["user_id"].as_i64() == Some(user));
                if section == Section::Forum {
                    if let Ok(Some(rights)) = optional_read(access(account, scope).await) {
                        row["can_pin"] = json!(rights.admin);
                    }
                    if row["own"] == true {
                        row["edit_title"] = data["title"].clone();
                        row["category"] = data["category"].clone();
                    }
                    if let (Some(display), Some(replies)) =
                        (row["replies"].as_array_mut(), data["replies"].as_array())
                    {
                        for (item, reply) in display.iter_mut().zip(replies) {
                            if reply["post_id"].as_i64() == Some(id)
                                && reply["user_id"].as_i64() == Some(user)
                            {
                                if let Some(reply_id) = reply["id"].as_i64().filter(|n| *n > 0) {
                                    item["own_id"] = json!(reply_id.to_string());
                                }
                            }
                        }
                    }
                }
            }
            if row["id"] != id.to_string() {
                return Err(INVALID.into());
            }
            Ok(row)
        }
        LibraryRequest::PinPost { id, pinned } => {
            let id = key(&id)?;
            if !access(account, scope).await?.admin {
                return Err("仅管理员可置顶或取消置顶帖子。".into());
            }
            let url = format!("{}/{id}/pin", Section::Forum.route());
            let data: Value = account
                .authorized(scope, Method::PUT, &url, Some(json!({"pinned": pinned})), LIMIT)
                .await?;
            Ok(json!({
                "id": id.to_string(),
                "is_pinned": data["is_pinned"].as_bool().unwrap_or(pinned),
            }))
        }
        LibraryRequest::RecordPostView { id } => {
            let id = key(&id)?;
            let url = format!("{}/{id}/views", Section::Forum.route());
            let data: Value = account
                .authorized(scope, Method::POST, &url, None, LIMIT)
                .await?;
            Ok(json!({
                "id": id.to_string(),
                "view_count": data["view_count"].as_u64(),
            }))
        }
        LibraryRequest::CancelTask { id } => change_task_state(account,scope,&id,false).await,
        LibraryRequest::DeleteTask { id } => change_task_state(account,scope,&id,true).await,
        LibraryRequest::UpdateProject { id,changes } => {
            let url=format!("/api/projects/{}",key(&id)?);
            let body=changes.body()?;
            let _:Value=account.authorized(scope,Method::PUT,&url,Some(body.clone()),LIMIT).await?;
            let after:Value=account.authorized(scope,Method::GET,&url,None,LIMIT).await?;
            if after["id"].as_i64()!=Some(key(&id)?) || !body.as_object().ok_or(INVALID)?.iter().all(|(k,v)|after.get(k)==Some(v)) {
                return Err("已提交，但回读内容与提交不一致，请重新查看项目。".into());
            }
            Ok(json!({"id":id}))
        }
        LibraryRequest::DeleteProject {id,confirmed_name} => {
            let url=format!("/api/projects/{}",key(&id)?);
            let record:Value=account.authorized(scope,Method::GET,&url,None,LIMIT).await?;
            if record["can_delete"]!=true || record["project_name"].as_str()!=Some(confirmed_name.as_str()) {
                return Err("项目名称或权限发生变化，请刷新后重试。".into());
            }
            let _:Value=account.authorized(scope,Method::POST,&format!("{url}/confirmed-deletion"),Some(json!({"expected_name":confirmed_name})),LIMIT).await?;
            match account.authorized_status::<Value>(scope,Method::GET,&url,None,LIMIT).await {
                Err((reqwest::StatusCode::NOT_FOUND,_)) => Ok(json!({"id":id})),
                _ => Err("删除已提交，请重新读取项目列表核对。".into()),
            }
        }
        LibraryRequest::CreateProject {
            title,
            description,
            language,
        } => {
            if description.chars().count() > 500 || language.chars().count() > 50 {
                return Err("项目字段长度超出限制。".into());
            }
            let body = json!({"project_name":form_text(&title,100)?,"description":description.trim(),"language":language.trim()});
            let created: Created = account
                .authorized(
                    scope,
                    Method::POST,
                    Section::Projects.route(),
                    Some(body),
                    LIMIT,
                )
                .await?;
            if created.id <= 0 {
                return Err(INVALID.into());
            }
            Ok(json!({"id":created.id.to_string()}))
        }
        LibraryRequest::CreatePost {
            title,
            content,
            category,
        } => {
            let body = json!({"title":form_text(&title,200)?,"content":form_text(&content,100_000)?,"category":category});
            let posted: Created = account
                .authorized(
                    scope,
                    Method::POST,
                    Section::Forum.route(),
                    Some(body),
                    LIMIT,
                )
                .await?;
            if posted.id <= 0 {
                return Err(INVALID.into());
            }
            Ok(json!({"id":posted.id.to_string()}))
        }
        LibraryRequest::Reply { id, content } => {
            let post = key(&id)?;
            let body = json!({"content":form_text(&content,50_000)?});
            let reply: Created = account
                .authorized(
                    scope,
                    Method::POST,
                    &format!("/api/forum/posts/{post}/replies"),
                    Some(body),
                    LIMIT,
                )
                .await?;
            if reply.id <= 0 {
                return Err(INVALID.into());
            }
            Ok(json!({"id":post.to_string(),"reply_id":reply.id.to_string()}))
        }
        LibraryRequest::ForumAssist { title, draft } => {
            if title.chars().count() > 200 || draft.chars().count() > 50_000 {
                return Err("发帖辅助内容超出长度限制。".into());
            }
            let body = json!({
                "title": title.trim(),
                "draft": draft.trim(),
            });
            let data: Value = account
                .authorized(scope, Method::POST, "/api/forum/assist", Some(body), LIMIT)
                .await?;
            Ok(data)
        }
        LibraryRequest::CreateTicket {
            title,
            description,
            category,
            priority,
        } => {
            let category = category.as_deref().unwrap_or("bug");
            let priority = priority.as_deref().unwrap_or("medium");
            if !matches!(
                category,
                "bug" | "account" | "feature" | "performance" | "other"
            ) || !matches!(priority, "low" | "medium" | "high")
            {
                return Err("工单分类或优先级无效。".into());
            }
            let body = json!({"title":form_text(&title,150)?,"description":form_text(&description,50_000)?,"category":category,"priority":priority});
            let created: Created = account
                .authorized(
                    scope,
                    Method::POST,
                    Section::Tickets.route(),
                    Some(body),
                    LIMIT,
                )
                .await?;
            if created.id <= 0 {
                return Err(INVALID.into());
            }
            Ok(json!({"id":created.id.to_string()}))
        }
        LibraryRequest::CreateFeedback {
            content,
            feedback_type,
            contact,
        } => {
            let kind = feedback_type.as_deref().unwrap_or("suggestion");
            if !matches!(
                kind,
                "suggestion" | "complaint" | "praise" | "bug" | "other"
            ) || contact
                .as_deref()
                .is_some_and(|v| v.chars().count() > 100 || v.contains(['\r', '\n']))
            {
                return Err("反馈类型或联系方式无效。".into());
            }
            let body = json!({"content":form_text(&content,20_000)?,"feedback_type":kind,"contact":contact});
            let created: Created = account
                .authorized(
                    scope,
                    Method::POST,
                    Section::Feedback.route(),
                    Some(body),
                    LIMIT,
                )
                .await?;
            if created.id <= 0 {
                return Err(INVALID.into());
            }
            Ok(json!({"id":created.id.to_string()}))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quality_report_link_needs_a_terminal_ordinary_task_and_its_object_grant() {
        let mut task = json!({"can_view_report":true,"review_type":"quick","status":"success"});
        assert!(can_open_quality_report(&task));
        task["can_view_report"] = json!(false);
        assert!(!can_open_quality_report(&task));
        task["can_view_report"] = json!(true);
        task["status"] = json!("running");
        assert!(!can_open_quality_report(&task));
        task["status"] = json!("success");
        task["review_type"] = json!("sandbox_test");
        assert!(!can_open_quality_report(&task));
    }
    #[test]
    fn receipt_preserves_id_and_only_displays_contract_fields() {
        let row = project_row(
            Section::Issues,
            &json!({"id":9007199254740993_i64,"title":"A","description":"B","private":"omit"}),
            false,
        )
        .unwrap();
        assert_eq!(row["id"], "9007199254740993");
        assert!(!row.to_string().contains("omit"));
        assert!(project_row(Section::Projects, &json!({}), false).is_err());
    }
    #[test]
    fn paths_and_read_actions_are_bounded() {
        assert!(Section::Tickets.list(1).unwrap().ends_with("&scope=mine"));
        assert!(Section::Tasks.list(0).is_err());
        assert!(key("../me").is_err());
        assert!(key("00").is_err());
        let report = project_row(
            Section::Reports,
            &json!({"task_id":3,"can_view_report":true,"source":{"type":"pentest"}}),
            false,
        )
        .unwrap();
        assert_eq!(report["readable"], false);
        assert!(serde_json::from_value::<LibraryRequest>(
            json!({"action":"list","section":"projects","page":1,"url":"/api/admin"})
        )
        .is_err());
        assert!(serde_json::from_value::<LibraryRequest>(
            json!({"action":"list","section":"forum","page":1,"category":"tech","sort":"newest"})
        )
        .is_ok());
        assert!(serde_json::from_value::<LibraryRequest>(
            json!({"action":"pin_post","id":"12","pinned":true})
        )
        .is_ok());
        assert!(serde_json::from_value::<LibraryRequest>(
            json!({"action":"record_post_view","id":"12"})
        )
        .is_ok());
        let forum_row = project_row(
            Section::Forum,
            &json!({
                "id": 99,
                "title": "Rust 安全实践",
                "category": "tech",
                "author_name": "lijiadong",
                "view_count": 42,
                "reply_count": 3,
                "is_pinned": true,
                "content": "正文内容",
                "replies": [{"author_name": "admin", "content": "支持", "create_time": "2026-11-28T01:00:00Z"}]
            }),
            true,
        )
        .unwrap();
        assert_eq!(forum_row["category"], "tech");
        assert_eq!(forum_row["author"], "lijiadong");
        assert_eq!(forum_row["view_count"], 42);
        assert_eq!(forum_row["reply_count"], 3);
        assert_eq!(forum_row["is_pinned"], true);
        assert_eq!(forum_row["content"], "正文内容");
    }
}
