use std::{
    io,
    path::PathBuf,
};

use cap_std::fs::Dir;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use super::{
    local_workspace::{valid_snapshot_location, AppliedTextChange, Workspace},
    local_workspace_snapshot::{
        load_private_json, lock_private_file, private_app_directory, save_private_json,
    },
};

const DIRECTORY: &str = "workspace-edit-journal";
const LOCK: &str = "edit-journal.lock";
const MAX_RECORD_BYTES: u64 = 48 * 1024;
const VERSION: u8 = 1;
const UNAVAILABLE: &str = "无法记录本机撤销信息。";
const DENIED: &str = "当前文件与上次修改不再匹配，无法撤销。";

pub(crate) struct LocalEditJournal {
    app_data: PathBuf,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UndoReceipt {
    pub edit_id: Uuid,
    pub recovery_relative: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct JournalEntry {
    version: u8,
    scope_sha256: String,
    last: JournalEdit,
    previous: Option<JournalEdit>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct JournalEdit {
    id: Uuid,
    change: AppliedTextChange,
}

impl LocalEditJournal {
    pub(crate) fn new(app_data: PathBuf) -> Self {
        Self { app_data }
    }

    pub(crate) fn status(
        &self,
        workspace: &Workspace,
        relative: &str,
        expected: &str,
    ) -> Result<Option<UndoReceipt>, String> {
        let (scope, name) = entry_path(workspace, relative)?;
        let Some(directory) = self.existing_directory().map_err(journal_error)? else {
            return Ok(None);
        };
        let applicable = load_entry(&directory, &name, &scope, relative)
            .map_err(journal_error)?
            .and_then(|entry| entry.applicable_edit(workspace));
        Ok(applicable
            .filter(|edit| edit.change.matches_replacement_text(expected))
            .map(|edit| UndoReceipt {
                edit_id: edit.id,
                recovery_relative: edit.change.recovery_relative().to_owned(),
            }))
    }

    pub(crate) fn apply(
        &self,
        workspace: &Workspace,
        relative: &str,
        expected: &str,
        replacement: &str,
    ) -> Result<UndoReceipt, String> {
        self.apply_with_intent(workspace, relative, expected, replacement, || {})
    }

    fn apply_with_intent(
        &self,
        workspace: &Workspace,
        relative: &str,
        expected: &str,
        replacement: &str,
        after_prepare: impl FnOnce(),
    ) -> Result<UndoReceipt, String> {
        let (scope_sha256, name) = entry_path(workspace, relative)?;
        let directory =
            private_app_directory(&self.app_data, DIRECTORY, true).map_err(journal_error)?;
        let _lock = lock_private_file(&directory, LOCK).map_err(journal_error)?;
        let previous = load_entry(&directory, &name, &scope_sha256, relative)
            .map_err(journal_error)?
            .and_then(|entry| entry.applicable_edit(workspace));
        let edit_id = Uuid::new_v4();
        let change =
            workspace.apply_recorded_text_change(relative, expected, replacement, |change| {
                // A crash before the exchange leaves the previous edit eligible.
                // The two file locations determine which record can actually be undone.
                let entry = JournalEntry {
                    version: VERSION,
                    scope_sha256,
                    last: JournalEdit {
                        id: edit_id,
                        change: change.clone(),
                    },
                    previous,
                };
                save_private_json(&directory, &name, &entry, MAX_RECORD_BYTES)
                    .map_err(journal_error)?;
                after_prepare();
                Ok(())
            })?;
        Ok(UndoReceipt {
            edit_id,
            recovery_relative: change.recovery_relative().to_owned(),
        })
    }

    pub(crate) fn undo(
        &self,
        workspace: &Workspace,
        relative: &str,
        edit_id: Uuid,
    ) -> Result<(), String> {
        let (scope_sha256, name) = entry_path(workspace, relative)?;
        let directory = self
            .existing_directory()
            .map_err(journal_error)?
            .ok_or_else(|| DENIED.to_owned())?;
        let _lock = lock_private_file(&directory, LOCK).map_err(journal_error)?;
        let edit = load_entry(&directory, &name, &scope_sha256, relative)
            .map_err(journal_error)?
            .and_then(|entry| entry.applicable_edit(workspace))
            .filter(|current| current.id == edit_id)
            .ok_or_else(|| DENIED.to_owned())?;
        // Retire the fallback before the exchange. An undo is single-level:
        // restoring this version must not reactivate an earlier edit.
        let entry = JournalEntry {
            version: VERSION,
            scope_sha256,
            last: edit,
            previous: None,
        };
        save_private_json(&directory, &name, &entry, MAX_RECORD_BYTES).map_err(journal_error)?;
        workspace.undo_text_change(&entry.last.change)
    }

    fn existing_directory(&self) -> io::Result<Option<Dir>> {
        match private_app_directory(&self.app_data, DIRECTORY, false) {
            Ok(directory) => Ok(Some(directory)),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        }
    }
}

impl JournalEntry {
    fn applicable_edit(self, workspace: &Workspace) -> Option<JournalEdit> {
        if workspace.can_undo_text_change(&self.last.change) {
            return Some(self.last);
        }
        self.previous
            .filter(|edit| workspace.can_undo_text_change(&edit.change))
    }

    fn valid(&self, scope: &str, relative: &str) -> bool {
        let valid_edit =
            |edit: &JournalEdit| !edit.id.is_nil() && edit.change.relative() == relative;
        self.version == VERSION
            && self.scope_sha256 == scope
            && valid_edit(&self.last)
            && self
                .previous
                .as_ref()
                .is_none_or(|edit| edit.id != self.last.id && valid_edit(edit))
    }
}

fn entry_path(workspace: &Workspace, relative: &str) -> Result<(String, String), String> {
    if !valid_snapshot_location(workspace.label(), "", Some(relative)) {
        return Err("请选择工作区内可见的文件。".into());
    }
    let scope_sha256 = workspace.snapshot_identity()?;
    let mut digest = Sha256::new();
    digest.update(scope_sha256.as_bytes());
    digest.update([0]);
    digest.update(relative.as_bytes());
    let name = format!("edit-{}.json", hex::encode(digest.finalize()));
    Ok((scope_sha256, name))
}

fn load_entry(
    directory: &Dir,
    name: &str,
    scope: &str,
    relative: &str,
) -> io::Result<Option<JournalEntry>> {
    match load_private_json::<JournalEntry>(directory, name, MAX_RECORD_BYTES) {
        Ok(entry) if entry.valid(scope, relative) => Ok(Some(entry)),
        Ok(_) => Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "invalid edit journal",
        )),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn journal_error(error: io::Error) -> String {
    if error.kind() == io::ErrorKind::WouldBlock {
        "另一个 Prism 窗口正在修改文件，请稍后重试。".into()
    } else {
        UNAVAILABLE.into()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        os::unix::{
            fs::{MetadataExt, PermissionsExt},
            process::ExitStatusExt,
        },
        path::Path,
        process::Command,
    };
    use tempfile::TempDir;

    const FILE: &str = "app.swift";
    const ORIGINAL: &str = "let fixture = 1\r\n";
    const UPDATED: &str = "let fixture = 2\r\n";
    const OTHER: &str = "let fixture = 3\r\n";
    const WORKER: &str = "PRISM_TEST_LOCAL_EDIT_JOURNAL_WORKER";
    const WORKER_ROOT: &str = "PRISM_TEST_LOCAL_EDIT_JOURNAL_ROOT";

    fn fixture() -> TempDir {
        let fixture = TempDir::new().unwrap();
        let root = fixture.path().join("project");
        fs::create_dir(&root).unwrap();
        fs::write(root.join(FILE), ORIGINAL).unwrap();
        fs::set_permissions(root.join(FILE), fs::Permissions::from_mode(0o640)).unwrap();
        fixture
    }

    fn open(root: &Path) -> (Workspace, LocalEditJournal) {
        let workspace = Workspace::open(&root.join("project")).unwrap();
        let journal = LocalEditJournal::new(root.join("data"));
        (workspace, journal)
    }

    #[test]
    fn restored_undo_recovers_the_original_inode_and_rejects_replay() {
        let fixture = fixture();
        let path = fixture.path().join("project").join(FILE);
        let original_inode = fs::metadata(&path).unwrap().ino();
        let (workspace, journal) = open(fixture.path());
        assert!(journal
            .status(&workspace, FILE, ORIGINAL)
            .unwrap()
            .is_none());
        assert!(!fixture.path().join("data").exists());

        let applied = journal.apply(&workspace, FILE, ORIGINAL, UPDATED).unwrap();
        assert_ne!(fs::metadata(&path).unwrap().ino(), original_inode);
        let (workspace, journal) = open(fixture.path());
        assert!(journal
            .status(&workspace, FILE, ORIGINAL)
            .unwrap()
            .is_none());
        let resumed = journal.status(&workspace, FILE, UPDATED).unwrap().unwrap();
        assert_eq!(resumed.edit_id, applied.edit_id);
        assert_eq!(resumed.recovery_relative, applied.recovery_relative);
        assert!(journal.undo(&workspace, FILE, Uuid::new_v4()).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), UPDATED);
        journal.undo(&workspace, FILE, resumed.edit_id).unwrap();
        let metadata = fs::metadata(&path).unwrap();
        assert_eq!(metadata.ino(), original_inode);
        assert_eq!(metadata.mode() & 0o777, 0o640);
        assert_eq!(fs::read_to_string(&path).unwrap(), ORIGINAL);
        assert!(journal
            .status(&workspace, FILE, ORIGINAL)
            .unwrap()
            .is_none());
        assert!(journal.undo(&workspace, FILE, resumed.edit_id).is_err());

        let recovery = fixture
            .path()
            .join("project")
            .join(resumed.recovery_relative);
        assert_eq!(fs::read_to_string(recovery).unwrap(), UPDATED);
    }

    #[test]
    fn external_changes_and_same_name_roots_have_no_undo_permission() {
        let fixture = fixture();
        let (workspace, journal) = open(fixture.path());
        let applied = journal.apply(&workspace, FILE, ORIGINAL, UPDATED).unwrap();
        let same_name = fixture.path().join("other").join("project");
        fs::create_dir_all(&same_name).unwrap();
        fs::write(same_name.join(FILE), UPDATED).unwrap();
        let other = Workspace::open(&same_name).unwrap();
        assert!(journal.status(&other, FILE, UPDATED).unwrap().is_none());
        assert!(journal.undo(&other, FILE, applied.edit_id).is_err());

        let original_location = fixture.path().join("project").join(FILE);
        fs::write(&original_location, OTHER).unwrap();
        assert!(journal.status(&workspace, FILE, OTHER).unwrap().is_none());
        assert!(journal.undo(&workspace, FILE, applied.edit_id).is_err());
        let backup = fixture
            .path()
            .join("project")
            .join(applied.recovery_relative);
        assert_eq!(fs::read_to_string(original_location).unwrap(), OTHER);
        assert_eq!(fs::read_to_string(backup).unwrap(), ORIGINAL);
    }

    #[test]
    fn unavailable_journal_refuses_to_exchange_a_file() {
        let fixture = fixture();
        let (workspace, journal) = open(fixture.path());
        fs::write(fixture.path().join("data"), "synthetic obstruction").unwrap();
        assert!(journal.apply(&workspace, FILE, ORIGINAL, UPDATED).is_err());
        assert_eq!(workspace.read(FILE).unwrap(), ORIGINAL);
        assert_eq!(
            fs::read_dir(fixture.path().join("project"))
                .unwrap()
                .count(),
            1
        );
    }

    #[test]
    fn another_process_must_acquire_the_private_edit_lock_before_writing() {
        let fixture = fixture();
        let (workspace, journal) = open(fixture.path());
        let dir = private_app_directory(&journal.app_data, DIRECTORY, true).unwrap();
        let _lock = lock_private_file(&dir, LOCK).unwrap();
        assert!(journal.apply(&workspace, FILE, ORIGINAL, UPDATED).is_err());
        assert_eq!(workspace.read(FILE).unwrap(), ORIGINAL);
    }

    #[test]
    fn process_exit_before_or_after_an_exchange_preserves_the_correct_version() {
        let fixture = fixture();
        let (workspace, journal) = open(fixture.path());
        let first = journal.apply(&workspace, FILE, ORIGINAL, UPDATED).unwrap();
        run_worker(fixture.path(), "before");
        assert_eq!(workspace.read(FILE).unwrap(), UPDATED);
        assert_eq!(
            journal
                .status(&workspace, FILE, UPDATED)
                .unwrap()
                .unwrap()
                .edit_id,
            first.edit_id
        );

        run_worker(fixture.path(), "after");
        assert_eq!(workspace.read(FILE).unwrap(), OTHER);
        let second = journal.status(&workspace, FILE, OTHER).unwrap().unwrap();
        assert_ne!(first.edit_id, second.edit_id);
        run_worker(fixture.path(), "undo");
        assert_eq!(workspace.read(FILE).unwrap(), UPDATED);
        assert!(journal.status(&workspace, FILE, UPDATED).unwrap().is_none());
        assert!(journal.undo(&workspace, FILE, first.edit_id).is_err());
        assert!(journal.undo(&workspace, FILE, second.edit_id).is_err());
    }

    fn run_worker(root: &Path, mode: &str) {
        let output = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "local_edit_journal::tests::journal_worker"])
            .env(WORKER_ROOT, root)
            .env(WORKER, mode)
            .output()
            .unwrap();
        assert_eq!(output.status.signal(), Some(libc::SIGKILL), "{:?}", output);
    }

    #[test]
    fn journal_worker() {
        let Ok(mode) = std::env::var(WORKER) else {
            return;
        };
        let path = PathBuf::from(std::env::var_os(WORKER_ROOT).unwrap());
        let (workspace, journal) = open(&path);
        match mode.as_str() {
            "before" => {
                journal
                    .apply_with_intent(&workspace, FILE, UPDATED, OTHER, abrupt_exit)
                    .unwrap();
            }
            "after" => {
                journal.apply(&workspace, FILE, UPDATED, OTHER).unwrap();
            }
            "undo" => {
                let receipt = journal.status(&workspace, FILE, OTHER).unwrap().unwrap();
                journal.undo(&workspace, FILE, receipt.edit_id).unwrap();
            }
            _ => panic!("unknown worker mode"),
        }
        abrupt_exit();
    }

    fn abrupt_exit() {
        // SAFETY: the signal targets this isolated test child only.
        unsafe {
            libc::kill(libc::getpid(), libc::SIGKILL);
        }
        unreachable!();
    }
}
