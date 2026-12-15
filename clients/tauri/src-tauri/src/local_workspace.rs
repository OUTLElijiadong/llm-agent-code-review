use std::ffi::OsStr;
use std::io::{self, BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};

#[cfg(any(target_os = "linux", target_os = "macos"))]
use std::{
    collections::hash_map::RandomState,
    ffi::CString,
    hash::BuildHasher,
    io::Write,
    os::{fd::AsRawFd, unix::ffi::OsStrExt},
};

#[cfg(unix)]
use cap_fs_ext::OpenOptionsSyncExt;
use cap_fs_ext::{DirExt, FollowSymlinks, MetadataExt, OpenOptionsFollowExt};
use cap_std::ambient_authority;
use cap_std::fs::{Dir, File, Metadata, OpenOptions};
#[cfg(any(target_os = "linux", target_os = "macos"))]
use cap_std::fs::{DirBuilder, DirBuilderExt, OpenOptionsExt, Permissions, PermissionsExt};
use serde::{Deserialize, Serialize};

const MAX_DIRECTORY_ENTRIES: usize = 200;
const MAX_DIRECTORY_SCAN: usize = 2048;
const MAX_TEXT_BYTES: u64 = 256 * 1024;
const MAX_RELATIVE_BYTES: usize = 4096;
const MAX_COMPONENT_BYTES: usize = 255;
const INVALID_PATH: &str = "请选择工作区内可见的文件或文件夹。";
const UNAVAILABLE: &str = "无法访问此工作区条目。";
const ROOT_CHANGED: &str = "工作区位置已变化，请重新选择文件夹。";
const TEXT_TOO_LARGE: &str = "文件超过 256 KiB，无法预览。";
const INVALID_TEXT: &str = "只能预览 UTF-8 文本文件。";
#[cfg(any(target_os = "linux", target_os = "macos"))]
const SOURCE_CHANGED: &str = "源码已发生变化，请重新预览后再保存。";
#[cfg(any(target_os = "linux", target_os = "macos"))]
const SAVE_FAILED: &str = "无法在此文件夹安全保存修改副本。";
#[cfg(any(target_os = "linux", target_os = "macos"))]
const MAX_COPY_NAMES: usize = 100;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct DirectoryView {
    pub entries: Vec<WorkspaceEntry>,
    pub truncated: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_offset: Option<usize>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct WorkspaceEntry {
    pub name: String,
    pub directory: bool,
    pub editable: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct WorkspaceSearchMatch {
    pub path: String,
    pub line: usize,
    pub preview: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct WorkspaceSearchReply {
    pub query: String,
    pub matches: Vec<WorkspaceSearchMatch>,
    pub truncated: bool,
    pub scanned_files: usize,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct WorkspaceFileEntry {
    pub path: String,
    pub name: String,
    pub size: u64,
    pub editable: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct WorkspaceFileListReply {
    pub query: String,
    pub files: Vec<WorkspaceFileEntry>,
    pub scanned: usize,
    pub truncated: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct WorkspaceLineRangeReply {
    pub relative: String,
    pub start_line: usize,
    pub end_line: usize,
    pub total_lines: usize,
    pub truncated: bool,
    pub text: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct GitChangedFile {
    pub path: String,
    pub code: String,
    pub kind: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct WorkspaceGitStatusReply {
    pub available: bool,
    pub branch: String,
    pub commit_short: String,
    pub modified: Vec<GitChangedFile>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct DetectedVerifyTarget {
    pub runner: String,
    pub subdir: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(deny_unknown_fields)]
pub struct WorkspaceVerifyReply {
    pub runner: String,
    pub cwd_rel: String,
    pub exit_code: Option<i32>,
    pub passed: bool,
    pub timed_out: bool,
    pub duration_ms: u64,
    pub stdout: String,
    pub stderr: String,
    pub detected_runners: Vec<String>,
    pub detected_targets: Vec<DetectedVerifyTarget>,
}

fn fuzzy_path_score(query: &str, path: &str) -> Option<i32> {
    let q = query.trim().to_lowercase();
    if q.is_empty() {
        return Some(1);
    }
    let path_lower = path.to_lowercase();
    let name_lower = path
        .rsplit('/')
        .next()
        .unwrap_or(path)
        .to_lowercase();
    if name_lower == q {
        return Some(200);
    }
    if name_lower.starts_with(&q) {
        return Some(160 - path_lower.len() as i32);
    }
    if name_lower.contains(&q) {
        return Some(120 - path_lower.len() as i32);
    }
    if path_lower.contains(&q) {
        return Some(90 - path_lower.len() as i32);
    }
    let mut qi = q.chars();
    let mut cur = qi.next()?;
    let mut streak = 0_i32;
    let mut best = 0_i32;
    for ch in path_lower.chars() {
        if ch == cur {
            streak += 1;
            if streak > best {
                best = streak;
            }
            match qi.next() {
                Some(next) => cur = next,
                None => return Some(40 + best * 4 - path_lower.len() as i32),
            }
        } else {
            streak = 0;
        }
    }
    None
}

impl DirectoryView {
    pub(crate) fn valid_checkpoint(&self) -> bool {
        self.entries.len() <= MAX_DIRECTORY_ENTRIES
            && self.entries.iter().all(|entry| allowed_name(&entry.name))
    }
}

pub struct Workspace {
    root: Dir,
    root_path: PathBuf,
    label: String,
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    edit_operations: std::sync::Mutex<()>,
}

impl Workspace {
    pub fn open(path: &Path) -> Result<Self, String> {
        if !path.is_absolute() {
            return Err(INVALID_PATH.into());
        }
        let name = path
            .file_name()
            .and_then(OsStr::to_str)
            .filter(|name| allowed_name(name))
            .ok_or(INVALID_PATH)?;
        let parent = path.parent().ok_or(INVALID_PATH)?;
        // This absolute path comes from the native folder picker. Browser paths
        // are opened through the stored capability handle.
        let root_path = parent.canonicalize().map_err(inaccessible)?.join(name);
        let root = open_selected(&root_path)?;
        Ok(Self {
            root,
            root_path,
            label: name.to_owned(),
            #[cfg(any(target_os = "linux", target_os = "macos"))]
            edit_operations: std::sync::Mutex::new(()),
        })
    }

    pub fn label(&self) -> &str {
        &self.label
    }

    pub(crate) fn root_path(&self) -> &Path {
        &self.root_path
    }

    pub(crate) fn snapshot_identity(&self) -> Result<String, String> {
        use sha2::{Digest, Sha256};

        let root = self.current_root()?;
        let metadata = root.dir_metadata().map_err(inaccessible)?;
        let created = metadata.created().map_err(inaccessible)?.into_std();
        let elapsed = created.duration_since(std::time::UNIX_EPOCH)
            .map_err(|_| ROOT_CHANGED.to_owned())?;
        let mut digest = Sha256::new();
        digest.update(b"prism-workspace-v1");
        digest.update(metadata.dev().to_be_bytes());
        digest.update(metadata.ino().to_be_bytes());
        digest.update(elapsed.as_secs().to_be_bytes());
        digest.update(elapsed.subsec_nanos().to_be_bytes());
        Ok(hex::encode(digest.finalize()))
    }

    pub(crate) fn git_head(&self) -> crate::local_git_head::GitHead {
        use crate::local_git_head::{self, GitHead};

        let Ok(root) = self.current_root() else {
            return GitHead::Unavailable;
        };
        let head = local_git_head::read(&root, &self.root_path);
        if self.current_root().is_err() {
            return GitHead::Unavailable;
        }
        head
    }

    pub(crate) fn check_snapshot_folder(&self, relative: &str) -> Result<(), String> {
        directory(&self.current_root()?, &checked_relative_path(relative)?).map(|_| ())
    }

    pub fn list(&self, relative: &str) -> Result<DirectoryView, String> {
        self.list_page(relative, 0)
    }

    pub fn list_page(&self, relative: &str, offset: usize) -> Result<DirectoryView, String> {
        let path = checked_relative_path(relative)?;
        let folder = directory(&self.root, &path)?;
        let mut entries = Vec::new();
        let mut next_offset = None;

        for (index, result) in folder.entries().map_err(inaccessible)?.enumerate().skip(offset) {
            if index - offset == MAX_DIRECTORY_SCAN {
                next_offset = Some(index);
                break;
            }
            let entry = result.map_err(inaccessible)?;
            let name = entry.file_name();
            let Some(name) = name.to_str().filter(|name| allowed_name(name)) else {
                continue;
            };
            let Ok(metadata) = folder.symlink_metadata(name) else {
                // A folder can change while its entries are being read.
                continue;
            };
            let Some(directory) = visible_kind(&metadata) else {
                continue;
            };
            #[cfg(target_os = "macos")]
            if check_macos_entry_visible(&folder, OsStr::new(name), directory).is_err() {
                continue;
            }
            if entries.len() == MAX_DIRECTORY_ENTRIES {
                next_offset = Some(index);
                break;
            }
            entries.push(WorkspaceEntry {
                name: name.to_owned(),
                directory,
                editable: !directory && metadata.nlink() == 1 && editable_source(Path::new(name)),
            });
        }
        entries.sort_by(|left, right| {
            right
                .directory
                .cmp(&left.directory)
                .then_with(|| left.name.cmp(&right.name))
        });
        Ok(DirectoryView { entries, truncated: next_offset.is_some(), next_offset })
    }

    pub fn search_text(&self, query: &str, max_results: usize) -> Result<WorkspaceSearchReply, String> {
        let needle = query.trim();
        if needle.is_empty() {
            return Err("请输入搜索关键词。".into());
        }
        let needle_lower = needle.to_lowercase();
        let limit = max_results.clamp(1, 200);
        let max_scanned_files = 1200_usize;
        let root = self.current_root()?;
        let mut matches = Vec::new();
        let mut scanned_files = 0_usize;
        let mut truncated = false;
        let mut stack: Vec<(Dir, String)> = vec![(root, String::new())];

        while let Some((dir, prefix)) = stack.pop() {
            let Ok(entries_iter) = dir.entries() else {
                continue;
            };
            let mut names = Vec::new();
            for item in entries_iter {
                let Ok(entry) = item else { continue };
                let name_os = entry.file_name();
                let Some(name) = name_os.to_str().filter(|n| allowed_name(n)) else {
                    continue;
                };
                if names.len() >= MAX_DIRECTORY_SCAN {
                    truncated = true;
                    break;
                }
                names.push(name.to_owned());
            }
            names.sort();
            for name in names.into_iter().rev() {
                let rel = if prefix.is_empty() {
                    name.clone()
                } else {
                    format!("{prefix}/{name}")
                };
                if rel.len() > MAX_RELATIVE_BYTES {
                    continue;
                }
                let Ok(meta) = dir.symlink_metadata(&name) else {
                    continue;
                };
                let Some(is_dir) = visible_kind(&meta) else {
                    continue;
                };
                #[cfg(target_os = "macos")]
                if check_macos_entry_visible(&dir, OsStr::new(&name), is_dir).is_err() {
                    continue;
                }
                if is_dir {
                    if matches!(name.to_ascii_lowercase().as_str(), "build" | "out" | "coverage") {
                        continue;
                    }
                    if let Ok(sub) = open_child_directory(&dir, OsStr::new(&name)) {
                        stack.push((sub, rel));
                    }
                    continue;
                }
                if scanned_files >= max_scanned_files {
                    truncated = true;
                    break;
                }
                scanned_files += 1;
                let Ok((content, _)) = read_text(&dir, OsStr::new(&name)) else {
                    continue;
                };
                for (idx, raw_line) in content.lines().enumerate() {
                    if raw_line.to_lowercase().contains(&needle_lower) {
                        let preview: String = raw_line.trim().chars().take(180).collect();
                        matches.push(WorkspaceSearchMatch {
                            path: rel.clone(),
                            line: idx + 1,
                            preview,
                        });
                        if matches.len() >= limit {
                            truncated = true;
                            break;
                        }
                    }
                }
                if matches.len() >= limit {
                    break;
                }
            }
            if matches.len() >= limit || scanned_files >= max_scanned_files {
                break;
            }
        }

        Ok(WorkspaceSearchReply {
            query: needle.to_owned(),
            matches,
            truncated,
            scanned_files,
        })
    }

    pub fn read(&self, relative: &str) -> Result<String, String> {
        let path = checked_relative_path(relative)?;
        let (parent, name) = parent_and_name(&self.root, &path)?;
        read_text(&parent, name).map(|(text, _)| text)
    }

    pub fn read_line_range(
        &self,
        relative: &str,
        start_line: usize,
        end_line: usize,
    ) -> Result<WorkspaceLineRangeReply, String> {
        let contents = self.read(relative)?;
        let lines: Vec<&str> = contents.lines().collect();
        let total_lines = lines.len();
        if total_lines == 0 {
            return Ok(WorkspaceLineRangeReply {
                relative: relative.to_owned(),
                start_line: 1,
                end_line: 0,
                total_lines: 0,
                truncated: false,
                text: String::new(),
            });
        }
        let s = start_line.max(1).min(total_lines);
        let max_span = 400_usize;
        let requested_end = if end_line < s { s.saturating_add(79) } else { end_line };
        let capped_end = requested_end.min(total_lines).min(s.saturating_add(max_span - 1));
        let truncated = requested_end > capped_end;
        let slice = lines[(s - 1)..capped_end].join("\n");
        Ok(WorkspaceLineRangeReply {
            relative: relative.to_owned(),
            start_line: s,
            end_line: capped_end,
            total_lines,
            truncated,
            text: slice,
        })
    }

    pub fn list_files(
        &self,
        query: &str,
        max_results: usize,
    ) -> Result<WorkspaceFileListReply, String> {
        let needle = query.trim().to_owned();
        let limit = max_results.clamp(1, 300);
        let max_scanned = 3000_usize;
        let root = self.current_root()?;
        let mut candidates: Vec<(i32, WorkspaceFileEntry)> = Vec::new();
        let mut scanned = 0_usize;
        let mut truncated = false;
        let mut stack: Vec<(Dir, String)> = vec![(root, String::new())];

        while let Some((dir, prefix)) = stack.pop() {
            let Ok(entries_iter) = dir.entries() else {
                continue;
            };
            let mut names = Vec::new();
            for item in entries_iter {
                let Ok(entry) = item else { continue };
                let name_os = entry.file_name();
                let Some(name) = name_os.to_str().filter(|n| allowed_name(n)) else {
                    continue;
                };
                if names.len() >= MAX_DIRECTORY_SCAN {
                    truncated = true;
                    break;
                }
                names.push(name.to_owned());
            }
            names.sort();
            for name in names.into_iter().rev() {
                let rel = if prefix.is_empty() {
                    name.clone()
                } else {
                    format!("{prefix}/{name}")
                };
                if rel.len() > MAX_RELATIVE_BYTES {
                    continue;
                }
                let Ok(meta) = dir.symlink_metadata(&name) else {
                    continue;
                };
                let Some(is_dir) = visible_kind(&meta) else {
                    continue;
                };
                #[cfg(target_os = "macos")]
                if check_macos_entry_visible(&dir, OsStr::new(&name), is_dir).is_err() {
                    continue;
                }
                if is_dir {
                    if matches!(
                        name.to_ascii_lowercase().as_str(),
                        "build" | "out" | "coverage" | "target" | "dist"
                    ) {
                        continue;
                    }
                    if let Ok(sub) = open_child_directory(&dir, OsStr::new(&name)) {
                        stack.push((sub, rel));
                    }
                    continue;
                }
                if scanned >= max_scanned {
                    truncated = true;
                    break;
                }
                scanned += 1;
                if let Some(score) = fuzzy_path_score(&needle, &rel) {
                    let editable = editable_source(Path::new(&rel));
                    candidates.push((
                        score,
                        WorkspaceFileEntry {
                            path: rel,
                            name,
                            size: meta.len(),
                            editable,
                        },
                    ));
                }
            }
            if scanned >= max_scanned {
                break;
            }
        }

        candidates.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.path.cmp(&b.1.path)));
        if candidates.len() > limit {
            truncated = true;
            candidates.truncate(limit);
        }
        let files = candidates.into_iter().map(|(_, entry)| entry).collect();
        Ok(WorkspaceFileListReply {
            query: needle,
            files,
            scanned,
            truncated,
        })
    }

    pub fn git_status(&self) -> WorkspaceGitStatusReply {
        let mut branch = String::new();
        let mut commit_short = String::new();
        if let Ok(head_raw) = self.root.read_to_string(".git/HEAD") {
            let line = head_raw.trim();
            if let Some(r) = line.strip_prefix("ref:") {
                let clean_ref = r.trim();
                branch = clean_ref
                    .strip_prefix("refs/heads/")
                    .unwrap_or(clean_ref)
                    .to_owned();
            } else if !line.is_empty() {
                branch = "detached".to_owned();
                commit_short = line.chars().take(8).collect();
            }
        } else if self.root.symlink_metadata(".git").is_err() {
            return WorkspaceGitStatusReply {
                available: false,
                branch: String::new(),
                commit_short: String::new(),
                modified: Vec::new(),
            };
        }

        if commit_short.is_empty() {
            if let crate::local_git_head::GitHead::Commit { sha } = self.git_head() {
                commit_short = sha.chars().take(8).collect();
            }
        }

        let mut modified = Vec::new();
        let output = std::process::Command::new("git")
            .env("GIT_OPTIONAL_LOCKS", "0")
            .arg("-C")
            .arg(&self.root_path)
            .arg("--no-optional-locks")
            .arg("status")
            .arg("--porcelain=v1")
            .arg("-uall")
            .output();

        let available = match output {
            Ok(out) if out.status.success() => {
                let text = String::from_utf8_lossy(&out.stdout);
                for raw in text.lines() {
                    if raw.len() < 4 || modified.len() >= 400 {
                        continue;
                    }
                    let code = raw[..2].trim().to_owned();
                    let raw_path = raw[3..].trim();
                    let candidate = raw_path
                        .rsplit(" -> ")
                        .next()
                        .unwrap_or(raw_path)
                        .trim_matches('"');
                    if checked_relative_path(candidate).is_err() {
                        continue;
                    }
                    let kind = if code.contains('?') {
                        "untracked"
                    } else if code.contains('D') {
                        "deleted"
                    } else if code.contains('A') {
                        "added"
                    } else if code.contains('R') {
                        "renamed"
                    } else {
                        "modified"
                    };
                    modified.push(GitChangedFile {
                        path: candidate.to_owned(),
                        code,
                        kind: kind.to_owned(),
                    });
                }
                true
            }
            _ => !branch.is_empty() || !commit_short.is_empty(),
        };

        WorkspaceGitStatusReply {
            available,
            branch,
            commit_short,
            modified,
        }
    }

    pub fn detect_verify_targets(&self) -> Vec<DetectedVerifyTarget> {
        let mut out: Vec<DetectedVerifyTarget> = Vec::new();
        let has = |rel: &str| self.root_path.join(rel).exists();
        let mut push_target = |runner: &str, subdir: &str| {
            if !out.iter().any(|t| t.runner == runner && t.subdir == subdir) {
                out.push(DetectedVerifyTarget {
                    runner: runner.to_owned(),
                    subdir: subdir.to_owned(),
                });
            }
        };

        if has("pyproject.toml") || has("pytest.ini") {
            push_target("pytest", "");
        }
        if has("backend/pyproject.toml") || has("backend/pytest.ini") {
            push_target("pytest", "backend");
        }
        if has("package.json") {
            push_target("npm_test", "");
        }
        if has("frontend/package.json") {
            push_target("npm_test", "frontend");
        }
        if has("Cargo.toml") {
            push_target("cargo_test", "");
        }
        if has("clients/tauri/src-tauri/Cargo.toml") {
            push_target("cargo_test", "clients/tauri/src-tauri");
        }
        if self.root_path.join("clients/tauri/scripts").is_dir() {
            push_target("node_test", "clients/tauri/scripts");
        }
        if has("go.mod") {
            push_target("go_test", "");
        }
        out
    }

    #[cfg(test)]
    pub fn run_verify(
        &self,
        runner: &str,
        subdir: Option<&str>,
        filter: Option<&str>,
    ) -> Result<WorkspaceVerifyReply, String> {
        self.run_verify_with_stream::<fn(&str, &str)>(runner, subdir, filter, None, None)
    }

    pub fn run_verify_with_stream<F>(
        &self,
        runner: &str,
        subdir: Option<&str>,
        filter: Option<&str>,
        cancel: Option<Arc<AtomicBool>>,
        on_chunk: Option<Arc<F>>,
    ) -> Result<WorkspaceVerifyReply, String>
    where
        F: Fn(&str, &str) + Send + Sync + 'static,
    {
        let clean_runner = runner.trim();
        let detected_targets = self.detect_verify_targets();
        let mut detected = Vec::new();
        for target in &detected_targets {
            if !detected.contains(&target.runner) {
                detected.push(target.runner.clone());
            }
        }
        let clean_subdir = subdir.map(str::trim).unwrap_or("");
        if !clean_subdir.is_empty() {
            let _ = checked_relative_path(clean_subdir)?;
        }
        let work_dir = if clean_subdir.is_empty() {
            self.root_path.clone()
        } else {
            self.root_path.join(clean_subdir)
        };
        if !work_dir.is_dir() {
            return Err("指定的验证子目录不存在。".into());
        }
        if clean_runner == "detect" {
            return Ok(WorkspaceVerifyReply {
                runner: "detect".to_owned(),
                cwd_rel: clean_subdir.to_owned(),
                exit_code: Some(0),
                passed: true,
                timed_out: false,
                duration_ms: 0,
                stdout: String::new(),
                stderr: String::new(),
                detected_runners: detected,
                detected_targets,
            });
        }
        let clean_filter = filter.map(str::trim).unwrap_or("");
        if clean_filter.len() > 80 {
            return Err("验证过滤参数过长（上限 80 字符）。".into());
        }
        if !clean_filter.is_empty()
            && (!clean_filter
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.' | b'/' | b':'))
                || clean_filter.contains(".."))
        {
            return Err("验证过滤参数仅允许安全路径或测试标识符字符。".into());
        }

        let (program, args): (&str, Vec<String>) = match clean_runner {
            "pytest" => {
                let py_bin = if work_dir.join(".venv/bin/python").is_file() {
                    work_dir.join(".venv/bin/python").to_string_lossy().into_owned()
                } else {
                    "python3".to_owned()
                };
                let mut a = vec!["-m".into(), "pytest".into(), "--no-cov".into(), "-q".into()];
                if !clean_filter.is_empty() {
                    if clean_filter.ends_with(".py") {
                        a.push(clean_filter.to_owned());
                    } else {
                        a.push("-k".into());
                        a.push(clean_filter.to_owned());
                    }
                }
                return Self::spawn_verify_process(
                    clean_runner,
                    clean_subdir,
                    &work_dir,
                    &py_bin,
                    &a,
                    detected,
                    detected_targets,
                    cancel,
                    on_chunk,
                );
            }
            "npm_test" => {
                let mut a = vec!["test".to_owned(), "--".to_owned(), "--run".to_owned()];
                if !clean_filter.is_empty() {
                    a.push(clean_filter.to_owned());
                }
                ("npm", a)
            }
            "cargo_test" => {
                let mut a = vec!["test".to_owned()];
                if !clean_filter.is_empty() {
                    a.push(clean_filter.to_owned());
                }
                ("cargo", a)
            }
            "node_test" => {
                let mut a = vec!["--test".to_owned()];
                if !clean_filter.is_empty() {
                    a.push(clean_filter.to_owned());
                } else {
                    a.push(".".to_owned());
                }
                ("node", a)
            }
            "go_test" => {
                let mut a = vec!["test".to_owned()];
                if !clean_filter.is_empty() {
                    a.push("-run".to_owned());
                    a.push(clean_filter.to_owned());
                }
                a.push("./...".to_owned());
                ("go", a)
            }
            _ => return Err("仅支持 pytest / npm_test / cargo_test / node_test / go_test 白名单验证器。".into()),
        };

        Self::spawn_verify_process(
            clean_runner,
            clean_subdir,
            &work_dir,
            program,
            &args,
            detected,
            detected_targets,
            cancel,
            on_chunk,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn spawn_verify_process<F>(
        runner: &str,
        cwd_rel: &str,
        work_dir: &Path,
        program: &str,
        args: &[String],
        detected_runners: Vec<String>,
        detected_targets: Vec<DetectedVerifyTarget>,
        cancel: Option<Arc<AtomicBool>>,
        on_chunk: Option<Arc<F>>,
    ) -> Result<WorkspaceVerifyReply, String>
    where
        F: Fn(&str, &str) + Send + Sync + 'static,
    {
        use std::process::{Command, Stdio};
        use std::time::{Duration, Instant};

        fn pump_stream<R: Read + Send + 'static, F: Fn(&str, &str) + Send + Sync + 'static>(
            pipe: Option<R>,
            stream_name: &'static str,
            cb: Option<Arc<F>>,
        ) -> std::thread::JoinHandle<String> {
            std::thread::spawn(move || {
                let Some(pipe) = pipe else {
                    return String::new();
                };
                let mut reader = BufReader::new(pipe);
                let mut collected = Vec::new();
                let mut line_buf = Vec::new();
                const MAX_CAPTURE_BYTES: usize = 16_384;
                loop {
                    line_buf.clear();
                    match reader.read_until(b'\n', &mut line_buf) {
                        Ok(0) => break,
                        Ok(_) => {
                            let text = String::from_utf8_lossy(&line_buf).into_owned();
                            if let Some(ref f) = cb {
                                f(stream_name, &text);
                            }
                            if collected.len() < MAX_CAPTURE_BYTES {
                                let take_len = (MAX_CAPTURE_BYTES - collected.len()).min(line_buf.len());
                                collected.extend_from_slice(&line_buf[..take_len]);
                            }
                        }
                        Err(_) => break,
                    }
                }
                String::from_utf8_lossy(&collected).into_owned()
            })
        }

        let started = Instant::now();
        let mut child = Command::new(program)
            .args(args)
            .current_dir(work_dir)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|err| format!("启动验证工具 `{program}` 失败：{err}"))?;

        let stdout_reader = pump_stream(child.stdout.take(), "stdout", on_chunk.clone());
        let stderr_reader = pump_stream(child.stderr.take(), "stderr", on_chunk.clone());

        let timeout = Duration::from_secs(45);
        let mut timed_out = false;
        let mut cancelled = false;
        let status = loop {
            if cancel.as_ref().is_some_and(|flag| flag.load(Ordering::Relaxed)) {
                let _ = child.kill();
                cancelled = true;
                break child.wait().ok();
            }
            match child.try_wait() {
                Ok(Some(st)) => break Some(st),
                Ok(None) => {
                    if started.elapsed() >= timeout {
                        let _ = child.kill();
                        timed_out = true;
                        break child.wait().ok();
                    }
                    std::thread::sleep(Duration::from_millis(50));
                }
                Err(_) => break None,
            }
        };

        let stdout = stdout_reader.join().unwrap_or_default();
        let mut stderr = stderr_reader.join().unwrap_or_default();
        if cancelled {
            if !stderr.is_empty() && !stderr.ends_with('\n') {
                stderr.push('\n');
            }
            stderr.push_str("已按用户请求中止本地验证。\n");
        }
        let exit_code = status.and_then(|s| s.code());
        let passed = !timed_out && !cancelled && status.is_some_and(|s| s.success());
        Ok(WorkspaceVerifyReply {
            runner: runner.to_owned(),
            cwd_rel: cwd_rel.to_owned(),
            exit_code,
            passed,
            timed_out,
            duration_ms: started.elapsed().as_millis() as u64,
            stdout,
            stderr,
            detected_runners,
            detected_targets,
        })
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    pub fn validate_edit_base(&self, relative: &str, expected: &str) -> Result<(), String> {
        let path = checked_edit_path(relative)?;
        if expected.is_empty() {
            return Err("请选择有源码内容的可编辑文件。".into());
        }
        self.read_expected_source(&path, expected).map(|_| ())
    }

    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    pub fn validate_edit_base(&self, _relative: &str, _expected: &str) -> Result<(), String> {
        Err("当前系统暂不支持编辑建议的应用。".into())
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    pub fn validate_text_change(
        &self,
        relative: &str,
        expected: &str,
        replacement: &str,
    ) -> Result<(), String> {
        let path = checked_change_path(relative, expected, replacement)?;
        self.read_expected_source(&path, expected).map(|_| ())
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    pub fn export_text_change(
        &self,
        relative: &str,
        expected: &str,
        replacement: &str,
    ) -> Result<String, String> {
        let path = checked_change_path(relative, expected, replacement)?;
        let (parent, name, metadata) = self.read_expected_source(&path, expected)?;
        let mut staged = StagedChange::create(&parent)?;
        staged
            .file
            .write_all(replacement.as_bytes())
            .map_err(save_failed)?;
        // Keep the copy private. Preserve the source owner's read-only setting
        // and avoid importing executable bits or broadening access to the text.
        let permissions = Permissions::from_mode(0o400 | (metadata.permissions().mode() & 0o200));
        staged
            .file
            .set_permissions(permissions)
            .map_err(save_failed)?;
        staged.file.sync_all().map_err(save_failed)?;

        let (current_parent, _) = parent_and_name(&self.current_root()?, &path)?;
        if !same_identity(
            &current_parent.dir_metadata().map_err(inaccessible)?,
            &parent.dir_metadata().map_err(inaccessible)?,
        ) {
            return Err(SOURCE_CHANGED.into());
        }
        let (latest, latest_metadata) = read_text(&current_parent, name)?;
        if latest != expected || !same_identity(&metadata, &latest_metadata) {
            return Err(SOURCE_CHANGED.into());
        }
        let stem = path
            .file_stem()
            .and_then(OsStr::to_str)
            .ok_or(INVALID_PATH)?;
        let extension = path
            .extension()
            .and_then(OsStr::to_str)
            .ok_or(INVALID_PATH)?;
        let prefix = relative.rsplit_once('/').map_or("", |(prefix, _)| prefix);
        for index in 1..=MAX_COPY_NAMES {
            let filename = if index == 1 {
                format!("{stem}.prism-edit.{extension}")
            } else {
                format!("{stem}.prism-edit-{index}.{extension}")
            };
            let destination = if prefix.is_empty() {
                filename.clone()
            } else {
                format!("{prefix}/{filename}")
            };
            checked_relative_path(&destination)?;
            if staged.publish(&filename)? {
                return Ok(destination);
            }
        }
        Err("修改副本的可用名称已用完。".into())
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    fn read_expected_source<'a>(
        &self,
        path: &'a Path,
        expected: &str,
    ) -> Result<(Dir, &'a OsStr, Metadata), String> {
        let (parent, name) = parent_and_name(&self.current_root()?, path)?;
        let (original, metadata) = read_text(&parent, name)?;
        if original != expected {
            return Err(SOURCE_CHANGED.into());
        }
        Ok((parent, name, metadata))
    }

    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    pub fn validate_text_change(
        &self,
        _relative: &str,
        _expected: &str,
        _replacement: &str,
    ) -> Result<(), String> {
        Err("当前系统暂不支持直接保存修改副本。".into())
    }

    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    pub fn export_text_change(
        &self,
        _relative: &str,
        _expected: &str,
        _replacement: &str,
    ) -> Result<String, String> {
        Err("当前系统暂不支持直接保存修改副本。".into())
    }

    pub fn reveal_path(&self, relative: &str) -> Result<PathBuf, String> {
        let path = checked_relative_path(relative)?;
        // The file manager needs a path. Verify the original path still names
        // the selected directory before passing it to the native integration.
        let current_root = self.current_root()?;
        if !path.as_os_str().is_empty() {
            let (parent, name) = parent_and_name(&current_root, &path)?;
            let metadata = parent.symlink_metadata(name).map_err(inaccessible)?;
            let is_directory = visible_kind(&metadata).ok_or(UNAVAILABLE)?;
            #[cfg(target_os = "macos")]
            check_macos_entry_visible(&parent, name, is_directory)?;
            #[cfg(not(target_os = "macos"))]
            let _ = is_directory;
        }
        Ok(self.root_path.join(path))
    }

    fn current_root(&self) -> Result<Dir, String> {
        let current = open_selected(&self.root_path).map_err(|_| ROOT_CHANGED.to_owned())?;
        if !same_identity(
            &current.dir_metadata().map_err(inaccessible)?,
            &self.root.dir_metadata().map_err(inaccessible)?,
        ) {
            return Err(ROOT_CHANGED.into());
        }
        Ok(current)
    }
}

fn read_text(parent: &Dir, name: &OsStr) -> Result<(String, Metadata), String> {
    let before = parent.symlink_metadata(name).map_err(inaccessible)?;
    if visible_kind(&before) != Some(false) {
        return Err(UNAVAILABLE.into());
    }
    let file = open_read_only(parent, name)?;
    let metadata = file.metadata().map_err(inaccessible)?;
    if visible_kind(&metadata) != Some(false)
        || metadata.nlink() != 1
        || !same_identity(&before, &metadata)
    {
        return Err(UNAVAILABLE.into());
    }
    #[cfg(target_os = "macos")]
    check_macos_visible(&file)?;
    if metadata.len() > MAX_TEXT_BYTES {
        return Err(TEXT_TOO_LARGE.into());
    }
    let mut data = Vec::with_capacity(metadata.len() as usize);
    file.take(MAX_TEXT_BYTES + 1)
        .read_to_end(&mut data)
        .map_err(inaccessible)?;
    if data.len() as u64 > MAX_TEXT_BYTES {
        return Err(TEXT_TOO_LARGE.into());
    }
    let text = String::from_utf8(data).map_err(|_| INVALID_TEXT.to_owned())?;
    if !is_plain_text(&text) {
        return Err(INVALID_TEXT.into());
    }
    Ok((text, metadata))
}

fn open_read_only(parent: &Dir, name: &OsStr) -> Result<File, String> {
    let mut options = OpenOptions::new();
    options.read(true).follow(FollowSymlinks::No);
    // A renamed file must not turn into a blocking FIFO between stat and open.
    #[cfg(unix)]
    options.nonblock(true);
    parent.open_with(name, &options).map_err(inaccessible)
}

fn is_plain_text(text: &str) -> bool {
    !text
        .chars()
        .any(|character| character.is_control() && !matches!(character, '\n' | '\r' | '\t'))
}

fn same_identity(left: &Metadata, right: &Metadata) -> bool {
    left.dev() == right.dev() && left.ino() == right.ino()
}

#[cfg(target_os = "macos")]
fn check_macos_visible(handle: &impl AsRawFd) -> Result<(), String> {
    let mut metadata = std::mem::MaybeUninit::<libc::stat>::uninit();
    // SAFETY: fstat initializes metadata on success and the handle stays live.
    if unsafe { libc::fstat(handle.as_raw_fd(), metadata.as_mut_ptr()) } != 0 {
        return Err(UNAVAILABLE.into());
    }
    if unsafe { metadata.assume_init() }.st_flags & libc::UF_HIDDEN != 0 {
        return Err(INVALID_PATH.into());
    }

    // Finder stores a separate big-endian visibility flag in the FinderInfo
    // extended attribute of files and directories.
    let mut finder_info = [0_u8; 32];
    // SAFETY: the attribute name is NUL-terminated and the buffer has the supplied size.
    let count = unsafe {
        libc::fgetxattr(
            handle.as_raw_fd(),
            c"com.apple.FinderInfo".as_ptr(),
            finder_info.as_mut_ptr().cast(),
            finder_info.len(),
            0,
            0,
        )
    };
    if count < 0 {
        return match io::Error::last_os_error().raw_os_error() {
            Some(libc::ENOATTR | libc::ENOTSUP) => Ok(()),
            _ => Err(UNAVAILABLE.into()),
        };
    }
    if count as usize != finder_info.len() {
        return Err(UNAVAILABLE.into());
    }
    if u16::from_be_bytes([finder_info[8], finder_info[9]]) & 0x4000 != 0 {
        return Err(INVALID_PATH.into());
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn check_macos_entry_visible(parent: &Dir, name: &OsStr, is_directory: bool) -> Result<(), String> {
    if is_directory {
        return check_macos_visible(&parent.open_dir_nofollow(name).map_err(inaccessible)?);
    }
    check_macos_visible(&open_read_only(parent, name)?)
}

#[cfg(target_os = "macos")]
extern "C" {
    fn acl_init(count: libc::c_int) -> *mut libc::c_void;
    fn acl_set_fd(fd: libc::c_int, acl: *mut libc::c_void) -> libc::c_int;
    fn acl_free(acl: *mut libc::c_void) -> libc::c_int;
}

#[cfg(target_os = "macos")]
pub(crate) fn clear_inherited_acl(directory: &Dir) -> Result<(), String> {
    // A newly created directory may inherit Darwin ACL grants despite
    // 0700. Clear them before creating any file in the staging directory.
    // SAFETY: the empty ACL is applied to the directory and freed once.
    unsafe {
        let acl = acl_init(0);
        if acl.is_null() {
            return Err(SAVE_FAILED.into());
        }
        let result = acl_set_fd(directory.as_raw_fd(), acl);
        acl_free(acl);
        if result != 0 {
            return Err(SAVE_FAILED.into());
        }
    }
    Ok(())
}

#[cfg(target_os = "macos")]
extern "C" {
    fn acl_get_fd_np(fd: libc::c_int, kind: libc::c_int) -> *mut libc::c_void;
    fn acl_get_entry(
        acl: *mut libc::c_void,
        entry_id: libc::c_int,
        entry: *mut *mut libc::c_void,
    ) -> libc::c_int;
}

#[cfg(target_os = "macos")]
pub(crate) fn macos_no_acl(fd: libc::c_int) -> bool {
    const ACL_TYPE_EXTENDED: libc::c_int = 0x100;
    const ACL_FIRST_ENTRY: libc::c_int = 0;
    // SAFETY: fd is live and a returned ACL is freed exactly once.
    unsafe {
        let acl = acl_get_fd_np(fd, ACL_TYPE_EXTENDED);
        if acl.is_null() {
            return io::Error::last_os_error().raw_os_error() == Some(libc::ENOENT);
        }
        let mut entry = std::ptr::null_mut();
        let result = acl_get_entry(acl, ACL_FIRST_ENTRY, &mut entry);
        let error = io::Error::last_os_error();
        acl_free(acl);
        result == -1 && error.raw_os_error() == Some(libc::EINVAL)
    }
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn checked_edit_path(relative: &str) -> Result<PathBuf, String> {
    let path = checked_relative_path(relative)?;
    if !editable_source(&path) {
        return Err("请选择可编辑的源码文件。".into());
    }
    Ok(path)
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn checked_change_path(
    relative: &str,
    expected: &str,
    replacement: &str,
) -> Result<PathBuf, String> {
    let path = checked_edit_path(relative)?;
    if replacement.len() as u64 > MAX_TEXT_BYTES {
        return Err("修改后的文件不能超过 256 KiB。".into());
    }
    if expected.len() as u64 > MAX_TEXT_BYTES {
        return Err(SOURCE_CHANGED.into());
    }
    if !is_plain_text(replacement) {
        return Err("修改内容只能包含 UTF-8 文本。".into());
    }
    if expected == replacement {
        return Err("源码内容没有变化。".into());
    }
    Ok(path)
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
fn editable_source(_: &Path) -> bool {
    false
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn editable_source(path: &Path) -> bool {
    path.extension()
        .and_then(OsStr::to_str)
        .is_some_and(|extension| {
            matches!(
                extension.to_ascii_lowercase().as_str(),
                "c" | "cc"
                    | "cpp"
                    | "cs"
                    | "css"
                    | "cxx"
                    | "dart"
                    | "go"
                    | "h"
                    | "hpp"
                    | "html"
                    | "java"
                    | "js"
                    | "jsx"
                    | "kt"
                    | "kts"
                    | "lua"
                    | "m"
                    | "mjs"
                    | "mm"
                    | "php"
                    | "py"
                    | "rb"
                    | "rs"
                    | "scala"
                    | "sql"
                    | "svelte"
                    | "swift"
                    | "ts"
                    | "tsx"
                    | "vue"
            )
        })
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
const STAGED_FILENAME: &str = "draft";

#[cfg(any(target_os = "linux", target_os = "macos"))]
struct StagingDirectory<'a> {
    parent: &'a Dir,
    name: String,
    directory: Dir,
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
impl<'a> StagingDirectory<'a> {
    fn create(parent: &'a Dir) -> Result<Self, String> {
        let nonce = RandomState::new();
        let mut options = DirBuilder::new();
        options.mode(0o700);
        for attempt in 0..16 {
            let name = format!(".prism-edit-{:016x}.tmp", nonce.hash_one(attempt));
            match parent.create_dir_with(&name, &options) {
                Ok(()) => (),
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(error) => return Err(save_failed(error)),
            }
            let created = parent.symlink_metadata(&name).map_err(save_failed)?;
            let directory = parent.open_dir_nofollow(&name).map_err(save_failed)?;
            let stage = Self {
                parent,
                name,
                directory,
            };
            let opened = stage.directory.dir_metadata().map_err(save_failed)?;
            if !stage.matches_parent_entry()
                || !same_identity(&created, &opened)
                || cap_std::fs::MetadataExt::uid(&opened) != unsafe { libc::geteuid() }
                || opened.permissions().mode() & 0o777 != 0o700
            {
                return Err(SAVE_FAILED.into());
            }
            #[cfg(target_os = "macos")]
            clear_inherited_acl(&stage.directory)?;
            if !stage.matches_parent_entry() {
                return Err(SAVE_FAILED.into());
            }
            return Ok(stage);
        }
        Err(SAVE_FAILED.into())
    }

    fn matches_parent_entry(&self) -> bool {
        let Ok(current) = self.parent.symlink_metadata(&self.name) else {
            return false;
        };
        let Ok(opened) = self.directory.dir_metadata() else {
            return false;
        };
        visible_kind(&current) == Some(true) && same_identity(&current, &opened)
    }
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
impl Drop for StagingDirectory<'_> {
    fn drop(&mut self) {
        if self.matches_parent_entry() {
            let _ = self.parent.remove_dir(&self.name);
        }
    }
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
struct StagedChange<'a> {
    stage: StagingDirectory<'a>,
    file: File,
    published: bool,
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
impl<'a> StagedChange<'a> {
    fn create(parent: &'a Dir) -> Result<Self, String> {
        let stage = StagingDirectory::create(parent)?;
        let mut options = OpenOptions::new();
        options
            .write(true)
            .create_new(true)
            .follow(FollowSymlinks::No)
            .mode(0o600);
        let file = stage
            .directory
            .open_with(STAGED_FILENAME, &options)
            .map_err(save_failed)?;
        Ok(Self {
            stage,
            file,
            published: false,
        })
    }

    fn matches_staged_entry(&self) -> bool {
        let Ok(current) = self.stage.directory.symlink_metadata(STAGED_FILENAME) else {
            return false;
        };
        let Ok(opened) = self.file.metadata() else {
            return false;
        };
        current.is_file() && current.nlink() == 1 && same_identity(&current, &opened)
    }

    fn publish(&mut self, destination: &str) -> Result<bool, String> {
        if !self.stage.matches_parent_entry() || !self.matches_staged_entry() {
            return Err(SAVE_FAILED.into());
        }
        let source = CString::new(STAGED_FILENAME).map_err(|_| SAVE_FAILED)?;
        let destination =
            CString::new(OsStr::new(destination).as_bytes()).map_err(|_| SAVE_FAILED)?;
        let source_dir = self.stage.directory.as_raw_fd();
        let destination_dir = self.stage.parent.as_raw_fd();

        // SAFETY: both names are NUL-terminated leaf paths and both directory
        // descriptors stay live. The exclusive rename cannot replace a name.
        #[cfg(target_os = "linux")]
        let result = unsafe {
            libc::renameat2(
                source_dir,
                source.as_ptr(),
                destination_dir,
                destination.as_ptr(),
                libc::RENAME_NOREPLACE,
            )
        };
        #[cfg(target_os = "macos")]
        let result = unsafe {
            libc::renameatx_np(
                source_dir,
                source.as_ptr(),
                destination_dir,
                destination.as_ptr(),
                libc::RENAME_EXCL,
            )
        };
        if result == 0 {
            self.published = true;
            return Ok(true);
        }
        let error = io::Error::last_os_error();
        if error.kind() == io::ErrorKind::AlreadyExists {
            return Ok(false);
        }
        Err(save_failed(error))
    }
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
impl Drop for StagedChange<'_> {
    fn drop(&mut self) {
        if !self.published && self.matches_staged_entry() {
            let _ = self.stage.directory.remove_file(STAGED_FILENAME);
        }
    }
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn save_failed(_: io::Error) -> String {
    SAVE_FAILED.into()
}

fn open_selected(path: &Path) -> Result<Dir, String> {
    let parent = path.parent().ok_or(INVALID_PATH)?;
    let name = path.file_name().ok_or(INVALID_PATH)?;
    let handle = Dir::open_ambient_dir(parent, ambient_authority()).map_err(inaccessible)?;
    open_child_directory(&handle, name)
}

fn directory(root: &Dir, path: &Path) -> Result<Dir, String> {
    path.iter()
        .try_fold(root.try_clone().map_err(inaccessible)?, |parent, name| {
            open_child_directory(&parent, name)
        })
}

fn open_child_directory(parent: &Dir, name: &OsStr) -> Result<Dir, String> {
    let before = parent.symlink_metadata(name).map_err(inaccessible)?;
    if visible_kind(&before) != Some(true) {
        return Err(UNAVAILABLE.into());
    }
    let child = parent.open_dir_nofollow(name).map_err(inaccessible)?;
    #[cfg(target_os = "macos")]
    check_macos_visible(&child)?;
    if visible_kind(&child.dir_metadata().map_err(inaccessible)?) != Some(true) {
        return Err(UNAVAILABLE.into());
    }
    Ok(child)
}

fn parent_and_name<'a>(root: &Dir, path: &'a Path) -> Result<(Dir, &'a OsStr), String> {
    let name = path.file_name().ok_or(INVALID_PATH)?;
    let parent = path.parent().ok_or(INVALID_PATH)?;
    Ok((directory(root, parent)?, name))
}

fn visible_kind(metadata: &Metadata) -> Option<bool> {
    #[cfg(windows)]
    {
        use cap_std::fs::MetadataExt as WindowsMetadataExt;
        const HIDDEN_OR_REPARSE: u32 = 0x2 | 0x400;
        if WindowsMetadataExt::file_attributes(metadata) & HIDDEN_OR_REPARSE != 0 {
            return None;
        }
    }
    if metadata.file_type().is_symlink() {
        None
    } else if metadata.is_dir() {
        Some(true)
    } else if metadata.is_file() {
        Some(false)
    } else {
        None
    }
}

pub(crate) fn valid_snapshot_location(label: &str, folder: &str, selected: Option<&str>) -> bool {
    allowed_name(label)
        && checked_relative_path(folder).is_ok()
        && selected.is_none_or(|path| !path.is_empty() && checked_relative_path(path).is_ok())
}

fn checked_relative_path(relative: &str) -> Result<PathBuf, String> {
    if relative.len() > MAX_RELATIVE_BYTES {
        return Err(INVALID_PATH.into());
    }
    let mut path = PathBuf::new();
    if !relative.is_empty() {
        for name in relative.split('/') {
            if !allowed_name(name) {
                return Err(INVALID_PATH.into());
            }
            path.push(name);
        }
    }
    Ok(path)
}

fn allowed_name(name: &str) -> bool {
    if name.is_empty()
        || name.len() > MAX_COMPONENT_BYTES
        || name.starts_with('.')
        || name.ends_with(['.', ' '])
        || (cfg!(windows) && name.contains('~'))
        || name.chars().any(|character| {
            character.is_control()
                || matches!(
                    character,
                    '/' | '\\' | ':' | '<' | '>' | '"' | '|' | '?' | '*'
                )
        })
    {
        return false;
    }

    let lower = name.to_ascii_lowercase();
    let stem = lower
        .split('.')
        .next()
        .unwrap_or(&lower)
        .trim_end_matches(' ');
    if matches!(stem, "con" | "prn" | "aux" | "nul" | "conin$" | "conout$")
        || stem
            .strip_prefix("com")
            .or_else(|| stem.strip_prefix("lpt"))
            .is_some_and(|port| {
                matches!(
                    port,
                    "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                )
            })
    {
        return false;
    }
    if matches!(
        lower.as_str(),
        "cache"
            | "caches"
            | "node_modules"
            | "target"
            | "dist"
            | "__pycache__"
            | "venv"
            | "keychains"
    ) || matches!(
        stem,
        "credential"
            | "credentials"
            | "secret"
            | "secrets"
            | "private_key"
            | "id_rsa"
            | "id_dsa"
            | "id_ecdsa"
            | "id_ed25519"
            | "token"
            | "tokens"
    ) {
        return false;
    }

    !lower.rsplit_once('.').is_some_and(|(_, extension)| {
        matches!(
            extension,
            "env" | "pem" | "key" | "p12" | "pfx" | "jks" | "keystore" | "kdbx" | "keychain-db"
        )
    })
}

fn inaccessible(_: io::Error) -> String {
    UNAVAILABLE.into()
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static NEXT_FIXTURE: AtomicUsize = AtomicUsize::new(0);

    struct Fixture(PathBuf);

    impl Fixture {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "prism-workspace-fixture-{}-{}",
                std::process::id(),
                NEXT_FIXTURE.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&path).expect("create synthetic workspace");
            Self(path)
        }

        fn open(&self) -> Workspace {
            Workspace::open(&self.0).expect("open synthetic workspace")
        }

        fn write(&self, path: &str, contents: impl AsRef<[u8]>) {
            fs::write(self.0.join(path), contents).expect("write synthetic file");
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn browses_nested_text_and_reveals_only_the_selected_entry() {
        let fixture = Fixture::new();
        fs::create_dir(fixture.0.join("源码")).unwrap();
        fixture.write("源码/你好.rs", "fn main() {}\n");
        fixture.write("readme.md", "# Demo\n");
        fixture.write("curl", "plain text");

        let workspace = fixture.open();
        assert_eq!(
            workspace.label(),
            fixture.0.file_name().unwrap().to_str().unwrap()
        );
        let view = workspace.list("").unwrap();
        assert!(!view.truncated);
        assert_eq!(
            view.entries
                .iter()
                .map(|entry| entry.name.as_str())
                .collect::<Vec<_>>(),
            ["源码", "curl", "readme.md"]
        );
        assert!(view.entries[0].directory);
        assert!(!view.entries[1].directory);
        assert_eq!(workspace.list("源码").unwrap().entries[0].name, "你好.rs");
        assert_eq!(workspace.read("源码/你好.rs").unwrap(), "fn main() {}\n");
            assert_eq!(workspace.read("curl").unwrap(), "plain text");
        let absolute = fixture.0.canonicalize().unwrap();
        assert_eq!(workspace.reveal_path("").unwrap(), absolute);
        assert_eq!(
            workspace.reveal_path("源码/你好.rs").unwrap(),
            absolute.join("源码/你好.rs")
        );
    }

    #[test]
    fn search_text_finds_case_insensitive_matches_and_respects_skips() {
        let fixture = Fixture::new();
        fs::create_dir(fixture.0.join("src")).unwrap();
        fs::create_dir(fixture.0.join(".git")).unwrap();
        fs::create_dir(fixture.0.join("node_modules")).unwrap();
        fixture.write("src/app.ts", "const TokenValue = 1;\nconsole.log(tokenValue);\n");
        fixture.write(".git/HEAD", "TokenValue inside git\n");
        fixture.write("node_modules/pkg.js", "TokenValue inside deps\n");

        let workspace = fixture.open();
        let reply = workspace.search_text("tokenvalue", 1).unwrap();
        assert_eq!(reply.scanned_files, 1);
        assert_eq!(reply.matches.len(), 1);
        assert_eq!(reply.matches[0].path, "src/app.ts");
        assert_eq!(reply.matches[0].line, 1);
        assert!(reply.truncated);

        let full = workspace.search_text("TOKENVALUE", 10).unwrap();
        assert_eq!(full.matches.len(), 2);
        assert!(!full.truncated);
    }

    #[test]
    fn list_files_matches_fuzzy_subsequence_and_skips_ignored_dirs() {
        let fixture = Fixture::new();
        fs::create_dir_all(fixture.0.join("src/nested")).unwrap();
        fs::create_dir(fixture.0.join("node_modules")).unwrap();
        fixture.write("src/nested/workspace_window.rs", "fn a() {}\nfn b() {}\nfn c() {}\n");
        fixture.write("node_modules/ignored.rs", "fn ignored() {}\n");

        let workspace = fixture.open();
        let reply = workspace.list_files("wswrs", 20).unwrap();
        assert_eq!(reply.scanned, 1);
        assert_eq!(reply.files.len(), 1);
        assert_eq!(reply.files[0].path, "src/nested/workspace_window.rs");
    }

    #[test]
    fn read_line_range_returns_exact_clamped_slice() {
        let fixture = Fixture::new();
        fixture.write("demo.rs", "line1\nline2\nline3\nline4\n");
        let workspace = fixture.open();
        let range = workspace.read_line_range("demo.rs", 2, 3).unwrap();
        assert_eq!(range.start_line, 2);
        assert_eq!(range.end_line, 3);
        assert_eq!(range.total_lines, 4);
        assert!(!range.truncated);
        assert_eq!(range.text, "line2\nline3");
    }

    #[test]
    fn rejects_empty_file_paths_and_ambiguous_platform_components() {
        let fixture = Fixture::new();
        let workspace = fixture.open();
        for path in [
            "../another",
            "a/../file",
            "a//file",
            "a/",
            "./file",
            "/absolute",
            "C:folder",
            r"C:\folder",
            r"\\server\share",
            r"folder\file",
            "NUL.txt",
            "LPT¹.log",
            "a:stream",
            "name.",
            "name ",
            "https://example.invalid",
            "a/\0",
        ] {
            assert!(workspace.list(path).is_err());
            assert!(workspace.read(path).is_err());
            assert!(workspace.reveal_path(path).is_err());
        }
        assert!(workspace.read("").is_err());
        assert!(Workspace::open(Path::new("relative")).is_err());
    }

    #[test]
    fn hides_credentials_and_caches_from_browsing_and_direct_commands() {
        let fixture = Fixture::new();
        for directory in ["node_modules", "Secrets", ".git"] {
            fs::create_dir(fixture.0.join(directory)).unwrap();
            fixture.write(&format!("{directory}/ordinary.txt"), "synthetic");
        }
        for filename in [".env", "Credentials.JSON", "sample.pem", "id_ed25519"] {
            fixture.write(filename, "synthetic");
        }
        fixture.write("main.rs", "fn main() {}");
        let workspace = fixture.open();
        assert_eq!(workspace.list("").unwrap().entries[0].name, "main.rs");
        assert_eq!(workspace.list("").unwrap().entries.len(), 1);
        for path in [
            ".env",
            "Credentials.JSON",
            "sample.pem",
            "id_ed25519",
            "node_modules/ordinary.txt",
            "Secrets/ordinary.txt",
        ] {
            assert!(workspace.read(path).is_err());
            assert!(workspace.reveal_path(path).is_err());
        }
        for path in ["node_modules", "Secrets", ".git"] {
            assert!(workspace.list(path).is_err());
            assert!(workspace.reveal_path(path).is_err());
            assert!(Workspace::open(&fixture.0.join(path)).is_err());
        }
    }

    #[test]
    fn distinguishes_large_or_non_text_files_from_supported_text() {
        let fixture = Fixture::new();
        fixture.write("limit.txt", vec![b'a'; MAX_TEXT_BYTES as usize]);
        fixture.write("large.txt", vec![b'a'; MAX_TEXT_BYTES as usize + 1]);
        fixture.write("invalid.txt", [0xff, 0xfe]);
        fixture.write("binary.txt", b"ascii\x00chars");
        fs::create_dir(fixture.0.join("folder")).unwrap();
        let workspace = fixture.open();
        assert_eq!(
            workspace.read("limit.txt").unwrap().len(),
            MAX_TEXT_BYTES as usize
        );
        assert!(workspace.read("large.txt").is_err());
        assert!(workspace.read("invalid.txt").is_err());
        assert!(workspace.read("binary.txt").is_err());
        assert!(workspace.read("folder").is_err());
    }

    #[test]
    fn additional_directory_pages_reach_all_visible_files_without_duplicates() {
        let fixture = Fixture::new();
        for index in 0..=MAX_DIRECTORY_ENTRIES {
            fixture.write(&format!("file-{index:03}.txt"), "");
        }
        let workspace = fixture.open();
        let first = workspace.list("").unwrap();
        let second = workspace.list_page("", first.next_offset.unwrap()).unwrap();
        let all: std::collections::BTreeSet<_> = first.entries.iter().chain(&second.entries)
            .map(|entry| entry.name.as_str()).collect();
        assert_eq!(all.len(), MAX_DIRECTORY_ENTRIES + 1);
        assert_eq!(second.entries.len(), 1);
        assert!(second.next_offset.is_none());
    }

    #[test]
    fn truncates_large_visible_directories() {
        let fixture = Fixture::new();
        for index in 0..=MAX_DIRECTORY_ENTRIES {
            fixture.write(&format!("file-{index:03}.txt"), "");
        }
        let view = fixture.open().list("").unwrap();
        assert_eq!(view.entries.len(), MAX_DIRECTORY_ENTRIES);
        assert!(view.truncated);
        assert!(view
            .entries
            .windows(2)
            .all(|items| items[0].name < items[1].name));
    }

    #[cfg(unix)]
    #[test]
    fn skips_special_entries_and_refuses_links_even_with_a_workspace_target() {
        use std::os::unix::{fs::symlink, net::UnixListener};
        let fixture = Fixture::new();
        fixture.write("inside.txt", "synthetic");
        fs::create_dir(fixture.0.join("folder")).unwrap();
        fixture.write("folder/data.txt", "synthetic");
        symlink("inside.txt", fixture.0.join("file-link")).unwrap();
        symlink("folder", fixture.0.join("dir-link")).unwrap();
        let _listener = UnixListener::bind(fixture.0.join("service.sock")).unwrap();

        let workspace = fixture.open();
        let view = workspace.list("").unwrap();
        assert_eq!(view.entries.len(), 2);
        assert!(workspace.read("file-link").is_err());
        assert!(workspace.reveal_path("file-link").is_err());
        assert!(workspace.list("dir-link").is_err());
        assert!(workspace.read("dir-link/data.txt").is_err());
        assert!(workspace.reveal_path("dir-link/data.txt").is_err());
        assert!(Workspace::open(&fixture.0.join("dir-link")).is_err());
        assert!(workspace.read("service.sock").is_err());
        assert!(workspace.reveal_path("service.sock").is_err());
    }

    #[test]
    fn does_not_preview_a_hard_link_to_another_file() {
        let fixture = Fixture::new();
        fixture.write(".fixture-private", "synthetic");
        fs::hard_link(
            fixture.0.join(".fixture-private"),
            fixture.0.join("alias.txt"),
        )
        .unwrap();
        assert!(fixture.open().read("alias.txt").is_err());
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn exports_nested_source_as_a_readable_copy_and_keeps_the_original() {
        let fixture = Fixture::new();
        fs::create_dir(fixture.0.join("源码")).unwrap();
        fixture.write("源码/你好.rs", "fn 原来() {}\r\n");
        let workspace = fixture.open();
        assert!(workspace.list("源码").unwrap().entries[0].editable);
        workspace
            .validate_text_change("源码/你好.rs", "fn 原来() {}\r\n", "fn 更新() {}\r\n")
            .unwrap();
        assert_eq!(fs::read_dir(fixture.0.join("源码")).unwrap().count(), 1);
        let path = workspace
            .export_text_change("源码/你好.rs", "fn 原来() {}\r\n", "fn 更新() {}\r\n")
            .unwrap();
        assert_eq!(path, "源码/你好.prism-edit.rs");
        assert_eq!(workspace.read(&path).unwrap(), "fn 更新() {}\r\n");
        assert_eq!(workspace.read("源码/你好.rs").unwrap(), "fn 原来() {}\r\n");
        assert_eq!(
            workspace.reveal_path(&path).unwrap(),
            fixture.0.canonicalize().unwrap().join(&path)
        );
        assert_eq!(fs::read_dir(fixture.0.join("源码")).unwrap().count(), 2);
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn export_refuses_stale_preview_and_unsupported_paths_or_payloads() {
        let fixture = Fixture::new();
        fixture.write("app.rs", "current\r\n");
        fixture.write("secret.rs", "hidden");
        fixture.write(".hidden.rs", "hidden");
        fixture.write("image.rs", [0xFF, 0xFE]);
        fixture.write("settings.json", "{}");
        let workspace = fixture.open();
        assert!(workspace
            .export_text_change("app.rs", "current\n", "updated")
            .is_err());
        assert!(workspace
            .export_text_change("app.rs", "previous\r\n", "updated")
            .is_err());
        assert!(workspace
            .export_text_change("app.rs", "current\r\n", "current\r\n")
            .is_err());
        assert!(workspace
            .export_text_change("app.rs", "current\r\n", "invalid\0text")
            .is_err());
        assert!(workspace
            .export_text_change(
                "app.rs",
                "current\r\n",
                &"a".repeat(MAX_TEXT_BYTES as usize + 1)
            )
            .is_err());
        assert!(workspace
            .export_text_change("../app.rs", "current\r\n", "updated")
            .is_err());
        assert!(workspace
            .export_text_change(".hidden.rs", "hidden", "updated")
            .is_err());
        assert!(workspace
            .export_text_change("secret.rs", "hidden", "updated")
            .is_err());
        assert!(workspace
            .export_text_change("image.rs", "", "updated")
            .is_err());
        assert!(workspace
            .export_text_change("settings.json", "{}", "updated")
            .is_err());
        assert_eq!(fs::read_dir(&fixture.0).unwrap().count(), 5);
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn export_does_not_use_or_replace_a_source_or_destination_link() {
        use std::os::unix::fs::symlink;
        let fixture = Fixture::new();
        let other = Fixture::new();
        fixture.write("app.rs", "original");
        other.write("outside.rs", "untouched");
        symlink(other.0.join("outside.rs"), fixture.0.join("linked.rs")).unwrap();
        fs::hard_link(fixture.0.join("app.rs"), fixture.0.join("alias.rs")).unwrap();
        assert!(fixture
            .open()
            .export_text_change("linked.rs", "untouched", "updated")
            .is_err());
        assert!(fixture
            .open()
            .export_text_change("alias.rs", "original", "updated")
            .is_err());
        fs::remove_file(fixture.0.join("alias.rs")).unwrap();
        symlink(
            other.0.join("outside.rs"),
            fixture.0.join("app.prism-edit.rs"),
        )
        .unwrap();
        let workspace = fixture.open();
        assert_eq!(
            workspace
                .export_text_change("app.rs", "original", "updated")
                .unwrap(),
            "app.prism-edit-2.rs"
        );
        assert_eq!(workspace.read("app.prism-edit-2.rs").unwrap(), "updated");
        assert_eq!(
            fs::read_to_string(other.0.join("outside.rs")).unwrap(),
            "untouched"
        );
        assert!(fs::symlink_metadata(fixture.0.join("app.prism-edit.rs"))
            .unwrap()
            .is_symlink());
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn export_preserves_existing_permissions_and_limits_the_copy_to_its_owner() {
        use std::os::unix::fs::PermissionsExt;
        let fixture = Fixture::new();
        fixture.write("run.rs", "original");
        fixture.write("readonly.rs", "original");
        fs::set_permissions(fixture.0.join("run.rs"), fs::Permissions::from_mode(0o754)).unwrap();
        fs::set_permissions(
            fixture.0.join("readonly.rs"),
            fs::Permissions::from_mode(0o444),
        )
        .unwrap();
        let workspace = fixture.open();
        for (source, old_mode, copy_mode) in
            [("run.rs", 0o754, 0o600), ("readonly.rs", 0o444, 0o400)]
        {
            let copy = workspace
                .export_text_change(source, "original", "updated")
                .unwrap();
            assert_eq!(
                fs::metadata(fixture.0.join(source))
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                old_mode
            );
            assert_eq!(
                fs::metadata(fixture.0.join(copy))
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                copy_mode
            );
        }
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn export_name_exhaustion_leaves_no_temporary_file_or_partial_destination() {
        let fixture = Fixture::new();
        fixture.write("app.rs", "original");
        fixture.write("app.prism-edit.rs", "prior edit");
        for index in 2..=100 {
            fixture.write(&format!("app.prism-edit-{index}.rs"), "prior edit");
        }
        assert!(fixture
            .open()
            .export_text_change("app.rs", "original", "updated")
            .is_err());
        assert_eq!(fs::read_dir(&fixture.0).unwrap().count(), 101);
        assert_eq!(
            fs::read_to_string(fixture.0.join("app.prism-edit.rs")).unwrap(),
            "prior edit"
        );
        assert_eq!(
            fs::read_to_string(fixture.0.join("app.prism-edit-100.rs")).unwrap(),
            "prior edit"
        );
        assert_eq!(
            fs::read_to_string(fixture.0.join("app.rs")).unwrap(),
            "original"
        );
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn export_after_root_replacement_leaves_both_directories_unchanged() {
        let fixture = Fixture::new();
        let selected = fixture.0.join("selected");
        fs::create_dir(&selected).unwrap();
        fixture.write("selected/app.rs", "original");
        let workspace = Workspace::open(&selected).unwrap();
        fs::rename(&selected, fixture.0.join("previous")).unwrap();
        fs::create_dir(&selected).unwrap();
        fixture.write("selected/app.rs", "different workspace");
        assert!(workspace
            .export_text_change("app.rs", "original", "updated")
            .is_err());
        assert_eq!(fs::read_dir(&selected).unwrap().count(), 1);
        assert_eq!(fs::read_dir(fixture.0.join("previous")).unwrap().count(), 1);
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn concurrent_exports_create_distinct_complete_copies() {
        let fixture = Fixture::new();
        fixture.write("app.rs", "original");
        let workspace = fixture.open();
        let barrier = std::sync::Barrier::new(8);
        let copies = std::thread::scope(|scope| {
            let mut jobs = Vec::new();
            for index in 0..8 {
                let workspace = &workspace;
                let barrier = &barrier;
                jobs.push(scope.spawn(move || {
                    let replacement = format!("revision {index}");
                    barrier.wait();
                    let path = workspace
                        .export_text_change("app.rs", "original", &replacement)
                        .unwrap();
                    (path, replacement)
                }));
            }
            jobs.into_iter()
                .map(|job| job.join().unwrap())
                .collect::<Vec<_>>()
        });
        assert_eq!(
            copies
                .iter()
                .map(|(path, _)| path)
                .collect::<std::collections::HashSet<_>>()
                .len(),
            8
        );
        for (path, replacement) in copies {
            assert_eq!(workspace.read(&path).unwrap(), replacement);
        }
        assert_eq!(workspace.read("app.rs").unwrap(), "original");
        assert_eq!(fs::read_dir(&fixture.0).unwrap().count(), 9);
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn staging_is_private_before_source_text_is_created_and_cleans_up_on_error() {
        use std::os::unix::fs::PermissionsExt;
        let fixture = Fixture::new();
        let workspace = fixture.open();
        let directory = StagingDirectory::create(&workspace.root).unwrap();
        assert!(directory.directory.entries().unwrap().next().is_none());
        let stage_path = fixture.0.join(&directory.name);
        assert_eq!(
            fs::metadata(&stage_path).unwrap().permissions().mode() & 0o777,
            0o700
        );
        drop(directory);
        assert!(fs::read_dir(&fixture.0).unwrap().next().is_none());

        let mut staged = StagedChange::create(&workspace.root).unwrap();
        let file_path = fixture.0.join(&staged.stage.name).join(STAGED_FILENAME);
        assert_eq!(
            fs::metadata(&file_path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        staged.file.write_all(b"discarded change").unwrap();
        drop(staged);
        assert!(fs::read_dir(&fixture.0).unwrap().next().is_none());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_export_discards_inherited_read_access_before_publish() {
        use std::fs::File as StandardFile;
        extern "C" {
            fn acl_from_text(text: *const libc::c_char) -> *mut libc::c_void;
            fn acl_set_file(
                path: *const libc::c_char,
                kind: libc::c_uint,
                acl: *mut libc::c_void,
            ) -> libc::c_int;
            fn acl_get_fd(fd: libc::c_int) -> *mut libc::c_void;
            fn acl_get_entry(
                acl: *mut libc::c_void,
                index: libc::c_int,
                entry: *mut *mut libc::c_void,
            ) -> libc::c_int;
        }
        fn has_acl_entry(file: &StandardFile) -> bool {
            // SAFETY: the fd is live, and the ACL returned is freed once.
            unsafe {
                let acl = acl_get_fd(file.as_raw_fd());
                if acl.is_null() {
                    assert_eq!(
                        io::Error::last_os_error().raw_os_error(),
                        Some(libc::ENOENT)
                    );
                    return false;
                }
                let mut entry = std::ptr::null_mut();
                let result = acl_get_entry(acl, 0, &mut entry);
                acl_free(acl);
                result == 0
            }
        }
        let fixture = Fixture::new();
        let path = CString::new(fixture.0.as_os_str().as_bytes()).unwrap();
        let permission = CString::new(
            "!#acl 1\ngroup:ABCDEFAB-CDEF-ABCD-EFAB-CDEF0000000C:everyone:12:allow,file_inherit,directory_inherit:read,execute\n"
        ).unwrap();
        // SAFETY: the strings are NUL-terminated, the ACL applies to a
        // synthetic directory, and the allocated ACL is freed once.
        unsafe {
            let acl = acl_from_text(permission.as_ptr());
            assert!(!acl.is_null());
            let result = acl_set_file(path.as_ptr(), 0x00000100, acl);
            acl_free(acl);
            assert_eq!(result, 0);
        }
        fixture.write("app.rs", "original");
        let original = StandardFile::open(fixture.0.join("app.rs")).unwrap();
        assert!(has_acl_entry(&original));
        {
            use std::os::unix::fs::DirBuilderExt;
            let control = fixture.0.join("inherited-control");
            fs::DirBuilder::new().mode(0o700).create(&control).unwrap();
            assert!(has_acl_entry(&StandardFile::open(&control).unwrap()));
            fs::remove_dir(&control).unwrap();
        }
        let workspace = fixture.open();
        let stage = StagingDirectory::create(&workspace.root).unwrap();
        assert!(stage.directory.entries().unwrap().next().is_none());
        assert!(!has_acl_entry(
            &StandardFile::open(fixture.0.join(&stage.name)).unwrap()
        ));
        drop(stage);
        assert_eq!(fs::read_dir(&fixture.0).unwrap().count(), 1);
        let copy = fixture
            .open()
            .export_text_change("app.rs", "original", "updated")
            .unwrap();
        assert!(has_acl_entry(&original));
        assert!(!has_acl_entry(
            &StandardFile::open(fixture.0.join(copy)).unwrap()
        ));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_hidden_flag_excludes_files_and_parent_folders_from_saving() {
        let fixture = Fixture::new();
        fixture.write("hidden.rs", "secret");
        fs::create_dir(fixture.0.join("hidden-folder")).unwrap();
        fixture.write("hidden-folder/app.rs", "secret");
        for name in ["hidden.rs", "hidden-folder"] {
            let target = fixture.0.join(name);
            let path = CString::new(target.as_os_str().as_bytes()).unwrap();
            // SAFETY: the NUL-terminated path points only to the synthetic test fixture.
            assert_eq!(unsafe { libc::chflags(path.as_ptr(), libc::UF_HIDDEN) }, 0);
        }
        let workspace = fixture.open();
        assert!(workspace.list("").unwrap().entries.is_empty());
        assert!(workspace.reveal_path("hidden.rs").is_err());
        assert!(workspace.read("hidden.rs").is_err());
        assert!(workspace
            .export_text_change("hidden.rs", "secret", "new")
            .is_err());
        assert!(workspace
            .export_text_change("hidden-folder/app.rs", "secret", "new")
            .is_err());
        assert_eq!(fs::read_dir(&fixture.0).unwrap().count(), 2);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_finder_hidden_excludes_files_and_parent_folders() {
        let fixture = Fixture::new();
        fixture.write("FinderHidden.rs", "synthetic");
        fs::create_dir(fixture.0.join("FinderHiddenFolder")).unwrap();
        fixture.write("FinderHiddenFolder/app.rs", "synthetic");
        let mut info = [0_u8; 32];
        info[8] = 0x40;
        for name in ["FinderHidden.rs", "FinderHiddenFolder"] {
            let file = fs::File::open(fixture.0.join(name)).unwrap();
            // SAFETY: the attribute name and data buffer stay live through the call.
            let result = unsafe {
                libc::fsetxattr(
                    file.as_raw_fd(),
                    c"com.apple.FinderInfo".as_ptr(),
                    info.as_ptr().cast(),
                    info.len(),
                    0,
                    0,
                )
            };
            assert_eq!(result, 0);
        }
        let workspace = fixture.open();
        assert!(workspace.list("").unwrap().entries.is_empty());
        for path in ["FinderHidden.rs", "FinderHiddenFolder/app.rs"] {
            assert!(workspace.read(path).is_err());
            assert!(workspace.reveal_path(path).is_err());
            assert!(workspace
                .export_text_change(path, "synthetic", "new")
                .is_err());
        }
        assert_eq!(fs::read_dir(&fixture.0).unwrap().count(), 2);
    }

    #[cfg(unix)]
    #[test]
    fn a_replaced_root_cannot_be_used_for_file_manager_location() {
        let fixture = Fixture::new();
        let selected = fixture.0.join("selected");
        fs::create_dir(&selected).unwrap();
        fixture.write("selected/file.txt", "selected workspace");
        let workspace = Workspace::open(&selected).unwrap();

        fs::rename(&selected, fixture.0.join("original")).unwrap();
        fs::create_dir(&selected).unwrap();
        fixture.write("selected/file.txt", "replacement workspace");
        assert_eq!(workspace.read("file.txt").unwrap(), "selected workspace");
        assert!(workspace.reveal_path("").is_err());
        assert!(workspace.reveal_path("file.txt").is_err());
    }

    #[test]
    fn run_verify_rejects_unlisted_runners_paths_and_shell_filters() {
        let fixture = Fixture::new();
        fixture.write("package.json", "{\"name\":\"demo\"}\n");
        let workspace = fixture.open();

        assert!(workspace.run_verify("bash", None, None).is_err());
        assert!(workspace.run_verify("pytest", Some("../escape"), None).is_err());
        assert!(workspace.run_verify("pytest", None, Some("a; rm -rf /")).is_err());

        let detected = workspace.run_verify("detect", None, None).unwrap();
        assert!(detected.passed);
        assert!(detected.detected_runners.contains(&"npm_test".to_owned()));
        assert!(detected.detected_targets.contains(&DetectedVerifyTarget {
            runner: "npm_test".to_owned(),
            subdir: String::new(),
        }));

        fs::create_dir_all(fixture.0.join("clients/tauri/src-tauri")).unwrap();
        fixture.write("clients/tauri/src-tauri/Cargo.toml", "[package]\nname = \"demo\"\n");
        let detected_with_cargo = workspace.run_verify("detect", None, None).unwrap();
        assert!(detected_with_cargo.detected_targets.contains(&DetectedVerifyTarget {
            runner: "cargo_test".to_owned(),
            subdir: "clients/tauri/src-tauri".to_owned(),
        }));
    }

    #[test]
    fn run_verify_streams_output_and_respects_cancel_flag() {
        let fixture = Fixture::new();
        fixture.write("demo.test.mjs", "console.log('hello');\n");
        let workspace = fixture.open();

        let chunks = Arc::new(std::sync::Mutex::new(Vec::<(String, String)>::new()));
        let chunks_ref = Arc::clone(&chunks);
        let cb = Arc::new(move |stream: &str, chunk: &str| {
            chunks_ref.lock().unwrap().push((stream.to_owned(), chunk.to_owned()));
        });
        let cancel = Arc::new(AtomicBool::new(true));
        let reply = workspace
            .run_verify_with_stream("detect", None, None, Some(Arc::clone(&cancel)), Some(Arc::clone(&cb)))
            .unwrap();
        assert!(reply.passed);

        // Pre-set cancel flag on a real process (python3 -V) aborts cleanly without hanging
        let aborted = workspace
            .run_verify_with_stream("pytest", None, Some("demo.py"), Some(cancel), Some(cb))
            .unwrap();
        assert!(!aborted.passed);
        assert!(aborted.stderr.contains("中止"));
    }
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
pub use in_place_edit::AppliedTextChange;

#[cfg(any(target_os = "linux", target_os = "macos"))]
mod in_place_edit {
    use super::*;
    use cap_std::fs::MetadataExt as UnixMetadata;
    use sha2::{Digest, Sha256};

    const EDIT_UNAVAILABLE: &str = "无法在此位置安全应用原地修改，请保存修改副本。";
    const PRESERVE_METADATA: &str = "此文件的权限或额外属性无法保留，请保存修改副本。";
    const UNDO_CHANGED: &str = "文件或恢复副本不再匹配上次版本，无法安全撤销。";

    /// This credential is held locally and is usable only after independently
    /// rechecking both file versions against a newly authorized workspace.
    #[derive(Clone, serde::Deserialize, Serialize)]
    #[serde(deny_unknown_fields)]
    pub struct AppliedTextChange {
        relative: String,
        recovery_relative: String,
        stage_name: String,
        root: EntryIdentity,
        parent: EntryIdentity,
        stage: EntryIdentity,
        original: FileVersion,
        replacement: FileVersion,
    }

    impl AppliedTextChange {
        pub fn relative(&self) -> &str {
            &self.relative
        }

        pub fn recovery_relative(&self) -> &str {
            &self.recovery_relative
        }

        pub fn matches_replacement_text(&self, expected: &str) -> bool {
            self.replacement.length == expected.len() as u64
                && self.replacement.digest == <[u8; 32]>::from(Sha256::digest(expected.as_bytes()))
        }

        fn checked_path(&self) -> Result<PathBuf, String> {
            let path = checked_relative_path(self.relative())?;
            let stage_nonce = self
                .stage_name
                .strip_prefix(".prism-edit-")
                .and_then(|name| name.strip_suffix(".tmp"));
            if !stage_nonce.is_some_and(|nonce| {
                nonce.len() == 16
                    && nonce
                        .bytes()
                        .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
            }) || !editable_source(&path)
                || self.original.id == self.replacement.id
                || self.original.uid != effective_uid()
                || self.original.mode & 0o200 == 0
                || self.original.mode & 0o7000 != 0
                || !self
                    .original
                    .same_permissions_and_attributes(&self.replacement)
                || self.recovery_relative != recovery_path(&path, &self.stage_name)?
            {
                return Err(UNDO_CHANGED.into());
            }
            Ok(path)
        }
    }

    fn recovery_path(path: &Path, stage_name: &str) -> Result<String, String> {
        Ok(path
            .parent()
            .ok_or(INVALID_PATH)?
            .join(stage_name)
            .join(STAGED_FILENAME)
            .to_string_lossy()
            .into_owned())
    }

    impl Workspace {
        #[cfg(test)]
        pub fn apply_text_change(
            &self,
            relative: &str,
            expected: &str,
            replacement: &str,
        ) -> Result<AppliedTextChange, String> {
            self.apply_recorded_text_change(relative, expected, replacement, |_| Ok(()))
        }

        pub fn apply_recorded_text_change(
            &self,
            relative: &str,
            expected: &str,
            replacement: &str,
            record: impl FnOnce(&AppliedTextChange) -> Result<(), String>,
        ) -> Result<AppliedTextChange, String> {
            self.apply_before_swap(relative, expected, replacement, record, || {})
        }

        fn apply_before_swap(
            &self,
            relative: &str,
            expected: &str,
            replacement: &str,
            record: impl FnOnce(&AppliedTextChange) -> Result<(), String>,
            before_swap: impl FnOnce(),
        ) -> Result<AppliedTextChange, String> {
            let _edit = self.edit_operations.lock().map_err(|_| EDIT_UNAVAILABLE)?;
            let path = checked_change_path(relative, expected, replacement)?;
            let root = self.current_root()?;
            let (parent, name) = parent_and_name(&root, &path)?;
            let parent_version = editable_directory(&parent)?;
            let (original, original_text) = FileVersion::read(&parent, name)?;
            if original_text != expected {
                return Err(SOURCE_CHANGED.into());
            }
            if original.uid != effective_uid()
                || original.mode & 0o200 == 0
                || original.mode & 0o7000 != 0
            {
                return Err(PRESERVE_METADATA.into());
            }

            let mut staged = StagedChange::create(&parent).map_err(|_| EDIT_UNAVAILABLE)?;
            staged
                .file
                .write_all(replacement.as_bytes())
                .map_err(edit_failed)?;
            copy_permissions(&staged.file, &original)?;
            staged.file.sync_all().map_err(edit_failed)?;
            sync_exchanged(&parent, &staged.stage.directory).map_err(edit_failed)?;

            let (prepared, prepared_text) =
                FileVersion::read(&staged.stage.directory, OsStr::new(STAGED_FILENAME))?;
            if !original.same_permissions_and_attributes(&prepared) || replacement != prepared_text
            {
                return Err(PRESERVE_METADATA.into());
            }
            let stage_name = staged.stage.name.clone();
            let edit = AppliedTextChange {
                relative: relative.to_owned(),
                recovery_relative: recovery_path(&path, &stage_name)?,
                stage_name,
                root: EntryIdentity::of(&root.dir_metadata().map_err(edit_failed)?),
                parent: EntryIdentity::of(&parent_version),
                stage: EntryIdentity::of(
                    &staged.stage.directory.dir_metadata().map_err(edit_failed)?,
                ),
                original,
                replacement: prepared,
            };
            if !staged.matches_staged_entry() {
                return Err(SOURCE_CHANGED.into());
            }
            self.checked_edit_pair(&edit, &path, &edit.original, &edit.replacement)
                .map_err(|_| SOURCE_CHANGED.to_owned())?;
            record(&edit)?;

            // A durable record can take time. Resolve the workspace and both
            // names again before using the paired handles for the exchange.
            let (parent, stage) = self
                .checked_edit_pair(&edit, &path, &edit.original, &edit.replacement)
                .map_err(|_| SOURCE_CHANGED.to_owned())?;
            if !staged.matches_staged_entry() {
                return Err(SOURCE_CHANGED.into());
            }

            before_swap();
            exchange(&parent, name, &stage)?;
            staged.published = true;
            self.finish_exchange(
                &edit,
                &path,
                &parent,
                &stage,
                &edit.replacement,
                &edit.original,
            )?;
            Ok(edit)
        }

        pub fn can_undo_text_change(&self, edit: &AppliedTextChange) -> bool {
            edit.checked_path()
                .and_then(|path| {
                    self.checked_edit_pair(edit, &path, &edit.replacement, &edit.original)
                })
                .is_ok()
        }

        pub fn undo_text_change(&self, edit: &AppliedTextChange) -> Result<(), String> {
            self.undo_before_swap(edit, || {})
        }

        fn undo_before_swap(
            &self,
            edit: &AppliedTextChange,
            before_swap: impl FnOnce(),
        ) -> Result<(), String> {
            let _edit = self.edit_operations.lock().map_err(|_| EDIT_UNAVAILABLE)?;
            let path = edit.checked_path()?;
            let name = path.file_name().ok_or(INVALID_PATH)?;
            let (parent, stage) =
                self.checked_edit_pair(edit, &path, &edit.replacement, &edit.original)?;
            before_swap();
            exchange(&parent, name, &stage)?;
            self.finish_exchange(
                edit,
                &path,
                &parent,
                &stage,
                &edit.original,
                &edit.replacement,
            )
        }

        fn checked_edit_pair(
            &self,
            edit: &AppliedTextChange,
            path: &Path,
            target_version: &FileVersion,
            recovery_version: &FileVersion,
        ) -> Result<(Dir, Dir), String> {
            let root = self.current_root()?;
            if !edit
                .root
                .matches(&root.dir_metadata().map_err(edit_failed)?)
            {
                return Err(ROOT_CHANGED.into());
            }
            let (parent, name) = parent_and_name(&root, path)?;
            if !edit.parent.matches(&editable_directory(&parent)?) {
                return Err(ROOT_CHANGED.into());
            }
            let stage = parent
                .open_dir_nofollow(&edit.stage_name)
                .map_err(edit_failed)?;
            if !private_recovery(&parent, &edit.stage_name, &stage, &edit.stage)
                || !target_version.matches_named(&parent, name)
                || !recovery_version.matches_named(&stage, OsStr::new(STAGED_FILENAME))
            {
                return Err(UNDO_CHANGED.into());
            }
            Ok((parent, stage))
        }

        fn finish_exchange(
            &self,
            edit: &AppliedTextChange,
            path: &Path,
            parent: &Dir,
            stage: &Dir,
            target_version: &FileVersion,
            recovery_version: &FileVersion,
        ) -> Result<(), String> {
            // Keep both inodes even when an editor raced the swap. A second
            // exchange could displace that editor's next change.
            let durable = sync_exchanged(parent, stage).is_ok();
            if !durable
                || self
                    .checked_edit_pair(edit, path, target_version, recovery_version)
                    .is_err()
            {
                return Err(exchange_conflict(edit.recovery_relative()));
            }
            Ok(())
        }
    }

    #[derive(Clone, serde::Deserialize, PartialEq, Eq, Serialize)]
    #[serde(deny_unknown_fields)]
    struct EntryIdentity {
        dev: u64,
        ino: u64,
    }

    impl EntryIdentity {
        fn of(metadata: &Metadata) -> Self {
            Self {
                dev: MetadataExt::dev(metadata),
                ino: MetadataExt::ino(metadata),
            }
        }

        fn matches(&self, metadata: &Metadata) -> bool {
            *self == Self::of(metadata)
        }
    }

    #[derive(Clone, serde::Deserialize, PartialEq, Eq, Serialize)]
    #[serde(deny_unknown_fields)]
    struct FileVersion {
        id: EntryIdentity,
        length: u64,
        mtime: (i64, i64),
        digest: [u8; 32],
        mode: u32,
        uid: u32,
        gid: u32,
        provenance_sha256: [u8; 32],
    }

    impl FileVersion {
        fn read(parent: &Dir, name: &OsStr) -> Result<(Self, String), String> {
            let (text, before) = read_text(parent, name)?;
            let file = open_read_only(parent, name)?;
            let provenance = plain_attributes(&file)?;
            let after = file.metadata().map_err(inaccessible)?;
            let named = parent.symlink_metadata(name).map_err(inaccessible)?;
            if !unchanged(&before, &after) || !unchanged(&after, &named) {
                return Err(SOURCE_CHANGED.into());
            }
            Ok((
                Self {
                    id: EntryIdentity::of(&after),
                    length: after.len(),
                    mtime: mtime(&after),
                    digest: Sha256::digest(text.as_bytes()).into(),
                    mode: after.permissions().mode() & 0o7777,
                    uid: UnixMetadata::uid(&after),
                    gid: UnixMetadata::gid(&after),
                    provenance_sha256: Sha256::digest(provenance).into(),
                },
                text,
            ))
        }

        fn matches_named(&self, parent: &Dir, name: &OsStr) -> bool {
            Self::read(parent, name).is_ok_and(|(current, _)| *self == current)
        }

        fn same_permissions_and_attributes(&self, other: &Self) -> bool {
            self.mode == other.mode
                && self.uid == other.uid
                && self.gid == other.gid
                && self.provenance_sha256 == other.provenance_sha256
        }
    }

    fn mtime(metadata: &Metadata) -> (i64, i64) {
        (
            UnixMetadata::mtime(metadata),
            UnixMetadata::mtime_nsec(metadata),
        )
    }

    fn unchanged(first: &Metadata, second: &Metadata) -> bool {
        visible_kind(second) == Some(false)
            && MetadataExt::nlink(second) == 1
            && same_identity(first, second)
            && first.len() == second.len()
            && mtime(first) == mtime(second)
            && UnixMetadata::ctime(first) == UnixMetadata::ctime(second)
            && UnixMetadata::ctime_nsec(first) == UnixMetadata::ctime_nsec(second)
    }

    fn effective_uid() -> u32 {
        // SAFETY: geteuid does not access caller-owned memory.
        unsafe { libc::geteuid() }
    }

    fn editable_directory(directory: &Dir) -> Result<Metadata, String> {
        let status = directory.dir_metadata().map_err(edit_failed)?;
        if UnixMetadata::uid(&status) != effective_uid()
            || status.permissions().mode() & 0o022 != 0
            || !local_swap_filesystem(directory)
        {
            return Err(EDIT_UNAVAILABLE.into());
        }
        #[cfg(target_os = "macos")]
        if !macos_no_acl(directory.as_raw_fd()) {
            return Err(EDIT_UNAVAILABLE.into());
        }
        Ok(status)
    }

    fn private_recovery(parent: &Dir, name: &str, stage: &Dir, expected: &EntryIdentity) -> bool {
        #[cfg(target_os = "macos")]
        if !macos_no_acl(stage.as_raw_fd()) {
            return false;
        }
        stage.dir_metadata().is_ok_and(|actual| {
            expected.matches(&actual)
                && UnixMetadata::uid(&actual) == effective_uid()
                && actual.permissions().mode() & 0o777 == 0o700
                && parent.symlink_metadata(name).is_ok_and(|named| {
                    visible_kind(&named) == Some(true) && same_identity(&actual, &named)
                })
        })
    }

    fn copy_permissions(file: &File, original: &FileVersion) -> Result<(), String> {
        let group = original.gid;
        if UnixMetadata::gid(&file.metadata().map_err(edit_failed)?) != group {
            // SAFETY: the file is the open private staged inode, -1 preserves
            // its owner, and fchown fails if this process cannot set the group.
            if unsafe { libc::fchown(file.as_raw_fd(), !0, group) } != 0 {
                return Err(PRESERVE_METADATA.into());
            }
        }
        file.set_permissions(Permissions::from_mode(original.mode))
            .map_err(edit_failed)
    }

    fn sync_directory(directory: &Dir) -> io::Result<()> {
        directory.open(".")?.sync_all()
    }

    fn sync_exchanged(parent: &Dir, stage: &Dir) -> io::Result<()> {
        sync_directory(stage)?;
        sync_directory(parent)
    }

    fn exchange(parent: &Dir, leaf: &OsStr, recovery: &Dir) -> Result<(), String> {
        let leaf = CString::new(leaf.as_bytes()).map_err(|_| INVALID_PATH)?;
        let retained = CString::new(STAGED_FILENAME).map_err(|_| EDIT_UNAVAILABLE)?;
        // SAFETY: both paths are checked NUL-terminated leaf names relative to
        // live directory handles. The swap retains both entries.
        #[cfg(target_os = "linux")]
        let result = unsafe {
            libc::renameat2(
                parent.as_raw_fd(),
                leaf.as_ptr(),
                recovery.as_raw_fd(),
                retained.as_ptr(),
                libc::RENAME_EXCHANGE,
            )
        };
        #[cfg(target_os = "macos")]
        let result = unsafe {
            libc::renameatx_np(
                parent.as_raw_fd(),
                leaf.as_ptr(),
                recovery.as_raw_fd(),
                retained.as_ptr(),
                libc::RENAME_SWAP,
            )
        };
        if result == 0 {
            Ok(())
        } else {
            Err(EDIT_UNAVAILABLE.into())
        }
    }

    fn edit_failed(_: io::Error) -> String {
        EDIT_UNAVAILABLE.into()
    }

    fn exchange_conflict(recovery_relative: &str) -> String {
        format!("交换后发现文件位置、内容或持久化状态有变化。请先核对当前文件及恢复副本 {recovery_relative}。")
    }

    fn local_swap_filesystem(directory: &Dir) -> bool {
        let mut status = std::mem::MaybeUninit::<libc::statfs>::uninit();
        // SAFETY: the directory handle stays live and fstatfs initializes status on success.
        if unsafe { libc::fstatfs(directory.as_raw_fd(), status.as_mut_ptr()) } != 0 {
            return false;
        }
        // SAFETY: fstatfs succeeded.
        let status = unsafe { status.assume_init() };
        #[cfg(target_os = "linux")]
        return matches!(
            status.f_type,
            libc::EXT4_SUPER_MAGIC
                | libc::XFS_SUPER_MAGIC
                | libc::BTRFS_SUPER_MAGIC
                | libc::OVERLAYFS_SUPER_MAGIC
        );
        #[cfg(target_os = "macos")]
        return (status.f_flags & libc::MNT_LOCAL as u32) != 0
            && status
                .f_fstypename
                .iter()
                .map(|value| *value as u8)
                .take(5)
                .eq(b"apfs\0".iter().copied());
    }

    #[cfg(target_os = "linux")]
    fn plain_attributes(file: &File) -> Result<Vec<u8>, String> {
        let fd = file.as_raw_fd();
        // SAFETY: a null buffer of length zero requests only xattr list length.
        if unsafe { libc::flistxattr(fd, std::ptr::null_mut(), 0) } != 0 {
            return Err(PRESERVE_METADATA.into());
        }
        const EXTENTS: libc::c_int = 0x0008_0000;
        let mut flags: libc::c_int = 0;
        // SAFETY: the descriptor is live and the Linux ioctl writes an int.
        if unsafe { libc::ioctl(fd, libc::FS_IOC_GETFLAGS, &mut flags) } != 0
            || flags & !EXTENTS != 0
        {
            return Err(PRESERVE_METADATA.into());
        }
        Ok(Vec::new())
    }

    #[cfg(target_os = "macos")]
    fn plain_attributes(file: &File) -> Result<Vec<u8>, String> {
        let fd = file.as_raw_fd();
        let mut status = std::mem::MaybeUninit::<libc::stat>::uninit();
        // SAFETY: fstat initializes its output on success.
        if unsafe { libc::fstat(fd, status.as_mut_ptr()) } != 0
            || unsafe { status.assume_init() }.st_flags != 0
            || !macos_no_acl(fd)
        {
            return Err(PRESERVE_METADATA.into());
        }
        let mut names = [0_u8; 128];
        // SAFETY: f(l)getxattr receive valid writable buffers of the supplied sizes.
        let size = unsafe { libc::flistxattr(fd, names.as_mut_ptr().cast(), names.len(), 0) };
        if size == 0 {
            return Ok(Vec::new());
        }
        if size < 0
            || names.get(..size as usize) != Some(c"com.apple.provenance".to_bytes_with_nul())
        {
            return Err(PRESERVE_METADATA.into());
        }
        // APFS can create a system provenance marker on regular files. Preserve
        // only an identical automatically inherited value, never rewrite it.
        let mut value = [0_u8; 256];
        let count = unsafe {
            libc::fgetxattr(
                fd,
                c"com.apple.provenance".as_ptr(),
                value.as_mut_ptr().cast(),
                value.len(),
                0,
                0,
            )
        };
        if count <= 0 || count as usize > value.len() {
            return Err(PRESERVE_METADATA.into());
        }
        Ok(value[..count as usize].to_vec())
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::fs;
        use std::os::unix::fs::{MetadataExt as StdMetadata, PermissionsExt as _};

        const ORIGINAL: &str = "let answer = 41;\n";
        const PROPOSED: &str = "let answer = 42;\n";
        const CONCURRENT: &str = "let answer = 43;\n";

        fn new_fixture() -> (tempfile::TempDir, Workspace) {
            let fixture = tempfile::Builder::new()
                .prefix("prism-source-change-")
                .tempdir()
                .unwrap();
            let directory = fixture.path().canonicalize().unwrap();
            fs::write(directory.join("main.rs"), ORIGINAL).unwrap();
            let workspace = Workspace::open(&directory).unwrap();
            (fixture, workspace)
        }

        fn retained(fixture: &tempfile::TempDir) -> String {
            let entries: Vec<_> = fs::read_dir(fixture.path())
                .unwrap()
                .filter_map(Result::ok)
                .filter(|entry| {
                    entry
                        .file_name()
                        .to_string_lossy()
                        .starts_with(".prism-edit-")
                })
                .collect();
            assert_eq!(entries.len(), 1);
            fs::read_to_string(entries[0].path().join(STAGED_FILENAME)).unwrap()
        }

        #[test]
        fn in_place_apply_preserves_permissions_and_undo_restores_original_inode() {
            let (fixture, workspace) = new_fixture();
            let file = fixture.path().join("main.rs");
            fs::set_permissions(&file, fs::Permissions::from_mode(0o640)).unwrap();
            let original = fs::metadata(&file).unwrap();
            let edit = workspace
                .apply_text_change("main.rs", ORIGINAL, PROPOSED)
                .unwrap();
            assert_eq!(edit.relative(), "main.rs");
            assert_eq!(workspace.read("main.rs").unwrap(), PROPOSED);
            let replaced = fs::metadata(&file).unwrap();
            assert_ne!(StdMetadata::ino(&original), StdMetadata::ino(&replaced));
            assert_eq!(original.uid(), replaced.uid());
            assert_eq!(original.gid(), replaced.gid());
            assert_eq!(replaced.permissions().mode() & 0o777, 0o640);
            let recovery = fixture.path().join(edit.recovery_relative());
            assert_eq!(
                fs::metadata(recovery.parent().unwrap())
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o700
            );
            assert_eq!(fs::read_to_string(&recovery).unwrap(), ORIGINAL);

            workspace.undo_text_change(&edit).unwrap();
            assert_eq!(workspace.read("main.rs").unwrap(), ORIGINAL);
            assert_eq!(
                StdMetadata::ino(&fs::metadata(&file).unwrap()),
                StdMetadata::ino(&original)
            );
            assert_eq!(fs::read_to_string(&recovery).unwrap(), PROPOSED);
            assert!(workspace.undo_text_change(&edit).is_err());
        }

        #[test]
        fn in_place_undo_refuses_external_changes_in_either_file() {
            let (fixture, workspace) = new_fixture();
            let edit = workspace
                .apply_text_change("main.rs", ORIGINAL, PROPOSED)
                .unwrap();
            fs::write(fixture.path().join("main.rs"), CONCURRENT).unwrap();
            assert!(workspace.undo_text_change(&edit).is_err());
            assert_eq!(workspace.read("main.rs").unwrap(), CONCURRENT);
            assert_eq!(retained(&fixture), ORIGINAL);

            let (fixture, workspace) = new_fixture();
            let edit = workspace
                .apply_text_change("main.rs", ORIGINAL, PROPOSED)
                .unwrap();
            fs::write(fixture.path().join(edit.recovery_relative()), CONCURRENT).unwrap();
            assert!(workspace.undo_text_change(&edit).is_err());
            assert_eq!(workspace.read("main.rs").unwrap(), PROPOSED);
            assert_eq!(retained(&fixture), CONCURRENT);
        }

        #[test]
        fn in_place_apply_conflict_after_validation_retains_concurrent_bytes() {
            let (fixture, workspace) = new_fixture();
            let result = workspace.apply_before_swap(
                "main.rs",
                ORIGINAL,
                PROPOSED,
                |_| Ok(()),
                || {
                    fs::write(fixture.path().join("main.rs"), CONCURRENT).unwrap();
                },
            );
            assert!(result.err().unwrap().contains("恢复副本"));
            assert_eq!(workspace.read("main.rs").unwrap(), PROPOSED);
            assert_eq!(retained(&fixture), CONCURRENT);
        }

        #[test]
        fn in_place_undo_conflict_after_validation_retains_concurrent_bytes() {
            let (fixture, workspace) = new_fixture();
            let edit = workspace
                .apply_text_change("main.rs", ORIGINAL, PROPOSED)
                .unwrap();
            let result = workspace.undo_before_swap(&edit, || {
                fs::write(fixture.path().join("main.rs"), CONCURRENT).unwrap();
            });
            assert!(result.err().unwrap().contains("恢复副本"));
            assert_eq!(workspace.read("main.rs").unwrap(), ORIGINAL);
            assert_eq!(retained(&fixture), CONCURRENT);
        }

        #[test]
        fn in_place_undo_retains_inode_even_for_late_editor_writes() {
            let (fixture, workspace) = new_fixture();
            let edit = workspace
                .apply_text_change("main.rs", ORIGINAL, PROPOSED)
                .unwrap();
            let mut editor = fs::OpenOptions::new()
                .write(true)
                .open(fixture.path().join("main.rs"))
                .unwrap();
            workspace.undo_text_change(&edit).unwrap();
            editor.set_len(0).unwrap();
            editor.write_all(CONCURRENT.as_bytes()).unwrap();
            assert_eq!(workspace.read("main.rs").unwrap(), ORIGINAL);
            assert_eq!(retained(&fixture), CONCURRENT);
        }

        #[test]
        fn recorded_edit_failure_does_not_swap_or_leave_staged_source() {
            let (fixture, workspace) = new_fixture();
            let leaf = fixture.path().join("main.rs");
            let inode = StdMetadata::ino(&fs::metadata(&leaf).unwrap());
            let error =
                workspace.apply_recorded_text_change("main.rs", ORIGINAL, PROPOSED, |edit| {
                    assert!(!workspace.can_undo_text_change(edit));
                    assert_eq!(workspace.read("main.rs").unwrap(), ORIGINAL);
                    Err("record refused".into())
                });
            assert_eq!(error.err().as_deref(), Some("record refused"));
            assert_eq!(StdMetadata::ino(&fs::metadata(&leaf).unwrap()), inode);
            assert_eq!(workspace.read("main.rs").unwrap(), ORIGINAL);
            assert_eq!(fs::read_dir(fixture.path()).unwrap().count(), 1);
        }

        #[test]
        fn recorded_edit_rechecks_both_entries_after_persisting_proof() {
            let (fixture, workspace) = new_fixture();
            let leaf = fixture.path().join("main.rs");
            let inode = StdMetadata::ino(&fs::metadata(&leaf).unwrap());
            let result =
                workspace.apply_recorded_text_change("main.rs", ORIGINAL, PROPOSED, |_| {
                    fs::write(&leaf, CONCURRENT).unwrap();
                    Ok(())
                });
            assert!(result.is_err());
            assert_eq!(workspace.read("main.rs").unwrap(), CONCURRENT);
            assert_eq!(StdMetadata::ino(&fs::metadata(&leaf).unwrap()), inode);
            assert_eq!(fs::read_dir(fixture.path()).unwrap().count(), 1);
        }

        #[test]
        fn recorded_edit_round_trips_and_restores_original_inode_after_reopening() {
            let (fixture, workspace) = new_fixture();
            let leaf = fixture.path().join("main.rs");
            let original_inode = StdMetadata::ino(&fs::metadata(&leaf).unwrap());
            let mut receipt = Vec::new();
            let edit = workspace
                .apply_recorded_text_change("main.rs", ORIGINAL, PROPOSED, |entry| {
                    receipt = serde_json::to_vec(entry).unwrap();
                    assert_eq!(workspace.read("main.rs").unwrap(), ORIGINAL);
                    Ok(())
                })
                .unwrap();
            assert_eq!(serde_json::to_vec(&edit).unwrap(), receipt);
            assert!(edit.matches_replacement_text(PROPOSED));
            assert!(!edit.matches_replacement_text(ORIGINAL));
            assert!(!edit.matches_replacement_text(""));
            let raw = std::str::from_utf8(&receipt).unwrap();
            assert!(!raw.contains(ORIGINAL.trim()));
            assert!(!raw.contains(PROPOSED.trim()));
            assert!(!raw.contains(fixture.path().to_str().unwrap()));

            drop(workspace);
            let recovered: AppliedTextChange = serde_json::from_slice(&receipt).unwrap();
            let workspace = Workspace::open(&fixture.path().canonicalize().unwrap()).unwrap();
            assert!(workspace.can_undo_text_change(&recovered));
            assert_eq!(workspace.read("main.rs").unwrap(), PROPOSED);
            workspace.undo_text_change(&recovered).unwrap();
            assert_eq!(workspace.read("main.rs").unwrap(), ORIGINAL);
            assert_eq!(StdMetadata::ino(&fs::metadata(&leaf).unwrap()), original_inode);
            assert_eq!(retained(&fixture), PROPOSED);
            assert!(!workspace.can_undo_text_change(&recovered));
            assert!(workspace.undo_text_change(&recovered).is_err());
        }

        #[test]
        fn recorded_undo_refuses_same_name_other_root_moved_stage_and_replaced_inode() {
            let fixture = tempfile::tempdir().unwrap();
            let root = fixture.path().join("Original").join("Project");
            let lookalike = fixture.path().join("Lookalike").join("Project");
            fs::create_dir_all(&root).unwrap();
            fs::create_dir_all(&lookalike).unwrap();
            fs::write(root.join("main.rs"), ORIGINAL).unwrap();
            fs::write(lookalike.join("main.rs"), PROPOSED).unwrap();
            let workspace = Workspace::open(&root).unwrap();
            let persisted = serde_json::to_vec(
                &workspace
                    .apply_recorded_text_change("main.rs", ORIGINAL, PROPOSED, |_| Ok(()))
                    .unwrap(),
            )
            .unwrap();
            let edit: AppliedTextChange = serde_json::from_slice(&persisted).unwrap();
            let other = Workspace::open(&lookalike).unwrap();
            assert_eq!(workspace.label(), other.label());
            assert!(!other.can_undo_text_change(&edit));
            assert!(other.undo_text_change(&edit).is_err());

            let recovery = root.join(edit.recovery_relative());
            let stage = recovery.parent().unwrap();
            let moved = root.join("moved-recovery");
            fs::rename(stage, &moved).unwrap();
            assert!(!workspace.can_undo_text_change(&edit));
            fs::rename(&moved, stage).unwrap();
            assert!(workspace.can_undo_text_change(&edit));

            let leaf = root.join("main.rs");
            let retained_target = root.join("another.rs");
            fs::rename(&leaf, &retained_target).unwrap();
            fs::write(&leaf, PROPOSED).unwrap();
            assert!(!workspace.can_undo_text_change(&edit));
            assert!(workspace.undo_text_change(&edit).is_err());
            assert_eq!(fs::read_to_string(&recovery).unwrap(), ORIGINAL);
            assert_eq!(fs::read_to_string(&retained_target).unwrap(), PROPOSED);
        }

        #[test]
        fn recorded_undo_refuses_forged_recovery_path_or_stage_component() {
            let (fixture, workspace) = new_fixture();
            let edit = workspace
                .apply_recorded_text_change("main.rs", ORIGINAL, PROPOSED, |_| Ok(()))
                .unwrap();
            let raw = serde_json::to_value(&edit).unwrap();
            for (field, value) in [
                ("stage_name", "../outside.tmp"),
                ("relative", "../other.rs"),
                ("recovery_relative", "/tmp/draft"),
                (
                    "recovery_relative",
                    ".prism-edit-0000000000000000.tmp/draft",
                ),
            ] {
                let mut forged = raw.clone();
                forged[field] = serde_json::json!(value);
                let proof: AppliedTextChange = serde_json::from_value(forged).unwrap();
                assert!(!workspace.can_undo_text_change(&proof));
                assert!(workspace.undo_text_change(&proof).is_err());
            }
            assert_eq!(workspace.read("main.rs").unwrap(), PROPOSED);
            assert_eq!(retained(&fixture), ORIGINAL);
        }

        #[test]
        fn recorded_edit_killed_before_swap_does_not_change_the_file() {
            use std::process::{Command, Stdio};
            use std::time::{Duration, Instant};

            const FIXTURE_ROOT: &str = "PRISM_TEST_PREPARED_SOURCE_DIR";
            if let Some(path) = std::env::var_os(FIXTURE_ROOT) {
                let root = PathBuf::from(path);
                let workspace = Workspace::open(&root).unwrap();
                let _ =
                    workspace.apply_recorded_text_change("main.rs", ORIGINAL, PROPOSED, |edit| {
                        let mut log = fs::File::create(root.join("receipt.json")).unwrap();
                        serde_json::to_writer(&mut log, edit).unwrap();
                        log.sync_all().unwrap();
                        fs::write(root.join("ready"), "").unwrap();
                        std::thread::sleep(Duration::from_secs(12));
                        Err("test escaped kill".into())
                    });
                return;
            }

            let (fixture, workspace) = new_fixture();
            let root = fixture.path().canonicalize().unwrap();
            let mut child = Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "local_workspace::in_place_edit::tests::recorded_edit_killed_before_swap_does_not_change_the_file"])
                .env(FIXTURE_ROOT, &root)
                .stdout(Stdio::null())
                .spawn()
                .unwrap();
            let deadline = Instant::now() + Duration::from_secs(6);
            while !root.join("ready").exists() && Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(10));
            }
            child.kill().unwrap();
            child.wait().unwrap();

            let receipt: AppliedTextChange =
                serde_json::from_slice(&fs::read(root.join("receipt.json")).unwrap()).unwrap();
            assert_eq!(workspace.read("main.rs").unwrap(), ORIGINAL);
            assert_eq!(retained(&fixture), PROPOSED);
            assert!(!workspace.can_undo_text_change(&receipt));
            assert!(workspace.undo_text_change(&receipt).is_err());
        }

        #[test]
        fn in_place_refuses_stale_preview_hard_links_and_extra_metadata() {
            let (fixture, workspace) = new_fixture();
            let file = fixture.path().join("main.rs");
            assert!(workspace
                .apply_text_change("main.rs", CONCURRENT, PROPOSED)
                .is_err());
            let link = fixture.path().join("other.rs");
            fs::hard_link(&file, &link).unwrap();
            assert!(workspace
                .apply_text_change("main.rs", ORIGINAL, PROPOSED)
                .is_err());
            fs::remove_file(link).unwrap();
            let handle = fs::File::open(&file).unwrap();
            let value = [7_u8];
            // SAFETY: the synthetic xattr name and value remain valid throughout the call.
            #[cfg(target_os = "linux")]
            let result = unsafe {
                libc::fsetxattr(
                    handle.as_raw_fd(),
                    c"user.prism-test".as_ptr(),
                    value.as_ptr().cast(),
                    1,
                    0,
                )
            };
            #[cfg(target_os = "macos")]
            let result = unsafe {
                libc::fsetxattr(
                    handle.as_raw_fd(),
                    c"com.example.prism-test".as_ptr(),
                    value.as_ptr().cast(),
                    1,
                    0,
                    0,
                )
            };
            assert_eq!(result, 0, "{:?}", io::Error::last_os_error());
            assert_eq!(
                workspace
                    .apply_text_change("main.rs", ORIGINAL, PROPOSED)
                    .err()
                    .as_deref(),
                Some(PRESERVE_METADATA)
            );
            assert_eq!(workspace.read("main.rs").unwrap(), ORIGINAL);
            assert_eq!(fs::read_dir(fixture.path()).unwrap().count(), 1);
        }
    }
}
