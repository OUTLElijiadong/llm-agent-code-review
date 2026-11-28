use reqwest::{header, Client, StatusCode, Url};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::desktop_device::{read_reply_body, RequestFailure, ORIGIN};

const PATH: &str = "/api/desktop-devices/enterprises";
const PAGE_SIZE: usize = 20;
const MAX_REPLY_BYTES: usize = 32 * 1024;
pub(super) const PAIRING_LOST: &str = "设备配对已失效。";
const UNSUPPORTED: &str = "当前主站暂未提供企业目录。";
const REVOKED_ACCESS: &str = "当前企业项目权限已变化。";
const FORBIDDEN: &str = "没有访问企业目录的权限。";
const RATE_LIMITED: &str = "请求过于频繁，请稍后重试。";
const UNAVAILABLE: &str = "暂时无法读取企业目录，请重试。";
const INVALID_REPLY: &str = "无法核对企业目录回执。";
const INVALID_SCOPE: &str = "企业目录范围无效。";

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum Request {
    Enterprises {
        after_id: Option<String>,
    },
    Projects {
        enterprise_id: String,
        after_id: Option<String>,
    },
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct DirectoryPage {
    device_id: Uuid,
    account_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    enterprise_id: Option<String>,
    items: Vec<DirectoryItem>,
    next_after_id: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct DirectoryItem {
    id: String,
    name: String,
    status: String,
    role: Role,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Role {
    Owner,
    Admin,
    Member,
    Leader,
    Editor,
    Reviewer,
    Viewer,
}

impl Request {
    fn scope(&self) -> (Option<&str>, Option<&str>) {
        match self {
            Self::Enterprises { after_id } => (None, after_id.as_deref()),
            Self::Projects {
                enterprise_id,
                after_id,
            } => (Some(enterprise_id), after_id.as_deref()),
        }
    }

    fn url(&self) -> Result<Url, String> {
        let (enterprise, after) = self.scope();
        let path = match enterprise {
            None => PATH.to_owned(),
            Some(id) if identifier(id).is_some() => format!("{PATH}/{id}/projects"),
            _ => return Err(INVALID_SCOPE.into()),
        };
        let mut url = Url::parse(&format!("{ORIGIN}{path}")).map_err(|_| INVALID_SCOPE)?;
        url.query_pairs_mut()
            .append_pair("limit", &PAGE_SIZE.to_string());
        if let Some(after) = after {
            identifier(after).ok_or(INVALID_SCOPE)?;
            url.query_pairs_mut().append_pair("after_id", after);
        }
        Ok(url)
    }

    fn status_error(&self, status: StatusCode) -> Option<&'static str> {
        let projects = matches!(self, Self::Projects { .. });
        match status {
            StatusCode::OK => None,
            StatusCode::UNAUTHORIZED => Some(PAIRING_LOST),
            StatusCode::METHOD_NOT_ALLOWED => Some(UNSUPPORTED),
            StatusCode::FORBIDDEN if !projects => Some(FORBIDDEN),
            StatusCode::NOT_FOUND if !projects => Some(UNSUPPORTED),
            StatusCode::FORBIDDEN | StatusCode::NOT_FOUND | StatusCode::GONE => {
                Some(REVOKED_ACCESS)
            }
            StatusCode::TOO_MANY_REQUESTS => Some(RATE_LIMITED),
            _ => Some(UNAVAILABLE),
        }
    }

    pub(super) async fn execute(
        self,
        client: &Client,
        proof: header::HeaderValue,
        expected_device: Uuid,
        expected_account: &str,
    ) -> Result<DirectoryPage, String> {
        if identifier(expected_account).is_none() || expected_device.is_nil() {
            return Err(INVALID_SCOPE.into());
        }
        let response = client
            .get(self.url()?)
            .header(header::AUTHORIZATION, proof)
            .send()
            .await
            .map_err(|_| UNAVAILABLE)?;
        if let Some(problem) = self.status_error(response.status()) {
            return Err(problem.into());
        }
        let page: DirectoryPage =
            read_reply_body(response, MAX_REPLY_BYTES)
                .await
                .map_err(|problem| match problem {
                    RequestFailure::InvalidReply => INVALID_REPLY,
                    _ => UNAVAILABLE,
                })?;
        if !page.matches(&self, expected_device, expected_account) {
            return Err(INVALID_REPLY.into());
        }
        Ok(page)
    }
}

impl DirectoryPage {
    fn matches(&self, request: &Request, device: Uuid, account: &str) -> bool {
        let (enterprise, after) = request.scope();
        if self.device_id != device
            || self.account_id != account
            || self.enterprise_id.as_deref() != enterprise
            || self.items.len() > PAGE_SIZE
        {
            return false;
        }
        let mut previous = after.and_then(identifier).unwrap_or(0);
        for item in &self.items {
            let Some(id) = identifier(&item.id) else {
                return false;
            };
            if id <= previous || !item.valid(enterprise.is_some()) {
                return false;
            }
            previous = id;
        }
        self.next_after_id.as_ref().is_none_or(|cursor| {
            self.items.len() == PAGE_SIZE
                && self.items.last().is_some_and(|item| &item.id == cursor)
        })
    }
}

impl DirectoryItem {
    fn valid(&self, projects: bool) -> bool {
        let valid_scope = if projects {
            matches!(
                self.role,
                Role::Admin | Role::Leader | Role::Editor | Role::Reviewer | Role::Viewer
            ) && self.status != "deleted"
                && self.status != "quarantined"
                && (1..=20).contains(&self.status.len())
                && self
                    .status
                    .bytes()
                    .all(|byte| byte.is_ascii_lowercase() || byte == b'_')
        } else {
            matches!(self.role, Role::Owner | Role::Admin | Role::Member)
                && matches!(self.status.as_str(), "active" | "suspended")
        };
        valid_scope
            && !self.name.trim().is_empty()
            && self.name.chars().count() <= 120
            && !self.name.chars().any(char::is_control)
    }
}

pub(super) fn identifier(value: &str) -> Option<i64> {
    if value.starts_with('0')
        || !(1..=19).contains(&value.len())
        || !value.bytes().all(|byte| byte.is_ascii_digit())
    {
        return None;
    }
    value.parse().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    const ACCOUNT: &str = "9007199254740993";
    const ENTERPRISE: &str = "9007199254740995";

    fn page(device: Uuid) -> DirectoryPage {
        let items = (101..=120)
            .map(|id| DirectoryItem {
                id: id.to_string(),
                name: format!("Synthetic {id}"),
                status: "active".into(),
                role: Role::Reviewer,
            })
            .collect();
        DirectoryPage {
            device_id: device,
            account_id: ACCOUNT.into(),
            enterprise_id: Some(ENTERPRISE.into()),
            items,
            next_after_id: Some("120".into()),
        }
    }

    #[test]
    fn scoped_exact_decimal_ids_and_cursor_are_encoded_in_a_fixed_read_request() {
        let request = Request::Projects {
            enterprise_id: ENTERPRISE.into(),
            after_id: Some("100".into()),
        };
        let url = request.url().unwrap();
        assert_eq!(
            url.as_str(),
            format!("{ORIGIN}{PATH}/{ENTERPRISE}/projects?limit=20&after_id=100")
        );
        for invalid in [
            "",
            "0",
            "-1",
            "01",
            "+5",
            "9223372036854775808",
            "1?user=2",
            "../private",
        ] {
            let malformed = Request::Projects {
                enterprise_id: invalid.into(),
                after_id: None,
            };
            assert!(malformed.url().is_err());
            assert!(identifier(invalid).is_none());
        }
        let malformed = Request::Enterprises {
            after_id: Some("0".into()),
        };
        assert!(malformed.url().is_err());
        let valid = Request::Enterprises { after_id: None };
        assert_eq!(
            valid.url().unwrap().as_str(),
            format!("{ORIGIN}{PATH}?limit=20")
        );
        assert!(
            serde_json::from_str::<Request>(r#"{"action":"enterprises","account_id":"1"}"#)
                .is_err()
        );
        assert!(
            serde_json::from_str::<Request>(r#"{"action":"delete","enterprise_id":"1"}"#).is_err()
        );
    }

    #[test]
    fn reply_requires_the_same_account_device_enterprise_and_ordered_last_cursor() {
        let device = Uuid::new_v4();
        let request = Request::Projects {
            enterprise_id: ENTERPRISE.into(),
            after_id: Some("100".into()),
        };
        let valid = page(device);
        assert!(valid.matches(&request, device, ACCOUNT));
        assert!(!valid.matches(&request, Uuid::new_v4(), ACCOUNT));
        assert!(!valid.matches(&request, device, "9007199254740992"));
        assert!(!valid.matches(&Request::Enterprises { after_id: None }, device, ACCOUNT));
        assert!(!valid.matches(
            &Request::Projects {
                enterprise_id: "9007199254740996".into(),
                after_id: None,
            },
            device,
            ACCOUNT
        ));
        let wrong_cursor = Request::Projects {
            enterprise_id: ENTERPRISE.into(),
            after_id: Some("101".into()),
        };
        assert!(!valid.matches(&wrong_cursor, device, ACCOUNT));
        let mut reordered = page(device);
        reordered.items.swap(0, 1);
        assert!(!reordered.matches(&request, device, ACCOUNT));
        let mut duplicate = page(device);
        duplicate.items[1].id = duplicate.items[0].id.clone();
        assert!(!duplicate.matches(&request, device, ACCOUNT));
        let mut invalid_pagination = page(device);
        invalid_pagination.next_after_id = Some("121".into());
        assert!(!invalid_pagination.matches(&request, device, ACCOUNT));
        invalid_pagination.next_after_id = Some("120".into());
        invalid_pagination.items.remove(0);
        assert!(!invalid_pagination.matches(&request, device, ACCOUNT));
        let mut wrong_role = page(device);
        wrong_role.items[1].role = Role::Owner;
        assert!(!wrong_role.matches(&request, device, ACCOUNT));
        assert!(serde_json::from_str::<DirectoryPage>(r#"{"device_id":"009a9357-765e-405e-822f-0eea264a736b","account_id":"1","items":[],"next_after_id":null,"secrets":[]}"#).is_err());
    }

    #[test]
    fn server_status_preserves_account_scope_old_server_and_temporary_failures() {
        let organizations = Request::Enterprises { after_id: None };
        let projects = Request::Projects {
            enterprise_id: ENTERPRISE.into(),
            after_id: None,
        };
        assert_eq!(
            organizations.status_error(StatusCode::NOT_FOUND),
            Some(UNSUPPORTED)
        );
        assert_eq!(
            organizations.status_error(StatusCode::METHOD_NOT_ALLOWED),
            Some(UNSUPPORTED)
        );
        assert_eq!(
            projects.status_error(StatusCode::FORBIDDEN),
            Some(REVOKED_ACCESS)
        );
        assert_eq!(
            projects.status_error(StatusCode::NOT_FOUND),
            Some(REVOKED_ACCESS)
        );
        assert_eq!(
            projects.status_error(StatusCode::UNAUTHORIZED),
            Some(PAIRING_LOST)
        );
        assert_eq!(
            projects.status_error(StatusCode::SERVICE_UNAVAILABLE),
            Some(UNAVAILABLE)
        );
        assert_eq!(
            projects.status_error(StatusCode::TOO_MANY_REQUESTS),
            Some(RATE_LIMITED)
        );
        assert_eq!(projects.status_error(StatusCode::OK), None);
    }
}
