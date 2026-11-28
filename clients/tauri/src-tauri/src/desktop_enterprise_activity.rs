use reqwest::{header, Client, StatusCode, Url};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::desktop_device::{read_reply_body, RequestFailure, ORIGIN};
use super::desktop_enterprise_directory::{identifier, PAIRING_LOST};

const PREFIX: &str = "/api/desktop-devices/enterprises";
const PAGE_SIZE: usize = 20;
const MAX_PAGE: u32 = 1_000_000;
const MAX_REPLY_BYTES: usize = 32 * 1024;
const INVALID_SCOPE: &str = "项目活动范围无效。";
const INVALID_REPLY: &str = "无法核对项目活动回执。";
const UNAVAILABLE: &str = "暂时无法读取项目活动，请重试。";

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum Request {
    Project {
        enterprise_id: String,
        project_id: String,
    },
    Tasks {
        enterprise_id: String,
        project_id: String,
        page: u32,
    },
    Task {
        enterprise_id: String,
        project_id: String,
        task_id: String,
    },
    Reports {
        enterprise_id: String,
        project_id: String,
        page: u32,
    },
    Report {
        enterprise_id: String,
        project_id: String,
        task_id: String,
    },
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Activity {
    device_id: Uuid,
    account_id: String,
    enterprise_id: String,
    project_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    project: Option<Project>,
    #[serde(skip_serializing_if = "Option::is_none")]
    items: Option<Vec<ReviewRow>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    page: Option<u32>,
    // A null cursor explicitly denotes the last list page.
    next_page: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    task: Option<ReviewDetail>,
    #[serde(skip_serializing_if = "Option::is_none")]
    report: Option<ReviewDetail>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Project {
    id: String,
    name: String,
    status: String,
    role: ProjectRole,
    description: Option<String>,
    language: Option<String>,
    can_view_tasks: bool,
    can_view_reports: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum ProjectRole {
    Admin,
    Leader,
    Editor,
    Reviewer,
    Viewer,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ReviewRow {
    id: String,
    name: String,
    status: String,
    review_type: Option<String>,
    created_at: Option<String>,
    total_issues: Option<u32>,
    score: Option<u8>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ReviewDetail {
    id: String,
    name: String,
    status: String,
    review_type: Option<String>,
    created_at: Option<String>,
    total_issues: Option<u32>,
    score: Option<u8>,
    total_files: Option<u32>,
    processed_files: Option<u32>,
    duration_ms: Option<u64>,
    summary: Option<String>,
    severity: Option<Severity>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Severity {
    severe: u32,
    high: u32,
    medium: u32,
    low: u32,
}

impl Request {
    fn scope(&self) -> (&str, &str) {
        match self {
            Self::Project {
                enterprise_id,
                project_id,
            }
            | Self::Tasks {
                enterprise_id,
                project_id,
                ..
            }
            | Self::Task {
                enterprise_id,
                project_id,
                ..
            }
            | Self::Reports {
                enterprise_id,
                project_id,
                ..
            }
            | Self::Report {
                enterprise_id,
                project_id,
                ..
            } => (enterprise_id, project_id),
        }
    }

    fn url(&self) -> Result<Url, String> {
        let (enterprise, project) = self.scope();
        identifier(enterprise).ok_or(INVALID_SCOPE)?;
        identifier(project).ok_or(INVALID_SCOPE)?;
        let mut url = Url::parse(&format!("{ORIGIN}{PREFIX}/{enterprise}/projects/{project}"))
            .map_err(|_| INVALID_SCOPE)?;
        let (collection, detail, page) = match self {
            Self::Project { .. } => return Ok(url),
            Self::Tasks { page, .. } => ("tasks", None, Some(*page)),
            Self::Task { task_id, .. } => ("tasks", Some(task_id.as_str()), None),
            Self::Reports { page, .. } => ("reports", None, Some(*page)),
            Self::Report { task_id, .. } => ("reports", Some(task_id.as_str()), None),
        };
        {
            let mut segments = url.path_segments_mut().map_err(|_| INVALID_SCOPE)?;
            segments.push(collection);
            if let Some(id) = detail {
                identifier(id).ok_or(INVALID_SCOPE)?;
                segments.push(id);
            }
        }
        if let Some(page) = page {
            if !(1..=MAX_PAGE).contains(&page) {
                return Err(INVALID_SCOPE.into());
            }
            url.query_pairs_mut()
                .append_pair("page", &page.to_string())
                .append_pair("limit", &PAGE_SIZE.to_string());
        }
        Ok(url)
    }

    pub(super) async fn execute(
        self,
        client: &Client,
        proof: header::HeaderValue,
        expected_device: Uuid,
        expected_account: &str,
    ) -> Result<Activity, String> {
        if identifier(expected_account).is_none() || expected_device.is_nil() {
            return Err(INVALID_SCOPE.into());
        }
        let response = client
            .get(self.url()?)
            .header(header::AUTHORIZATION, proof)
            .send()
            .await
            .map_err(|_| UNAVAILABLE)?;
        if let Some(problem) = status_error(response.status()) {
            return Err(problem.into());
        }
        let activity: Activity =
            read_reply_body(response, MAX_REPLY_BYTES)
                .await
                .map_err(|failure| match failure {
                    RequestFailure::InvalidReply => INVALID_REPLY,
                    _ => UNAVAILABLE,
                })?;
        if !activity.matches(&self, expected_device, expected_account) {
            return Err(INVALID_REPLY.into());
        }
        Ok(activity)
    }
}

fn status_error(status: StatusCode) -> Option<&'static str> {
    match status {
        StatusCode::OK => None,
        StatusCode::UNAUTHORIZED => Some(PAIRING_LOST),
        StatusCode::FORBIDDEN => Some("当前企业项目权限已变化。"),
        StatusCode::NOT_FOUND | StatusCode::GONE => Some("当前记录不可用，请返回列表。"),
        StatusCode::METHOD_NOT_ALLOWED => Some("当前主站暂未提供项目活动。"),
        StatusCode::TOO_MANY_REQUESTS => Some("请求过于频繁，请稍后重试。"),
        _ => Some(UNAVAILABLE),
    }
}

impl Activity {
    fn matches(&self, request: &Request, device: Uuid, account: &str) -> bool {
        let (enterprise, project) = request.scope();
        if self.device_id != device
            || self.account_id != account
            || self.enterprise_id != enterprise
            || self.project_id != project
        {
            return false;
        }
        match (
            request,
            &self.project,
            &self.items,
            &self.task,
            &self.report,
        ) {
            (Request::Project { .. }, Some(details), None, None, None) => {
                self.without_page() && details.valid(project)
            }
            (
                Request::Tasks { page, .. } | Request::Reports { page, .. },
                None,
                Some(items),
                None,
                None,
            ) => self.valid_page(*page, items),
            (Request::Task { task_id, .. }, None, None, Some(details), None) => {
                self.without_page() && details.valid(task_id, false)
            }
            (Request::Report { task_id, .. }, None, None, None, Some(details)) => {
                self.without_page() && details.valid(task_id, true)
            }
            _ => false,
        }
    }

    fn without_page(&self) -> bool {
        self.page.is_none() && self.next_page.is_none()
    }

    fn valid_page(&self, requested: u32, rows: &[ReviewRow]) -> bool {
        if self.page != Some(requested) || rows.len() > PAGE_SIZE {
            return false;
        }
        let mut seen = std::collections::HashSet::with_capacity(rows.len());
        rows.iter()
            .all(|row| row.valid() && seen.insert(row.id.as_str()))
            && self.next_page.is_none_or(|next| {
                rows.len() == PAGE_SIZE && requested < MAX_PAGE && requested + 1 == next
            })
    }
}

impl Project {
    fn valid(&self, id: &str) -> bool {
        self.id == id
            && valid_name(&self.name)
            && valid_code(&self.status, 20)
            && !matches!(self.status.as_str(), "deleted" | "quarantined")
            && self
                .description
                .as_deref()
                .is_none_or(|value| valid_text(value, 500))
            && self
                .language
                .as_deref()
                .is_none_or(|value| valid_text(value, 50))
    }
}

impl ReviewRow {
    fn valid(&self) -> bool {
        identifier(&self.id).is_some()
            && valid_review(
                &self.name,
                &self.status,
                self.review_type.as_deref(),
                self.created_at.as_deref(),
                self.score,
            )
    }
}

impl ReviewDetail {
    fn valid(&self, id: &str, report: bool) -> bool {
        self.id == id
            && valid_review(
                &self.name,
                &self.status,
                self.review_type.as_deref(),
                self.created_at.as_deref(),
                self.score,
            )
            && if report {
                self.severity.is_some()
                    && self
                        .summary
                        .as_deref()
                        .is_none_or(|value| valid_text(value, 1500))
            } else {
                self.severity.is_none() && self.summary.is_none()
            }
    }
}

fn valid_review(
    name: &str,
    status: &str,
    kind: Option<&str>,
    created: Option<&str>,
    score: Option<u8>,
) -> bool {
    valid_name(name)
        && valid_code(status, 20)
        && status != "deleted"
        && kind.is_none_or(|value| valid_code(value, 50))
        && created.is_none_or(|value| {
            (20..=35).contains(&value.len())
                && value.contains('T')
                && value
                    .bytes()
                    .all(|byte| byte.is_ascii_digit() || b"TZ-:+.".contains(&byte))
        })
        && score.is_none_or(|value| value <= 100)
}

fn valid_code(value: &str, max: usize) -> bool {
    (1..=max).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_')
}

fn valid_name(value: &str) -> bool {
    !value.trim().is_empty() && valid_text(value, 120)
}

fn valid_text(value: &str, max: usize) -> bool {
    value.chars().count() <= max && !value.chars().any(char::is_control)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    const ACCOUNT: &str = "9007199254740993";
    const ENTERPRISE: &str = "9007199254740995";
    const PROJECT: &str = "9007199254740997";
    const TASK: &str = "9007199254740999";

    fn decode(input: Value) -> Request {
        serde_json::from_value(input).unwrap()
    }

    fn envelope(device: Uuid) -> Value {
        json!({"device_id": device, "account_id": ACCOUNT, "enterprise_id": ENTERPRISE,
               "project_id": PROJECT})
    }

    fn request(action: &str) -> Value {
        json!({"action": action, "enterprise_id": ENTERPRISE, "project_id": PROJECT})
    }

    fn row(id: &str) -> Value {
        json!({"id": id, "name":"Prism QA review", "status":"success", "review_type":"standard",
               "created_at":"2026-11-20T00:00:00Z", "total_issues":4, "score":92})
    }

    fn detail(id: &str) -> Value {
        let mut item = row(id);
        item["total_files"] = json!(7);
        item["processed_files"] = json!(7);
        item["duration_ms"] = json!(1510);
        item
    }

    #[test]
    fn routes_are_fixed_reads_scoped_to_exact_ids() {
        let mut input = request("report");
        input["task_id"] = json!(TASK);
        assert_eq!(
            decode(input.clone()).url().unwrap().as_str(),
            format!("{ORIGIN}{PREFIX}/{ENTERPRISE}/projects/{PROJECT}/reports/{TASK}")
        );
        for invalid in ["0", "01", "../reports", "9?scope=7", "9223372036854775808"] {
            input["task_id"] = json!(invalid);
            assert!(decode(input.clone()).url().is_err());
        }
        input["account_id"] = json!(ACCOUNT);
        assert!(serde_json::from_value::<Request>(input).is_err());

        let mut list = request("tasks");
        list["page"] = json!(4);
        assert!(decode(list.clone())
            .url()
            .unwrap()
            .as_str()
            .ends_with("/tasks?page=4&limit=20"));
        for page in [0, MAX_PAGE + 1] {
            list["page"] = json!(page);
            assert!(decode(list.clone()).url().is_err());
        }
    }

    #[test]
    fn content_is_bound_to_project_account_device_and_record() {
        let device = Uuid::new_v4();
        let mut input = request("report");
        input["task_id"] = json!(TASK);
        let request = decode(input);
        let mut message = envelope(device);
        message["report"] = detail(TASK);
        message["report"]["summary"] = json!("Prism QA 记录");
        message["report"]["severity"] = json!({"severe":0,"high":1,"medium":2,"low":1});
        let activity: Activity = serde_json::from_value(message.clone()).unwrap();
        assert!(activity.matches(&request, device, ACCOUNT));
        assert!(!activity.matches(&request, Uuid::new_v4(), ACCOUNT));
        assert!(!activity.matches(&request, device, "9007199254740992"));
        let mut wrong_project = message.clone();
        wrong_project["project_id"] = json!("9007199254740996");
        assert!(!serde_json::from_value::<Activity>(wrong_project)
            .unwrap()
            .matches(&request, device, ACCOUNT));
        let mut wrong_task = message.clone();
        wrong_task["report"]["id"] = json!("9007199254740988");
        assert!(!serde_json::from_value::<Activity>(wrong_task)
            .unwrap()
            .matches(&request, device, ACCOUNT));
        message["report"]["raw_markdown"] = json!("should never reach the workspace");
        assert!(serde_json::from_value::<Activity>(message).is_err());
    }

    #[test]
    fn pagination_validates_current_page_duplicate_rows_and_next_page() {
        let device = Uuid::new_v4();
        let mut input = request("tasks");
        input["page"] = json!(1);
        let request = decode(input);
        let mut message = envelope(device);
        message["items"] = json!((1..=20).map(|id| row(&id.to_string())).collect::<Vec<_>>());
        message["page"] = json!(1);
        message["next_page"] = json!(2);
        assert!(serde_json::from_value::<Activity>(message.clone())
            .unwrap()
            .matches(&request, device, ACCOUNT));
        let mut duplicate = message.clone();
        duplicate["items"][1]["id"] = json!("1");
        assert!(!serde_json::from_value::<Activity>(duplicate)
            .unwrap()
            .matches(&request, device, ACCOUNT));
        message["next_page"] = json!(3);
        assert!(!serde_json::from_value::<Activity>(message)
            .unwrap()
            .matches(&request, device, ACCOUNT));
    }

    #[test]
    fn revoked_access_and_transient_failure_have_distinct_recovery() {
        assert_eq!(status_error(StatusCode::UNAUTHORIZED), Some(PAIRING_LOST));
        assert_eq!(
            status_error(StatusCode::FORBIDDEN),
            Some("当前企业项目权限已变化。")
        );
        assert_eq!(
            status_error(StatusCode::NOT_FOUND),
            Some("当前记录不可用，请返回列表。")
        );
        assert_eq!(
            status_error(StatusCode::METHOD_NOT_ALLOWED),
            Some("当前主站暂未提供项目活动。")
        );
        assert_eq!(
            status_error(StatusCode::SERVICE_UNAVAILABLE),
            Some(UNAVAILABLE)
        );
    }
}
