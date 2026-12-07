use super::{desktop_account::DesktopAccount, desktop_library::access};
use reqwest::{Method, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;

const LIMIT: usize = 8 * 1024 * 1024;
const INVALID: &str = "问题记录或查询条件无效。";

#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
pub(crate) struct Filters {
    project: Option<String>,
    severity: String,
    issue_type: String,
    status: String,
    keyword: String,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Status {
    Fixed,
    Ignored,
    PendingReview,
    Unfixed,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Request {
    Access,
    Projects {
        page: u32,
    },
    List {
        filters: Filters,
        page: u32,
        page_size: u32,
    },
    Detail {
        id: String,
    },
    SetStatus {
        id: String,
        status: Status,
    },
    BatchFixed {
        ids: Vec<String>,
        confirmed: bool,
    },
    BatchStatus {
        ids: Vec<String>,
        status: Status,
        confirmed: bool,
    },
}
fn number(id: &str) -> Result<u64, String> {
    id.parse::<i64>()
        .ok()
        .filter(|n| *n > 0 && n.to_string() == id)
        .map(|n| n as u64)
        .ok_or_else(|| INVALID.into())
}
fn page_no(page: u32) -> Result<u32, String> {
    if (1..=1_000_000).contains(&page) {
        Ok(page)
    } else {
        Err(INVALID.into())
    }
}
impl Filters {
    fn path(&self, page: u32, page_size: u32) -> Result<String, String> {
        let page = page_no(page)?;
        if ![20, 50, 100].contains(&page_size)
            || self.keyword.chars().count() > 240
            || !["", "严重", "高", "中", "低"].contains(&self.severity.as_str())
            || ![
                "",
                "代码规范",
                "潜在Bug",
                "安全漏洞",
                "性能问题",
                "异常处理",
                "命名规范",
                "可维护性",
                "注释完整性",
            ]
            .contains(&self.issue_type.as_str())
            || ![
                "",
                "active",
                "all",
                "unfixed",
                "fixed",
                "pending_review",
                "ignored",
            ]
            .contains(&self.status.as_str())
        {
            return Err(INVALID.into());
        }
        let mut url = Url::parse("https://localhost/api/issues").map_err(|_| INVALID)?;
        {
            let mut pairs = url.query_pairs_mut();
            pairs
                .append_pair("page", &page.to_string())
                .append_pair("page_size", &page_size.to_string());
            if let Some(id) = &self.project {
                number(id)?;
                pairs.append_pair("project_id", id);
            }
            for (key, value) in [
                ("severity", &self.severity),
                ("issue_type", &self.issue_type),
                ("keyword", &self.keyword),
                ("status", &self.status),
            ] {
                if !value.is_empty() && !(key == "status" && value == "active") {
                    pairs.append_pair(key, value);
                }
            }
        }
        Ok(format!("/api/issues?{}", url.query().ok_or(INVALID)?))
    }
}
#[derive(Deserialize)]
struct Page<T> {
    items: Vec<T>,
    pages: u64,
    total: u64,
    page: u32,
}
#[derive(Deserialize)]
struct Project {
    id: u64,
    #[serde(rename = "project_name")]
    name: String,
}
#[derive(Deserialize)]
struct Issue {
    id: u64,
    task_id: u64,
    title: Option<String>,
    status: String,
    description: String,
    severity: String,
    issue_type: String,
    can_handle: bool,
    project_name: Option<String>,
    file_name: Option<String>,
    line_number: Option<i64>,
    suggestion: Option<String>,
    handled_by: Option<u64>,
    handled_at: Option<String>,
}
impl Issue {
    fn display(self) -> Result<Value, String> {
        if self.id == 0 || self.task_id == 0 {
            return Err(INVALID.into());
        }
        Ok(
            json!({"id":self.id.to_string(),"task":self.task_id.to_string(),"title":self.title,
            "status":self.status,"description":self.description,"severity":self.severity,"issue_type":self.issue_type,
            "can_handle":self.can_handle,"project":self.project_name,"file":self.file_name,"line":self.line_number,
            "suggestion":self.suggestion,"handled_by":self.handled_by.map(|id|id.to_string()),"handled_at":self.handled_at}),
        )
    }
}
impl Request {
    pub(crate) async fn run(self, account: &DesktopAccount, scope: &str) -> Result<Value, String> {
        match self {
            Self::Access => {
                let rights = access(account, scope).await?;
                if !rights.permits_section("/issues", "issue:view") {
                    return Err("此账号不能查看问题。".into());
                }
                Ok(
                    json!({"handle":rights.permits_section("/issues","issue:handle"),"batch":rights.permits_section("/issues","issue:batch"),
                    "projects":rights.permits_section("/projects","project:view")}),
                )
            }
            Self::Projects { page } => {
                let path = format!("/api/projects?page={}&page_size=50", page_no(page)?);
                let data: Page<Project> = account
                    .authorized(scope, Method::GET, &path, None, LIMIT)
                    .await?;
                if data.page != page || data.items.len() > 50 {
                    return Err(INVALID.into());
                }
                Ok(
                    json!({"pages":data.pages,"items":data.items.into_iter().map(|p|json!({"id":p.id.to_string(),"name":p.name})).collect::<Vec<_>>()}),
                )
            }
            Self::List {
                filters,
                page,
                page_size,
            } => {
                let path = filters.path(page, page_size)?;
                let data: Page<Issue> = account
                    .authorized(scope, Method::GET, &path, None, LIMIT)
                    .await?;
                if data.page != page || data.items.len() > page_size as usize {
                    return Err(INVALID.into());
                }
                Ok(
                    json!({"total":data.total.to_string(),"pages":data.pages,"items":data.items.into_iter().map(Issue::display).collect::<Result<Vec<_>,_>>()?}),
                )
            }
            Self::Detail { id } => {
                let expected = number(&id)?;
                let result: Issue = account
                    .authorized(
                        scope,
                        Method::GET,
                        &format!("/api/issues/{expected}"),
                        None,
                        LIMIT,
                    )
                    .await?;
                if result.id != expected {
                    return Err(INVALID.into());
                }
                result.display()
            }
            Self::SetStatus { id, status } => {
                let path = format!("/api/issues/{}/status", number(&id)?);
                let _: () = account
                    .authorized(
                        scope,
                        Method::PUT,
                        &path,
                        Some(json!({"status":status})),
                        LIMIT,
                    )
                    .await?;
                Ok(Value::Null)
            }
            Self::BatchFixed { ids, confirmed } => {
                Self::batch_update(account, scope, ids, Status::Fixed, confirmed).await
            }
            Self::BatchStatus { ids, status, confirmed } => {
                Self::batch_update(account, scope, ids, status, confirmed).await
            }
        }
    }

    async fn batch_update(
        account: &DesktopAccount,
        scope: &str,
        ids: Vec<String>,
        status: Status,
        confirmed: bool,
    ) -> Result<Value, String> {
        if !confirmed || ids.is_empty() || ids.len() > 100 {
            return Err(INVALID.into());
        }
        let ids = ids
            .iter()
            .map(|id| number(id))
            .collect::<Result<Vec<_>, _>>()?;
        if ids.iter().collect::<HashSet<_>>().len() != ids.len() {
            return Err(INVALID.into());
        }
        let _: () = account
            .authorized(
                scope,
                Method::POST,
                "/api/issues/batch-status",
                Some(json!({"status": status, "ids": ids})),
                LIMIT,
            )
            .await?;
        Ok(Value::Null)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn filters_escape_values_and_keep_default_active() {
        let f = Filters {
            keyword: "&status=all".into(),
            project: Some("9007199254740995".into()),
            ..Default::default()
        };
        let path = f.path(2, 50).unwrap();
        assert!(
            path.contains("keyword=%26status%3Dall")
                && path.contains("project_id=9007199254740995")
        );
        assert!(!path.contains("&status="));
        assert!(f.path(0, 20).is_err() && f.path(1, 500).is_err());
        assert!(number("../2").is_err());
    }

    #[test]
    fn batch_status_accepts_known_statuses_and_rejects_unknown() {
        assert!(serde_json::from_str::<Request>(
            r#"{"action":"batch_status","ids":["1","2"],"status":"ignored","confirmed":true}"#
        ).is_ok());
        assert!(serde_json::from_str::<Request>(
            r#"{"action":"batch_status","ids":["1"],"status":"bogus","confirmed":true}"#
        ).is_err());
    }
}
