use reqwest::{Method, StatusCode};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::desktop_account::DesktopAccount;

const PATH: &str = "/api/desktop-report-hosting";
const PAGE_SIZE: u8 = 20;
const MAX_REPLY_BYTES: usize = 768 * 1024;
const MAX_WEB_ID: i64 = 9_007_199_254_740_991;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(super) struct Scope {
    #[serde(default, deserialize_with = "input_id")]
    enterprise_id: Option<i64>,
    #[serde(default, deserialize_with = "input_id")]
    project_id: Option<i64>,
}

impl Scope {
    fn validate(self) -> Result<(), String> {
        for identifier in [self.enterprise_id, self.project_id].into_iter().flatten() {
            valid_id(identifier)?;
        }
        if self.enterprise_id.is_some() && self.project_id.is_none() {
            return Err("请选择个人空间或企业项目。".into());
        }
        Ok(())
    }

    fn append(self, query: &mut Vec<(&'static str, String)>) {
        if let Some(id) = self.enterprise_id {
            query.push(("enterprise_id", id.to_string()));
        }
        if let Some(id) = self.project_id {
            query.push(("project_id", id.to_string()));
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum Request {
    Destinations { cursor: Option<String> },
    Projects { #[serde(default, deserialize_with = "input_id")] enterprise_id: Option<i64>, cursor: Option<String> },
    Reports { scope: Scope, cursor: Option<String> },
    Put { scope: Scope, report_key: Uuid },
    Read { scope: Scope, report_key: Uuid },
    Delete { scope: Scope, report_key: Uuid },
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Destination {
    enterprise_id: i64,
    name: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Project {
    project_id: i64,
    project_name: String,
    can_write: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Page<T> {
    items: Vec<T>,
    next_before_id: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Tier { Free, Reviewer, Enterprise }

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Quota {
    tier: Tier,
    byte_limit: u64,
    report_limit: u32,
    used_bytes: u64,
    used_reports: u32,
    can_write: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ReportPayload {
    title: String,
    findings: Vec<Finding>,
    summary: Summary,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Finding {
    rule_id: String,
    line: u32,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum Summary {
    Fixed {},
    Model {},
    Confirmed { text: String },
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Report {
    report_key: Uuid,
    scope_type: ScopeType,
    enterprise_id: Option<i64>,
    project_id: Option<i64>,
    title: String,
    byte_size: u32,
    sha256: String,
    created_at: String,
    can_delete: bool,
    #[serde(default)]
    payload: Option<ReportPayload>,
}

#[derive(Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
enum ScopeType { Personal, Enterprise }

impl Report {
    fn matches(&self, scope: Scope) -> bool {
        let scope_type = if scope.enterprise_id.is_some() { ScopeType::Enterprise } else { ScopeType::Personal };
        self.enterprise_id == scope.enterprise_id && self.project_id == scope.project_id
            && self.scope_type == scope_type && !self.report_key.is_nil()
            && self.sha256.len() == 64 && self.sha256.bytes().all(|byte| byte.is_ascii_hexdigit())
            && !self.title.trim().is_empty() && (1..=128 * 1024).contains(&self.byte_size)
            && self.payload.as_ref().is_none_or(|payload| payload.title == self.title)
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Reports {
    quota: Quota,
    items: Vec<Report>,
    next_before_id: Option<String>,
}

fn input_id<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<i64>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Input { Text(String), Number(i64) }
    let value = Option::<Input>::deserialize(d)?;
    match value {
        None => Ok(None),
        Some(Input::Number(n)) if (1..=MAX_WEB_ID).contains(&n) => Ok(Some(n)),
        Some(Input::Text(text)) => text.parse::<i64>().ok()
            .filter(|n| *n > 0 && n.to_string() == text).map(Some)
            .ok_or_else(|| serde::de::Error::custom("无效的托管范围")),
        _ => Err(serde::de::Error::custom("无效的托管范围")),
    }
}

fn web_identifiers(value: &mut serde_json::Value) {
    match value {
        serde_json::Value::Array(items) => items.iter_mut().for_each(web_identifiers),
        serde_json::Value::Object(fields) => {
            for (key, value) in fields {
                if matches!(key.as_str(), "project_id" | "enterprise_id") {
                    if let Some(n) = value.as_i64() { *value = serde_json::Value::String(n.to_string()); }
                } else if key == "items" { web_identifiers(value); }
            }
        }
        _ => {}
    }
}

fn valid_id(value: i64) -> Result<(), String> {
    (value > 0).then_some(()).ok_or_else(|| "托管范围无法核对。".into())
}

fn check_page(count: usize, cursor: Option<&str>) -> Result<(), String> {
    if count > usize::from(PAGE_SIZE) || cursor.is_some_and(|value| {
        value.is_empty() || value.len() > 19 || value.bytes().any(|byte| !byte.is_ascii_digit())
            || value.parse::<i64>().map_or(true, |id| id <= 0 || id.to_string() != value)
    }) {
        return Err("托管分页无法核对。".into());
    }
    Ok(())
}

impl Request {
    pub(super) fn upload_key(&self) -> Option<Uuid> {
        match self {
            Self::Put { report_key, .. } => Some(*report_key),
            _ => None,
        }
    }

    fn endpoint(&self) -> Result<(Method, String), String> {
        let mut query = Vec::new();
        let page = |query: &mut Vec<(&'static str, String)>, cursor: Option<&str>| {
            check_page(0, cursor)?;
            query.push(("limit", PAGE_SIZE.to_string()));
            if let Some(cursor) = cursor {
                query.push(("before_id", cursor.to_owned()));
            }
            Ok::<_, String>(())
        };
        let (method, route) = match self {
            Self::Destinations { cursor } => {
                check_page(0, cursor.as_deref())?;
                return Ok((Method::GET, "/api/enterprises/mine".into()));
            }
            Self::Projects { enterprise_id, cursor } => {
                if let Some(id) = enterprise_id {
                    valid_id(*id)?;
                    query.push(("enterprise_id", id.to_string()));
                }
                page(&mut query, cursor.as_deref())?;
                (Method::GET, "projects".into())
            }
            Self::Reports { scope, cursor } => {
                scope.validate()?;
                scope.append(&mut query);
                page(&mut query, cursor.as_deref())?;
                (Method::GET, "reports".into())
            }
            Self::Put { scope, report_key } | Self::Read { scope, report_key }
                | Self::Delete { scope, report_key } => {
                scope.validate()?;
                if report_key.is_nil() {
                    return Err("报告编号无法核对。".into());
                }
                scope.append(&mut query);
                let method = match self {
                    Self::Put { .. } => Method::PUT,
                    Self::Delete { .. } => Method::DELETE,
                    _ => Method::GET,
                };
                (method, format!("reports/{report_key}"))
            }
        };
        let mut endpoint = format!("{PATH}/{route}");
        if !query.is_empty() {
            endpoint.push('?');
            endpoint.push_str(&query.into_iter().map(|(key,value)| format!("{key}={value}")).collect::<Vec<_>>().join("&"));
        }
        Ok((method, endpoint))
    }

    pub(super) async fn execute(
        self, account: &DesktopAccount, account_scope: &str, payload: Option<ReportPayload>,
    ) -> Result<serde_json::Value, String> {
        use serde_json::{json, Value};
        if self.upload_key().is_some() != payload.is_some() {
            return Err("无法核对本机报告。".into());
        }
        let (method, path) = self.endpoint()?;
        let body = if let Some(report) = payload {
            if !matches!(report.summary, Summary::Fixed {} | Summary::Model {}) {
                return Err("仅支持本机精简报告。".into());
            }
            Some(serde_json::to_value(report).map_err(|_| "无法核对本机报告。")?)
        } else { None };
        let _gate = if method != Method::GET { Some(account.identity_gate.lock().await) } else { None };
        let mut value: Value;
        if let Self::Destinations {cursor} = &self {
            #[derive(Deserialize)]
            struct Company { id: i64, name: String }
            let mut companies: Vec<Company> = account.authorized(account_scope,Method::GET,
                &path,None,4 * 1024 * 1024).await?;
            let before = cursor.as_ref().map(|v|v.parse::<i64>()).transpose().map_err(|_|"托管分页无法核对。")?;
            companies.retain(|company| before.is_none_or(|n| company.id < n));
            companies.sort_by(|a,b| b.id.cmp(&a.id));
            let more = companies.len() > usize::from(PAGE_SIZE);
            companies.truncate(usize::from(PAGE_SIZE));
            let next = if more { companies.last().map(|c| c.id.to_string()) } else { None };
            value = json!({"items":companies.iter().map(|c|json!({"enterprise_id":c.id,"name":c.name})).collect::<Vec<_>>(),"next_before_id":next});
        } else {
            let expected_payload = body.clone();
            value = match account.authorized_status(account_scope,method,&path,body,MAX_REPLY_BYTES).await {
                Ok(data) => data,
                Err((StatusCode::NOT_FOUND,_)) if matches!(self, Self::Read {..}) => return Ok(Value::Null),
                Err((StatusCode::GONE,_)) if self.upload_key().is_some() => return Err("此报告已移除，请重新审查生成新报告。".into()),
                Err((StatusCode::CONFLICT,_)) => return Err("托管范围或额度已变更，请刷新后重试。".into()),
                Err((StatusCode::FORBIDDEN,_)) => return Err("没有此范围的托管权限。".into()),
                Err((_,message)) => return Err(message),
            };
            if expected_payload.as_ref().is_some_and(|expected| value.get("payload") != Some(expected)) {
                return Err("托管回执与本机报告不一致。".into());
            }
            if let Self::Reports { scope,.. } = &self {
                #[derive(Deserialize)]
                #[serde(deny_unknown_fields)]
                struct ReportPage { items: Vec<Report>, next_before_id: Option<String> }
                let page: ReportPage = serde_json::from_value(value).map_err(|_| "托管回执无法核对。")?;
                let quota_path = match scope.enterprise_id {
                    Some(id) => format!("{PATH}/quota?enterprise_id={id}"),
                    None => format!("{PATH}/quota"),
                };
                let quota: Quota = account.authorized(account_scope,Method::GET,&quota_path,None,16 * 1024).await?;
                value = json!({"items":page.items,"next_before_id":page.next_before_id,"quota":quota});
            }
        }
        let mut reply = self.validate_reply(value)?;
        web_identifiers(&mut reply);
        Ok(reply)
    }

    fn validate_reply(self, data: serde_json::Value) -> Result<serde_json::Value, String> {
        fn typed<T: serde::de::DeserializeOwned>(
            data: &serde_json::Value, check: impl FnOnce(T) -> Result<(), String>,
        ) -> Result<(), String> {
            check(serde_json::from_value(data.clone()).map_err(|_| "托管回执无法核对。".to_owned())?)
        }
        match self {
            Self::Destinations { .. } => typed(&data, |page: Page<Destination>| {
                check_page(page.items.len(), page.next_before_id.as_deref())?;
                page.items.iter().try_for_each(|item| valid_id(item.enterprise_id))
            })?,
            Self::Projects { .. } => typed(&data, |page: Page<Project>| {
                check_page(page.items.len(), page.next_before_id.as_deref())?;
                page.items.iter().try_for_each(|item| valid_id(item.project_id))
            })?,
            Self::Reports { scope, .. } => typed(&data, |page: Reports| {
                check_page(page.items.len(), page.next_before_id.as_deref())?;
                if page.quota.can_write && (page.quota.used_bytes >= page.quota.byte_limit
                    || page.quota.used_reports >= page.quota.report_limit) {
                    return Err("托管额度回执无法核对。".into());
                }
                if page.items.iter().all(|item| item.matches(scope) && item.payload.is_none()) {
                    Ok(())
                } else {
                    Err("托管回执无法核对。".into())
                }
            })?,
            Self::Put { scope, report_key } | Self::Read { scope, report_key } =>
                typed(&data, |item: Report| {
                    if item.report_key == report_key && item.matches(scope) && item.payload.is_some() {
                        Ok(())
                    } else {
                        Err("托管回执无法核对。".into())
                    }
                })?,
            Self::Delete { .. } if data.is_null() => {}
            Self::Delete { .. } => return Err("托管回执无法核对。".into()),
        }
        Ok(data)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fixes_the_host_and_rejects_invalid_scope_and_cursor() {
        let request = |scope, cursor| Request::Reports { scope, cursor };
        let personal = Scope { enterprise_id: None, project_id: None };
        assert_eq!(
            request(personal, Some("101".into())).endpoint().unwrap().1.as_str(),
            format!("{PATH}/reports?limit=20&before_id=101"),
        );
        assert!(request(personal, Some("1&enterprise_id=7".into())).endpoint().is_err());
        assert!(request(Scope { enterprise_id: Some(2), project_id: None }, None).endpoint().is_err());
        assert!(request(Scope { enterprise_id: None, project_id: Some(-1) }, None).endpoint().is_err());
    }

    #[test]
    fn account_projects_and_cloud_identifiers_round_trip_without_precision_loss() {
        use serde_json::json;
        let incoming = json!({"action":"reports","scope":{"enterprise_id":null,
            "project_id":"9007199254740993"},"cursor":null});
        let request: Request = serde_json::from_value(incoming).unwrap();
        assert_eq!(request.endpoint().unwrap().1, "/api/desktop-report-hosting/reports?project_id=9007199254740993&limit=20");
        let mut reply = json!({"items":[{"project_id":9007199254740993_i64}]});
        web_identifiers(&mut reply);
        assert_eq!(reply["items"][0]["project_id"],"9007199254740993");
        let unsafe_number = json!({"action":"projects","enterprise_id":9007199254740993_i64});
        assert!(serde_json::from_value::<Request>(unsafe_number).is_err());
        assert_eq!(Request::Destinations {cursor:None}.endpoint().unwrap().1,"/api/enterprises/mine");
    }

    #[test]
    fn disallows_arbitrary_payload_and_rejects_another_destination_receipt() {
        let id = Uuid::new_v4();
        let scope = Scope { enterprise_id: Some(2), project_id: Some(8) };
        assert!(serde_json::from_value::<Request>(serde_json::json!({
            "action": "put", "scope": scope, "report_key": id, "payload": {"source": "test"}
        })).is_err());
        assert!(Request::Read { scope, report_key: id }.validate_reply(serde_json::json!({
            "scope_type": "enterprise", "enterprise_id": 2, "project_id": 9, "report_key": id,
            "title": "本机规则报告", "byte_size": 100, "sha256": "a".repeat(64),
            "created_at": "2026-11-20T00:00:00Z", "can_delete": false,
            "payload": {"title": "本机规则报告", "findings": [], "summary": {"kind": "fixed"}}
        })).is_err());
    }
}
