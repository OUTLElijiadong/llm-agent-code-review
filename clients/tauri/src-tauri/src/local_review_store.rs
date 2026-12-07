use std::{
    fs::{self, DirBuilder, File, OpenOptions, TryLockError},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::{local_git_head::GitHead, local_review_rules::Finding};

const SCHEMA: u8 = 1;
const HISTORY_SIZE: usize = 40;
const MAX_REPORT_BYTES: u64 = 128 * 1024;
const MAX_TASK_BYTES: u64 = 16 * 1024;
const MAX_DISPLAY_TIMESTAMP: u64 = 8_640_000_000_000_000;

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum ReportMode {
    #[default]
    Fixed,
    Model,
}
#[derive(Debug, Deserialize, Serialize)]
pub(crate) struct LocalReviewReport {
    #[serde(default)]
    mode: ReportMode,
    pub schema_version: u8,
    #[serde(default)]
    pub report_key: Uuid,
    pub created_at_ms: u64,
    pub workspace: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_sha256: Option<String>,
    pub relative_path: String,
    pub content_sha256: String,
    pub findings: Vec<Finding>,
}

#[derive(Serialize)]
pub(crate) struct LocalReviewHistory {
    pub reports: Vec<LocalReviewReport>,
    pub unreadable: usize,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum LocalReviewFailure {
    SourceChanged,
    ScopeChanged,
    ReviewFailed,
    StorageUnavailable,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum LocalReviewTaskState {
    Running,
    Interrupted,
    Completed,
    Failed,
}

#[derive(Clone, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ReviewTaskBinding {
    pub scope_sha256: String,
    pub git_head: GitHead,
}

impl ReviewTaskBinding {
    fn valid(&self) -> bool {
        valid_content_sha256(&self.scope_sha256) && self.git_head.valid()
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct LocalReviewStart {
    schema_version: u8,
    task_key: Uuid,
    report_key: Uuid,
    created_at_ms: u64,
    workspace: String,
    relative_path: String,
    content_sha256: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    binding: Option<ReviewTaskBinding>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct LocalReviewFailed {
    finished_at_ms: u64,
    reason: LocalReviewFailure,
}

pub(crate) struct RunningLocalReview {
    start: LocalReviewStart,
    // The marker is locked before the task is published. After a crash, a
    // missing outcome and an available lock identify an interrupted task.
    _lock: File,
}

impl RunningLocalReview {
    pub fn task_key(&self) -> Uuid {
        self.start.task_key
    }
}

#[derive(Serialize)]
pub(crate) struct ResumedReviewTask {
    pub task_key: Uuid,
    pub report_key: Option<Uuid>,
    status: LocalReviewTaskState,
}

#[derive(Serialize)]
struct LocalReviewTask {
    task_key: Uuid,
    workspace: String,
    relative_path: String,
    content_sha256: String,
    created_at_ms: u64,
    finished_at_ms: Option<u64>,
    status: LocalReviewTaskState,
    report_key: Option<Uuid>,
    failure_reason: Option<LocalReviewFailure>,
}

#[derive(Serialize)]
pub(crate) struct LocalReviewTaskHistory {
    tasks: Vec<LocalReviewTask>,
    unreadable: usize,
}

enum TaskOutcome {
    Completed(LocalReviewReport),
    Failed(LocalReviewFailed),
}

pub(crate) struct LocalReviewStore {
    directory: PathBuf,
}

/// Keep legacy reports with unknown ownership outside every active namespace.
pub(crate) fn review_owner_area(app_data: &Path, owner: Option<i64>) -> io::Result<PathBuf> {
    let component = match owner {
        Some(id) if id > 0 => format!("local-review-account-{id}"),
        Some(_) => return Err(invalid_data("invalid review owner")),
        None => "local-review-guest".to_owned(),
    };
    crate::local_workspace_snapshot::private_app_directory(app_data, &component, true)?;
    Ok(app_data.join(component))
}

impl LocalReviewStore {
    pub fn open(app_data: &Path) -> io::Result<Self> {
        fs::create_dir_all(app_data)?;
        let directory = app_data.join("local-review-reports");
        ensure_private_directory(&directory)?;
        Ok(Self { directory })
    }

    pub fn open_existing(app_data: &Path) -> io::Result<Option<Self>> {
        let directory = app_data.join("local-review-reports");
        match fs::symlink_metadata(&directory) {
            Ok(metadata) if metadata.is_dir() => Ok(Some(Self { directory })),
            Ok(_) => Err(invalid_data("invalid review directory")),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        }
    }

    #[allow(dead_code)]
    pub fn save(
        &self,
        workspace: String,
        relative_path: String,
        source: &str,
        findings: Vec<Finding>,
    ) -> io::Result<LocalReviewReport> {
        self.save_in_mode(ReportMode::Fixed, workspace, None, relative_path, source, findings)
    }

    pub fn save_model(
        &self,
        workspace: String,
        workspace_sha256: Option<String>,
        relative_path: String,
        source: &str,
        findings: Vec<Finding>,
    ) -> io::Result<LocalReviewReport> {
        self.save_in_mode(ReportMode::Model, workspace, workspace_sha256, relative_path, source, findings)
    }

    fn save_in_mode(
        &self,
        mode: ReportMode,
        workspace: String,
        workspace_sha256: Option<String>,
        relative_path: String,
        source: &str,
        findings: Vec<Finding>,
    ) -> io::Result<LocalReviewReport> {
        let created_at_ms = timestamp_ms()?;
        let report = LocalReviewReport {
            schema_version: SCHEMA,
            mode,
            report_key: Uuid::new_v4(),
            created_at_ms,
            workspace,
            workspace_sha256,
            relative_path,
            content_sha256: hex::encode(Sha256::digest(source.as_bytes())),
            findings,
        };
        self.write_report(report, None)
    }

    fn write_report(
        &self,
        report: LocalReviewReport,
        destination: Option<PathBuf>,
    ) -> io::Result<LocalReviewReport> {
        let payload = serde_json::to_vec(&report)?;
        if payload.len() as u64 > MAX_REPORT_BYTES {
            return Err(invalid_data("report too large"));
        }

        let prefix = format!(".review-{:020}-", report.created_at_ms);
        let mut temporary = tempfile::Builder::new()
            .prefix(&prefix)
            .tempfile_in(&self.directory)?;
        let destination = match destination {
            Some(path) => path,
            None => {
                let name = temporary.path().file_name().and_then(|value| value.to_str())
                    .and_then(|value| value.strip_prefix('.'))
                    .ok_or_else(|| io::Error::other("invalid temporary report name"))?;
                self.directory.join(format!("{name}.json"))
            }
        };
        temporary.write_all(&payload)?;
        temporary.as_file().sync_all()?;
        temporary.persist_noclobber(destination)?;
        #[cfg(unix)]
        File::open(&self.directory)?.sync_all()?;
        Ok(report)
    }

    pub fn begin_task(
        &self,
        workspace: &str,
        relative: &str,
        expected: &str,
        binding: Option<ReviewTaskBinding>,
    ) -> io::Result<RunningLocalReview> {
        if !valid_task_location(workspace, relative) || binding.as_ref().is_some_and(|value| !value.valid()) {
            return Err(invalid_data("invalid review task location"));
        }
        let start = LocalReviewStart {
            schema_version: SCHEMA,
            task_key: Uuid::new_v4(),
            report_key: Uuid::new_v4(),
            created_at_ms: timestamp_ms()?,
            workspace: workspace.to_owned(),
            relative_path: relative.to_owned(),
            content_sha256: hex::encode(Sha256::digest(expected.as_bytes())),
            binding,
        };
        let path = self.task_path(start.task_key)?;
        let directory = path.parent().ok_or_else(|| invalid_data("invalid task path"))?;
        // Keep the lock on an empty marker so readers can still read the
        // task JSON when the operating system enforces mandatory file locks.
        let lock = tempfile::Builder::new().prefix(".lock-").tempfile_in(directory)?
            .persist_noclobber(self.lock_path(start.task_key)?)?;
        lock.try_lock().map_err(io::Error::from)?;
        let mut temporary = tempfile::Builder::new().prefix(".start-").tempfile_in(directory)?;
        serde_json::to_writer(&mut temporary, &start)?;
        temporary.as_file().sync_all()?;
        temporary.persist_noclobber(&path)?;
        sync_directory(directory)?;
        Ok(RunningLocalReview { start, _lock: lock })
    }

    pub fn complete_task(
        &self,
        task: &RunningLocalReview,
        findings: Vec<Finding>,
    ) -> io::Result<LocalReviewReport> {
        let start = &task.start;
        if self.task_outcome(start)?.is_some() {
            return Err(io::Error::new(io::ErrorKind::AlreadyExists, "review task already ended"));
        }
        let report = LocalReviewReport {
            schema_version: SCHEMA,
            mode: ReportMode::Fixed,
            report_key: start.report_key,
            created_at_ms: timestamp_ms()?.max(start.created_at_ms),
            workspace: start.workspace.clone(),
            workspace_sha256: start.binding.as_ref().map(|binding| binding.scope_sha256.clone()),
            relative_path: start.relative_path.clone(),
            content_sha256: start.content_sha256.clone(),
            findings,
        };
        self.write_report(report, Some(self.completed_path(start)))
    }

    pub fn fail_task(&self, task: &RunningLocalReview, reason: LocalReviewFailure) -> io::Result<()> {
        if self.task_outcome(&task.start)?.is_some() {
            return Ok(());
        }
        let path = self.failed_path(task.start.task_key)?;
        let directory = path.parent().ok_or_else(|| invalid_data("invalid task path"))?;
        let mut temporary = tempfile::Builder::new().prefix(".failed-").tempfile_in(directory)?;
        serde_json::to_writer(&mut temporary, &LocalReviewFailed {
            finished_at_ms: timestamp_ms()?.max(task.start.created_at_ms),
            reason,
        })?;
        temporary.as_file().sync_all()?;
        temporary.persist_noclobber(&path)?;
        sync_directory(directory)
    }

    fn recent_task_keys(&self) -> io::Result<(Vec<Uuid>, usize)> {
        let directory = self.directory.with_file_name("local-review-tasks");
        match fs::symlink_metadata(&directory) {
            Ok(metadata) if metadata.is_dir() => {}
            Ok(_) => return Err(invalid_data("invalid review task directory")),
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok((vec![], 0)),
            Err(error) => return Err(error),
        }
        let mut files = Vec::new();
        let mut unreadable = 0;
        for entry in fs::read_dir(&directory)? {
            let entry = entry?;
            let name = entry.file_name();
            if let Some(key) = name.to_str().and_then(review_task_key) {
                if entry.file_type()?.is_file() {
                    files.push((entry.metadata()?.modified()?, key));
                } else {
                    unreadable += 1;
                }
            }
        }
        files.sort_unstable_by(|first, second| second.cmp(first));
        Ok((files.into_iter().take(HISTORY_SIZE).map(|(_, key)| key).collect(), unreadable))
    }

    pub fn recent_tasks(&self) -> io::Result<LocalReviewTaskHistory> {
        let (keys, unreadable) = self.recent_task_keys()?;
        let mut history = LocalReviewTaskHistory { tasks: Vec::new(), unreadable };
        for key in keys {
            match self.read_task(key) {
                Ok(task) => history.tasks.push(task),
                Err(_) => history.unreadable += 1,
            }
        }
        Ok(history)
    }

    pub fn recent_scoped_task_key(
        &self,
        binding: &ReviewTaskBinding,
        relative: &str,
        content_sha256: &str,
    ) -> io::Result<Option<Uuid>> {
        let (keys, _) = self.recent_task_keys()?;
        Ok(keys.into_iter().find(|key| {
            self.checked_task_start(*key).is_ok_and(|start| start.matches(binding, relative, content_sha256))
        }))
    }

    pub fn resume_scoped_task(
        &self,
        key: Uuid,
        binding: &ReviewTaskBinding,
        relative: &str,
        content_sha256: &str,
    ) -> io::Result<Option<ResumedReviewTask>> {
        let start = self.checked_task_start(key)?;
        if !start.matches(binding, relative, content_sha256) {
            return Ok(None);
        }
        let task = self.task_from_start(start)?;
        Ok(Some(ResumedReviewTask {
            task_key: task.task_key,
            report_key: task.report_key,
            status: task.status,
        }))
    }

    pub fn task_report(&self, key: Uuid) -> io::Result<Option<LocalReviewReport>> {
        let mut file = match open_task_file(&self.task_path(key)?, false) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error),
        };
        let start = read_task_start(&mut file, key)?;
        match self.task_outcome(&start)? {
            Some(TaskOutcome::Completed(report)) => Ok(Some(report)),
            _ => Ok(None),
        }
    }

    fn checked_task_start(&self, key: Uuid) -> io::Result<LocalReviewStart> {
        let directory = self.directory.with_file_name("local-review-tasks");
        if !fs::symlink_metadata(&directory)?.is_dir() {
            return Err(invalid_data("invalid review task directory"));
        }
        let mut file = open_task_file(&directory.join(format!("task-{}.json", key.simple())), false)?;
        read_task_start(&mut file, key)
    }

    fn read_task(&self, key: Uuid) -> io::Result<LocalReviewTask> {
        self.task_from_start(self.checked_task_start(key)?)
    }

    fn task_from_start(&self, start: LocalReviewStart) -> io::Result<LocalReviewTask> {
        let marker = open_task_file(&self.lock_path(start.task_key)?, true)?;
        let running = match marker.try_lock() {
            Ok(()) => false,
            Err(TryLockError::WouldBlock) => true,
            Err(TryLockError::Error(error)) => return Err(error),
        };
        let (status, finished_at_ms, report_key, failure_reason) = match self.task_outcome(&start)? {
            Some(TaskOutcome::Completed(report)) => (
                LocalReviewTaskState::Completed, Some(report.created_at_ms), Some(report.report_key), None
            ),
            Some(TaskOutcome::Failed(failure)) => (
                LocalReviewTaskState::Failed, Some(failure.finished_at_ms), None, Some(failure.reason)
            ),
            None if running => (LocalReviewTaskState::Running, None, None, None),
            None => (LocalReviewTaskState::Interrupted, None, None, None),
        };
        Ok(LocalReviewTask {
            task_key: start.task_key,
            workspace: start.workspace,
            relative_path: start.relative_path,
            content_sha256: start.content_sha256,
            created_at_ms: start.created_at_ms,
            finished_at_ms,
            status,
            report_key,
            failure_reason,
        })
    }

    fn task_outcome(&self, start: &LocalReviewStart) -> io::Result<Option<TaskOutcome>> {
        match read_report(&self.completed_path(start)) {
            Ok(report) => {
                if report.mode != ReportMode::Fixed
                    || report.report_key != start.report_key
                    || report.workspace != start.workspace
                    || report.relative_path != start.relative_path
                    || report.content_sha256 != start.content_sha256
                    || report.created_at_ms < start.created_at_ms
                {
                    return Err(invalid_data("report does not match review task"));
                }
                return Ok(Some(TaskOutcome::Completed(report)));
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
        let mut file = match open_task_file(&self.failed_path(start.task_key)?, false) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error),
        };
        let failure: LocalReviewFailed = read_task_json(&mut file)?;
        if !(start.created_at_ms..=MAX_DISPLAY_TIMESTAMP).contains(&failure.finished_at_ms) {
            return Err(invalid_data("invalid review failure timestamp"));
        }
        Ok(Some(TaskOutcome::Failed(failure)))
    }

    fn task_directory(&self) -> io::Result<PathBuf> {
        let path = self.directory.with_file_name("local-review-tasks");
        ensure_private_directory(&path)?;
        Ok(path)
    }

    fn task_path(&self, key: Uuid) -> io::Result<PathBuf> {
        Ok(self.task_directory()?.join(format!("task-{}.json", key.simple())))
    }

    fn lock_path(&self, key: Uuid) -> io::Result<PathBuf> {
        Ok(self.task_directory()?.join(format!("lock-{}", key.simple())))
    }

    fn failed_path(&self, key: Uuid) -> io::Result<PathBuf> {
        Ok(self.task_directory()?.join(format!("failed-{}.json", key.simple())))
    }

    fn completed_path(&self, start: &LocalReviewStart) -> PathBuf {
        self.directory.join(format!("review-{:020}-{}.json", start.created_at_ms, start.report_key.simple()))
    }

    pub fn report_by_key(&self, report_key: Uuid) -> io::Result<Option<LocalReviewReport>> {
        let report = self.recent()?.reports.into_iter().find(|report| report.report_key == report_key);
        if report.is_some() {
            return Ok(report);
        }
        let task = self.recent_tasks()?.tasks.into_iter().find(|task| task.report_key == Some(report_key));
        let Some(task) = task else {
            return Ok(None);
        };
        Ok(self.task_report(task.task_key)?.filter(|report| report.report_key == report_key))
    }

    pub fn recent(&self) -> io::Result<LocalReviewHistory> {
        let mut files = Vec::new();
        for entry in fs::read_dir(&self.directory)? {
            let entry = entry?;
            let name = entry.file_name();
            if name.to_str().is_some_and(is_report_name) && entry.file_type()?.is_file() {
                files.push(entry.path());
            }
        }
        files.sort_unstable_by(|first, second| second.cmp(first));
        let mut history = LocalReviewHistory { reports: Vec::new(), unreadable: 0 };
        for path in files.into_iter().take(HISTORY_SIZE) {
            match read_report(&path) {
                Ok(report) => history.reports.push(report),
                Err(_) => history.unreadable += 1,
            }
        }
        Ok(history)
    }
}

impl LocalReviewStart {
    fn matches(&self, binding: &ReviewTaskBinding, relative: &str, content_sha256: &str) -> bool {
        self.binding.as_ref() == Some(binding)
            && self.relative_path == relative
            && self.content_sha256 == content_sha256
    }
}

fn timestamp_ms() -> io::Result<u64> {
    SystemTime::now().duration_since(UNIX_EPOCH).map_err(io::Error::other)?
        .as_millis().try_into().map_err(io::Error::other)
}

fn invalid_data(message: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

fn sync_directory(path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    File::open(path)?.sync_all()?;
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

fn ensure_private_directory(directory: &Path) -> io::Result<()> {
    let mut builder = DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    match builder.create(directory) {
        Ok(()) => sync_directory(directory.parent().ok_or_else(|| invalid_data("invalid review directory"))?)?,
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
            if !fs::symlink_metadata(directory)?.is_dir() {
                return Err(invalid_data("invalid review directory"));
            }
        }
        Err(error) => return Err(error),
    }
    Ok(())
}

fn valid_task_location(workspace: &str, relative: &str) -> bool {
    fn component(name: &str) -> bool {
        !name.is_empty() && name.len() <= 255 && !name.starts_with('.')
            && !name.chars().any(|ch| ch.is_control() || matches!(ch, '/' | '\\' | ':'))
    }

    component(workspace) && relative.len() <= 4096 && relative.split('/').all(component)
}

fn review_task_key(name: &str) -> Option<Uuid> {
    let raw = name.strip_prefix("task-")?.strip_suffix(".json")?;
    let key = Uuid::parse_str(raw).ok()?;
    (!key.is_nil() && key.simple().to_string() == raw).then_some(key)
}

fn open_task_file(path: &Path, writable: bool) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.read(true).write(writable);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    if fs::symlink_metadata(path)?.file_type().is_symlink() {
        return Err(invalid_data("invalid review file"));
    }
    let file = options.open(path)?;
    if !file.metadata()?.is_file() {
        return Err(invalid_data("invalid review file"));
    }
    Ok(file)
}

fn read_task_json<T: serde::de::DeserializeOwned>(file: &mut File) -> io::Result<T> {
    let mut payload = Vec::new();
    file.take(MAX_TASK_BYTES + 1).read_to_end(&mut payload)?;
    if payload.len() as u64 > MAX_TASK_BYTES {
        return Err(invalid_data("review task metadata too large"));
    }
    Ok(serde_json::from_slice(&payload)?)
}

fn read_task_start(file: &mut File, key: Uuid) -> io::Result<LocalReviewStart> {
    let start: LocalReviewStart = read_task_json(file)?;
    if start.schema_version != SCHEMA || start.task_key != key || key.is_nil() || start.report_key.is_nil()
        || start.created_at_ms > MAX_DISPLAY_TIMESTAMP || !valid_task_location(&start.workspace, &start.relative_path)
        || !valid_content_sha256(&start.content_sha256)
        || start.binding.as_ref().is_some_and(|binding| !binding.valid())
    {
        return Err(invalid_data("unknown review task format"));
    }
    Ok(start)
}

fn valid_content_sha256(hash: &str) -> bool {
    hash.len() == 64 && hash.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn is_report_name(name: &str) -> bool {
    name.strip_prefix("review-")
        .and_then(|tail| tail.strip_suffix(".json"))
        .and_then(|tail| tail.split_once('-'))
        .is_some_and(|(timestamp, nonce)| {
            timestamp.len() == 20 && timestamp.bytes().all(|byte| byte.is_ascii_digit())
                && !nonce.is_empty() && nonce.bytes().all(|byte| byte.is_ascii_alphanumeric())
        })
}

fn read_report(path: &Path) -> io::Result<LocalReviewReport> {
    let mut payload = Vec::new();
    open_task_file(path, false)?.take(MAX_REPORT_BYTES + 1).read_to_end(&mut payload)?;
    if payload.len() as u64 > MAX_REPORT_BYTES {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "report too large"));
    }
    let mut report: LocalReviewReport = serde_json::from_slice(&payload)?;
    if report.schema_version != SCHEMA
        || report.created_at_ms > MAX_DISPLAY_TIMESTAMP
        || !valid_content_sha256(&report.content_sha256)
    {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "unknown report format"));
    }
    if report.report_key.is_nil() {
        let file_name = path.file_name().and_then(|name| name.to_str()).unwrap_or_default();
        let digest = Sha256::digest(file_name.as_bytes());
        let mut bytes = [0; 16];
        bytes.copy_from_slice(&digest[..16]);
        bytes[6] = (bytes[6] & 0x0f) | 0x80;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        report.report_key = Uuid::from_bytes(bytes);
    }
    Ok(report)
}

pub(crate) fn hosting_export(report: &LocalReviewReport) -> io::Result<Vec<u8>> {
    let (title, kind) = match report.mode {
        ReportMode::Fixed => ("本机规则报告", "fixed"),
        ReportMode::Model => ("模型辅助报告", "model"),
    };
    let document = serde_json::json!({
        "schema": "prism-desktop-report-v1",
        "report_key": report.report_key,
        "payload": {
            "title": title,
            "findings": report.findings.iter().map(|item| {
                serde_json::json!({ "rule_id": item.rule, "line": item.line })
            }).collect::<Vec<_>>(),
            "summary": { "kind": kind }
        }
    });
    serde_json::to_vec(&document).map_err(io::Error::other)
}

#[cfg(test)]
mod tests {
    use super::*;


    #[test]
    fn private_report_history_task_indexes_and_hosting_keys_never_cross_owners() {
        let temp = tempfile::tempdir().unwrap();
        let scoped = |owner| LocalReviewStore::open(&review_owner_area(temp.path(), owner).unwrap()).unwrap();
        let legacy = LocalReviewStore::open(temp.path()).unwrap();
        let quarantined = legacy.save_model("旧项目".into(), None, "old.md".into(), "legacy", vec![]).unwrap();
        let guest = scoped(None);
        let guest_report = guest.save_model("访客".into(), None, "guest.md".into(), "guest", vec![]).unwrap();
        let alice = scoped(Some(9_007_199_254_740_993));
        let bob = scoped(Some(9_007_199_254_740_994));
        let task = alice.begin_task("甲项目", "a.md", "private", None).unwrap();
        let fixed = alice.complete_task(&task, vec![]).unwrap();
        let model = alice.save_model("甲项目".into(), None, "a.md".into(), "private", vec![]).unwrap();
        for other in [&guest, &bob, &legacy] {
            assert!(other.task_report(task.task_key()).unwrap().is_none());
            for key in [fixed.report_key, model.report_key] {
                assert!(other.report_by_key(key).unwrap().is_none());
            }
            assert!(other.recent_tasks().unwrap().tasks.is_empty());
        }
        for active in [&guest, &alice, &bob] {
            assert!(active.report_by_key(quarantined.report_key).unwrap().is_none());
        }
        assert!(alice.report_by_key(guest_report.report_key).unwrap().is_none());
        assert!(bob.recent().unwrap().reports.is_empty());
        assert!(scoped(Some(9_007_199_254_740_993)).report_by_key(model.report_key).unwrap().is_some());
        assert!(legacy.report_by_key(quarantined.report_key).unwrap().is_some());
    }

    #[test]
    fn live_task_reopens_and_becomes_interrupted_without_running_again() {
        let temp = tempfile::tempdir().unwrap();
        let store = LocalReviewStore::open(temp.path()).unwrap();
        let task = store.begin_task("样例", "src/a.rs", "const private = 42;", None).unwrap();
        let key = task.start.task_key;
        let reopened = LocalReviewStore::open(temp.path()).unwrap();
        let running = reopened.recent_tasks().unwrap();
        assert_eq!(running.tasks.len(), 1);
        assert_eq!(running.tasks[0].task_key, key);
        assert_eq!(running.tasks[0].status, LocalReviewTaskState::Running);
        assert_eq!(running.tasks[0].finished_at_ms, None);
        assert_eq!(running.tasks[0].report_key, None);
        let persisted = fs::read_to_string(reopened.task_path(key).unwrap()).unwrap();
        assert!(!persisted.contains("const private = 42;"));
        assert!(!persisted.contains(temp.path().to_str().unwrap()));

        drop(task);
        let interrupted = reopened.recent_tasks().unwrap();
        assert_eq!(interrupted.tasks[0].status, LocalReviewTaskState::Interrupted);
        assert_eq!(interrupted.tasks[0].report_key, None);
        assert!(reopened.task_report(key).unwrap().is_none());
        assert!(reopened.recent().unwrap().reports.is_empty());
        assert_eq!(reopened.recent_tasks().unwrap().tasks[0].status, LocalReviewTaskState::Interrupted);
    }

    #[test]
    fn operating_system_releases_task_lock_when_worker_process_is_killed() {
        use std::process::{Command, Stdio};
        use std::time::{Duration, Instant};

        const SYNTHETIC_APP_DATA: &str = "PRISM_TEST_INTERRUPTED_REVIEW_DATA";
        if let Some(path) = std::env::var_os(SYNTHETIC_APP_DATA) {
            let path = PathBuf::from(path);
            let store = LocalReviewStore::open(&path).unwrap();
            let _task = store.begin_task("样例", "src/a.rs", "synthetic", None).unwrap();
            fs::write(path.join("worker-ready"), b"").unwrap();
            std::thread::sleep(Duration::from_secs(10));
            return;
        }

        let temp = tempfile::tempdir().unwrap();
        let mut worker = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "local_review_store::tests::operating_system_releases_task_lock_when_worker_process_is_killed"])
            .env(SYNTHETIC_APP_DATA, temp.path())
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        while !temp.path().join("worker-ready").exists() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
        let store = LocalReviewStore::open(temp.path()).unwrap();
        let before = store.recent_tasks();
        worker.kill().unwrap();
        worker.wait().unwrap();
        let before = before.unwrap();
        assert_eq!(before.tasks.len(), 1);
        assert_eq!(before.tasks[0].status, LocalReviewTaskState::Running);
        let reopened = LocalReviewStore::open(temp.path()).unwrap();
        let after = reopened.recent_tasks().unwrap();
        assert_eq!(after.tasks.len(), 1);
        assert_eq!(after.tasks[0].task_key, before.tasks[0].task_key);
        assert_eq!(after.tasks[0].status, LocalReviewTaskState::Interrupted);
        assert!(reopened.recent().unwrap().reports.is_empty());
    }

    #[test]
    fn durable_report_marks_task_completed_and_unlocks_exact_report_history() {
        let temp = tempfile::tempdir().unwrap();
        let store = LocalReviewStore::open(temp.path()).unwrap();
        let task = store.begin_task("样例", "src/a.rs", "source", None).unwrap();
        let key = task.start.task_key;
        let report = store.complete_task(&task, Vec::new()).unwrap();
        assert!(store.complete_task(&task, Vec::new()).is_err());
        let completed = store.recent_tasks().unwrap();
        assert_eq!(completed.tasks[0].status, LocalReviewTaskState::Completed);
        assert_eq!(completed.tasks[0].finished_at_ms, Some(report.created_at_ms));
        assert_eq!(completed.tasks[0].report_key, Some(report.report_key));
        assert_eq!(completed.tasks[0].content_sha256, report.content_sha256);
        drop(task);
        drop(store);
        let reopened = LocalReviewStore::open(temp.path()).unwrap();
        assert_eq!(reopened.recent().unwrap().reports[0].report_key, report.report_key);
        assert_eq!(reopened.task_report(key).unwrap().unwrap().report_key, report.report_key);
        assert!(reopened.task_report(Uuid::new_v4()).unwrap().is_none());
    }

    #[test]
    fn visible_task_report_can_be_hosted_after_aging_out_of_report_history() {
        let data = tempfile::tempdir().unwrap();
        let store = LocalReviewStore::open(data.path()).unwrap();
        let task = store.begin_task("private work", "src/private.rs", "source to keep local", None).unwrap();
        let older = store.complete_task(&task, vec![Finding {
            rule: "missing_final_newline".into(),
            line: 1,
            message: "private note".into(),
        }]).unwrap();
        let task_key = task.start.task_key;
        drop(task);
        for offset in 1..=HISTORY_SIZE as u64 {
            let created_at_ms = older.created_at_ms + offset;
            let report = LocalReviewReport {
                schema_version: SCHEMA,
                mode: ReportMode::Model,
                report_key: Uuid::new_v4(),
                created_at_ms,
                workspace: "another workspace".into(),
                workspace_sha256: None,
                relative_path: "src/other.rs".into(),
                content_sha256: "a".repeat(64),
                findings: Vec::new(),
            };
            let path = store.directory.join(format!("review-{created_at_ms:020}-new.json"));
            store.write_report(report, Some(path)).unwrap();
        }

        let reopened = LocalReviewStore::open(data.path()).unwrap();
        let recent = reopened.recent().unwrap();
        assert_eq!(recent.reports.len(), HISTORY_SIZE);
        assert!(!recent.reports.iter().any(|report| report.report_key == older.report_key));
        assert_eq!(reopened.recent_tasks().unwrap().tasks[0].task_key, task_key);
        let found = reopened.report_by_key(older.report_key).unwrap().unwrap();
        assert_eq!(found.report_key, older.report_key);
        assert_eq!(found.content_sha256, older.content_sha256);
        let payload = String::from_utf8(hosting_export(&found).unwrap()).unwrap();
        assert!(payload.contains("missing_final_newline"));
        assert!(!payload.contains("private"));
        assert!(!payload.contains("source to keep local"));
        assert!(reopened.report_by_key(Uuid::new_v4()).unwrap().is_none());
    }

    #[test]
    fn failure_reopens_without_raw_error_and_rejects_report_for_other_snapshot() {
        let temp = tempfile::tempdir().unwrap();
        let store = LocalReviewStore::open(temp.path()).unwrap();
        let failed = store.begin_task("样例", "src/a.rs", "source", None).unwrap();
        store.fail_task(&failed, LocalReviewFailure::SourceChanged).unwrap();
        let key = failed.start.task_key;
        assert!(store.complete_task(&failed, Vec::new()).is_err());
        drop(failed);
        let reopened = LocalReviewStore::open(temp.path()).unwrap();
        let history = reopened.recent_tasks().unwrap();
        assert_eq!(history.tasks[0].status, LocalReviewTaskState::Failed);
        assert_eq!(history.tasks[0].failure_reason, Some(LocalReviewFailure::SourceChanged));
        assert!(history.tasks[0].finished_at_ms.unwrap() >= history.tasks[0].created_at_ms);
        assert!(reopened.task_report(key).unwrap().is_none());

        let bad = reopened.begin_task("样例", "src/b.rs", "other source", None).unwrap();
        reopened.complete_task(&bad, Vec::new()).unwrap();
        let path = reopened.completed_path(&bad.start);
        let mut report: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        report["relative_path"] = serde_json::json!("src/unrelated.rs");
        fs::write(&path, serde_json::to_vec(&report).unwrap()).unwrap();
        assert!(reopened.task_report(bad.start.task_key).is_err());
        assert_eq!(reopened.recent_tasks().unwrap().unreadable, 1);
    }

    #[test]
    fn task_metadata_rejects_nonrelative_paths_and_keeps_fixed_review_location() {
        let temp = tempfile::tempdir().unwrap();
        let store = LocalReviewStore::open(temp.path()).unwrap();
        for relative in ["", "/tmp/source.rs", "../source.rs", "src/.hidden", "C:\\secret.txt", "a//b"] {
            assert!(store.begin_task("样例", relative, "source", None).is_err(), "{relative}");
        }
        assert!(store.begin_task("/tmp/private", "src/a.rs", "source", None).is_err());
        assert!(store.recent_tasks().unwrap().tasks.is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn local_review_tasks_do_not_follow_a_symlink_to_an_external_file() {
        let temp = tempfile::tempdir().unwrap();
        let other = tempfile::NamedTempFile::new().unwrap();
        let store = LocalReviewStore::open(temp.path()).unwrap();
        let key = Uuid::new_v4();
        std::os::unix::fs::symlink(other.path(), store.task_path(key).unwrap()).unwrap();
        assert!(store.task_report(key).is_err());
    }

    #[test]
    fn persists_distinct_reports_and_reads_them_after_reopen() {
        let temp = tempfile::tempdir().unwrap();
        let store = LocalReviewStore::open(temp.path()).unwrap();
        let finding = Finding {
            rule: "mix".to_owned(),
            line: 2,
            message: "检查换行符".to_owned(),
        };
        store.save("样例".into(), "src/a.rs".into(), "const private = 42;", vec![finding]).unwrap();
        store.save("样例".into(), "src/b.rs".into(), "", Vec::new()).unwrap();
        let history = LocalReviewStore::open(temp.path()).unwrap().recent().unwrap();
        assert_eq!(history.reports.len(), 2);
        assert_eq!(history.unreadable, 0);
        let first = history.reports.iter().find(|report| report.relative_path == "src/a.rs").unwrap();
        assert_eq!(first.workspace, "样例");
        assert_eq!(first.findings[0].line, 2);
        assert_eq!(first.content_sha256, "9c193c6b15918208993ed8e86435f53dde2a41e13c89c07515f8bf7ee8a7578e");
        for entry in fs::read_dir(&store.directory).unwrap() {
            let serialized = fs::read_to_string(entry.unwrap().path()).unwrap();
            assert!(!serialized.contains("const private = 42;"));
        }
    }

    #[test]
    fn export_is_an_explicit_minimal_hosting_document() {
        let temp = tempfile::tempdir().unwrap();
        let store = LocalReviewStore::open(temp.path()).unwrap();
        let report = store.save(
            "private workspace".into(),
            "private/file.rs".into(),
            "private source",
            vec![Finding { rule: "missing_final_newline".into(), line: 1, message: "Private report note".into() }],
        ).unwrap();
        let raw = hosting_export(&report).unwrap();
        let json: serde_json::Value = serde_json::from_slice(&raw).unwrap();
        assert_eq!(json["schema"], "prism-desktop-report-v1");
        assert_eq!(json["report_key"], report.report_key.to_string());
        assert_eq!(json["payload"]["findings"][0]["rule_id"], "missing_final_newline");
        let text = String::from_utf8(raw).unwrap().to_ascii_lowercase();
        assert!(!text.contains("private"));
        let reread = store.recent().unwrap();
        assert_eq!(reread.reports[0].report_key, report.report_key);
    }

    #[test]
    fn model_reports_export_categories_without_sending_the_source() {
        let temp = tempfile::tempdir().unwrap();
        let store = LocalReviewStore::open(temp.path()).unwrap();
        let report = store.save_model("private work".into(), None, "private file".into(), "private code", vec![
            Finding { rule: "model_clarity".into(), line: 2, message: "private data".into() },
        ]).unwrap();
        let raw = hosting_export(&report).unwrap();
        let value: serde_json::Value = serde_json::from_slice(&raw).unwrap();
        assert_eq!(value["payload"]["summary"]["kind"], "model");
        assert_eq!(value["payload"]["findings"][0]["rule_id"], "model_clarity");
        assert!(!String::from_utf8(raw).unwrap().contains("private"));
    }

    #[test]
    fn torn_and_unrecognized_reports_are_visible_as_unreadable() {
        let temp = tempfile::tempdir().unwrap();
        let store = LocalReviewStore::open(temp.path()).unwrap();
        fs::write(store.directory.join("review-00000000000000000001-pending.json"), b"{").unwrap();
        fs::write(store.directory.join(".review-00000000000000000002-partial"), b"{").unwrap();
        fs::write(store.directory.join("random.json"), b"{").unwrap();
        let history = store.recent().unwrap();
        assert!(history.reports.is_empty());
        assert_eq!(history.unreadable, 1);
    }

    #[cfg(unix)]
    #[test]
    fn does_not_follow_a_link_to_a_report_directory() {
        let temp = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(other.path(), temp.path().join("local-review-reports")).unwrap();
        assert!(LocalReviewStore::open(temp.path()).is_err());
    }
}
