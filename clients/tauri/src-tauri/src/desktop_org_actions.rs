use super::{desktop_account::DesktopAccount, desktop_library};
use reqwest::{Method, Url};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::fmt;

const LIMIT: usize = 8 * 1024 * 1024;
const BAD: &str = "输入参数无效。";
const INVALID: &str = "服务器返回的组织记录不匹配，请刷新。";
const CHANGED: &str = "主站已接受操作，但当前记录未能核实。请刷新列表核对后再操作。";

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(try_from = "String")]
pub(crate) struct Id(i64);
impl TryFrom<String> for Id {
    type Error = &'static str;
    fn try_from(s: String) -> Result<Self, Self::Error> {
        let n = s.parse::<i64>().map_err(|_| BAD)?;
        if n > 0 && n.to_string() == s {
            Ok(Id(n))
        } else {
            Err(BAD)
        }
    }
}
impl fmt::Display for Id {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.fmt(f)
    }
}
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Request {
    Companies,
    Invitations {
        enterprise: Id,
    },
    CreateInvitation {
        enterprise: Id,
        hours: u16,
    },
    RevokeInvitation {
        enterprise: Id,
        invitation: Id,
    },
    AcceptInvitation {
        token: String,
    },
    Members {
        enterprise: Id,
    },
    SetRole {
        enterprise: Id,
        member: Id,
        role: String,
    },
    SetDefaultGroup {
        enterprise: Id,
        member: Id,
        #[serde(deserialize_with = "Option::<Id>::deserialize")]
        group: Option<Id>,
    },
    RemoveMember {
        enterprise: Id,
        member: Id,
    },
    Groups {
        enterprise: Id,
    },
    CreateGroup {
        enterprise: Id,
        name: String,
    },
    Directory {
        enterprise: Id,
        offset: u32,
    },
    GroupMembers {
        enterprise: Id,
        group: Id,
    },
    SetGroupMember {
        enterprise: Id,
        group: Id,
        member: Id,
        role: String,
    },
    RemoveGroupMember {
        enterprise: Id,
        group: Id,
        member: Id,
    },
    EnterpriseProjects {
        enterprise: Id,
    },
    OwnedCandidates {
        enterprise: Id,
        keyword: String,
        offset: u32,
    },
    BindProject {
        enterprise: Id,
        project: Id,
        group: Id,
    },
    Grants {
        enterprise: Id,
        project: Id,
        keyword: String,
        offset: u32,
    },
    SetGrant {
        enterprise: Id,
        project: Id,
        member: Id,
        role: String,
        keyword: String,
        offset: u32,
    },
    RevokeGrant {
        enterprise: Id,
        project: Id,
        member: Id,
        keyword: String,
        offset: u32,
    },
    ProjectMembers {
        project: Id,
    },
    ProjectCandidates {
        project: Id,
        keyword: String,
    },
    AddProjectMember {
        project: Id,
        member: Id,
        role: String,
    },
    SetProjectRole {
        project: Id,
        member: Id,
        role: String,
    },
    RemoveProjectMember {
        project: Id,
        member: Id,
    },
}
const COMPANY: &[&str] = &["id", "name", "role", "status"];
const INVITE: &[&str] = &["id", "created_by", "expires_at", "use_count", "revoked_at"];
const MEMBER: &[&str] = &[
    "user_id",
    "display_name",
    "role",
    "default_group_id",
    "status",
];
const GROUP: &[&str] = &["id", "enterprise_id", "name", "my_role", "status"];
const DIRECTORY: &[&str] = &["user_id", "display_name"];
const GROUP_MEMBER: &[&str] = &["user_id", "display_name", "role"];
const PROJECT: &[&str] = &[
    "project_id",
    "enterprise_id",
    "group_id",
    "project_name",
    "group_name",
    "role",
    "can_manage",
];
const OWNED: &[&str] = &["project_id", "project_name"];
const GRANT: &[&str] = &["user_id", "display_name", "role", "is_group_member"];
const PROJECT_MEMBER: &[&str] = &["user_id", "username", "nickname", "role_in_project"];
const CANDIDATE: &[&str] = &["id", "username", "nickname"];

fn text(s: &str, min: usize, max: usize) -> Result<&str, String> {
    let s = s.trim();
    let n = s.chars().count();
    if (min..=max).contains(&n) {
        Ok(s)
    } else {
        Err(BAD.into())
    }
}
fn role(s: &str, allowed: &[&str]) -> Result<(), String> {
    if allowed.contains(&s) {
        Ok(())
    } else {
        Err(BAD.into())
    }
}
fn query(path: &str, pairs: &[(&str, &str)]) -> String {
    let mut url = Url::parse("https://example.invalid").expect("static URL");
    url.query_pairs_mut().extend_pairs(pairs.iter().copied());
    format!("{path}?{}", url.query().unwrap_or_default())
}
fn page(path: &str, key: &str, offset: u32) -> Result<String, String> {
    Ok(query(
        path,
        &[
            ("keyword", text(key, 0, 120)?),
            ("limit", "30"),
            ("offset", &offset.to_string()),
        ],
    ))
}
fn org(e: Id) -> String {
    format!("/api/enterprises/{e}")
}
fn pm(p: Id) -> String {
    format!("/api/projects/{p}/members")
}
fn safe_rows(raw: &Value, fields: &[&str], org_id: Option<Id>) -> Result<Vec<Value>, String> {
    raw.as_array()
        .ok_or(INVALID)?
        .iter()
        .map(|row| {
            if !row.is_object()
                || org_id.is_some_and(|id| row["enterprise_id"].as_i64() != Some(id.0))
            {
                return Err(INVALID.into());
            }
            let mut out = Map::new();
            for &k in fields {
                if let Some(value) = row.get(k) {
                    let v = if (k == "id" || k.ends_with("_id") || k == "created_by")
                        && !value.is_null()
                    {
                        Value::String(
                            value
                                .as_i64()
                                .filter(|n| *n > 0)
                                .ok_or(INVALID)?
                                .to_string(),
                        )
                    } else if value.is_string()
                        || value.is_null()
                        || value.is_boolean()
                        || value.is_number()
                    {
                        value.clone()
                    } else {
                        return Err(INVALID.into());
                    };
                    out.insert(k.to_owned(), v);
                }
            }
            if out.get(fields[0]).and_then(Value::as_str).is_none() {
                return Err(INVALID.into());
            }
            Ok(Value::Object(out))
        })
        .collect()
}
struct Api<'a> {
    account: &'a DesktopAccount,
    scope: &'a str,
}
impl Api<'_> {
    async fn get(&self, path: &str) -> Result<Value, String> {
        self.account
            .authorized(self.scope, Method::GET, path, None, LIMIT)
            .await
    }
    async fn write(
        &self,
        method: Method,
        path: &str,
        body: Option<Value>,
    ) -> Result<Value, String> {
        self.account
            .authorized_status(self.scope, method, path, body, LIMIT)
            .await
            .map_err(|(status, message)| match status.as_u16() {
                409 => "当前状态不允许此操作，请重新核对成员、邀请或项目。".to_owned(),
                402 => "企业订阅或可用席位不满足此操作。".to_owned(),
                _ => message,
            })
    }
    async fn rows(&self, path: &str, fields: &[&str], org: Option<Id>) -> Result<Value, String> {
        Ok(Value::Array(safe_rows(
            &self.get(path).await?,
            fields,
            org,
        )?))
    }
    async fn paged(&self, path: &str, fields: &[&str]) -> Result<Value, String> {
        let data = self.get(path).await?;
        Ok(
            json!({"items":safe_rows(&data["items"],fields,None)?,"total":data["total"].as_u64().ok_or(INVALID)?}),
        )
    }
    async fn verify(
        &self,
        path: &str,
        paged: bool,
        key: &str,
        id: Id,
        state: Expected<'_>,
    ) -> Result<Value, String> {
        let data = self.get(path).await.map_err(|_| CHANGED.to_string())?;
        let list = if paged { &data["items"] } else { &data };
        let rows = list.as_array().ok_or(CHANGED)?;
        if rows
            .iter()
            .any(|row| !row[key].as_i64().is_some_and(|n| n > 0))
        {
            return Err(CHANGED.into());
        }
        let record = rows.iter().find(|v| v[key].as_i64() == Some(id.0));
        let ok = match state {
            Expected::Absent => record.is_none(),
            Expected::Value(k, expected) => record.is_some_and(|r| r.get(k) == Some(&expected)),
            Expected::Exists(k) => {
                record.is_some_and(|r| r[k].as_str().is_some_and(|v| !v.is_empty()))
            }
        };
        if !ok {
            return Err(CHANGED.into());
        }
        Ok(json!({"verified":true,"id":id.to_string()}))
    }
}
enum Expected<'a> {
    Absent,
    Value(&'a str, Value),
    Exists(&'a str),
}
impl Request {
    pub(crate) async fn execute(
        self,
        account: &DesktopAccount,
        scope: &str,
    ) -> Result<Value, String> {
        use Request::*;
        let a = Api { account, scope };
        match self {
            Companies => a.rows("/api/enterprises/mine", COMPANY, None).await,
            Invitations { enterprise: e } => {
                a.rows(&format!("{}/invitations", org(e)), INVITE, None)
                    .await
            }
            Members { enterprise: e } => a.rows(&format!("{}/members", org(e)), MEMBER, None).await,
            Groups { enterprise: e } => a.rows(&format!("{}/groups", org(e)), GROUP, Some(e)).await,
            GroupMembers {
                enterprise: e,
                group: g,
            } => {
                a.rows(
                    &format!("{}/groups/{g}/members", org(e)),
                    GROUP_MEMBER,
                    None,
                )
                .await
            }
            Directory {
                enterprise: e,
                offset,
            } => {
                a.rows(
                    &format!("{}/directory?offset={offset}&limit=30", org(e)),
                    DIRECTORY,
                    None,
                )
                .await
            }
            EnterpriseProjects { enterprise: e } => {
                a.rows(&format!("{}/projects", org(e)), PROJECT, Some(e))
                    .await
            }
            OwnedCandidates {
                enterprise: e,
                keyword,
                offset,
            } => {
                a.paged(
                    &page(
                        &format!("{}/projects/owned-candidates", org(e)),
                        &keyword,
                        offset,
                    )?,
                    OWNED,
                )
                .await
            }
            Grants {
                enterprise: e,
                project: p,
                keyword,
                offset,
            } => {
                a.paged(
                    &page(&format!("{}/projects/{p}/grants", org(e)), &keyword, offset)?,
                    GRANT,
                )
                .await
            }
            ProjectMembers { project: p } => {
                let members = a.rows(&pm(p), PROJECT_MEMBER, None).await?;
                let detail = a.get(&format!("/api/projects/{p}")).await?;
                if detail["id"].as_i64() != Some(p.0) {
                    return Err(INVALID.into());
                }
                let rights = desktop_library::access(account, scope).await?;
                let manage = detail["can_update"].as_bool() == Some(true)
                    && rights.permits_section("/projects/:id", "project:member:manage");
                Ok(
                    json!({"items":members,"can_manage":manage,"name":detail["project_name"].as_str().unwrap_or("")}),
                )
            }
            ProjectCandidates {
                project: p,
                keyword,
            } => {
                a.rows(
                    &query(
                        &format!("{}/candidates", pm(p)),
                        &[("q", text(&keyword, 2, 100)?)],
                    ),
                    CANDIDATE,
                    None,
                )
                .await
            }
            CreateInvitation {
                enterprise: e,
                hours,
            } => {
                if !(1..=168).contains(&hours) {
                    return Err(BAD.into());
                }
                let url = format!("{}/invitations", org(e));
                let result = a
                    .write(Method::POST, &url, Some(json!({"ttl_hours":hours})))
                    .await?;
                let token = text(result["token"].as_str().ok_or(INVALID)?, 1, 256)?;
                if result["expires_in_hours"].as_u64() != Some(u64::from(hours)) {
                    return Err(INVALID.into());
                }
                // The service discloses the code only on creation and does not return the invitation ID.
                // Preserve it if a list refresh fails, except when the owning account is no longer active.
                let refreshed = a.rows(&url, INVITE, None).await.is_ok();
                account.proof(scope).await?;
                Ok(json!({"token":token,"hours":hours,"list_refreshed":refreshed}))
            }
            AcceptInvitation { token } => {
                let result = a
                    .write(
                        Method::POST,
                        "/api/enterprises/invitations/accept",
                        Some(json!({"token":text(&token,1,256)?})),
                    )
                    .await?;
                let e = Id(result["enterprise_id"]
                    .as_i64()
                    .filter(|n| *n > 0)
                    .ok_or(INVALID)?);
                a.verify(
                    "/api/enterprises/mine",
                    false,
                    "id",
                    e,
                    Expected::Value("status", json!("active")),
                )
                .await
            }
            RevokeInvitation {
                enterprise: e,
                invitation: i,
            } => {
                let url = format!("{}/invitations", org(e));
                a.write(Method::DELETE, &format!("{url}/{i}"), None).await?;
                a.verify(&url, false, "id", i, Expected::Exists("revoked_at"))
                    .await
            }
            CreateGroup {
                enterprise: e,
                name,
            } => {
                let name = text(&name, 1, 120)?;
                let url = format!("{}/groups", org(e));
                let result = a
                    .write(Method::POST, &url, Some(json!({"name":name})))
                    .await?;
                let g = Id(result["id"].as_i64().filter(|n| *n > 0).ok_or(INVALID)?);
                if result["enterprise_id"].as_i64() != Some(e.0) {
                    return Err(CHANGED.into());
                }
                a.verify(&url, false, "id", g, Expected::Value("name", json!(name)))
                    .await
            }
            SetRole {
                enterprise: e,
                member: m,
                role: r,
            } => {
                role(&r, &["admin", "member"])?;
                let url = format!("{}/members", org(e));
                a.write(
                    Method::PUT,
                    &format!("{url}/{m}/role"),
                    Some(json!({"role":r})),
                )
                .await?;
                a.verify(&url, false, "user_id", m, Expected::Value("role", json!(r)))
                    .await
            }
            SetDefaultGroup {
                enterprise: e,
                member: m,
                group: g,
            } => {
                let url = format!("{}/members", org(e));
                let gid = json!(g.map(|id| id.0));
                a.write(
                    Method::PUT,
                    &format!("{url}/{m}/default-group"),
                    Some(json!({"group_id":gid})),
                )
                .await?;
                a.verify(
                    &url,
                    false,
                    "user_id",
                    m,
                    Expected::Value("default_group_id", gid),
                )
                .await
            }
            RemoveMember {
                enterprise: e,
                member: m,
            } => {
                let url = format!("{}/members", org(e));
                a.write(Method::DELETE, &format!("{url}/{m}"), None).await?;
                a.verify(&url, false, "user_id", m, Expected::Absent).await
            }
            SetGroupMember {
                enterprise: e,
                group: g,
                member: m,
                role: r,
            } => {
                role(&r, &["leader", "member"])?;
                let url = format!("{}/groups/{g}/members", org(e));
                a.write(Method::PUT, &url, Some(json!({"user_id":m.0,"role":r})))
                    .await?;
                a.verify(&url, false, "user_id", m, Expected::Value("role", json!(r)))
                    .await
            }
            RemoveGroupMember {
                enterprise: e,
                group: g,
                member: m,
            } => {
                let url = format!("{}/groups/{g}/members", org(e));
                a.write(Method::DELETE, &format!("{url}/{m}"), None).await?;
                a.verify(&url, false, "user_id", m, Expected::Absent).await
            }
            BindProject {
                enterprise: e,
                project: p,
                group: g,
            } => {
                let url = format!("{}/projects", org(e));
                a.write(
                    Method::POST,
                    &url,
                    Some(json!({"project_id":p.0,"group_id":g.0})),
                )
                .await?;
                a.verify(
                    &url,
                    false,
                    "project_id",
                    p,
                    Expected::Value("group_id", json!(g.0)),
                )
                .await
            }
            SetGrant {
                enterprise: e,
                project: p,
                member: m,
                role: r,
                keyword,
                offset,
            } => {
                role(&r, &["viewer", "reviewer", "editor"])?;
                let url = format!("{}/projects/{p}/grants", org(e));
                let read = page(&url, &keyword, offset)?;
                a.write(Method::PUT, &format!("{url}/{m}"), Some(json!({"role":r})))
                    .await?;
                a.verify(&read, true, "user_id", m, Expected::Value("role", json!(r)))
                    .await
            }
            RevokeGrant {
                enterprise: e,
                project: p,
                member: m,
                keyword,
                offset,
            } => {
                let url = format!("{}/projects/{p}/grants", org(e));
                let read = page(&url, &keyword, offset)?;
                a.write(Method::DELETE, &format!("{url}/{m}"), None).await?;
                a.verify(
                    &read,
                    true,
                    "user_id",
                    m,
                    Expected::Value("role", Value::Null),
                )
                .await
            }
            AddProjectMember {
                project: p,
                member: m,
                role: r,
            } => {
                role(&r, &["owner", "reviewer", "viewer"])?;
                let url = pm(p);
                a.write(
                    Method::POST,
                    &url,
                    Some(json!({"user_id":m.0,"role_in_project":r})),
                )
                .await?;
                a.verify(
                    &url,
                    false,
                    "user_id",
                    m,
                    Expected::Value("role_in_project", json!(r)),
                )
                .await
            }
            SetProjectRole {
                project: p,
                member: m,
                role: r,
            } => {
                role(&r, &["owner", "reviewer", "viewer"])?;
                let url = pm(p);
                a.write(
                    Method::PUT,
                    &format!("{url}/{m}"),
                    Some(json!({"role_in_project":r})),
                )
                .await?;
                a.verify(
                    &url,
                    false,
                    "user_id",
                    m,
                    Expected::Value("role_in_project", json!(r)),
                )
                .await
            }
            RemoveProjectMember {
                project: p,
                member: m,
            } => {
                let url = pm(p);
                a.write(Method::DELETE, &format!("{url}/{m}"), None).await?;
                a.verify(&url, false, "user_id", m, Expected::Absent).await
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_fixed_operations_and_exact_decimal_ids() {
        assert!(serde_json::from_value::<Request>(
            json!({"action":"set_default_group","enterprise":"1","member":"2"})
        )
        .is_err());
        assert!(serde_json::from_value::<Request>(
            json!({"action":"set_default_group","enterprise":"1","member":"2","group":null})
        )
        .is_ok());
        for invalid in ["01", "-1", "9223372036854775808", "9/groups"] {
            assert!(serde_json::from_value::<Request>(
                json!({"action":"members","enterprise":invalid})
            )
            .is_err());
        }
        assert!(serde_json::from_value::<Request>(
            json!({"action":"members","enterprise":"1","path":"/api/auth/me"})
        )
        .is_err());
        assert!(serde_json::from_value::<Request>(
            json!({"action":"grant_permission","enterprise":"1"})
        )
        .is_err());
        assert!(serde_json::from_value::<Request>(
            json!({"action":"members","enterprise":"9007199254740993"})
        )
        .is_ok());
    }

    #[test]
    fn projects_only_allowed_fields_and_checks_group_enterprise() {
        let input = json!([{"id":9007199254740993_i64,"enterprise_id":2,"name":"研发","access_token":"redacted"}]);
        let rows = safe_rows(&input, GROUP, Some(Id(2))).unwrap();
        assert_eq!(rows[0]["id"], "9007199254740993");
        assert!(rows[0].get("access_token").is_none());
        assert!(safe_rows(&input, GROUP, Some(Id(1))).is_err());
        assert!(safe_rows(&json!([{"name":"不完整"}]), GROUP, None).is_err());
    }

    #[test]
    fn encodes_search_inside_one_parameter_and_validates_roles() {
        let path = page(
            "/api/enterprises/2/projects/owned-candidates",
            "文&offset=0#x",
            30,
        )
        .unwrap();
        let parsed = Url::parse(&format!("https://example.invalid{path}")).unwrap();
        assert_eq!(parsed.query_pairs().count(), 3);
        assert_eq!(parsed.query_pairs().next().unwrap().1, "文&offset=0#x");
        assert!(parsed.fragment().is_none());
        assert!(role("owner", &["admin", "member"]).is_err());
    }
}
