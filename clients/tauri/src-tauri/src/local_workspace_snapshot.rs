use std::{
    fs,
    io::{self, Read, Write},
    path::PathBuf,
};

#[cfg(unix)]
use cap_fs_ext::OpenOptionsSyncExt;
use cap_fs_ext::{DirExt, FollowSymlinks, MetadataExt, OpenOptionsFollowExt};
#[cfg(unix)]
use cap_std::fs::{DirBuilderExt, MetadataExt as UnixMetadata, OpenOptionsExt, PermissionsExt};
use cap_std::{
    ambient_authority,
    fs::{Dir, DirBuilder, OpenOptions},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::{
    local_assistant::{self, LocalAssistantHistory},
    local_git_head::GitHead,
    local_review_store::{
        LocalReviewReport, LocalReviewStore, ResumedReviewTask, ReviewTaskBinding,
    },
    local_workspace::{valid_snapshot_location, DirectoryView, Workspace},
};

const DIRECTORY: &str = "workspace-view";
const SNAPSHOT: &str = "last.json";
const VIEW_LOCK: &str = "last-view.lock";
const REVIEW_DRAFT_PREFIX: &str = "review-draft-";
const REVIEW_DRAFT_LOCK: &str = "review-draft.lock";
const VERSION: u8 = 1;
const MAX_BYTES: u64 = 16 * 1024;
const MAX_STARTUP_BYTES: u64 = 2 * 1024 * 1024;
const MAX_REPLACEMENT_BYTES: usize = 256 * 1024;
const MAX_DRAFTS: usize = 8;
const DRAFT_LIMIT: &str = "已保留 8 份审阅草稿，请先删除一份。";
// JSON can take two bytes for each allowed escaped source byte.
const MAX_DRAFT_BYTES: u64 = (MAX_REPLACEMENT_BYTES * 2) as u64 + MAX_BYTES;
const DRAFT_UNAVAILABLE: &str = "无法读取或保存本机审阅草稿。";
const UNAVAILABLE: &str = "无法记住此工作区的位置。";
const SCOPE_CHANGED: &str = "工作区位置已变化，请重新选择文件夹。";

pub(crate) struct WorkspaceSnapshotStore {
    app_data: PathBuf,
    assistant_data: PathBuf,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct WorkspaceSnapshot {
    version: u8,
    label: String,
    scope_sha256: String,
    folder: String,
    selected: Option<SavedSelection>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    git_head: Option<GitHead>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    task_key: Option<Uuid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    startup: Option<StartupProjection>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct StartupProjection {
    file_tree: DirectoryView,
    selected_source: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct WorkspaceStartupView {
    folder: String,
    selected_file: Option<String>,
    commit_sha: Option<String>,
    task: Option<ResumedReviewTask>,
    staged_diff: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    local_conversation: Option<LocalAssistantHistory>,
    #[serde(flatten)]
    projection: StartupProjection,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct SavedSelection {
    relative: String,
    sha256: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct SavedReviewDraft {
    version: u8,
    scope_sha256: String,
    relative: String,
    base_sha256: String,
    replacement: String,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub(crate) enum ReviewDraftState {
    Ready { replacement: String },
    SourceChanged,
}

#[derive(Serialize)]
pub(crate) struct WorkspaceResumeHint {
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub startup: Option<WorkspaceStartupView>,
}

#[derive(Serialize)]
pub(crate) struct RestoredWorkspaceView {
    pub folder: String,
    pub selected_file: Option<String>,
    selected_source: Option<String>,
    source_changed: bool,
    git: Option<RestoredGit>,
    task: Option<ResumedReviewTask>,
    draft_available: bool,
}

#[derive(Serialize)]
struct RestoredGit {
    saved_commit: Option<String>,
    current_commit: Option<String>,
    status: GitResumeStatus,
}

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
enum GitResumeStatus {
    Unchanged,
    Changed,
    Unavailable,
}

impl RestoredGit {
    fn compare(saved: &GitHead, current: &GitHead) -> Option<Self> {
        let commit = |head: &GitHead| match head {
            GitHead::Commit { sha } => Some(sha.clone()),
            _ => None,
        };
        let status = match (saved, current) {
            (GitHead::Absent, GitHead::Absent) => return None,
            (GitHead::Unavailable, _) | (_, GitHead::Unavailable) => GitResumeStatus::Unavailable,
            _ if saved == current => GitResumeStatus::Unchanged,
            _ => GitResumeStatus::Changed,
        };
        Some(Self {
            saved_commit: commit(saved),
            current_commit: commit(current),
            status,
        })
    }
}

impl WorkspaceSnapshotStore {
    #[cfg(test)]
    pub fn new(app_data: PathBuf) -> Self {
        Self { assistant_data: app_data.clone(), app_data }
    }

    pub fn for_owner(assistant_data: PathBuf, owner: Option<i64>) -> io::Result<Self> {
        let app_data = crate::local_review_store::review_owner_area(&assistant_data, owner)?;
        Ok(Self { app_data, assistant_data })
    }

    pub fn hint(&self, account_owner: Option<i64>) -> Option<WorkspaceResumeHint> {
        let snapshot = self.load().ok()?;
        Some(WorkspaceResumeHint {
            label: snapshot.label.clone(),
            startup: self.startup_view(snapshot, account_owner),
        })
    }

    pub fn remember(
        &self,
        workspace: &Workspace,
        folder: &str,
        selected_file: Option<&str>,
    ) -> Result<(), String> {
        self.remember_position(workspace, folder, selected_file, false)
    }

    pub fn remember_for_startup(
        &self,
        workspace: &Workspace,
        folder: &str,
        selected_file: Option<&str>,
    ) -> Result<(), String> {
        self.remember_position(workspace, folder, selected_file, true)
    }

    fn remember_position(
        &self,
        workspace: &Workspace,
        folder: &str,
        selected_file: Option<&str>,
        capture_startup: bool,
    ) -> Result<(), String> {
        let binding = ReviewTaskBinding {
            scope_sha256: workspace.snapshot_identity()?,
            git_head: workspace.git_head(),
        };
        workspace.check_snapshot_folder(folder)?;
        let source = selected_file.map(|relative| workspace.read(relative)).transpose()?;
        let selected = selected_file.zip(source.as_deref()).map(|(relative, source)| SavedSelection {
            relative: relative.to_owned(),
            sha256: digest_text(source),
        });
        let startup = if capture_startup {
            Some(StartupProjection {
                file_tree: workspace.list(folder)?,
                selected_source: source,
            })
        } else {
            None
        };
        if workspace.snapshot_identity()? != binding.scope_sha256 {
            return Err(SCOPE_CHANGED.into());
        }
        let directory = self.directory(true).map_err(view_error)?;
        let _lock = lock_private_file(&directory, VIEW_LOCK).map_err(view_error)?;
        let task_key = selected.as_ref().and_then(|file| {
            let existing = Self::read_snapshot(&directory)
                .ok()
                .filter(|snapshot| snapshot.matches(&binding, &file.relative, &file.sha256))
                .and_then(|snapshot| snapshot.task_key);
            LocalReviewStore::open_existing(&self.app_data)
                .ok()
                .flatten()
                .and_then(|reviews| {
                    reviews
                        .recent_scoped_task_key(&binding, &file.relative, &file.sha256)
                        .ok()
                        .flatten()
                })
                .or(existing)
        });
        self.save(
            &directory,
            &WorkspaceSnapshot {
                version: VERSION,
                label: workspace.label().to_owned(),
                scope_sha256: binding.scope_sha256,
                folder: folder.to_owned(),
                selected,
                git_head: Some(binding.git_head),
                task_key,
                startup,
            },
        )
        .map_err(view_error)
    }

    fn startup_view(
        &self,
        snapshot: WorkspaceSnapshot,
        account_owner: Option<i64>,
    ) -> Option<WorkspaceStartupView> {
        let git_head = snapshot.git_head?;
        let commit_sha = match &git_head {
            GitHead::Commit { sha } => Some(sha.clone()),
            _ => None,
        };
        let projection = snapshot.startup?;
        let binding = ReviewTaskBinding { scope_sha256: snapshot.scope_sha256, git_head };
        let task = snapshot.selected.as_ref().and_then(|file| {
            self.read_saved_task(snapshot.task_key?, &binding, file)
        });
        let staged_diff = snapshot.selected.as_ref().and_then(|file| {
            let directory = self.directory(false).ok()?;
            let filename = draft_name(&binding.scope_sha256, &file.relative);
            let saved = load_review_draft(&directory, &filename).ok().flatten()?;
            (saved.matches(&binding.scope_sha256, &file.relative) && saved.base_sha256 == file.sha256)
                .then_some(saved.replacement)
        });
        let local_conversation = account_owner
            .and_then(|id| local_assistant::read_history(&self.assistant_data, Some(id), &binding.scope_sha256).ok())
            .filter(|history| !history.is_empty());
        Some(WorkspaceStartupView {
            folder: snapshot.folder,
            selected_file: snapshot.selected.map(|file| file.relative),
            commit_sha,
            task,
            staged_diff,
            local_conversation,
            projection,
        })
    }

    fn read_saved_task(
        &self,
        key: Uuid,
        binding: &ReviewTaskBinding,
        file: &SavedSelection,
    ) -> Option<ResumedReviewTask> {
        LocalReviewStore::open_existing(&self.app_data)
            .ok()
            .flatten()?
            .resume_scoped_task(key, binding, &file.relative, &file.sha256)
            .ok()
            .flatten()
    }

    pub fn note_started_task(
        &self,
        workspace: &Workspace,
        relative: &str,
        expected: &str,
        binding: &ReviewTaskBinding,
        task_key: Uuid,
    ) -> io::Result<()> {
        self.note_work(workspace, relative, expected, Some((binding, task_key)))
    }

    fn note_work(
        &self,
        workspace: &Workspace,
        relative: &str,
        expected: &str,
        task: Option<(&ReviewTaskBinding, Uuid)>,
    ) -> io::Result<()> {
        let directory = match self.directory(false) {
            Ok(directory) => directory,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(error),
        };
        let _lock = lock_private_file(&directory, VIEW_LOCK)?;
        let mut snapshot = match Self::read_snapshot(&directory) {
            Ok(snapshot) => snapshot,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(error),
        };
        let sha256 = digest_text(expected);
        if snapshot.startup.is_none() {
            if let Some((binding, task_key)) = task {
                if snapshot.matches(binding, relative, &sha256) {
                    snapshot.task_key = Some(task_key);
                    self.save(&directory, &snapshot)?;
                }
            }
            return Ok(());
        }

        let Ok(scope_sha256) = workspace.snapshot_identity() else { return Ok(()) };
        if scope_sha256 != snapshot.scope_sha256 {
            return Ok(());
        }
        let binding = ReviewTaskBinding { scope_sha256, git_head: workspace.git_head() };
        if task.is_some_and(|(started, _)| *started != binding) {
            return Ok(());
        }
        let same_file = snapshot.matches(&binding, relative, &sha256);
        if task.is_none() && same_file {
            // A draft update is read from its own record on the next launch.
            return Ok(());
        }
        let folder = relative.rsplit_once('/').map_or("", |(parent, _)| parent);
        let Ok(file_tree) = workspace.list(folder) else { return Ok(()) };
        let Ok(source) = workspace.read(relative) else { return Ok(()) };
        if source != expected || workspace.snapshot_identity().ok().as_ref() != Some(&binding.scope_sha256)
            || workspace.git_head() != binding.git_head
        {
            return Ok(());
        }
        snapshot.folder = folder.to_owned();
        snapshot.selected = Some(SavedSelection { relative: relative.to_owned(), sha256 });
        snapshot.git_head = Some(binding.git_head);
        snapshot.task_key = task.map(|(_, key)| key).or(snapshot.task_key.filter(|_| same_file));
        snapshot.startup = Some(StartupProjection { file_tree, selected_source: Some(source) });
        self.save(&directory, &snapshot)
    }

    pub fn resume(&self, workspace: &Workspace) -> Option<RestoredWorkspaceView> {
        let snapshot = self.load().ok()?;
        if workspace.snapshot_identity().ok()? != snapshot.scope_sha256 {
            return None;
        }
        workspace.check_snapshot_folder(&snapshot.folder).ok()?;
        let binding = ReviewTaskBinding {
            scope_sha256: snapshot.scope_sha256.clone(),
            git_head: workspace.git_head(),
        };
        let git = snapshot
            .git_head
            .as_ref()
            .and_then(|saved| RestoredGit::compare(saved, &binding.git_head));
        let git_matches = snapshot.git_head.as_ref() == Some(&binding.git_head);
        let selected = snapshot.selected.as_ref();
        let unchanged_file = selected.and_then(|file| {
            let contents = workspace.read(&file.relative).ok()?;
            (digest_text(&contents) == file.sha256).then_some((file, contents))
        });
        let source_changed = selected.is_some() && unchanged_file.is_none();
        let task = unchanged_file
            .as_ref()
            .filter(|_| git_matches)
            .and_then(|(file, _)| {
                self.read_saved_task(snapshot.task_key?, &binding, file)
            });
        let draft_available =
            unchanged_file
                .as_ref()
                .filter(|_| git_matches)
                .is_some_and(|(file, contents)| {
                    matches!(
                        self.read_review_draft(workspace, &file.relative, contents),
                        Ok(Some(ReviewDraftState::Ready { .. }))
                    )
                });
        if workspace.snapshot_identity().ok()? != snapshot.scope_sha256 {
            return None;
        }
        let (selected_file, selected_source) = match unchanged_file {
            Some((file, contents)) => (Some(file.relative.clone()), Some(contents)),
            None => (None, None),
        };
        Some(RestoredWorkspaceView {
            folder: snapshot.folder,
            selected_file,
            selected_source,
            source_changed,
            git,
            task,
            draft_available,
        })
    }

    pub fn resumed_report(
        &self,
        workspace: &Workspace,
        task_key: Uuid,
        report_key: Uuid,
    ) -> Option<LocalReviewReport> {
        let expected = self.resume(workspace)?.task?;
        if expected.task_key != task_key || expected.report_key != Some(report_key) {
            return None;
        }
        LocalReviewStore::open_existing(&self.app_data)
            .ok()
            .flatten()?
            .task_report(task_key)
            .ok()
            .flatten()
            .filter(|report| report.report_key == report_key)
    }

    pub fn forget(&self) -> io::Result<()> {
        match self.directory(false) {
            Ok(directory) => {
                let _lock = lock_private_file(&directory, VIEW_LOCK)?;
                forget_private_json(&directory, SNAPSHOT)
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error),
        }
    }

    pub fn save_review_draft(
        &self,
        workspace: &Workspace,
        relative: &str,
        expected: &str,
        replacement: &str,
    ) -> Result<(), String> {
        let scope_sha256 = workspace.snapshot_identity()?;
        validate_review_change(workspace, relative, expected, replacement)?;
        let directory = self.directory(true).map_err(draft_error)?;
        let _locked = lock_private_file(&directory, REVIEW_DRAFT_LOCK).map_err(draft_error)?;
        validate_review_change(workspace, relative, expected, replacement)?;
        if workspace.snapshot_identity()? != scope_sha256 {
            return Err(SCOPE_CHANGED.into());
        }
        let draft = SavedReviewDraft {
            version: VERSION,
            scope_sha256,
            relative: relative.to_owned(),
            base_sha256: digest_text(expected),
            replacement: replacement.to_owned(),
        };
        if !draft.valid() {
            return Err(DRAFT_UNAVAILABLE.into());
        }
        let filename = draft_name(&draft.scope_sha256, relative);
        match load_review_draft(&directory, &filename).map_err(draft_error)? {
            Some(stored) if !stored.matches(&draft.scope_sha256, relative) => {
                return Err(DRAFT_UNAVAILABLE.into())
            }
            None if draft_limit_reached(&directory).map_err(draft_error)? => {
                return Err(DRAFT_LIMIT.into())
            }
            _ => {}
        }
        save_private_json(&directory, &filename, &draft, MAX_DRAFT_BYTES).map_err(draft_error)?;
        drop(_locked);
        let _ = self.note_work(workspace, relative, expected, None);
        Ok(())
    }

    pub fn read_review_draft(
        &self,
        workspace: &Workspace,
        relative: &str,
        expected_for_current_view: &str,
    ) -> Result<Option<ReviewDraftState>, String> {
        let scope_sha256 = draft_scope(workspace, relative)?;
        let Some(directory) = self.private_draft_directory()? else {
            return Ok(None);
        };
        let filename = draft_name(&scope_sha256, relative);
        let Some(draft) = load_review_draft(&directory, &filename).map_err(draft_error)? else {
            return Ok(None);
        };
        if !draft.matches(&scope_sha256, relative) {
            return Ok(None);
        }

        let result = match workspace.read(relative) {
            Ok(contents)
                if contents == expected_for_current_view
                    && digest_text(&contents) == draft.base_sha256
                    && validate_review_change(
                        workspace,
                        relative,
                        &contents,
                        &draft.replacement,
                    )
                    .is_ok() =>
            {
                ReviewDraftState::Ready {
                    replacement: draft.replacement,
                }
            }
            _ => ReviewDraftState::SourceChanged,
        };
        if workspace.snapshot_identity()? != scope_sha256 {
            return Err(SCOPE_CHANGED.into());
        }
        Ok(Some(result))
    }

    pub fn forget_review_draft(&self, workspace: &Workspace, relative: &str) -> Result<(), String> {
        self.remove_review_draft(workspace, relative, None)
    }

    pub fn forget_applied_review_draft(
        &self,
        workspace: &Workspace,
        relative: &str,
        applied_base: &str,
    ) -> Result<(), String> {
        let digest = digest_text(applied_base);
        self.remove_review_draft(workspace, relative, Some(&digest))
    }

    fn remove_review_draft(
        &self,
        workspace: &Workspace,
        relative: &str,
        applied_digest: Option<&str>,
    ) -> Result<(), String> {
        let scope_sha256 = draft_scope(workspace, relative)?;
        let Some(directory) = self.private_draft_directory()? else {
            return Ok(());
        };
        // Keep matching and removing under the same shared native lock.
        let _locked = lock_private_file(&directory, REVIEW_DRAFT_LOCK).map_err(draft_error)?;
        let filename = draft_name(&scope_sha256, relative);
        let Some(draft) = load_review_draft(&directory, &filename).map_err(draft_error)? else {
            return Ok(());
        };
        if draft.matches(&scope_sha256, relative)
            && applied_digest.is_none_or(|digest| digest == draft.base_sha256)
        {
            if workspace.snapshot_identity()? != scope_sha256 {
                return Err(SCOPE_CHANGED.into());
            }
            forget_private_json(&directory, &filename).map_err(draft_error)?;
        }
        Ok(())
    }

    fn private_draft_directory(&self) -> Result<Option<Dir>, String> {
        match self.directory(false) {
            Ok(directory) => Ok(Some(directory)),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(draft_error(error)),
        }
    }

    fn load(&self) -> io::Result<WorkspaceSnapshot> {
        Self::read_snapshot(&self.directory(false)?)
    }

    fn read_snapshot(directory: &Dir) -> io::Result<WorkspaceSnapshot> {
        let snapshot: WorkspaceSnapshot = load_private_json(directory, SNAPSHOT, MAX_STARTUP_BYTES)?;
        if !snapshot.valid() {
            return Err(invalid_snapshot());
        }
        Ok(snapshot)
    }

    fn save(&self, directory: &Dir, snapshot: &WorkspaceSnapshot) -> io::Result<()> {
        if !snapshot.valid() {
            return Err(invalid_snapshot());
        }
        save_private_json(directory, SNAPSHOT, snapshot, MAX_STARTUP_BYTES)
    }

    fn directory(&self, create: bool) -> io::Result<Dir> {
        private_app_directory(&self.app_data, DIRECTORY, create)
    }
}

impl WorkspaceSnapshot {
    fn valid(&self) -> bool {
        self.version == VERSION
            && valid_digest(&self.scope_sha256)
            && self.git_head.as_ref().is_none_or(GitHead::valid)
            && self.task_key.is_none_or(|key| {
                !key.is_nil() && self.git_head.is_some() && self.selected.is_some()
            })
            && valid_snapshot_location(
                &self.label,
                &self.folder,
                self.selected
                    .as_ref()
                    .map(|selected| selected.relative.as_str()),
            )
            && self
                .selected
                .as_ref()
                .is_none_or(|selected| valid_digest(&selected.sha256))
            && self.startup.as_ref().is_none_or(|view| {
                self.git_head.is_some()
                    && view.file_tree.valid_checkpoint()
                    && match (self.selected.as_ref(), view.selected_source.as_deref()) {
                        (Some(file), Some(source)) => source.len() <= MAX_REPLACEMENT_BYTES
                            && digest_text(source) == file.sha256,
                        (None, None) => true,
                        _ => false,
                    }
            })
    }

    fn matches(&self, binding: &ReviewTaskBinding, relative: &str, sha256: &str) -> bool {
        self.scope_sha256 == binding.scope_sha256
            && self.git_head.as_ref() == Some(&binding.git_head)
            && self
                .selected
                .as_ref()
                .is_some_and(|file| file.relative == relative && file.sha256 == sha256)
    }
}

fn view_error(error: io::Error) -> String {
    if error.kind() == io::ErrorKind::WouldBlock {
        "工作快照正在更新，请稍后重试。".into()
    } else {
        UNAVAILABLE.into()
    }
}

impl SavedReviewDraft {
    fn valid(&self) -> bool {
        self.version == VERSION
            && valid_digest(&self.scope_sha256)
            && valid_digest(&self.base_sha256)
            && valid_snapshot_location("workspace", "", Some(&self.relative))
            && self.replacement.len() <= MAX_REPLACEMENT_BYTES
            && self
                .replacement
                .chars()
                .all(|ch| !ch.is_control() || matches!(ch, '\n' | '\r' | '\t'))
    }

    fn matches(&self, scope_sha256: &str, relative: &str) -> bool {
        self.scope_sha256 == scope_sha256 && self.relative == relative
    }
}

fn draft_scope(workspace: &Workspace, relative: &str) -> Result<String, String> {
    if !valid_snapshot_location(workspace.label(), "", Some(relative)) {
        return Err(DRAFT_UNAVAILABLE.into());
    }
    workspace.snapshot_identity()
}

fn validate_review_change(
    workspace: &Workspace,
    relative: &str,
    expected: &str,
    replacement: &str,
) -> Result<(), String> {
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    {
        workspace.validate_text_change(relative, expected, replacement)
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    {
        let _ = (workspace, relative, expected, replacement);
        Err("当前系统暂不可保留审阅草稿。".into())
    }
}

fn draft_error(_: io::Error) -> String {
    DRAFT_UNAVAILABLE.into()
}

fn load_review_draft(directory: &Dir, filename: &str) -> io::Result<Option<SavedReviewDraft>> {
    match load_private_json::<SavedReviewDraft>(directory, filename, MAX_DRAFT_BYTES) {
        Ok(draft) if draft.valid() => Ok(Some(draft)),
        Ok(_) => Err(invalid_snapshot()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn draft_name(scope_sha256: &str, relative: &str) -> String {
    let mut digest = Sha256::new();
    digest.update(scope_sha256.as_bytes());
    digest.update([0]);
    digest.update(relative.as_bytes());
    format!(
        "{REVIEW_DRAFT_PREFIX}{}.json",
        hex::encode(digest.finalize())
    )
}

fn draft_limit_reached(directory: &Dir) -> io::Result<bool> {
    let mut count = 0;
    for entry in directory.entries()? {
        let name = entry?.file_name();
        if name
            .to_str()
            .and_then(|name| name.strip_prefix(REVIEW_DRAFT_PREFIX))
            .and_then(|name| name.strip_suffix(".json"))
            .is_some_and(valid_digest)
        {
            count += 1;
            if count == MAX_DRAFTS {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

pub(crate) fn lock_private_file(directory: &Dir, path: &str) -> io::Result<cap_std::fs::File> {
    if !path.strip_suffix(".lock").is_some_and(is_private_component) {
        return Err(invalid_snapshot());
    }
    let mut options = OpenOptions::new();
    options
        .read(true)
        .write(true)
        .create(true)
        .follow(FollowSymlinks::No);
    #[cfg(unix)]
    options.mode(0o600).nonblock(true);
    let file = directory.open_with(path, &options)?;
    ensure_private_file(&file)?;
    let file = file.into_std();
    file.try_lock().map_err(io::Error::from)?;
    Ok(cap_std::fs::File::from_std(file))
}

pub(crate) fn load_private_json<T: serde::de::DeserializeOwned>(
    directory: &Dir,
    path: &str,
    max_bytes: u64,
) -> io::Result<T> {
    check_private_json_name(path)?;
    let mut options = OpenOptions::new();
    options.read(true).follow(FollowSymlinks::No);
    #[cfg(unix)]
    options.nonblock(true);
    let file = directory.open_with(path, &options)?;
    ensure_private_file(&file)?;
    let mut data = Vec::new();
    file.take(max_bytes + 1).read_to_end(&mut data)?;
    if data.len() as u64 > max_bytes {
        return Err(invalid_snapshot());
    }
    Ok(serde_json::from_slice(&data)?)
}

fn ensure_private_file(file: &cap_std::fs::File) -> io::Result<()> {
    let metadata = file.metadata()?;
    if !metadata.is_file() || MetadataExt::nlink(&metadata) != 1 || !private_mode(&metadata, 0o600)
    {
        return Err(invalid_snapshot());
    }
    #[cfg(target_os = "macos")]
    {
        use std::os::fd::AsRawFd;
        if !crate::local_workspace::macos_no_acl(file.as_raw_fd()) {
            return Err(invalid_snapshot());
        }
    }
    Ok(())
}

pub(crate) fn save_private_json(
    directory: &Dir,
    path: &str,
    value: &impl Serialize,
    max_bytes: u64,
) -> io::Result<()> {
    check_private_json_name(path)?;
    let bytes = serde_json::to_vec(value)?;
    if bytes.len() as u64 > max_bytes {
        return Err(invalid_snapshot());
    }
    let staging = format!("view-{}.tmp", Uuid::new_v4().simple());
    let mut options = OpenOptions::new();
    options
        .write(true)
        .create_new(true)
        .follow(FollowSymlinks::No);
    #[cfg(unix)]
    options.mode(0o600);
    let mut file = directory.open_with(&staging, &options)?;
    let result = (|| {
        ensure_private_file(&file)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
        drop(file);
        directory.rename(&staging, directory, path)?;
        sync_directory(directory)
    })();
    if result.is_err() {
        let _ = directory.remove_file(&staging);
    }
    result
}

fn digest_text(text: &str) -> String {
    hex::encode(Sha256::digest(text.as_bytes()))
}

pub(crate) fn private_app_directory(
    app_data: &std::path::Path,
    name: &str,
    create: bool,
) -> io::Result<Dir> {
    if !is_private_component(name) {
        return Err(invalid_snapshot());
    }
    if create {
        fs::create_dir_all(app_data)?;
    }
    if !fs::symlink_metadata(app_data)?.is_dir() {
        return Err(invalid_snapshot());
    }
    let parent = Dir::open_ambient_dir(app_data, ambient_authority())?;
    let mut created = false;
    if create {
        let mut builder = DirBuilder::new();
        #[cfg(unix)]
        builder.mode(0o700);
        match parent.create_dir_with(name, &builder) {
            Ok(()) => created = true,
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error),
        }
    }
    let directory = parent.open_dir_nofollow(name)?;
    if !private_mode(&directory.dir_metadata()?, 0o700) {
        return Err(invalid_snapshot());
    }
    #[cfg(target_os = "macos")]
    {
        use std::os::fd::AsRawFd;
        if created {
            crate::local_workspace::clear_inherited_acl(&directory).map_err(io::Error::other)?;
        }
        if !crate::local_workspace::macos_no_acl(directory.as_raw_fd()) {
            return Err(invalid_snapshot());
        }
    }
    if created {
        sync_directory(&parent)?;
    }
    Ok(directory)
}

pub(crate) fn forget_private_json(directory: &Dir, path: &str) -> io::Result<()> {
    check_private_json_name(path)?;
    match directory.remove_file(path) {
        Ok(()) => sync_directory(directory),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error),
    }
}

fn check_private_json_name(name: &str) -> io::Result<()> {
    if !name.strip_suffix(".json").is_some_and(is_private_component) {
        return Err(invalid_snapshot());
    }
    Ok(())
}

fn is_private_component(name: &str) -> bool {
    (1..=120).contains(&name.len())
        && name
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}

fn valid_digest(digest: &str) -> bool {
    digest.len() == 64
        && digest
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn invalid_snapshot() -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        "invalid workspace view snapshot",
    )
}

fn private_mode(metadata: &cap_std::fs::Metadata, mode: u32) -> bool {
    #[cfg(unix)]
    {
        // SAFETY: geteuid has no user-space pointer inputs.
        let user = unsafe { libc::geteuid() };
        metadata.permissions().mode() & 0o777 == mode && UnixMetadata::uid(metadata) == user
    }
    #[cfg(not(unix))]
    {
        let _ = (metadata, mode);
        true
    }
}

fn sync_directory(directory: &Dir) -> io::Result<()> {
    #[cfg(unix)]
    directory.open(".")?.sync_all()?;
    #[cfg(not(unix))]
    let _ = directory;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, sync::Arc};

    struct Fixture {
        data: tempfile::TempDir,
        project: tempfile::TempDir,
    }

    impl Fixture {
        fn new() -> Self {
            let data = tempfile::tempdir().unwrap();
            let project = tempfile::tempdir().unwrap();
            let root = project.path().join("Example");
            fs::create_dir_all(root.join("src")).unwrap();
            fs::write(root.join("src/main.rs"), "let private_source = 42;").unwrap();
            Self { data, project }
        }

        fn root(&self) -> PathBuf {
            self.project.path().join("Example")
        }

        fn store(&self) -> WorkspaceSnapshotStore {
            WorkspaceSnapshotStore::new(self.data.path().into())
        }

        fn workspace(&self) -> Workspace {
            Workspace::open(&self.root()).unwrap()
        }

        fn save_example(&self) {
            self.store()
                .remember(&self.workspace(), "src", Some("src/main.rs"))
                .unwrap();
        }

        fn snapshot_path(&self) -> PathBuf {
            self.data.path().join(DIRECTORY).join(SNAPSHOT)
        }
    }

    #[test]
    fn private_report_snapshot_and_selected_source_require_the_original_owner() {
        let fixture = Fixture::new();
        let root = fixture.data.path().to_path_buf();
        let alice = WorkspaceSnapshotStore::for_owner(root.clone(), Some(21)).unwrap();
        let bob = WorkspaceSnapshotStore::for_owner(root.clone(), Some(22)).unwrap();
        let guest = WorkspaceSnapshotStore::for_owner(root, None).unwrap();
        let workspace = fixture.workspace();
        alice.remember_for_startup(&workspace, "src", Some("src/main.rs")).unwrap();
        let own = alice.hint(Some(21)).unwrap().startup.unwrap();
        assert_eq!(own.projection.selected_source.as_deref(), Some("let private_source = 42;"));
        assert!(bob.hint(Some(22)).is_none());
        assert!(guest.hint(None).is_none());
    }

    #[test]
    fn startup_hint_without_a_snapshot_does_not_create_storage_or_read_a_project() {
        let fixture = Fixture::new();
        assert!(fixture.store().hint(None).is_none());
        assert!(!fixture.data.path().join(DIRECTORY).exists());
    }

    #[test]
    fn startup_checkpoint_restores_tree_source_diff_commit_and_interrupted_task_without_project() {
        let fixture = Fixture::new();
        let project = fixture.workspace();
        let store = fixture.store();
        let path = "src/main.rs";
        let before = project.read(path).unwrap();
        let commit = "c".repeat(40);
        fs::create_dir(fixture.root().join(".git")).unwrap();
        fs::write(fixture.root().join(".git/HEAD"), &commit).unwrap();
        let binding = ReviewTaskBinding {
            scope_sha256: project.snapshot_identity().unwrap(),
            git_head: project.git_head(),
        };
        let reviews = LocalReviewStore::open(fixture.data.path()).unwrap();
        let run = reviews.begin_task(project.label(), path, &before, Some(binding.clone())).unwrap();
        let key = run.task_key();
        store.save_review_draft(&project, path, &before, "let kept = 7;").unwrap();
        store.remember_for_startup(&project, "src", Some(path)).unwrap();
        store.note_started_task(&project, path, &before, &binding, key).unwrap();
        drop(run);
        fs::rename(fixture.root(), fixture.root().with_file_name("Moved")).unwrap();

        let hint = store.hint(None).unwrap();
        assert_eq!(hint.label, "Example");
        let view = hint.startup.unwrap();
        assert_eq!(view.folder, "src");
        assert_eq!(view.selected_file.as_deref(), Some(path));
        assert!(view.projection.file_tree.entries.iter().any(|entry| entry.name == "main.rs"));
        assert_eq!(view.projection.selected_source.as_deref(), Some(before.as_str()));
        assert_eq!(view.staged_diff.as_deref(), Some("let kept = 7;"));
        assert_eq!(view.commit_sha.as_deref(), Some(commit.as_str()));
        let task = serde_json::to_value(view.task).unwrap();
        assert_eq!(task["status"], "interrupted");
        assert_eq!(task["task_key"], key.to_string());
        store.forget().unwrap();
        assert!(store.hint(None).is_none());
    }

    #[test]
    fn opted_in_project_tracks_verified_work_and_reads_only_the_current_saved_draft() {
        let fixture = Fixture::new();
        let workspace = fixture.workspace();
        let store = fixture.store();
        store.remember_for_startup(&workspace, "src", Some("src/main.rs")).unwrap();
        let nested = fixture.root().join("src/nested");
        fs::create_dir(&nested).unwrap();
        let relative = "src/nested/review.rs";
        let source = "let actual = 5;";
        fs::write(nested.join("review.rs"), source).unwrap();
        let binding = ReviewTaskBinding {
            scope_sha256: workspace.snapshot_identity().unwrap(),
            git_head: workspace.git_head(),
        };
        let reviews = LocalReviewStore::open(fixture.data.path()).unwrap();
        let task = reviews.begin_task(workspace.label(), relative, source, Some(binding.clone())).unwrap();

        store.note_started_task(&workspace, relative, "stale source", &binding, task.task_key()).unwrap();
        assert_eq!(store.hint(None).unwrap().startup.unwrap().selected_file.as_deref(), Some("src/main.rs"));
        store.note_started_task(&workspace, relative, source, &binding, task.task_key()).unwrap();
        let key = task.task_key();
        drop(task);
        let view = store.hint(None).unwrap().startup.unwrap();
        assert_eq!(view.folder, "src/nested");
        assert_eq!(view.selected_file.as_deref(), Some(relative));
        assert_eq!(view.task.unwrap().task_key, key);

        store.save_review_draft(&workspace, relative, source, "let edited = 8;").unwrap();
        assert_eq!(store.hint(None).unwrap().startup.unwrap().staged_diff.as_deref(), Some("let edited = 8;"));
        store.forget_review_draft(&workspace, relative).unwrap();
        assert!(store.hint(None).unwrap().startup.unwrap().staged_diff.is_none());

        let remaining = "src/unrelated.rs";
        fs::write(fixture.root().join(remaining), "current").unwrap();
        store.save_review_draft(&workspace, remaining, "current", "pending").unwrap();
        let view = store.hint(None).unwrap().startup.unwrap();
        assert_eq!(view.selected_file.as_deref(), Some(remaining));
        assert_eq!(view.staged_diff.as_deref(), Some("pending"));
        assert!(!fs::read_to_string(fixture.snapshot_path()).unwrap().contains("pending"));
    }

    #[test]
    fn unrelated_projects_and_forgotten_authority_do_not_advance_the_checkpoint() {
        let fixture = Fixture::new();
        let other_fixture = Fixture::new();
        let workspace = fixture.workspace();
        let other = other_fixture.workspace();
        let path = "src/main.rs";
        let store = fixture.store();
        let other_source = other.read(path).unwrap();
        store.remember_for_startup(&workspace, "src", Some(path)).unwrap();
        let before = fs::read(fixture.snapshot_path()).unwrap();

        store.save_review_draft(&other, path, &other_source, "foreign change").unwrap();
        assert_eq!(fs::read(fixture.snapshot_path()).unwrap(), before);
        store.forget().unwrap();
        store.save_review_draft(&workspace, path, &workspace.read(path).unwrap(), "new draft").unwrap();
        assert!(store.hint(None).is_none());

        fixture.save_example();
        store.save_review_draft(&workspace, path, &workspace.read(path).unwrap(), "legacy case").unwrap();
        assert!(store.hint(None).unwrap().startup.is_none());
    }

    #[test]
    fn old_and_corrupt_views_cannot_supply_a_startup_checkpoint() {
        let fixture = Fixture::new();
        fixture.save_example();
        assert!(fixture.store().hint(None).unwrap().startup.is_none());
        let path = fixture.snapshot_path();
        fixture.store().remember_for_startup(&fixture.workspace(), "src", Some("src/main.rs")).unwrap();
        let mut body: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        body["startup"]["selected_source"] = serde_json::json!("unrelated bytes");
        fs::write(path, serde_json::to_vec(&body).unwrap()).unwrap();
        assert!(fixture.store().hint(None).is_none());
    }

    #[test]
    fn snapshot_is_local_metadata_and_can_restore_after_reopening_the_same_root() {
        let fixture = Fixture::new();
        fixture.save_example();
        let serialized = fs::read_to_string(fixture.snapshot_path()).unwrap();
        assert!(!serialized.contains("let private_source = 42;"));
        assert!(!serialized.contains(fixture.root().to_str().unwrap()));
        assert_eq!(fixture.store().hint(None).unwrap().label, "Example");
        let resumed = fixture.store().resume(&fixture.workspace()).unwrap();
        assert_eq!(resumed.folder, "src");
        assert_eq!(resumed.selected_file.as_deref(), Some("src/main.rs"));
    }

    #[test]
    fn snapshot_never_restores_a_same_named_different_root_or_a_modified_file() {
        let saved = Fixture::new();
        saved.save_example();

        let other = Fixture::new();
        assert_eq!(saved.workspace().label(), other.workspace().label());
        assert!(saved.store().resume(&other.workspace()).is_none());

        fs::write(saved.root().join("src/main.rs"), "a changed source").unwrap();
        for removed in [false, true] {
            if removed {
                fs::remove_file(saved.root().join("src/main.rs")).unwrap();
            }
            let resumed = saved.store().resume(&saved.workspace()).unwrap();
            assert_eq!(resumed.folder, "src");
            assert!(resumed.selected_file.is_none());
            assert!(resumed.source_changed);
        }
    }

    #[test]
    fn an_existing_position_only_snapshot_reopens_with_no_implicit_task() {
        let fixture = Fixture::new();
        fixture.save_example();
        let path = fixture.snapshot_path();
        let mut prior: serde_json::Value =
            serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        prior.as_object_mut().unwrap().remove("git_head");
        fs::write(path, serde_json::to_vec(&prior).unwrap()).unwrap();
        let restored = fixture.store().resume(&fixture.workspace()).unwrap();
        assert_eq!(restored.selected_file.as_deref(), Some("src/main.rs"));
        assert!(!restored.source_changed);
        assert!(restored.task.is_none());
        assert!(restored.git.is_none());
    }

    #[test]
    fn scoped_workspace_snapshot_gates_a_saved_task_on_directory_source_and_git_head() {
        let fixture = Fixture::new();
        let workspace = fixture.workspace();
        let store = fixture.store();
        let relative = "src/main.rs";
        let contents = workspace.read(relative).unwrap();
        let oid = "b".repeat(40);
        fs::create_dir(fixture.root().join(".git")).unwrap();
        fs::write(fixture.root().join(".git/HEAD"), format!("{oid}\n")).unwrap();

        let reviews = LocalReviewStore::open(fixture.data.path()).unwrap();
        let binding = ReviewTaskBinding {
            scope_sha256: workspace.snapshot_identity().unwrap(),
            git_head: workspace.git_head(),
        };
        let unscoped = reviews
            .begin_task(workspace.label(), relative, &contents, None)
            .unwrap();
        reviews.complete_task(&unscoped, Vec::new()).unwrap();
        store.remember(&workspace, "src", Some(relative)).unwrap();
        assert!(store.resume(&workspace).unwrap().task.is_none());
        let first = reviews
            .begin_task(
                workspace.label(),
                relative,
                &contents,
                Some(binding.clone()),
            )
            .unwrap();
        store
            .note_started_task(&workspace, relative, &contents, &binding, first.task_key())
            .unwrap();
        assert!(store.resume(&workspace).unwrap().task.is_some());
        let first_task_key = first.task_key();
        drop(first);
        let task = store.resume(&workspace).unwrap().task.unwrap();
        assert_eq!(serde_json::to_value(task).unwrap()["status"], "interrupted");
        let second = reviews
            .begin_task(
                workspace.label(),
                relative,
                &contents,
                Some(binding.clone()),
            )
            .unwrap();
        let report = reviews.complete_task(&second, Vec::new()).unwrap();
        store
            .note_started_task(&workspace, relative, &contents, &binding, second.task_key())
            .unwrap();
        let other = Fixture::new();
        let other_binding = ReviewTaskBinding {
            scope_sha256: other.workspace().snapshot_identity().unwrap(),
            git_head: binding.git_head,
        };
        store
            .note_started_task(&workspace, relative, &contents, &other_binding, Uuid::new_v4())
            .unwrap();
        let resumed = store.resume(&fixture.workspace()).unwrap();
        assert_eq!(resumed.selected_file.as_deref(), Some(relative));
        assert_eq!(resumed.selected_source.as_deref(), Some(contents.as_str()));
        assert_eq!(resumed.task.unwrap().report_key, Some(report.report_key));
        let reopened = fixture.workspace();
        assert!(store.resume(&Fixture::new().workspace()).is_none());
        assert!(store
            .resumed_report(&reopened, first_task_key, report.report_key)
            .is_none());
        assert!(store
            .resumed_report(&reopened, second.task_key(), Uuid::new_v4())
            .is_none());
        assert_eq!(
            store
                .resumed_report(&reopened, second.task_key(), report.report_key)
                .unwrap()
                .report_key,
            report.report_key,
        );

        let raw = serde_json::to_value(&resumed.git).unwrap();
        assert_eq!(raw["status"], "unchanged");
        assert_eq!(raw["current_commit"], oid);
        let modified = "c".repeat(40);
        fs::write(fixture.root().join(".git/HEAD"), format!("{modified}\n")).unwrap();
        let updated = store.resume(&workspace).unwrap();
        assert_eq!(
            serde_json::to_value(updated.git).unwrap()["status"],
            "changed"
        );
        assert_eq!(updated.selected_file.as_deref(), Some(relative));
        assert!(updated.task.is_none());
        assert!(store
            .resumed_report(&workspace, second.task_key(), report.report_key)
            .is_none());
        fs::write(fixture.root().join("src/main.rs"), "changed").unwrap();
        let changed = store.resume(&workspace).unwrap();
        assert!(changed.source_changed);
        assert!(changed.task.is_none());
        assert!(changed.selected_file.is_none());
    }

    #[test]
    fn a_scoped_task_saved_before_remember_is_recovered_after_newer_unrelated_tasks() {
        let fixture = Fixture::new();
        let workspace = fixture.workspace();
        let store = fixture.store();
        let relative = "src/main.rs";
        let contents = workspace.read(relative).unwrap();
        let reviews = LocalReviewStore::open(fixture.data.path()).unwrap();
        let binding = ReviewTaskBinding {
            scope_sha256: workspace.snapshot_identity().unwrap(),
            git_head: workspace.git_head(),
        };
        let task = reviews
            .begin_task(workspace.label(), relative, &contents, Some(binding))
            .unwrap();
        let report = reviews.complete_task(&task, Vec::new()).unwrap();
        store.remember(&workspace, "src", Some(relative)).unwrap();
        for _ in 0..45 {
            reviews
                .begin_task(workspace.label(), relative, &contents, None)
                .unwrap();
        }
        let resumed = store.resume(&workspace).unwrap();
        assert_eq!(resumed.task.unwrap().report_key, Some(report.report_key));
        store.forget().unwrap();
        assert!(store.resume(&workspace).is_none());
        assert!(reviews.task_report(task.task_key()).unwrap().is_some());
    }

    #[test]
    fn remembers_a_folder_without_a_selected_file_and_forget_leaves_source_untouched() {
        let fixture = Fixture::new();
        let store = fixture.store();
        let workspace = fixture.workspace();
        store.remember(&workspace, "src", None).unwrap();
        let restored = store.resume(&workspace).unwrap();
        assert_eq!(restored.folder, "src");
        assert_eq!(restored.selected_file, None);
        store.forget().unwrap();
        store.forget().unwrap();
        assert!(store.hint(None).is_none());
        assert!(store.resume(&workspace).is_none());
        assert_eq!(
            workspace.read("src/main.rs").unwrap(),
            "let private_source = 42;"
        );
    }

    #[test]
    fn malformed_and_oversized_snapshots_do_not_block_opening_a_directory() {
        let fixture = Fixture::new();
        fixture.save_example();
        let store = fixture.store();
        let workspace = fixture.workspace();
        for corrupted in [b"{".to_vec(), vec![b'x'; MAX_BYTES as usize + 1]] {
            fs::write(fixture.snapshot_path(), corrupted).unwrap();
            assert!(store.hint(None).is_none());
            assert!(store.resume(&workspace).is_none());
        }
        assert!(store.remember(&workspace, "../", None).is_err());
        assert!(store
            .remember(&workspace, "src", Some("../elsewhere"))
            .is_err());
        store.remember(&workspace, "", None).unwrap();
        assert_eq!(store.resume(&workspace).unwrap().folder, "");
    }

    #[test]
    fn concurrent_local_saves_leave_one_complete_snapshot() {
        let fixture = Fixture::new();
        let root = Arc::new(fixture.workspace());
        let store = Arc::new(fixture.store());
        let barrier = Arc::new(std::sync::Barrier::new(3));
        std::thread::scope(|threads| {
            for (folder, selected) in [("", None), ("src", Some("src/main.rs"))] {
                let (root, store, barrier) = (root.clone(), store.clone(), barrier.clone());
                threads.spawn(move || {
                    barrier.wait();
                    if let Err(error) = store.remember(&root, folder, selected) {
                        assert_eq!(error, "工作快照正在更新，请稍后重试。");
                    }
                });
            }
            barrier.wait();
        });
        let result = store.resume(&root).unwrap();
        assert!(matches!(
            (result.folder.as_str(), result.selected_file.as_deref()),
            ("", None) | ("src", Some("src/main.rs"))
        ));
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn review_draft_is_private_and_reopens_after_a_new_workspace_grant() {
        let fixture = Fixture::new();
        let expected = "let private_source = 42;";
        let replacement = "let synthetic_proposal = 43;";
        fixture
            .store()
            .save_review_draft(&fixture.workspace(), "src/main.rs", expected, replacement)
            .unwrap();
        let location = fixture.data.path().join(DIRECTORY).join(draft_name(
            &fixture.workspace().snapshot_identity().unwrap(),
            "src/main.rs",
        ));
        let bytes = fs::read(&location).unwrap();
        let payload = std::str::from_utf8(&bytes).unwrap();
        assert!(payload.contains(replacement));
        assert!(!payload.contains(expected));
        assert!(!payload.contains(fixture.root().to_str().unwrap()));
        let data: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(
            data["base_sha256"],
            hex::encode(Sha256::digest(expected.as_bytes()))
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                location.metadata().unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        assert!(fixture.store().hint(None).is_none());
        assert_eq!(
            fixture
                .store()
                .read_review_draft(&fixture.workspace(), "src/main.rs", expected)
                .unwrap(),
            Some(ReviewDraftState::Ready {
                replacement: replacement.into()
            })
        );
        assert_eq!(fixture.workspace().read("src/main.rs").unwrap(), expected);
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn draft_recovery_requires_the_same_base_seen_by_the_current_view() {
        let fixture = Fixture::new();
        let workspace = fixture.workspace();
        let store = fixture.store();
        let path = "src/main.rs";
        store
            .save_review_draft(&workspace, path, "let private_source = 42;", "proposal")
            .unwrap();

        let resolved = store
            .read_review_draft(&workspace, path, "a different preview")
            .unwrap();
        assert_eq!(resolved, Some(ReviewDraftState::SourceChanged));
        assert_eq!(
            serde_json::to_value(resolved).unwrap(),
            serde_json::json!({"status": "source_changed"})
        );
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn a_stale_baseline_withholds_replacement_and_can_be_forgotten() {
        let fixture = Fixture::new();
        let expected = "let private_source = 42;";
        let replacement = "let synthetic_proposal = 43;";
        let workspace = fixture.workspace();
        let store = fixture.store();
        store
            .save_review_draft(&workspace, "src/main.rs", expected, replacement)
            .unwrap();
        fs::write(fixture.root().join("src/main.rs"), "some external change").unwrap();
        assert_eq!(
            store
                .read_review_draft(&workspace, "src/main.rs", "let private_source = 42;")
                .unwrap(),
            Some(ReviewDraftState::SourceChanged)
        );
        assert!(store
            .save_review_draft(&workspace, "src/main.rs", expected, "new draft")
            .is_err());
        fs::remove_file(fixture.root().join("src/main.rs")).unwrap();
        assert_eq!(
            store
                .read_review_draft(&workspace, "src/main.rs", "let private_source = 42;")
                .unwrap(),
            Some(ReviewDraftState::SourceChanged)
        );
        store
            .forget_review_draft(&workspace, "src/main.rs")
            .unwrap();
        store
            .forget_review_draft(&workspace, "src/main.rs")
            .unwrap();
        assert!(store
            .read_review_draft(&workspace, "src/main.rs", "let private_source = 42;")
            .unwrap()
            .is_none());
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn a_same_named_root_or_different_file_cannot_read_or_forget_the_draft() {
        let fixture = Fixture::new();
        let different = Fixture::new();
        let store = fixture.store();
        let root = fixture.workspace();
        let same_name = different.workspace();
        store
            .save_review_draft(&root, "src/main.rs", "let private_source = 42;", "proposal")
            .unwrap();
        fs::write(fixture.root().join("src/other.rs"), "another source").unwrap();
        assert_eq!(root.label(), same_name.label());
        assert!(store
            .read_review_draft(&same_name, "src/main.rs", "let private_source = 42;")
            .unwrap()
            .is_none());
        assert!(store
            .read_review_draft(&root, "src/other.rs", "another source")
            .unwrap()
            .is_none());
        store
            .forget_review_draft(&same_name, "src/main.rs")
            .unwrap();
        store.forget_review_draft(&root, "src/other.rs").unwrap();
        assert_eq!(
            store
                .read_review_draft(&root, "src/main.rs", "let private_source = 42;")
                .unwrap(),
            Some(ReviewDraftState::Ready {
                replacement: "proposal".into()
            })
        );
        store
            .save_review_draft(&root, "src/other.rs", "another source", "latest proposal")
            .unwrap();
        store.forget_review_draft(&root, "src/main.rs").unwrap();
        assert_eq!(
            store
                .read_review_draft(&root, "src/other.rs", "another source")
                .unwrap(),
            Some(ReviewDraftState::Ready {
                replacement: "latest proposal".into()
            })
        );
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn review_drafts_reject_path_escapes_oversize_binary_and_uneditable_inputs() {
        let fixture = Fixture::new();
        let store = fixture.store();
        let workspace = fixture.workspace();
        for (path, replacement) in [
            ("../outside.rs", "proposal".to_owned()),
            ("/tmp/outside.rs", "proposal".to_owned()),
            ("src/main.rs", "a".repeat(MAX_REPLACEMENT_BYTES + 1)),
            ("src/main.rs", "binary\u{0}input".to_owned()),
        ] {
            assert!(store
                .save_review_draft(&workspace, path, "let private_source = 42;", &replacement)
                .is_err());
        }
        fs::write(
            fixture.root().join("src/readme.bin"),
            "let private_source = 42;",
        )
        .unwrap();
        assert!(store
            .save_review_draft(
                &workspace,
                "src/readme.bin",
                "let private_source = 42;",
                "proposal"
            )
            .is_err());
        assert!(store
            .read_review_draft(&workspace, "src/main.rs", "let private_source = 42;")
            .unwrap()
            .is_none());
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn review_drafts_use_the_same_nofollow_and_corruption_checks() {
        let fixture = Fixture::new();
        let workspace = fixture.workspace();
        let store = fixture.store();
        store
            .save_review_draft(
                &workspace,
                "src/main.rs",
                "let private_source = 42;",
                "proposal",
            )
            .unwrap();
        let path = fixture.data.path().join(DIRECTORY).join(draft_name(
            &fixture.workspace().snapshot_identity().unwrap(),
            "src/main.rs",
        ));
        let outside = tempfile::NamedTempFile::new().unwrap();
        fs::write(outside.path(), fs::read(&path).unwrap()).unwrap();
        fs::remove_file(&path).unwrap();
        std::os::unix::fs::symlink(outside.path(), &path).unwrap();
        assert!(store
            .read_review_draft(&workspace, "src/main.rs", "let private_source = 42;")
            .is_err());
        assert!(store
            .forget_review_draft(&workspace, "src/main.rs")
            .is_err());
        assert!(outside.path().is_file());
        fs::remove_file(&path).unwrap();
        store
            .save_review_draft(
                &workspace,
                "src/main.rs",
                "let private_source = 42;",
                "proposal",
            )
            .unwrap();
        fs::write(&path, b"{").unwrap();
        assert!(store
            .read_review_draft(&workspace, "src/main.rs", "let private_source = 42;")
            .is_err());
        assert!(store
            .forget_review_draft(&workspace, "src/main.rs")
            .is_err());
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn bounded_draft_saves_do_not_replace_another_files_proposal() {
        let fixture = Fixture::new();
        let store = fixture.store();
        let workspace = fixture.workspace();
        for number in 0..=MAX_DRAFTS {
            let relative = format!("src/f{number}.rs");
            fs::write(fixture.root().join(&relative), "base").unwrap();
            let outcome = store.save_review_draft(&workspace, &relative, "base", "proposal");
            if number == MAX_DRAFTS {
                assert_eq!(outcome.unwrap_err(), DRAFT_LIMIT);
            } else {
                outcome.unwrap();
            }
        }
        store
            .save_review_draft(&workspace, "src/f0.rs", "base", "updated")
            .unwrap();
        store.forget_review_draft(&workspace, "src/f1.rs").unwrap();
        let relative = format!("src/f{MAX_DRAFTS}.rs");
        store
            .save_review_draft(&workspace, &relative, "base", "proposal")
            .unwrap();
        assert_eq!(
            store
                .read_review_draft(&workspace, "src/f0.rs", "base")
                .unwrap(),
            Some(ReviewDraftState::Ready {
                replacement: "updated".into()
            })
        );
        assert!(store
            .read_review_draft(&workspace, "src/f1.rs", "base")
            .unwrap()
            .is_none());
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn simultaneous_draft_mutations_are_rejected_without_touching_newer_data() {
        let fixture = Fixture::new();
        let store = fixture.store();
        let workspace = fixture.workspace();
        let expected = "let private_source = 42;";
        let path = "src/main.rs";
        store
            .save_review_draft(&workspace, path, expected, "proposal")
            .unwrap();
        let dir = store.directory(false).unwrap();
        let guard = lock_private_file(&dir, REVIEW_DRAFT_LOCK).unwrap();
        assert!(store.forget_review_draft(&workspace, path).is_err());
        assert!(store
            .save_review_draft(&workspace, path, expected, "other proposal")
            .is_err());
        drop(guard);
        assert_eq!(
            store.read_review_draft(&workspace, path, expected).unwrap(),
            Some(ReviewDraftState::Ready {
                replacement: "proposal".into()
            })
        );
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn cleaning_an_applied_baseline_cannot_delete_a_new_review_draft() {
        let fixture = Fixture::new();
        let store = fixture.store();
        let workspace = fixture.workspace();
        let original = "let private_source = 42;";
        let applied = "the accepted edit";
        let path = "src/main.rs";
        store
            .save_review_draft(&workspace, path, original, applied)
            .unwrap();
        fs::write(fixture.root().join(path), applied).unwrap();
        store
            .save_review_draft(&workspace, path, applied, "a new review draft")
            .unwrap();

        store
            .forget_applied_review_draft(&workspace, path, original)
            .unwrap();
        assert_eq!(
            store.read_review_draft(&workspace, path, applied).unwrap(),
            Some(ReviewDraftState::Ready {
                replacement: "a new review draft".into()
            })
        );
        store
            .forget_applied_review_draft(&workspace, path, applied)
            .unwrap();
        assert!(store
            .read_review_draft(&workspace, path, applied)
            .unwrap()
            .is_none());
    }

    #[cfg(unix)]
    #[test]
    fn snapshot_does_not_follow_an_external_link_or_remove_its_target() {
        let fixture = Fixture::new();
        fixture.save_example();
        let path = fixture.snapshot_path();
        let outside = tempfile::NamedTempFile::new().unwrap();
        fs::write(outside.path(), fs::read(&path).unwrap()).unwrap();
        fs::remove_file(&path).unwrap();
        std::os::unix::fs::symlink(outside.path(), &path).unwrap();
        assert!(fixture.store().hint(None).is_none());
        assert!(fixture.store().resume(&fixture.workspace()).is_none());
        fixture.store().forget().unwrap();
        assert!(outside.path().exists());
    }
}
