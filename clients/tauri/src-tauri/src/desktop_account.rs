use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{header, Client, Method, StatusCode};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::Value;
use std::{
    sync::{Arc, OnceLock, atomic::{AtomicBool, Ordering}},
    time::{Duration, Instant},
};
use tokio::sync::Mutex;
use uuid::Uuid;

use super::desktop_device::ORIGIN;

pub(crate) const EXPIRED: &str = "账户登录已失效，请重新登录。";
const INVALID: &str = "主站返回的数据无法核对。";
const UNAVAILABLE: &str = "暂时无法连接主站，请稍后重试。";

#[derive(Default)]
pub(crate) struct DesktopAccount {
    #[cfg(test)]
    test_origin: Option<String>,
    client: OnceLock<Result<Client, String>>,
    pub(crate) identity_gate: Mutex<()>,
    state: Arc<Mutex<Option<Session>>>,
    /// 登录时写入的角色快照；命令层只读它，避免 try_lock 竞争误伤普通用户。
    admin_snapshot: Arc<AtomicBool>,
}
/// Access only to the local owner and login scope. Credentials stay inside DesktopAccount.
#[derive(Default)]
pub(crate) struct LocalIdentityReader(Arc<Mutex<Option<Session>>>, Arc<AtomicBool>);

fn role_is_admin(role: &str) -> bool {
    matches!(role, "admin" | "super_admin")
}

impl LocalIdentityReader {
    pub(crate) fn is_admin(&self) -> Result<bool, String> {
        Ok(self.1.load(Ordering::Acquire))
    }

    pub(crate) fn read(&self) -> Result<(Option<i64>, Option<Uuid>), String> {
        let state = self.0.try_lock().map_err(|_| "账户状态正在变化，请重试。")?;
        Ok(match state.as_ref().filter(|session| session.expires > Instant::now()) {
            Some(session) => (Some(session.user.id), Some(session.scope)),
            None => (None, None),
        })
    }
}

struct Session {
    token: header::HeaderValue,
    user: Person,
    scope: Uuid,
    expires: Instant,
}
#[derive(Deserialize)]
struct Person {
    id: i64,
    username: String,
    nickname: Option<String>,
    role: String,
}
#[derive(Serialize)]
pub(crate) struct Identity {
    pub(crate) id: String,
    pub(crate) scope: String,
    username: String,
    nickname: Option<String>,
    role: String,
    expires_in: u64,
}
impl Identity {
    pub(crate) fn is_finance_administrator(&self) -> bool {
        matches!(self.role.as_str(), "admin" | "super_admin")
    }

    pub(crate) fn is_platform_admin(&self) -> bool {
        self.role == "super_admin"
    }

    pub(crate) fn is_unique_super_admin(&self) -> bool {
        self.role == "super_admin" && self.username == "admin"
    }
}

impl Session {
    fn public(&self) -> Identity {
        Identity {
            id: self.user.id.to_string(),
            scope: self.scope.to_string(),
            username: self.user.username.clone(),
            nickname: self.user.nickname.clone(),
            role: self.user.role.clone(),
            expires_in: self
                .expires
                .saturating_duration_since(Instant::now())
                .as_secs(),
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, tag = "action", rename_all = "snake_case")]
pub(crate) enum AccountRequest {
    Current,
    Verify { scope: String },
    Login { username: String, password: String },
    Logout { scope: String },
    Captcha,
    Register { registration: Registration },
    DeviceMemory,
    SetDeviceMemory { enabled: bool },
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Registration {
    username: String,
    password: String,
    email: Option<String>,
    nickname: Option<String>,
    captcha_id: String,
    captcha_answer: String,
    beta_code: Option<String>,
}
#[derive(Deserialize, Serialize)]
pub(crate) struct Challenge {
    captcha_id: String,
    question: String,
    image_data: String,
    beta_registration_enabled: bool,
}
impl Challenge {
    fn valid(&self) -> bool {
        if Uuid::parse_str(&self.captcha_id).is_err()
            || self.question.chars().count() > 100
            || self.image_data.len() > 32768
        {
            return false;
        }
        self.image_data
            .strip_prefix("data:image/png;base64,")
            .and_then(|s| STANDARD.decode(s).ok())
            .is_some_and(|png| {
                png.len() >= 24
                    && png[..16] == *b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"
                    && (1..=512).contains(&u32::from_be_bytes(png[16..20].try_into().unwrap()))
                    && (1..=256).contains(&u32::from_be_bytes(png[20..24].try_into().unwrap()))
            })
    }
}
#[derive(Deserialize, Serialize)]
pub(crate) struct Registered {
    username: String,
}
#[derive(Serialize)]
#[serde(untagged)]
pub(crate) enum AccountReply {
    Identity(Option<Identity>),
    Challenge(Challenge),
    Registered(Registered),
    DeviceMemory(Value),
}
#[derive(Deserialize)]
struct LoginResult {
    access_token: String,
    token_type: String,
    expires_in: u64,
    user: Person,
}
#[derive(Deserialize)]
struct Envelope {
    code: i32,
    data: Value,
}

struct Failure {
    status: StatusCode,
    code: Option<i32>,
    invalidates: bool,
    message: String,
}
fn failure(status: StatusCode, code: Option<i32>) -> Failure {
    let message = match (status.as_u16(), code) {
        (_, Some(40001)) => "用户名或密码错误。",
        (_, Some(40901)) => "用户名已被使用。",
        (_, Some(42210)) => "验证码错误或已过期，请更换验证码。",
        (_, Some(42220)) => "内测码不可用，请核对后重试。",
        (401, _) => EXPIRED,
        (403, Some(40301 | 40302)) => "账户已停用，请联系管理员。",
        (403, _) => "当前账户没有此操作的权限。",
        (400, _) => "提交内容不符合主站规则，请核对后重试。",
        (404 | 410, _) => "未找到这条记录，或这项操作暂不可用；如刚提交过，请刷新后核对。",
        (405, _) => "当前主站不支持这项操作。",
        (409, _) => "数据已变化，请重新核对。",
        (422, _) => "提交内容格式有误，请核对后重试。",
        (429, _) => "请求过于频繁，请稍后重试。",
        (500..=599, _) => UNAVAILABLE,
        _ => INVALID,
    };
    Failure {
        status,
        code,
        invalidates: status == StatusCode::UNAUTHORIZED
            || (status == StatusCode::FORBIDDEN && matches!(code, Some(40301 | 40302))),
        message: message.into(),
    }
}
/// An isolated acceptance run may route the official hostname through a local SSH tunnel.
/// The URL, SNI, system trust roots and authenticated HTTP flow remain identical.
fn official_account_client() -> reqwest::ClientBuilder {
    let builder = Client::builder();
    if std::env::args_os().any(|arg| arg == "--prism-acceptance-loopback") {
        let tunnel = std::net::SocketAddr::from(([127, 0, 0, 1], 51884));
        builder.resolve("www.lijiadong.cn", tunnel)
    } else {
        builder
    }
}

impl DesktopAccount {
    pub(crate) fn api_origin(&self) -> &str {
        #[cfg(test)]
        {
            self.test_origin.as_deref().unwrap_or(ORIGIN)
        }
        #[cfg(not(test))]
        {
            ORIGIN
        }
    }
    pub(crate) fn client(&self) -> Result<&Client, String> {
        #[cfg(test)]
        let https_only = self.test_origin.is_none();
        #[cfg(not(test))]
        let https_only = true;
        self.client
            .get_or_init(|| {
                official_account_client()
                    .https_only(https_only)
                    .no_proxy()
                    .redirect(reqwest::redirect::Policy::none())
                    .tls_version_min(reqwest::tls::Version::TLS_1_2)
                    .connect_timeout(Duration::from_secs(6))
                    .timeout(Duration::from_secs(15))
                    .build()
                    .map_err(|_| UNAVAILABLE.into())
            })
            .as_ref()
            .map_err(Clone::clone)
    }
    async fn call<T: DeserializeOwned>(
        &self,
        method: Method,
        path: &str,
        token: Option<header::HeaderValue>,
        body: Option<Value>,
        max: usize,
    ) -> Result<T, Failure> {
        if !path.starts_with("/api/")
            || path.contains('#')
            || path.contains('\\')
            || !(1..=32 * 1024 * 1024).contains(&max)
        {
            return Err(failure(StatusCode::BAD_GATEWAY, None));
        }
        #[cfg(test)]
        let origin = self.test_origin.as_deref().unwrap_or(ORIGIN);
        #[cfg(not(test))]
        let origin = ORIGIN;
        let mut request = self
            .client()
            .map_err(|_| failure(StatusCode::SERVICE_UNAVAILABLE, None))?
            .request(method, format!("{origin}{path}"));
        request = request.header("X-Prism-Client-Version", env!("CARGO_PKG_VERSION"));
        if let Some(token) = token {
            request = request.header(header::AUTHORIZATION, token);
        }
        if let Some(data) = body {
            request = request.json(&data);
        }
        Self::response(request, path, max).await
    }

    /// This is the sole binary upload exposed by the personal profile.
    pub(crate) async fn upload_avatar(&self, scope: &str, bytes: Vec<u8>) -> Result<(), String> {
        let token = self.proof(scope).await?;
        #[cfg(test)]
        let origin = self.test_origin.as_deref().unwrap_or(ORIGIN);
        #[cfg(not(test))]
        let origin = ORIGIN;
        // The random boundary never comes from the renderer. Only the fixed file part is sent.
        let boundary = format!("prism-{}", Uuid::new_v4());
        let mut body = format!("--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"avatar\"\r\nContent-Type: application/octet-stream\r\n\r\n").into_bytes();
        body.extend(bytes);
        body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
        let request = self
            .client()?
            .post(format!("{origin}/api/me/avatar/image"))
            .header(header::AUTHORIZATION, token)
            .header(
                header::CONTENT_TYPE,
                format!("multipart/form-data; boundary={boundary}"),
            )
            .body(body);
        let result = Self::response::<Value>(request, "/api/me/avatar/image", 4096).await;
        self.proof(scope).await?;
        match result {
            Ok(v) if v["avatar"] == "upload" => Ok(()),
            Ok(_) => Err(INVALID.into()),
            Err(f) if f.invalidates => {
                self.forget(scope).await;
                Err(EXPIRED.into())
            }
            Err(f) if matches!(f.status.as_u16(), 400 | 422) => {
                Err("主站未接受头像，请核对图片格式、大小及尺寸。".into())
            }
            Err(f) => Err(f.message),
        }
    }

    async fn response<T: DeserializeOwned>(
        request: reqwest::RequestBuilder,
        path: &str,
        max: usize,
    ) -> Result<T, Failure> {
        let mut response = request
            .send()
            .await
            .map_err(|_| failure(StatusCode::SERVICE_UNAVAILABLE, None))?;
        let status = response.status();
        let limit = if status.is_success() { max } else { 8192 };
        let mut bytes = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| failure(StatusCode::SERVICE_UNAVAILABLE, None))?
        {
            if bytes.len().saturating_add(chunk.len()) > limit {
                return Err(if status.is_success() {
                    failure(StatusCode::UNPROCESSABLE_ENTITY, None)
                } else {
                    failure(status, None)
                });
            }
            bytes.extend_from_slice(&chunk);
        }
        if !status.is_success() {
            if let Some(message) = super::desktop_account_wallet::checkout_rejection(path, status, &bytes) {
                let mut error = failure(status, None);
                error.message = message.into();
                return Err(error);
            }
            let code = serde_json::from_slice::<Value>(&bytes)
                .ok()
                .and_then(|v| v.get("code")?.as_i64())
                .and_then(|n| i32::try_from(n).ok());
            return Err(failure(status, code));
        }
        let envelope: Envelope =
            serde_json::from_slice(&bytes).map_err(|_| failure(status, None))?;
        if envelope.code != 0 {
            return Err(failure(status, Some(envelope.code)));
        }
        serde_json::from_value(envelope.data).map_err(|_| failure(status, None))
    }
    pub(crate) fn local_identity_reader(&self) -> LocalIdentityReader {
        LocalIdentityReader(Arc::clone(&self.state), Arc::clone(&self.admin_snapshot))
    }

    pub(crate) fn local_identity(&self) -> Result<(Option<i64>, Option<Uuid>), String> {
        self.local_identity_reader().read()
    }

    pub(crate) async fn current(&self) -> Option<Identity> {
        let mut state = self.state.lock().await;
        if state.as_ref().is_some_and(|s| s.expires <= Instant::now()) {
            *state = None;
            self.admin_snapshot.store(false, Ordering::Release);
        }
        state.as_ref().map(Session::public)
    }
    pub(crate) async fn authorized<T: DeserializeOwned>(
        &self,
        scope: &str,
        method: Method,
        api_path: &str,
        body: Option<Value>,
        max_bytes: usize,
    ) -> Result<T, String> {
        self.authorized_status(scope, method, api_path, body, max_bytes)
            .await.map_err(|(_, message)| message)
    }

    pub(crate) async fn authorized_status<T: DeserializeOwned>(
        &self,
        scope: &str,
        method: Method,
        api_path: &str,
        body: Option<Value>,
        max_bytes: usize,
    ) -> Result<T, (StatusCode, String)> {
        let expired = |message| (StatusCode::UNAUTHORIZED, message);
        let token = self.proof(scope).await.map_err(expired)?;
        let reply = self.call(method, api_path, Some(token), body, max_bytes).await;
        self.proof(scope).await.map_err(expired)?;
        match reply {
            Err(failure) if failure.invalidates => {
                self.forget(scope).await;
                Err(expired(EXPIRED.into()))
            }
            Err(failure) => Err((failure.status, failure.message)),
            Ok(value) => Ok(value),
        }
    }
    pub(crate) async fn assistant(
        &self,
        scope: &str,
        request: super::desktop_assistant::AssistantRequest,
    ) -> Result<super::desktop_assistant::AssistantResponse, String> {
        use super::{
            desktop_assistant::{
                build_grounded_prompt, feedback, load_knowledge_context, retrieve_for_tiers,
                AssistantRequest, AssistantResponse,
            },
            desktop_device::RequestFailure,
        };
        request.validate()?;
        if let Some(handled) = match &request {
            AssistantRequest::KnowledgeContext {} => {
                let data = load_knowledge_context(self, scope).await?;
                Some(AssistantResponse::KnowledgeContext(data))
            }
            AssistantRequest::KnowledgeSearch {
                query,
                scopes,
                enterprise_id,
                group_id,
            } => {
                let data = retrieve_for_tiers(
                    self,
                    scope,
                    query,
                    scopes,
                    enterprise_id.as_deref(),
                    group_id.as_deref(),
                )
                .await?;
                Some(AssistantResponse::KnowledgeHits(data))
            }
            _ => None,
        } {
            return Ok(handled);
        }

        let (forward_request, knowledge_hits, applied_scopes, restore_text) = match request {
            AssistantRequest::Send {
                session_id,
                turn_id,
                text,
                knowledge_scopes,
                enterprise_id,
                group_id,
                mode,
            } if !knowledge_scopes.is_empty() => {
                let search = retrieve_for_tiers(
                    self,
                    scope,
                    &text,
                    &knowledge_scopes,
                    enterprise_id.as_deref(),
                    group_id.as_deref(),
                )
                .await
                .unwrap_or_else(|_| serde_json::json!({ "hits": [], "applied_scopes": [] }));
                let hits = search["hits"].as_array().cloned().unwrap_or_default();
                let applied: Vec<String> = search["applied_scopes"]
                    .as_array()
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|v| v.as_str().map(str::to_owned))
                            .collect()
                    })
                    .unwrap_or_default();
                let prompt = if hits.is_empty() {
                    text.clone()
                } else {
                    build_grounded_prompt(&text, &hits)
                };
                (
                    AssistantRequest::Send {
                        session_id,
                        turn_id,
                        text: prompt,
                        knowledge_scopes: Vec::new(),
                        enterprise_id: None,
                        group_id: None,
                        mode,
                    },
                    (!hits.is_empty()).then_some(hits),
                    (!applied.is_empty()).then_some(applied),
                    Some(text),
                )
            }
            other => (other, None, None, None),
        };

        let proof = self.proof(scope).await?;
        let origin = self.api_origin().to_owned();
        let result = forward_request
            .execute_account(self.client()?, proof, &origin)
            .await;
        self.proof(scope).await?;
        match result {
            Err(RequestFailure::Unauthorized) => {
                self.forget(scope).await;
                Err(EXPIRED.into())
            }
            Ok(AssistantResponse::Turn(mut turn)) => {
                if let Some(orig) = restore_text {
                    turn.set_user_text(orig);
                }
                turn.attach_knowledge(knowledge_hits, applied_scopes);
                Ok(AssistantResponse::Turn(turn))
            }
            other => other.map_err(feedback),
        }
    }

    pub(crate) async fn change_password(
        &self,
        scope: &str,
        old: &str,
        new: &str,
    ) -> Result<(), String> {
        let _gate = self.identity_gate.lock().await;
        let token = self.proof(scope).await?;
        let body = serde_json::json!({"old_password": old, "new_password": new});
        let result = self
            .call::<Value>(
                Method::POST,
                "/api/auth/change-password",
                Some(token),
                Some(body),
                8192,
            )
            .await;
        self.proof(scope).await?;
        match result {
            Ok(_) => {
                self.forget(scope).await;
                Ok(())
            }
            Err(failure) if failure.code == Some(40001) => Err("旧密码不正确。".into()),
            Err(failure) if failure.invalidates => {
                self.forget(scope).await;
                Err(EXPIRED.into())
            }
            Err(failure) => Err(failure.message),
        }
    }

    pub(crate) async fn proof(&self, scope: &str) -> Result<header::HeaderValue, String> {
        let session = self.state.lock().await;
        session
            .as_ref()
            .filter(|s| s.scope.to_string() == scope && s.expires > Instant::now())
            .map(|s| s.token.clone())
            .ok_or_else(|| EXPIRED.into())
    }
    async fn forget(&self, scope: &str) {
        let mut state = self.state.lock().await;
        if state.as_ref().is_some_and(|s| s.scope.to_string() == scope) {
            *state = None;
            self.admin_snapshot.store(false, Ordering::Release);
        }
    }
    pub(crate) async fn run(
        &self,
        request: AccountRequest,
    ) -> Result<AccountReply, String> {
        match request {
            AccountRequest::Current => Ok(AccountReply::Identity(self.current().await)),
            AccountRequest::Verify { scope } => {
                let user: Person = self
                    .authorized(&scope, Method::GET, "/api/auth/me", None, 24_576)
                    .await?;
                let mut sessions = self.state.lock().await;
                let session = sessions
                    .as_mut()
                    .filter(|s| s.scope.to_string() == scope && s.expires > Instant::now())
                    .ok_or_else(|| EXPIRED.to_owned())?;
                if user.id != session.user.id {
                    *sessions = None;
                    self.admin_snapshot.store(false, Ordering::Release);
                    return Err(EXPIRED.into());
                }
                self.admin_snapshot.store(
                    role_is_admin(&user.role),
                    Ordering::Release,
                );
                session.user = user;
                Ok(AccountReply::Identity(Some(session.public())))
            }
            AccountRequest::Captcha => {
                let challenge: Challenge = self
                    .call(Method::GET, "/api/auth/captcha", None, None, 40_960)
                    .await
                    .map_err(|f| f.message)?;
                if !challenge.valid() {
                    return Err(INVALID.into());
                }
                Ok(AccountReply::Challenge(challenge))
            }
            AccountRequest::Register { registration } => {
                let data = serde_json::to_value(registration).map_err(|_| INVALID.to_string())?;
                let registered: Registered = self
                    .call(Method::POST, "/api/auth/register", None, Some(data), 8192)
                    .await
                    .map_err(|f| f.message)?;
                Ok(AccountReply::Registered(registered))
            }
            AccountRequest::DeviceMemory => {
                let scope = self
                    .state
                    .lock()
                    .await
                    .as_ref()
                    .filter(|session| session.expires > Instant::now())
                    .map(|session| session.scope.to_string())
                    .ok_or_else(|| EXPIRED.to_string())?;
                let data: Value = self
                    .authorized(&scope, Method::GET, "/api/admin/copilot-security/devices", None, 64 * 1024)
                    .await?;
                Ok(AccountReply::DeviceMemory(data))
            }
            AccountRequest::SetDeviceMemory { enabled } => {
                let scope = self
                    .state
                    .lock()
                    .await
                    .as_ref()
                    .filter(|session| session.expires > Instant::now())
                    .map(|session| session.scope.to_string())
                    .ok_or_else(|| EXPIRED.to_string())?;
                let data: Value = self
                    .authorized(
                        &scope,
                        Method::PUT,
                        "/api/admin/copilot-security/devices/enabled",
                        Some(serde_json::json!({ "enabled": enabled })),
                        64 * 1024,
                    )
                    .await?;
                Ok(AccountReply::DeviceMemory(data))
            }
            AccountRequest::Login { username, password } => {
                if self.current().await.is_some() {
                    return Err("请先退出当前账户。".into());
                }
                let body = serde_json::json!({"username": username, "password":password});
                let result: LoginResult = self
                    .call(Method::POST, "/api/auth/login", None, Some(body), 24_576)
                    .await
                    .map_err(|f| f.message)?;
                let session = Self::session(result)?;
                let visible = session.public();
                self.admin_snapshot.store(
                    role_is_admin(&session.user.role),
                    Ordering::Release,
                );
                *self.state.lock().await = Some(session);
                Ok(AccountReply::Identity(Some(visible)))
            }
            AccountRequest::Logout { scope } => {
                let token = self.proof(&scope).await?;
                self.forget(&scope).await;
                let result = self
                    .call::<Value>(Method::POST, "/api/auth/logout", Some(token), None, 8192)
                    .await;
                match result {
                    Ok(_) => Ok(AccountReply::Identity(None)),
                    Err(failure) if failure.status == StatusCode::UNAUTHORIZED => {
                        Ok(AccountReply::Identity(None))
                    }
                    Err(_) => Err("已退出本机账户。主站暂未确认会话注销。".into()),
                }
            }
        }
    }
    fn session(result: LoginResult) -> Result<Session, String> {
        if !result.token_type.eq_ignore_ascii_case("Bearer")
            || result.access_token.is_empty()
            || result.access_token.len() > 8192
            || result.user.id <= 0
            || result.user.username.is_empty()
            || result.expires_in == 0
        {
            return Err(INVALID.into());
        }
        let mut token = header::HeaderValue::from_str(&format!("Bearer {}", result.access_token))
            .map_err(|_| INVALID.to_string())?;
        token.set_sensitive(true);
        let expires = Instant::now()
            .checked_add(Duration::from_secs(result.expires_in))
            .ok_or_else(|| INVALID.to_string())?;
        Ok(Session {
            user: result.user,
            token,
            expires,
            scope: Uuid::new_v4(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unsupported_operation_reports_site_capability_and_preserves_login() {
        let error = failure(StatusCode::METHOD_NOT_ALLOWED, None);
        assert_eq!(error.message, "当前主站不支持这项操作。");
        assert!(!error.invalidates);
    }

    fn login() -> LoginResult {
        LoginResult {
            access_token: "test-secret".into(),
            token_type: "bearer".into(),
            expires_in: 60,
            user: Person {
                id: 9007199254740993,
                username: "person".into(),
                nickname: None,
                role: "reviewer".into(),
            },
        }
    }

    #[test]
    fn snapshot_keeps_full_identity_and_excludes_proof() {
        let session = DesktopAccount::session(login()).unwrap();
        let result = serde_json::to_value(session.public()).unwrap();
        assert_eq!(result["id"], "9007199254740993");
        assert!(result.get("access_token").is_none());
        assert!(!result.to_string().contains("test-secret"));
        assert!(session.token.is_sensitive());
    }

    #[test]
    fn scope_expires_and_prior_scope_cannot_clear_new_identity() {
        tauri::async_runtime::block_on(async {
            let account = DesktopAccount::default();
            let first = DesktopAccount::session(login()).unwrap();
            let old = first.scope.to_string();
            *account.state.lock().await = Some(first);
            assert!(account.proof(&old).await.is_ok());
            let second = DesktopAccount::session(login()).unwrap();
            let fresh = second.scope.to_string();
            *account.state.lock().await = Some(second);
            account.forget(&old).await;
            assert!(account.proof(&old).await.is_err());
            assert!(account.proof(&fresh).await.is_ok());
            account.state.lock().await.as_mut().unwrap().expires = Instant::now();
            assert!(account.current().await.is_none());
            assert!(account.proof(&fresh).await.is_err());
        });
    }

    #[test]
    fn challenge_refuses_other_formats_and_unbounded_images() {
        let mut captcha = Challenge {
            captcha_id: Uuid::new_v4().simple().to_string(),
            question: "输入 6 位字符".into(),
            image_data: "data:image/svg+xml;base64,AAAA".into(),
            beta_registration_enabled: true,
        };
        assert!(!captcha.valid());
        let mut png = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR".to_vec();
        png.extend_from_slice(&168u32.to_be_bytes());
        png.extend_from_slice(&56u32.to_be_bytes());
        captcha.image_data = format!("data:image/png;base64,{}", STANDARD.encode(&png));
        assert!(captcha.valid());
        png[16] = 255;
        captcha.image_data = format!("data:image/png;base64,{}", STANDARD.encode(png));
        assert!(!captcha.valid());
    }
}
#[cfg(test)]
mod snapshot_tests {
    use super::*;

    #[test]
    fn role_snapshot_maps_admin_and_regular_roles() {
        assert!(role_is_admin("admin"));
        assert!(role_is_admin("super_admin"));
        assert!(!role_is_admin("user"));
        assert!(!role_is_admin(""));
    }

    #[test]
    fn admin_snapshot_is_readable_while_state_lock_is_held() {
        let account = DesktopAccount::default();
        account.admin_snapshot.store(true, Ordering::Release);
        let reader = account.local_identity_reader();
        let guard = tauri::async_runtime::block_on(account.state.lock());
        assert!(reader.is_admin().unwrap());
        drop(guard);
        account.admin_snapshot.store(false, Ordering::Release);
        assert!(!reader.is_admin().unwrap());
    }
}

#[cfg(test)]
mod login_flow_tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    fn fixture_response(path: &str) -> String {
        if path.contains("/api/auth/login") {
            r#"{"code":0,"data":{"access_token":"synthetic","token_type":"Bearer","expires_in":300,"user":{"id":9,"username":"admin-fixture","role":"admin"}}}"#.into()
        } else if path.contains("/api/auth/me") {
            r#"{"code":0,"data":{"id":9,"username":"admin-fixture","role":"admin"}}"#.into()
        } else {
            r#"{"code":0,"data":{}}"#.into()
        }
    }

    #[test]
    fn admin_login_current_and_logout_keep_role_snapshot_in_sync() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            for _ in 0..2 {
                let (mut stream, _) = listener.accept().unwrap();
                stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
                let mut bytes = Vec::new();
                let mut buf = [0; 4096];
                let split = loop {
                    let n = stream.read(&mut buf).unwrap();
                    assert!(n > 0);
                    bytes.extend_from_slice(&buf[..n]);
                    if let Some(pos) = bytes.windows(4).position(|w| w == b"\r\n\r\n") {
                        break pos + 4;
                    }
                };
                let head = String::from_utf8_lossy(&bytes[..split]);
                let path = head.lines().next().unwrap_or("").split_whitespace().nth(1).unwrap_or("/");
                let body = fixture_response(path);
                write!(stream, "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body).unwrap();
            }
        });
        tauri::async_runtime::block_on(async {
            let account = DesktopAccount { test_origin: Some(origin), ..Default::default() };
            let reply = account.run(AccountRequest::Login {
                username: "admin-fixture".into(),
                password: "synthetic".into(),
            }).await.unwrap();
            let AccountReply::Identity(Some(identity)) = reply else { panic!("login identity") };
            assert!(account.local_identity_reader().is_admin().unwrap());
            assert!(matches!(account.run(AccountRequest::Current).await.unwrap(), AccountReply::Identity(Some(_))));
            account.run(AccountRequest::Logout { scope: identity.scope.clone() }).await.unwrap();
            assert!(!account.local_identity_reader().is_admin().unwrap());
        });
        server.join().unwrap();
    }
}

#[cfg(test)]
mod transport_tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    #[test]
    fn real_requests_separate_registration_human_and_expired_authority() {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", server.local_addr().unwrap());
        let fixture = std::thread::spawn(move || {
            for (path, status, body, authorized) in [
                (
                    "/api/auth/register",
                    "200 OK",
                    r#"{"code":0,"data":{"user_id":7,"username":"fixture"}}"#,
                    false,
                ),
                (
                    "/api/auth/login",
                    "200 OK",
                    r#"{"code":0,"data":{"access_token":"synthetic-authority","token_type":"bearer","expires_in":300,"user":{"username":"fixture","id":7,"role":"user"}}}"#,
                    false,
                ),
                (
                    "/api/me/desktop-assistant/sessions",
                    "200 OK",
                    r#"{"code":0,"data":{"sessions":[]}}"#,
                    true,
                ),
                (
                    "/api/me/token-usage",
                    "403 Forbidden",
                    r#"{"code":40310,"data":null}"#,
                    true,
                ),
                (
                    "/api/auth/me",
                    "200 OK",
                    r#"{"code":0,"data":{"username":"fixture"}}"#,
                    true,
                ),
                (
                    "/api/auth/me",
                    "403 Forbidden",
                    r#"{"code":40301,"data":null}"#,
                    true,
                ),
            ] {
                let (mut stream, _) = server.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let mut bytes = Vec::new();
                let mut buf = [0; 4096];
                let split = loop {
                    let n = stream.read(&mut buf).unwrap();
                    assert!(n > 0);
                    bytes.extend_from_slice(&buf[..n]);
                    if let Some(s) = bytes.windows(4).position(|s| s == b"\r\n\r\n") {
                        break s + 4;
                    }
                };
                let head = String::from_utf8(bytes[..split].to_vec())
                    .unwrap()
                    .to_lowercase();
                assert!(head.lines().next().unwrap().contains(&format!(" {path} ")));
                assert_eq!(
                    head.contains("authorization: bearer synthetic-authority"),
                    authorized
                );
                let size: usize = head
                    .lines()
                    .find_map(|line| line.strip_prefix("content-length: "))
                    .unwrap_or("0")
                    .parse()
                    .unwrap();
                while bytes.len() < split + size {
                    let n = stream.read(&mut buf).unwrap();
                    assert!(n > 0);
                    bytes.extend_from_slice(&buf[..n]);
                }
                if path == "/api/auth/register" {
                    let input: Value = serde_json::from_slice(&bytes[split..]).unwrap();
                    assert_eq!(input["captcha_id"], "fixture");
                    assert_eq!(input["beta_code"], "INVITE");
                }
                write!(stream,"HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).unwrap();
            }
        });
        tauri::async_runtime::block_on(async {
            let account = DesktopAccount {
                test_origin: Some(origin),
                ..Default::default()
            };
            let registration = Registration {
                username: "fixture".into(),
                password: "test-password-for-fixture".into(),
                email: None,
                nickname: None,
                captcha_id: "fixture".into(),
                captcha_answer: "ABCDEF".into(),
                beta_code: Some("INVITE".into()),
            };
            assert!(matches!(
                account
                    .run(AccountRequest::Register { registration })
                    .await
                    .unwrap(),
                AccountReply::Registered(_)
            ));
            assert!(account.current().await.is_none());
            let identity = account
                .run(
                    AccountRequest::Login {
                        username: "fixture".into(),
                        password: "test-password-for-fixture".into(),
                    },
                )
                .await
                .unwrap();
            let AccountReply::Identity(Some(person)) = identity else {
                panic!()
            };
            let listed = account.assistant(
                &person.scope, super::super::desktop_assistant::AssistantRequest::List {},
            ).await.unwrap();
            assert_eq!(serde_json::to_value(listed).unwrap(),
                serde_json::json!({"kind":"sessions","data":{"sessions":[]}}));
            assert!(account
                .authorized::<Value>(
                    &person.scope,
                    Method::GET,
                    "/api/me/token-usage",
                    None,
                    4096
                )
                .await
                .is_err());
            assert!(account.current().await.is_some());
            let me = account
                .authorized::<Value>(&person.scope, Method::GET, "/api/auth/me", None, 4096)
                .await
                .unwrap();
            assert_eq!(me["username"], "fixture");
            assert_eq!(
                account
                    .authorized::<Value>(&person.scope, Method::GET, "/api/auth/me", None, 4096)
                    .await
                    .unwrap_err(),
                EXPIRED
            );
            assert!(account.current().await.is_none());
        });
        fixture.join().unwrap();
    }

    #[test]
    fn in_flight_response_for_a_cannot_read_or_clear_b() {
        for status in ["200 OK", "401 Unauthorized"] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let origin = format!("http://{}", listener.local_addr().unwrap());
            let (received, waiting) = tokio::sync::oneshot::channel();
            let (unblock, response) = std::sync::mpsc::channel();
            let server = std::thread::spawn(move || {
                let (mut conn, _) = listener.accept().unwrap();
                let mut input = [0; 4096];
                assert!(conn.read(&mut input).unwrap() > 0);
                received.send(()).unwrap();
                response.recv_timeout(Duration::from_secs(5)).unwrap();
                let body = r#"{"code":0,"data":"account-A-only"}"#;
                write!(
                    conn,
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                )
                .unwrap();
            });
            tauri::async_runtime::block_on(async {
                let account = std::sync::Arc::new(DesktopAccount {
                    test_origin: Some(origin),
                    ..Default::default()
                });
                fn signed(id: i64) -> Session {
                    DesktopAccount::session(
                        LoginResult {
                            access_token: "synthetic-only".into(),
                            token_type: "Bearer".into(),
                            expires_in: 60,
                            user: Person {
                                id,
                                username: "fixture".into(),
                                nickname: None,
                                role: "user".into(),
                            },
                        },
                    )
                    .unwrap()
                }
                let a = signed(15);
                let scope_a = a.scope.to_string();
                *account.state.lock().await = Some(a);
                let worker = account.clone();
                let request = tokio::spawn(async move {
                    worker
                        .authorized::<String>(&scope_a, Method::GET, "/api/auth/me", None, 4096)
                        .await
                });
                tokio::time::timeout(Duration::from_secs(5), waiting)
                    .await
                    .unwrap()
                    .unwrap();
                let b = signed(20);
                let scope_b = b.scope.to_string();
                *account.state.lock().await = Some(b);
                unblock.send(()).unwrap();
                assert_eq!(request.await.unwrap().unwrap_err(), EXPIRED);
                assert_eq!(account.current().await.unwrap().scope, scope_b);
            });
            server.join().unwrap();
        }
    }

    #[test]
    fn unique_super_admin_matches_only_admin_super_admin() {
        let make = |username: &str, role: &str| Identity {
            id: "1".into(),
            scope: "scope".into(),
            username: username.into(),
            nickname: None,
            role: role.into(),
            expires_in: 60,
        };
        assert!(make("admin", "super_admin").is_unique_super_admin());
        assert!(!make("pricing-admin", "super_admin").is_unique_super_admin());
        assert!(!make("admin", "admin").is_unique_super_admin());
        assert!(!make("user1", "user").is_unique_super_admin());
    }
}

#[cfg(test)]
#[path = "desktop_sections_transport_tests.rs"]
mod section_transport_tests;

#[cfg(test)]
#[path = "desktop_personal_transport_tests.rs"]
mod personal_transport_tests;

#[path = "desktop_source_transfers.rs"]
pub(crate) mod source_transfers;
#[path="desktop_review_reports.rs"]
pub(crate) mod review_reports;
#[path="desktop_company_knowledge.rs"]
pub(crate) mod company_knowledge;

#[cfg(test)]
#[path = "desktop_role_http_contract_test.rs"]
mod role_http_contract;
