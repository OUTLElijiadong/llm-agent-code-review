use std::{
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::{atomic::{AtomicBool, Ordering}, OnceLock},
    time::Duration,
};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use reqwest::{header, redirect, Client, Method, StatusCode};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::sync::Mutex;
use uuid::Uuid;

use super::desktop_assistant::{self, AssistantRequest, AssistantResponse};

pub(super) const ORIGIN: &str = "https://www.lijiadong.cn";
const PAIRING_API: &str = "/api/desktop-devices";
#[allow(dead_code)]
const DISPATCH_API: &str = "/api/desktop-review-dispatch";
const PAIRING_TIMEOUT: Duration = Duration::from_secs(12);
const MAX_REPLY_BYTES: usize = 12 * 1024;
const MAX_WORKSPACE_REPLY_BYTES: usize = 64 * 1024;
const MAX_LOCAL_CREDENTIAL_BYTES: u64 = 1024;
const CREDENTIAL_FILE: &str = ".desktop-pairing.json";

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
struct Credential {
    device_id: Uuid,
    secret: String,
}

#[derive(Clone, Deserialize, Serialize)]
pub(crate) struct Pairing {
    pairing_id: Uuid,
    user_code: String,
    expires_at: String,
    poll_after_seconds: u16,
}

struct Pending {
    pairing: Pairing,
    secret: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum PairState {
    Pending,
    Approved,
}

#[derive(Deserialize)]
struct PairingStatus {
    state: PairState,
    device_id: Option<Uuid>,
}

#[allow(dead_code)]
#[derive(Deserialize)]
struct RemoteDevice {
    device_id: Uuid,
    online: bool,
    accepting: bool,
}

#[derive(Serialize)]
pub(crate) struct LocalDevice {
    pub paired: bool,
    pub online: bool,
    pub accepting: bool,
    remote_enabled: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct WorkspaceContext {
    account: WorkspaceAccount,
    device: WorkspaceDevice,
    recent_jobs: Vec<WorkspaceJob>,
    shared_agents: Vec<WorkspaceAgent>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct WorkspaceAccount {
    #[serde(serialize_with = "serialize_account_id")]
    id: i64,
    username: String,
    display_name: Option<String>,
}

// Keep the server's numeric response contract while preserving all 64 bits in the UI.
fn serialize_account_id<S: serde::Serializer>(id: &i64, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.collect_str(id)
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct WorkspaceDevice {
    device_id: Uuid,
    display_name: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct WorkspaceJob {
    job_id: Uuid,
    status: WorkspaceJobStatus,
    reason: Option<String>,
    created_at: String,
    started_at: Option<String>,
    finished_at: Option<String>,
    total_findings: Option<u8>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum WorkspaceJobStatus {
    Queued,
    Running,
    Succeeded,
    Failed,
    Expired,
    Cancelled,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct WorkspaceAgent {
    publication_id: i64,
    version_id: i64,
    version_number: i64,
    content_sha256: String,
    title: String,
    license: String,
    attribution: String,
}

impl WorkspaceContext {
    pub(crate) fn account_id(&self) -> i64 { self.account.id }
    #[allow(dead_code)]
    pub(crate) fn account_username(&self) -> &str { &self.account.username }

    fn matches_device(&self, device_id: Uuid) -> bool {
        self.device.device_id == device_id
            && self.account.id > 0
            && self.recent_jobs.len() <= 20
            && self.shared_agents.len() <= 20
            && self.shared_agents.iter().all(|agent| {
                (1..=9_007_199_254_740_991).contains(&agent.publication_id)
                    && (1..=9_007_199_254_740_991).contains(&agent.version_id)
            })
    }
}

#[derive(Deserialize)]
struct Envelope<T> {
    code: i32,
    data: Option<T>,
}

#[derive(Default)]
pub(crate) struct DesktopDevice {
    client: OnceLock<Result<Client, String>>,
    pending: Mutex<Option<Pending>>,
    credential_access: Mutex<()>,
    online: AtomicBool,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum RequestFailure {
    Unavailable,
    Unauthorized,
    Forbidden,
    Gone,
    Conflict,
    RateLimited,
    InvalidReply,
}

impl RequestFailure {
    pub(super) fn feedback(self) -> String {
        match self {
            Self::Unavailable => "暂时无法连接主站。".into(),
            Self::Unauthorized => "设备配对已失效。".into(),
            Self::Forbidden => "设备没有访问权限。".into(),
            Self::Gone => "配对码已失效，请重新生成。".into(),
            Self::Conflict => "设备授权已变化，请重新确认。".into(),
            Self::RateLimited => "请求过于频繁，请稍后重试。".into(),
            Self::InvalidReply => "设备状态无法核对。".into(),
        }
    }
}

impl DesktopDevice {
    fn client(&self) -> Result<&Client, String> {
        self.client.get_or_init(|| {
            Client::builder()
                .https_only(true)
                .no_proxy()
                .redirect(redirect::Policy::none())
                .timeout(PAIRING_TIMEOUT)
                .connect_timeout(Duration::from_secs(6))
                .tls_version_min(reqwest::tls::Version::TLS_1_2)
                .build()
                .map_err(|_| "无法初始化主站连接。".to_owned())
        })
        .as_ref().map_err(Clone::clone)
    }

    pub async fn workspace_context(
        &self,
        root: &Path,
        include_shared_agents: bool,
    ) -> Result<Option<WorkspaceContext>, String> {
        let credential = {
            let _access = self.credential_access.lock().await;
            read_credential(root)?
        };
        let Some(credential) = credential else { return Ok(None) };
        let context = self.read_context(&credential, include_shared_agents).await?;
        let _access = self.credential_access.lock().await;
        if !read_credential(root)?.is_some_and(|latest| {
            latest.device_id == credential.device_id && latest.secret == credential.secret
        }) {
            return Err(RequestFailure::Unauthorized.feedback());
        }
        Ok(Some(context))
    }

    async fn read_context(&self, credential: &Credential, include_shared_agents: bool) -> Result<WorkspaceContext, String> {
        let proof = authorization(credential.device_id, &credential.secret)?;
        let query = if include_shared_agents { "?include_shared_agents=true" } else { "" };
        let reply = self.client()?
            .get(format!("{ORIGIN}{PAIRING_API}/workspace-context{query}"))
            .header(header::AUTHORIZATION, proof);
        let context: WorkspaceContext = read_reply(reply, MAX_WORKSPACE_REPLY_BYTES)
            .await.map_err(RequestFailure::feedback)?;
        if !context.matches_device(credential.device_id) {
            return Err(RequestFailure::InvalidReply.feedback());
        }
        Ok(context)
    }

    pub async fn assistant(
        &self,
        root: &Path,
        expected_device_id: Uuid,
        request: AssistantRequest,
    ) -> Result<AssistantResponse, String> {
        request.validate()?;
        if expected_device_id.is_nil() {
            return Err(desktop_assistant::feedback(RequestFailure::Unauthorized));
        }
        let credential = {
            let _access = self.credential_access.lock().await;
            read_credential(root)?
                .filter(|credential| credential.device_id == expected_device_id)
                .ok_or_else(|| desktop_assistant::feedback(RequestFailure::Unauthorized))?
        };
        let proof = authorization(credential.device_id, &credential.secret)?;
        let result = request.execute(self.client()?, proof).await;
        let _access = self.credential_access.lock().await;
        if read_credential(root)?.as_ref() != Some(&credential) {
            return Err(desktop_assistant::feedback(RequestFailure::Unauthorized));
        }
        result.map_err(desktop_assistant::feedback)
    }

    pub(super) async fn enterprise_directory(
        &self,
        root: &Path,
        expected_device_id: Uuid,
        expected_account_id: &str,
        request: super::desktop_enterprise_directory::Request,
    ) -> Result<super::desktop_enterprise_directory::DirectoryPage, String> {
        use super::desktop_enterprise_directory::PAIRING_LOST;

        let runner = RunnerProof::load(root)?
            .filter(|proof| proof.device_id() == expected_device_id)
            .ok_or(PAIRING_LOST)?;
        let result = request
            .execute(self.client()?, runner.header.clone(), expected_device_id, expected_account_id)
            .await;
        if !runner.is_current(root) {
            return Err(PAIRING_LOST.into());
        }
        result
    }

    pub(super) async fn enterprise_activity(
        &self,
        root: &Path,
        expected_device_id: Uuid,
        expected_account_id: &str,
        request: super::desktop_enterprise_activity::Request,
    ) -> Result<super::desktop_enterprise_activity::Activity, String> {
        use super::desktop_enterprise_directory::PAIRING_LOST;

        let runner = RunnerProof::load(root)?
            .filter(|proof| proof.device_id() == expected_device_id)
            .ok_or(PAIRING_LOST)?;
        let result = request
            .execute(self.client()?, runner.header.clone(), expected_device_id, expected_account_id)
            .await;
        if !runner.is_current(root) {
            return Err(PAIRING_LOST.into());
        }
        result
    }

    pub(super) async fn enterprise_community(
        &self,
        root: &Path,
        expected_device_id: Uuid,
        expected_account_id: &str,
        request: super::desktop_enterprise_community::Request,
    ) -> Result<super::desktop_enterprise_community::Community, String> {
        use super::desktop_enterprise_directory::PAIRING_LOST;

        let runner = RunnerProof::load(root)?
            .filter(|proof| proof.device_id() == expected_device_id)
            .ok_or(PAIRING_LOST)?;
        let result = request
            .execute(self.client()?, runner.header.clone(), expected_device_id, expected_account_id)
            .await;
        if !runner.is_current(root) {
            return Err(PAIRING_LOST.into());
        }
        result
    }

    pub(super) async fn enterprise_chat(
        &self,
        root: &Path,
        expected_device_id: Uuid,
        expected_account_id: &str,
        request: super::desktop_enterprise_chat::Request,
    ) -> Result<super::desktop_enterprise_chat::Chat, String> {
        use super::desktop_enterprise_directory::PAIRING_LOST;

        let runner = RunnerProof::load(root)?
            .filter(|proof| proof.device_id() == expected_device_id)
            .ok_or(PAIRING_LOST)?;
        let result = request
            .execute(self.client()?, runner.header.clone(), expected_device_id, expected_account_id)
            .await;
        if !runner.is_current(root) {
            return Err(PAIRING_LOST.into());
        }
        result
    }

    pub(super) async fn enterprise_assistant(
        &self,
        root: &Path,
        expected_device_id: Uuid,
        expected_account_id: &str,
        request: super::desktop_enterprise_assistant::Request,
    ) -> Result<super::desktop_enterprise_assistant::Reply, String> {
        use super::desktop_enterprise_directory::PAIRING_LOST;

        let runner = RunnerProof::load(root)?
            .filter(|proof| proof.device_id() == expected_device_id)
            .ok_or(PAIRING_LOST)?;
        let result = request
            .execute(self.client()?, runner.header.clone(), expected_device_id, expected_account_id)
            .await;
        if !runner.is_current(root) {
            return Err(PAIRING_LOST.into());
        }
        result
    }

    pub(super) async fn billing_checkout(
        &self,
        root: &Path,
        expected_device_id: Uuid,
        expected_account_id: &str,
        request: super::desktop_billing_checkout::Request,
    ) -> Result<super::desktop_billing_checkout::Reply, String> {
        use super::desktop_enterprise_directory::PAIRING_LOST;

        let runner = RunnerProof::load(root)?
            .filter(|proof| proof.device_id() == expected_device_id)
            .ok_or(PAIRING_LOST)?;
        let result = request
            .execute(self.client()?, runner.header.clone(), expected_device_id, expected_account_id)
            .await;
        if !runner.is_current(root) {
            return Err(PAIRING_LOST.into());
        }
        result
    }

    pub(super) async fn billing(
        &self,
        root: &Path,
        expected_device_id: Uuid,
        expected_account_id: &str,
        request: super::desktop_billing::Request,
    ) -> Result<super::desktop_billing::Wallet, String> {
        use super::desktop_enterprise_directory::PAIRING_LOST;

        let runner = RunnerProof::load(root)?
            .filter(|proof| proof.device_id() == expected_device_id)
            .ok_or(PAIRING_LOST)?;
        let result = request
            .execute(self.client()?, runner.header.clone(), expected_device_id, expected_account_id)
            .await;
        if !runner.is_current(root) {
            return Err(PAIRING_LOST.into());
        }
        result
    }

    pub async fn start(&self, root: &Path, display_name: &str) -> Result<Pairing, String> {
        let mut pending = self.pending.lock().await;
        {
            let _credential_access = self.credential_access.lock().await;
            if read_credential(root)?.is_some() {
                return Err("这台电脑已经配对。".into());
            }
        }
        if let Some(pending) = pending.as_ref() {
            return Ok(pending.pairing.clone());
        }
        let name = display_name.trim();
        if name.is_empty() || name.chars().count() > 60 || name.chars().any(char::is_control) {
            return Err("请填写有效的电脑名称。".into());
        }
        let mut proof = [0_u8; 32];
        getrandom::fill(&mut proof).map_err(|_| "无法生成本机配对凭据。".to_owned())?;
        let secret = URL_SAFE_NO_PAD.encode(proof);
        let body = serde_json::json!({
            "display_name": name,
            "platform": std::env::consts::OS,
            "proof_sha256": hex::encode(Sha256::digest(proof)),
        });
        let pairing: Pairing = request(self.client()?, Method::POST, &format!("{PAIRING_API}/pairings"), body, None)
            .await.map_err(RequestFailure::feedback)?;
        if pairing.user_code.len() != 9 || !(1..=30).contains(&pairing.poll_after_seconds) {
            return Err(RequestFailure::InvalidReply.feedback());
        }
        *pending = Some(Pending { pairing: pairing.clone(), secret });
        Ok(pairing)
    }

    pub async fn poll(&self, root: &Path, person: Option<i64>) -> Result<bool, String> {
        let mut pending = self.pending.lock().await;
        let active = pending.as_ref().ok_or_else(|| "请先生成配对码。".to_owned())?;
        let path = format!("{PAIRING_API}/pairings/{}/status", active.pairing.pairing_id);
        let proof = authorization(active.pairing.pairing_id, &active.secret)?;
        let reply = request::<PairingStatus>(self.client()?, Method::POST, &path, serde_json::json!({}), Some(proof)).await;
        let reply = match reply {
            Ok(reply) => reply,
            Err(failure @ (RequestFailure::Unauthorized | RequestFailure::Gone)) => {
                *pending = None;
                return Err(failure.feedback());
            }
            Err(failure) => return Err(failure.feedback()),
        };
        match (reply.state, reply.device_id) {
            (PairState::Pending, None) => Ok(false),
            (PairState::Approved, Some(device_id)) if !device_id.is_nil() => {
                let credential = Credential { device_id, secret: active.secret.clone() };
                if let Some(person) = person {
                    let bound = self.read_context(&credential, false).await?;
                    if bound.account_id() != person {
                        *pending = None;
                        return Err("批准配对的账号与当前登录账户不同，请重新配对。".into());
                    }
                }
                let _credential_access = self.credential_access.lock().await;
                store_credential(root, &credential)?;
                self.online.store(false, Ordering::Relaxed);
                *pending = None;
                Ok(true)
            }
            _ => Err(RequestFailure::InvalidReply.feedback()),
        }
    }

    pub async fn cancel(&self) {
        *self.pending.lock().await = None;
    }

    pub fn local_status(&self, root: &Path, granted: Option<[u8; 32]>) -> Result<LocalDevice, String> {
        let proof = RunnerProof::load(root)?;
        let paired = proof.is_some();
        let online = paired && self.online.load(Ordering::Relaxed);
        let allowed = proof.as_ref().is_some_and(|proof| Some(proof.fingerprint()) == granted);
        Ok(LocalDevice { paired, online, accepting: online && allowed, remote_enabled: allowed })
    }

    #[allow(dead_code)]
    pub async fn heartbeat(
        &self, root: &Path, proof: &RunnerProof, accepting: bool,
    ) -> Result<LocalDevice, String> {
        let _credential_access = self.credential_access.lock().await;
        if !proof.is_current(root) {
            return Err(RequestFailure::Unauthorized.feedback());
        }
        let reply = request::<RemoteDevice>(
            self.client()?, Method::POST, &format!("{PAIRING_API}/heartbeat"),
            serde_json::json!({ "accepting": accepting }), Some(proof.header.clone()),
        ).await;
        if !proof.is_current(root) {
            return Err(RequestFailure::Unauthorized.feedback());
        }
        self.online.store(false, Ordering::Relaxed);
        match reply {
            Ok(device) if device.device_id == proof.device_id => {
                self.online.store(device.online, Ordering::Relaxed);
                Ok(LocalDevice { paired: true, online: device.online, accepting: device.accepting, remote_enabled: accepting })
            }
            Err(RequestFailure::Unauthorized) => {
                // Only a rejection of the still-current pairing can clear the credential.
                remove_credential(root)?;
                Ok(LocalDevice { paired: false, online: false, accepting: false, remote_enabled: false })
            }
            Err(RequestFailure::Unavailable | RequestFailure::RateLimited) => {
                Ok(LocalDevice { paired: true, online: false, accepting: false, remote_enabled: false })
            }
            Ok(_) => Err(RequestFailure::InvalidReply.feedback()),
            Err(failure) => Err(failure.feedback()),
        }
    }

    #[allow(dead_code)]
    async fn with_runner<T>(
        &self,
        root: &Path,
        proof: &RunnerProof,
        operation: impl std::future::Future<Output = Result<T, RequestFailure>>,
    ) -> Result<T, RequestFailure> {
        {
            let _access = self.credential_access.lock().await;
            if !proof.is_current(root) {
                return Err(RequestFailure::Unauthorized);
            }
        }
        let reply = operation.await;
        let _access = self.credential_access.lock().await;
        if !proof.is_current(root) {
            return Err(RequestFailure::Unauthorized);
        }
        reply
    }

    #[allow(dead_code)]
    async fn dispatch<T: DeserializeOwned>(
        &self, root: &Path, proof: &RunnerProof, method: Method, endpoint: &str,
        body: serde_json::Value,
    ) -> Result<T, RequestFailure> {
        self.with_runner(root, proof, async {
            let client = self.client().map_err(|_| RequestFailure::Unavailable)?;
            request(client, method, &format!("{DISPATCH_API}{endpoint}"), body, Some(proof.header.clone())).await
        }).await
    }

    #[allow(dead_code)]
    pub async fn set_target(
        &self, root: &Path, proof: &RunnerProof, ticket: Option<Uuid>,
    ) -> Result<(), RequestFailure> {
        self.dispatch::<serde_json::Value>(
            root, proof, Method::PUT, "/runner/target", serde_json::json!({ "target_ticket": ticket }),
        ).await.map(|_| ())
    }

    #[allow(dead_code)]
    pub async fn claim(
        &self, root: &Path, proof: &RunnerProof,
    ) -> Result<Option<DispatchJob>, RequestFailure> {
        let reply: ClaimResponse = self.dispatch(
            root, proof, Method::POST, "/runner/claim", serde_json::json!({}),
        ).await?;
        Ok(reply.job.map(|mut job| {
            job.claimed_by = proof.fingerprint();
            job
        }))
    }

    #[allow(dead_code)]
    pub async fn receipt(
        &self, root: &Path, proof: &RunnerProof, job: &DispatchJob, outcome: &DispatchOutcome,
    ) -> Result<(), RequestFailure> {
        if job.claimed_by != proof.fingerprint() {
            return Err(RequestFailure::Unauthorized);
        }
        let body = DispatchReceipt { lease_id: job.lease_id, outcome };
        self.dispatch::<serde_json::Value>(
            root, proof, Method::PUT, &format!("/runner/jobs/{}/receipt", job.job_id),
            serde_json::to_value(body).map_err(|_| RequestFailure::InvalidReply)?,
        ).await.map(|_| ())
    }
}

/// A native-only runner credential snapshot. Never serialized into the workbench.
#[derive(Clone, PartialEq, Eq)]
pub(crate) struct RunnerProof {
    device_id: Uuid,
    header: header::HeaderValue,
}

impl RunnerProof {
    pub fn load(root: &Path) -> Result<Option<Self>, String> {
        read_credential(root)?.map(|credential| {
            let device_id = credential.device_id;
            let header = authorization(device_id, &credential.secret)?;
            Ok(Self { device_id, header })
        }).transpose()
    }

    pub(super) fn device_id(&self) -> Uuid {
        self.device_id
    }

    pub fn fingerprint(&self) -> [u8; 32] {
        Sha256::digest(self.header.as_bytes()).into()
    }

    pub fn is_current(&self, root: &Path) -> bool {
        Self::load(root).is_ok_and(|current| current.as_ref() == Some(self))
    }
}

#[allow(dead_code)]
#[derive(Deserialize)]
pub(crate) struct DispatchJob {
    job_id: Uuid,
    pub target_ticket: Uuid,
    lease_id: Uuid,
    #[serde(skip)]
    claimed_by: [u8; 32],
}

#[allow(dead_code)]
#[derive(Deserialize)]
struct ClaimResponse {
    job: Option<DispatchJob>,
}

#[allow(dead_code)]
#[derive(Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub(crate) enum DispatchOutcome {
    Succeeded { result: DispatchResult },
    Failed { reason: DispatchFailure },
}

#[allow(dead_code)]
#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum DispatchFailure {
    TargetChanged,
    ReviewFailed,
    Unavailable,
}

#[allow(dead_code)]
#[derive(Serialize)]
struct DispatchReceipt<'a> {
    lease_id: Uuid,
    #[serde(flatten)]
    outcome: &'a DispatchOutcome,
}

#[allow(dead_code)]
#[derive(Serialize)]
pub(crate) struct DispatchResult {
    total_findings: usize,
    rule_counts: RuleCounts,
}

#[allow(dead_code)]
#[derive(Default, Serialize)]
struct RuleCounts {
    merge_conflict_markers: usize,
    mixed_line_endings: usize,
    missing_final_newline: usize,
    blank_line_whitespace: usize,
}

impl DispatchResult {
    pub fn from_findings(findings: &[crate::local_review_rules::Finding]) -> Option<Self> {
        if findings.len() > 30 {
            return None;
        }
        let mut rule_counts = RuleCounts::default();
        for finding in findings {
            let count = match finding.rule.as_str() {
                "merge_conflict_markers" => &mut rule_counts.merge_conflict_markers,
                "mixed_line_endings" => &mut rule_counts.mixed_line_endings,
                "missing_final_newline" => &mut rule_counts.missing_final_newline,
                "blank_line_whitespace" => &mut rule_counts.blank_line_whitespace,
                _ => return None,
            };
            *count += 1;
        }
        Some(Self { total_findings: findings.len(), rule_counts })
    }
}

async fn request<T: DeserializeOwned>(
    client: &Client, method: Method, endpoint: &str, data: serde_json::Value, proof: Option<header::HeaderValue>,
) -> Result<T, RequestFailure> {
    let mut request = client.request(method, format!("{ORIGIN}{endpoint}")).json(&data);
    if let Some(proof) = proof {
        request = request.header(header::AUTHORIZATION, proof);
    }
    read_reply(request, MAX_REPLY_BYTES).await
}

async fn read_reply<T: DeserializeOwned>(
    request: reqwest::RequestBuilder,
    max_bytes: usize,
) -> Result<T, RequestFailure> {
    let reply = request.send().await.map_err(|_| RequestFailure::Unavailable)?;
    read_reply_body(reply, max_bytes).await
}

pub(super) async fn read_assistant_reply<T: DeserializeOwned>(
    request: reqwest::RequestBuilder,
    max_bytes: usize,
) -> Result<Option<T>, RequestFailure> {
    let reply = request.send().await.map_err(|_| RequestFailure::Unavailable)?;
    match reply.status() {
        StatusCode::NOT_FOUND => Ok(None),
        StatusCode::FORBIDDEN => Err(RequestFailure::Forbidden),
        _ => read_reply_body(reply, max_bytes).await.map(Some),
    }
}

pub(super) async fn read_reply_body<T: DeserializeOwned>(
    mut reply: reqwest::Response,
    max_bytes: usize,
) -> Result<T, RequestFailure> {
    match reply.status() {
        StatusCode::OK => {}
        StatusCode::UNAUTHORIZED => return Err(RequestFailure::Unauthorized),
        StatusCode::NOT_FOUND | StatusCode::GONE => return Err(RequestFailure::Gone),
        StatusCode::CONFLICT => return Err(RequestFailure::Conflict),
        StatusCode::TOO_MANY_REQUESTS => return Err(RequestFailure::RateLimited),
        _ => return Err(RequestFailure::Unavailable),
    }
    let mut raw = Vec::new();
    while let Some(chunk) = reply.chunk().await.map_err(|_| RequestFailure::Unavailable)? {
        if raw.len() + chunk.len() > max_bytes {
            return Err(RequestFailure::InvalidReply);
        }
        raw.extend_from_slice(&chunk);
    }
    let message: Envelope<T> = serde_json::from_slice(&raw).map_err(|_| RequestFailure::InvalidReply)?;
    if message.code != 0 {
        return Err(RequestFailure::InvalidReply);
    }
    message.data.ok_or(RequestFailure::InvalidReply)
}

fn authorization(id: Uuid, secret: &str) -> Result<header::HeaderValue, String> {
    if id.is_nil() || URL_SAFE_NO_PAD.decode(secret).map_or(true, |bytes| bytes.len() != 32) {
        return Err("本机配对凭据无法核对。".into());
    }
    let mut value = header::HeaderValue::from_str(&format!("Prism-Device {id}.{secret}"))
        .map_err(|_| "本机配对凭据无效。".to_owned())?;
    value.set_sensitive(true);
    Ok(value)
}

fn credential_path(root: &Path) -> PathBuf { root.join(CREDENTIAL_FILE) }

fn read_credential(root: &Path) -> Result<Option<Credential>, String> {
    let path = credential_path(root);
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = match options.open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("无法读取本机配对凭据。".into()),
    };
    let metadata = file.metadata().map_err(|_| "无法读取本机配对凭据。".to_owned())?;
    if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() > MAX_LOCAL_CREDENTIAL_BYTES {
        return Err("本机配对凭据格式无效。".into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if metadata.permissions().mode() & 0o077 != 0 {
            return Err("本机配对凭据的文件权限无效。".into());
        }
    }
    let mut raw = Vec::new();
    file.take(MAX_LOCAL_CREDENTIAL_BYTES + 1).read_to_end(&mut raw)
        .map_err(|_| "无法读取本机配对凭据。".to_owned())?;
    serde_json::from_slice::<Credential>(&raw).map(Some)
        .map_err(|_| "本机配对凭据格式无效。".into())
}

fn store_credential(root: &Path, credential: &Credential) -> Result<(), String> {
    fn write(root: &Path, credential: &Credential) -> io::Result<()> {
        let mut directory = std::fs::DirBuilder::new();
        directory.recursive(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            directory.mode(0o700);
        }
        directory.create(root)?;
        if !std::fs::symlink_metadata(root)?.is_dir() {
            return Err(io::Error::other("invalid local device directory"));
        }
        let data = serde_json::to_vec(credential)?;
        let mut temporary = tempfile::NamedTempFile::new_in(root)?;
        temporary.write_all(&data)?;
        temporary.as_file().sync_all()?;
        temporary.persist_noclobber(credential_path(root))?;
        Ok(())
    }
    write(root, credential).map_err(|_| "无法保存本机配对凭据。".into())
}

#[allow(dead_code)]
pub(crate) fn quality_proof(root: &Path) -> Result<header::HeaderValue, String> {
    let credential = read_credential(root)?.ok_or_else(|| "请先配对这台电脑。".to_owned())?;
    authorization(credential.device_id, &credential.secret)
}

#[allow(dead_code)]
fn remove_credential(root: &Path) -> Result<(), String> {
    match std::fs::remove_file(credential_path(root)) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err("无法清除失效的设备凭据。".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workspace_account_keeps_large_identifiers_exact_in_the_webview() {
        let account: WorkspaceAccount = serde_json::from_value(serde_json::json!({
            "id": 9_007_199_254_740_993_i64,
            "username": "synthetic",
            "display_name": null
        })).unwrap();
        assert_eq!(serde_json::to_value(account).unwrap()["id"], "9007199254740993");
    }

    #[test]
    fn device_authorization_uses_only_a_scoped_sensitive_header() {
        let id = Uuid::new_v4();
        let secret = URL_SAFE_NO_PAD.encode([21_u8; 32]);
        let value = authorization(id, &secret).unwrap();
        assert!(value.is_sensitive());
        assert_eq!(value.to_str().unwrap(), format!("Prism-Device {id}.{secret}"));
        assert!(authorization(id, "invalid").is_err());
    }

    #[test]
    fn assistant_rejects_a_missing_or_changed_pairing_before_any_http_request() {
        let fixture = tempfile::tempdir().unwrap();
        let device = DesktopDevice::default();
        let credential = Credential { device_id: Uuid::new_v4(), secret: URL_SAFE_NO_PAD.encode([7_u8; 32]) };
        let invalid_device = || desktop_assistant::feedback(RequestFailure::Unauthorized);
        tauri::async_runtime::block_on(async {
            assert_eq!(device.assistant(fixture.path(), credential.device_id, AssistantRequest::List {}).await.err(), Some(invalid_device()));
            store_credential(fixture.path(), &credential).unwrap();
            for expected in [Uuid::nil(), Uuid::new_v4()] {
                assert_eq!(device.assistant(fixture.path(), expected, AssistantRequest::List {}).await.err(), Some(invalid_device()));
            }
            assert!(device.client.get().is_none());
        });
    }

    #[test]
    fn enterprise_directory_rejects_a_different_pairing_without_building_an_http_client() {
        use super::super::desktop_enterprise_directory::{Request, PAIRING_LOST};

        let local = tempfile::tempdir().unwrap();
        let device = DesktopDevice::default();
        let credential = Credential {
            device_id: Uuid::new_v4(),
            secret: URL_SAFE_NO_PAD.encode([31_u8; 32]),
        };
        tauri::async_runtime::block_on(async {
            let missing = device.enterprise_directory(local.path(), credential.device_id, "42",
                Request::Enterprises { after_id: None }).await;
            assert_eq!(missing.err().as_deref(), Some(PAIRING_LOST));
            store_credential(local.path(), &credential).unwrap();
            let different = device.enterprise_directory(local.path(), Uuid::new_v4(), "42",
                Request::Enterprises { after_id: None }).await;
            assert_eq!(different.err().as_deref(), Some(PAIRING_LOST));
            assert!(device.client.get().is_none());
        });
    }

    fn runner_fixture(root: &Path, id: Uuid, secret_byte: u8) -> RunnerProof {
        remove_credential(root).unwrap();
        let secret = URL_SAFE_NO_PAD.encode([secret_byte; 32]);
        store_credential(root, &Credential { device_id: id, secret }).unwrap();
        RunnerProof::load(root).unwrap().unwrap()
    }

    #[test]
    fn runner_rejects_a_rotated_proof_and_does_not_carry_over_acceptance() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        let device = DesktopDevice::default();
        let id = Uuid::new_v4();
        let original = runner_fixture(root, id, 2);
        assert!(device.local_status(root, Some(original.fingerprint())).unwrap().remote_enabled);

        // The UUID alone is insufficient, even when only the proof changes.
        let replacement = runner_fixture(root, id, 3);
        assert_ne!(original.fingerprint(), replacement.fingerprint());
        let status = device.local_status(root, Some(original.fingerprint())).unwrap();
        assert!(status.paired);
        assert!(!status.remote_enabled);

        tauri::async_runtime::block_on(async {
            assert_eq!(
                device.set_target(root, &original, Some(Uuid::new_v4())).await,
                Err(RequestFailure::Unauthorized)
            );
            assert!(device.client.get().is_none());
        });
    }

    #[test]
    fn runner_does_not_accept_an_old_reply_after_pairing_changes_in_flight() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        let device = DesktopDevice::default();
        let original = runner_fixture(root, Uuid::new_v4(), 4);
        let replacement_id = Uuid::new_v4();
        tauri::async_runtime::block_on(async {
            let reply = device.with_runner(root, &original, async {
                runner_fixture(root, replacement_id, 5);
                Ok("old acknowledgement")
            }).await;
            assert_eq!(reply, Err(RequestFailure::Unauthorized));
            assert_eq!(RunnerProof::load(root).unwrap().unwrap().device_id, replacement_id);
        });
    }

    #[test]
    fn runner_refuses_to_send_an_old_job_receipt_with_current_new_proof() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        let device = DesktopDevice::default();
        let original = runner_fixture(root, Uuid::new_v4(), 6);
        let job = DispatchJob {
            job_id: Uuid::new_v4(),
            target_ticket: Uuid::new_v4(),
            lease_id: Uuid::new_v4(),
            claimed_by: original.fingerprint(),
        };
        let replacement = runner_fixture(root, Uuid::new_v4(), 7);
        tauri::async_runtime::block_on(async {
            let outcome = DispatchOutcome::Failed { reason: DispatchFailure::TargetChanged };
            assert_eq!(device.receipt(root, &replacement, &job, &outcome).await,
                       Err(RequestFailure::Unauthorized));
            assert!(device.client.get().is_none());
        });
    }

    #[test]
    fn mobile_receipt_has_counts_and_no_original_review_text() {
        let findings = [crate::local_review_rules::Finding {
            rule: "missing_final_newline".into(), line: 17, message: "private review data".into(),
        }];
        let result = DispatchResult::from_findings(&findings).unwrap();
        let lease = Uuid::new_v4();
        let outcome = DispatchOutcome::Succeeded { result };
        let receipt = serde_json::to_value(DispatchReceipt { lease_id: lease, outcome: &outcome }).unwrap();
        assert_eq!(receipt, serde_json::json!({
            "lease_id": lease,
            "status": "succeeded",
            "result": {
                "total_findings": 1,
                "rule_counts": {
                    "merge_conflict_markers": 0,
                    "mixed_line_endings": 0,
                    "missing_final_newline": 1,
                    "blank_line_whitespace": 0,
                }
            }
        }));
    }

    #[test]
    fn credentials_persist_privately_and_cannot_be_replaced_implicitly() {
        let fixture = tempfile::tempdir().unwrap();
        let credential = Credential { device_id: Uuid::new_v4(), secret: URL_SAFE_NO_PAD.encode([5_u8; 32]) };
        assert!(read_credential(fixture.path()).unwrap().is_none());
        store_credential(fixture.path(), &credential).unwrap();
        assert!(store_credential(fixture.path(), &credential).is_err());
        assert_eq!(read_credential(fixture.path()).unwrap().unwrap().device_id, credential.device_id);
        remove_credential(fixture.path()).unwrap();
        assert!(read_credential(fixture.path()).unwrap().is_none());
    }
}
