//! Run against backend/tests/test_native_role_http_contract.py using synthetic accounts.
use super::{AccountReply, AccountRequest, DesktopAccount};
use crate::desktop_role_assignments::Request;
use reqwest::{Method, Url};
use serde_json::{json, Value};

async fn login(origin: &str, name: &str) -> (DesktopAccount, String) {
    let account = DesktopAccount { test_origin: Some(origin.into()), ..DesktopAccount::default() };
    let result = account.run(AccountRequest::Login {
        username: name.into(), password: "Synthetic-role-http-1!".into()
    }).await.expect("fixture login");
    let AccountReply::Identity(Some(identity)) = result else { panic!("fixture session missing") };
    (account, identity.scope)
}

async fn call(account: &DesktopAccount, scope: &str, request: Value) -> Result<Value, String> {
    serde_json::from_value::<Request>(request).expect("typed webview request").run(account, scope).await
}

fn fixture_origin() -> String {
    let origin = std::env::var("PRISM_ROLE_HTTP_ORIGIN").expect("loopback fixture origin");
    let url = Url::parse(&origin).unwrap();
    assert_eq!(url.host_str(), Some("127.0.0.1"));
    assert_eq!(url.scheme(), "http");
    assert!(url.port().is_some() && url.path() == "/" && url.username().is_empty());
    origin
}

#[test]
#[ignore = "requires the isolated fixture with only repository RBAC routes"]
fn unversioned_repository_reports_unavailable_role_management() {
    let origin = fixture_origin();
    tauri::async_runtime::block_on(async {
        let (admin, scope) = login(&origin, "admin").await;
        for request in [json!({"action":"lookup", "username":"basic"}), json!({"action":"pending"})] {
            let error = call(&admin, &scope, request).await.unwrap_err();
            assert!(error.contains("当前主站"), "{error}");
        }
    });
}

#[test]
#[ignore = "requires the isolated FastAPI role fixture; see backend/tests/test_native_role_http_contract.py"]
fn role_approval_over_http() {
    let origin = fixture_origin();
    tauri::async_runtime::block_on(async {
        let (manager, m) = login(&origin, "manager").await;
        let (owner, s) = login(&origin, "admin").await;
        let missing = call(&manager, &m, json!({"action":"lookup","username":"absent-in-fixture"})).await.unwrap_err();
        assert!(missing.contains("找不到该账号"), "{missing}");
        for (index, name) in ["ordinary", "receipt-lost"].into_iter().enumerate() {
            let lookup = json!({"action":"lookup","username":name});
            let before = call(&manager, &m, lookup.clone()).await.unwrap();
            let grant = call(&manager, &m, json!({
                "action":"assign", "id":before["id"], "expected_revision":before["revision"],
                "expected_role":"user", "role":"admin", "confirmed":true
            })).await.unwrap();
            assert_eq!(grant["status"], "pending");
            let id = grant["approval_id"].as_str().unwrap();
            assert_eq!(call(&owner, &s, lookup.clone()).await.unwrap()["role"], "user");

            let list = call(&owner, &s, json!({"action":"pending"})).await.unwrap();
            let item = list.as_array().unwrap().iter().find(|row| row["id"] == id).expect("pending item");
            assert_eq!(item, &json!({"id":id,"username":name,"from":"user","to":"admin",
                                    "target_id":before["id"],"verified":true}));
            let raw: Vec<Value> = owner.authorized(&s, Method::GET,
                "/api/admin/approvals?status=pending&action=user.set_role", None, 1 << 20).await.unwrap();
            let wire = raw.iter().find(|r| r["id_text"] == id).unwrap();
            assert_eq!(wire["request_json"]["test_api_token"], "[REDACTED]");
            assert!(!wire.to_string().contains("fixture-private-value"));

            let decision = json!({"action":"decide","id":id,"approve":true,"confirmed":true});
            assert!(call(&manager, &m, decision.clone()).await.is_err());
            let result = call(&owner, &s, decision).await;
            if index == 0 {
                assert_eq!(result.unwrap()["status"], "approved");
            } else {
                // The HTTP fixture committed, then closed an incomplete HTTP response.
                assert!(result.is_err());
            }
            let after = call(&owner, &s, lookup).await.unwrap();
            assert_eq!(after["role"], "admin");
            assert_eq!(after["revision"].as_u64(), Some(before["revision"].as_u64().unwrap()+1));
            let approved: Vec<Value> = owner.authorized(&s, Method::GET,
                "/api/admin/approvals?status=approved&action=user.set_role", None, 1 << 20).await.unwrap();
            assert!(approved.iter().any(|r| r["id_text"] == id && r["status"] == "approved"));
            assert!(call(&owner, &s, json!({"action":"pending"})).await.unwrap().as_array().unwrap().is_empty());
        }

        async fn moderate(account: &DesktopAccount, scope: &str, request: Value) -> Result<Value, String> {
            serde_json::from_value::<crate::desktop_rbac_center::Request>(request)
                .expect("typed account command").run(account, scope).await
        }
        let toggle = |id: &str| json!({"action":"toggle_user_status","user_id":id,"status":0,"confirmed":true});
        let delete = |id: &str, name: &str| json!({"action":"delete_user","user_id":id,"confirmed_username":name});
        for legacy in [toggle("5"), delete("5", "legacy"),
                       json!({"action":"reset_user_password","user_id":"5","confirmed":true})] {
            assert!(moderate(&manager, &m, legacy).await.is_err());
        }
        let pending = moderate(&manager, &m, toggle("6")).await.unwrap();
        assert_eq!(pending["status"], "pending");
        assert!(pending["approval_id"].as_str().unwrap().parse::<u64>().unwrap() > 0);
        assert!(moderate(&manager, &m, toggle("7")).await.is_err());
        assert_eq!(moderate(&owner, &s, toggle("6")).await.unwrap(), json!({"user_id":"6","status":0}));
        assert_eq!(moderate(&owner, &s, delete("6","managed")).await.unwrap(), json!({"user_id":"6","deleted":true}));
    });
}

#[test]
#[ignore = "requires the isolated FastAPI role fixture"]
fn six_business_identities_over_http() {
    let origin = fixture_origin();
    tauri::async_runtime::block_on(async {
        for (name, uid, platform_role, company_role) in [
            ("basic", 8, "user", None),
            ("reviewer", 9, "reviewer", None),
            ("group-lead", 10, "user", Some("member")),
            ("company-admin", 11, "user", Some("admin")),
            ("manager", 3, "admin", None),
            ("admin", 1, "super_admin", None),
        ] {
            let (account, scope) = login(&origin, name).await;
            let read = |path| account.authorized_status::<Value>(&scope, Method::GET, path, None, 1 << 20);
            let me = read("/api/auth/me").await.unwrap();
            assert_eq!(me["username"], name);
            assert_eq!(me["role"], platform_role);
            let rights = crate::desktop_library::access(&account, &scope).await.unwrap();
            assert_eq!(rights.user_id, uid);
            assert_eq!(rights.reviewer, platform_role == "reviewer");
            let admin = matches!(platform_role, "admin" | "super_admin");
            assert_eq!(rights.admin, admin);
            assert_eq!(rights.platform_owner, platform_role == "super_admin");
            assert_eq!(rights.permits_section("/admin/access", "admin"), admin);
            assert_eq!(rights.permits_section("/agents?section=studio", "signed"), admin || rights.reviewer);

            let capability = read("/api/rbac/client-capabilities").await;
            if admin {
                let data = capability.unwrap();
                assert_eq!(data["actor_id"], uid.to_string());
                assert_eq!(data["direct"], platform_role == "super_admin");
            } else {
                assert_eq!(capability.unwrap_err().0, reqwest::StatusCode::FORBIDDEN);
            }
            let membership = read("/api/enterprises/mine").await.unwrap();
            let list = membership.as_array().unwrap();
            let groups = read("/api/enterprises/41/groups").await;
            let members = read("/api/enterprises/41/members").await;
            if let Some(company_role) = company_role {
                assert_eq!(list.len(), 1);
                assert_eq!(list[0]["id"], 41);
                assert_eq!(list[0]["role"], company_role);
                let groups = groups.unwrap();
                assert_eq!(groups[0]["id"], 501);
                if company_role == "admin" {
                    assert_eq!(groups.as_array().unwrap().len(), 2);
                    assert_eq!(groups[1]["id"], 502);
                    assert_eq!(members.unwrap().as_array().unwrap().len(), 3);
                } else {
                    assert_eq!(groups.as_array().unwrap().len(), 1);
                    assert_eq!(groups[0]["my_role"], "leader");
                    assert_eq!(members.unwrap_err().0, reqwest::StatusCode::FORBIDDEN);
                }
            } else {
                assert!(list.is_empty());
                assert_eq!(groups.unwrap_err().0, reqwest::StatusCode::FORBIDDEN);
                assert_eq!(members.unwrap_err().0, reqwest::StatusCode::FORBIDDEN);
            }
            assert_eq!(read("/api/enterprises/42/members").await.unwrap_err().0,
                       reqwest::StatusCode::FORBIDDEN);
        }
    });
}

#[test]
#[ignore = "requires the isolated FastAPI role fixture"]
fn read_only_task_progress_over_http() {
    let origin = fixture_origin();
    tauri::async_runtime::block_on(async {
        let (reviewer, s) = login(&origin, "reviewer").await;
        let lookup = |id: &str| crate::desktop_library::LibraryRequest::TaskStatus { id: id.into() };
        for _ in 0..2 {
            let status = crate::desktop_library::handle(&reviewer, &s, lookup("501")).await.unwrap();
            assert_eq!(status["title"], "Fixture review");
            assert_eq!(status["id"], "501");
            let facts = status["facts"].as_array().unwrap();
            assert!(facts.contains(&json!(["状态", "running"])));
            assert!(facts.contains(&json!(["已审文件", 1])));
            assert!(facts.contains(&json!(["文件总数", 2])));
            assert!(!status.to_string().contains("Private fixture report"));
            assert_eq!(status.as_object().unwrap().len(), 3);
        }
        let hidden = crate::desktop_library::handle(&reviewer, &s, lookup("502")).await;
        assert!(hidden.is_err());
        let (basic, b) = login(&origin, "basic").await;
        let denied = crate::desktop_library::handle(&basic, &b, lookup("501")).await;
        assert!(denied.is_err());
    });
}

#[test]
#[ignore = "requires the isolated FastAPI role fixture"]
fn internal_author_withdrawal_over_http() {
    async fn asset(account: &DesktopAccount, scope: &str, enterprise: &str, request: Value) -> Result<Value, String> {
        let wire = json!({"enterprise":enterprise,"operation":{"action":"assets","request":request}});
        serde_json::from_value::<crate::desktop_account_community::Request>(wire)
            .expect("typed enterprise workspace command").execute(account, scope).await
    }
    let origin = fixture_origin();
    tauri::async_runtime::block_on(async {
        let (author, a) = login(&origin, "group-lead").await;
        let (other, b) = login(&origin, "company-admin").await;
        let draft = asset(&author, &a, "41", json!({"action":"create","kind":"skill",
            "title":"文本格式","prompt":"以两句中文概括一段纯文本。","request_key":uuid::Uuid::new_v4()})).await.unwrap();
        let submitted = asset(&author, &a, "41", json!({"action":"submit","id":draft["id"],
            "expected_version":draft["version"],"request_key":uuid::Uuid::new_v4()})).await.unwrap();
        assert_eq!(submitted["scope"], "enterprise");
        assert_eq!(submitted["status"], "pending");
        assert_eq!(submitted["requested_by"], "10");
        let withdraw = json!({"action":"withdraw", "id":submitted["id"], "version_id":submitted["version_id"],
            "expected_version":submitted["version"], "content_sha256":submitted["content_sha256"]});
        assert!(asset(&other, &b, "41", withdraw.clone()).await.is_err());
        assert!(asset(&author, &a, "42", withdraw.clone()).await.is_err());
        let mut stale = withdraw.clone();
        stale["expected_version"] = json!(2);
        assert!(asset(&author, &a, "41", stale).await.is_err());
        let original = asset(&author, &a, "41", json!({"action":"publication","id":submitted["id"]})).await.unwrap();
        assert_eq!(original["status"], "pending");

        // The fixture closes the first POST response after the server commits.
        let result = asset(&author, &a, "41", withdraw.clone()).await.unwrap();
        assert_eq!(result["status"], "withdrawn");
        for key in ["id","draft_id","version_id","version","content_sha256","requested_by","scope"] {
            assert_eq!(result[key], submitted[key]);
        }
        let replay = asset(&author, &a, "41", withdraw).await.unwrap();
        let read = asset(&author, &a, "41", json!({"action":"publication","id":submitted["id"]})).await.unwrap();
        assert_eq!(read, result);
        assert_eq!(replay, result);
    });
}

#[test]
#[ignore = "requires the isolated FastAPI role fixture"]
fn legacy_skill_catalog_approval_over_http() {
    let origin = fixture_origin();
    tauri::async_runtime::block_on(async {
        let (author, a) = login(&origin, "company-admin").await;
        let (owner, s) = login(&origin, "company-owner").await;
        let root = "/api/enterprises/41";
        let definition = json!({"prompt":"概括文字"});
        let draft: Value = author.authorized(&a, Method::POST, &format!("{root}/asset-drafts"), Some(json!({
            "kind":"skill","title":"旧式文本摘要","definition":definition,"request_key":uuid::Uuid::new_v4()
        })), 1 << 20).await.unwrap();
        let request_path = format!("{root}/asset-drafts/{}/publication-requests", draft["id"]);
        let row: Value = author.authorized(&a, Method::POST, &request_path, Some(json!({
            "scope":"enterprise","expected_version":1,"request_key":uuid::Uuid::new_v4()
        })), 1 << 20).await.unwrap();
        let id = row["id"].as_i64().unwrap().to_string();
        let approve = |digest: Value| serde_json::from_value::<crate::desktop_account_assets::Request>(json!({
            "action":"decide","id":id,"content_sha256":digest,"approve":true,"reason":"已核对定义"
        })).unwrap();
        assert!(approve(row["content_sha256"].clone()).execute(&author, &a, 41).await.is_err());
        assert!(approve(json!("0".repeat(64))).execute(&owner, &s, 41).await.is_err());
        let decision = approve(row["content_sha256"].clone()).execute(&owner, &s, 41).await.unwrap();
        assert_eq!(decision["status"], "approved");
        assert_eq!(decision["decided_by"], "12");
        assert_eq!(decision["definition"], definition);
        assert_eq!(decision["content_sha256"], row["content_sha256"]);
        let catalog: Vec<Value> = author.authorized(&a, Method::GET, &format!("{root}/asset-catalog"), None, 1 << 20).await.unwrap();
        let item = catalog.iter().find(|item| item["id"] == row["id"]).unwrap();
        assert_eq!(item["xiaoling_runtime_config_compatible"], false);
        assert_eq!(item["execution_available"], false);
    });
}
