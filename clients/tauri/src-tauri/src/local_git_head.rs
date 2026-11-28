use std::{
    ffi::OsStr,
    io::{self, Read},
    path::{Component, Path, PathBuf},
};

#[cfg(unix)]
use cap_fs_ext::OpenOptionsSyncExt;
use cap_fs_ext::{DirExt, FollowSymlinks, MetadataExt, OpenOptionsFollowExt};
use cap_std::fs::{Dir, Metadata, OpenOptions};
use serde::{Deserialize, Serialize};

const SMALL_LIMIT: usize = 4 * 1024;
const PACKED_LIMIT: usize = 2 * 1024 * 1024;
const MAX_PATH_COMPONENTS: usize = 64;
const MAX_SYMREFS: usize = 8;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum GitHead {
    Absent,
    Unavailable,
    Commit { sha: String },
}

impl GitHead {
    pub(crate) fn valid(&self) -> bool {
        match self {
            Self::Commit { sha } => valid_oid(sha),
            Self::Absent | Self::Unavailable => true,
        }
    }
}

pub(crate) fn read(workspace: &Dir, root_path: &Path) -> GitHead {
    let marker = match workspace.symlink_metadata(".git") {
        Ok(marker) => marker,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return GitHead::Absent,
        Err(_) => return GitHead::Unavailable,
    };
    match read_commit(workspace, root_path, &marker) {
        Ok(sha) => GitHead::Commit { sha },
        Err(_) => GitHead::Unavailable,
    }
}

fn read_commit(workspace: &Dir, root_path: &Path, marker: &Metadata) -> io::Result<String> {
    let (git_dir, relative) = if marker.is_dir() {
        let git_dir = directory_child(workspace, OsStr::new(".git"))?;
        if !same_identity(marker, &git_dir.dir_metadata()?) {
            return Err(invalid_data());
        }
        (git_dir, PathBuf::from(".git"))
    } else {
        let gitfile = read_regular(workspace, OsStr::new(".git"), SMALL_LIMIT)?;
        let pointer = one_line(&gitfile)?
            .strip_prefix("gitdir: ")
            .ok_or_else(invalid_data)?;
        pointer_directory(workspace, root_path, Path::new(""), pointer)?
    };
    let original = read_regular(&git_dir, OsStr::new("HEAD"), SMALL_LIMIT)?;
    let head = one_line(&original)?;
    if valid_oid(head) {
        return Ok(head.to_owned());
    }
    let reference = head.strip_prefix("ref: ").ok_or_else(invalid_data)?;
    if !valid_branch_ref(reference) {
        return Err(invalid_data());
    }

    let common = match read_regular(&git_dir, OsStr::new("commondir"), SMALL_LIMIT) {
        Ok(pointer) => {
            Some(pointer_directory(workspace, root_path, &relative, one_line(&pointer)?)?.0)
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => None,
        Err(error) => return Err(error),
    };
    let sha = resolve_branch(common.as_ref().unwrap_or(&git_dir), reference)?;
    if read_regular(&git_dir, OsStr::new("HEAD"), SMALL_LIMIT)? != original {
        return Err(invalid_data());
    }
    Ok(sha)
}

fn pointer_directory(
    workspace: &Dir,
    root_path: &Path,
    base: &Path,
    pointer: &str,
) -> io::Result<(Dir, PathBuf)> {
    if pointer.is_empty() {
        return Err(invalid_data());
    }
    let target = Path::new(pointer);
    let (base, target) = if target.is_absolute() {
        (
            Path::new(""),
            target.strip_prefix(root_path).map_err(|_| invalid_data())?,
        )
    } else {
        (base, target)
    };
    let mut relative = PathBuf::new();
    let mut handles = vec![workspace.try_clone()?];
    for (index, component) in base.components().chain(target.components()).enumerate() {
        if index >= MAX_PATH_COMPONENTS {
            return Err(invalid_data());
        }
        match component {
            Component::CurDir => {}
            Component::ParentDir if handles.len() > 1 => {
                handles.pop();
                relative.pop();
            }
            Component::Normal(name) => {
                // Open components even if a later parent segment pops them.
                // Lexical collapse alone could hide a symbolic directory.
                let child = directory_child(handles.last().ok_or_else(invalid_data)?, name)?;
                handles.push(child);
                relative.push(name);
            }
            _ => return Err(invalid_data()),
        }
    }
    Ok((handles.pop().ok_or_else(invalid_data)?, relative))
}

fn resolve_branch(directory: &Dir, reference: &str) -> io::Result<String> {
    let mut reference = reference.to_owned();
    for _ in 0..MAX_SYMREFS {
        let loose = match read_loose_ref(directory, &reference) {
            Ok(value) => value,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return read_packed_ref(directory, &reference);
            }
            Err(error) => return Err(error),
        };
        let value = one_line(&loose)?;
        if valid_oid(value) {
            return Ok(value.to_owned());
        }
        let target = value.strip_prefix("ref: ").ok_or_else(invalid_data)?;
        if !valid_branch_ref(target) {
            return Err(invalid_data());
        }
        reference = target.to_owned();
    }
    Err(invalid_data())
}

fn read_loose_ref(directory: &Dir, reference: &str) -> io::Result<Vec<u8>> {
    let path = Path::new(reference);
    let mut parent = directory.try_clone()?;
    let directories = path.parent().ok_or_else(invalid_data)?;
    for component in directories.iter() {
        parent = directory_child(&parent, component)?;
    }
    read_regular(
        &parent,
        path.file_name().ok_or_else(invalid_data)?,
        SMALL_LIMIT,
    )
}

fn read_packed_ref(directory: &Dir, reference: &str) -> io::Result<String> {
    let packed = read_regular(directory, OsStr::new("packed-refs"), PACKED_LIMIT)?;
    let text = std::str::from_utf8(&packed).map_err(|_| invalid_data())?;
    let mut matched = None;
    let mut allows_peeled = false;
    for line in text.lines() {
        if line.starts_with('#') {
            continue;
        }
        if let Some(peeled) = line.strip_prefix('^') {
            if !allows_peeled || !valid_oid(peeled) {
                return Err(invalid_data());
            }
            allows_peeled = false;
            continue;
        }
        let (sha, name) = line.split_once(' ').ok_or_else(invalid_data)?;
        if !valid_oid(sha) || !valid_ref(name) {
            return Err(invalid_data());
        }
        allows_peeled = true;
        if name == reference {
            if matched.is_some() {
                return Err(invalid_data());
            }
            matched = Some(sha);
        }
    }
    matched.map(str::to_owned).ok_or_else(invalid_data)
}

fn directory_child(parent: &Dir, name: &OsStr) -> io::Result<Dir> {
    let before = parent.symlink_metadata(name)?;
    if !before.is_dir() || reparse_point(&before) {
        return Err(invalid_data());
    }
    let directory = parent.open_dir_nofollow(name)?;
    if !same_identity(&before, &directory.dir_metadata()?) {
        return Err(invalid_data());
    }
    Ok(directory)
}

fn read_regular(directory: &Dir, name: &OsStr, limit: usize) -> io::Result<Vec<u8>> {
    let before = directory.symlink_metadata(name)?;
    if !eligible_file(&before, limit) {
        return Err(invalid_data());
    }
    let mut options = OpenOptions::new();
    options.read(true).follow(FollowSymlinks::No);
    #[cfg(unix)]
    options.nonblock(true);
    let mut file = directory.open_with(name, &options)?;
    let opened = file.metadata()?;
    if !same_file_version(&before, &opened, limit)? {
        return Err(invalid_data());
    }
    let mut bytes = Vec::new();
    file.by_ref()
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 != opened.len()
        || !same_file_version(&opened, &file.metadata()?, limit)?
        || !same_file_version(&opened, &directory.symlink_metadata(name)?, limit)?
    {
        return Err(invalid_data());
    }
    Ok(bytes)
}

fn eligible_file(metadata: &Metadata, limit: usize) -> bool {
    metadata.is_file()
        && !reparse_point(metadata)
        && metadata.nlink() == 1
        && metadata.len() <= limit as u64
}

fn reparse_point(metadata: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use cap_std::fs::MetadataExt as WindowsMetadataExt;
        WindowsMetadataExt::file_attributes(metadata) & 0x400 != 0
    }
    #[cfg(not(windows))]
    {
        let _ = metadata;
        false
    }
}

fn same_identity(left: &Metadata, right: &Metadata) -> bool {
    left.dev() == right.dev() && left.ino() == right.ino()
}

fn same_file_version(left: &Metadata, right: &Metadata, limit: usize) -> io::Result<bool> {
    Ok(eligible_file(right, limit)
        && same_identity(left, right)
        && left.len() == right.len()
        && left.modified()? == right.modified()?)
}

fn one_line(data: &[u8]) -> io::Result<&str> {
    let raw = std::str::from_utf8(data).map_err(|_| invalid_data())?;
    let line = raw
        .strip_suffix("\r\n")
        .or_else(|| raw.strip_suffix('\n'))
        .unwrap_or(raw);
    if line.is_empty() || line.chars().any(char::is_control) {
        return Err(invalid_data());
    }
    Ok(line)
}

fn valid_oid(sha: &str) -> bool {
    matches!(sha.len(), 40 | 64)
        && sha
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        && sha.bytes().any(|byte| byte != b'0')
}

fn valid_branch_ref(reference: &str) -> bool {
    reference
        .strip_prefix("refs/heads/")
        .is_some_and(|name| !name.is_empty())
        && valid_ref(reference)
}

fn valid_ref(reference: &str) -> bool {
    reference.starts_with("refs/")
        && reference.len() <= SMALL_LIMIT
        && !reference.contains("..")
        && !reference.contains("@{")
        && !reference.chars().any(|ch| {
            ch.is_control()
                || ch.is_whitespace()
                || matches!(ch, '~' | '^' | ':' | '?' | '*' | '[' | '\\')
        })
        && reference.split('/').count() <= MAX_PATH_COMPONENTS
        && reference.split('/').all(|part| {
            !part.is_empty()
                && part.len() <= 255
                && !part.starts_with('.')
                && !part.ends_with('.')
                && !part.ends_with(".lock")
        })
}

fn invalid_data() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "unavailable local Git metadata")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::local_workspace::Workspace;
    use std::fs;

    const SHA_ONE: &str = "1111111111111111111111111111111111111111";
    const SHA_TWO: &str = "2222222222222222222222222222222222222222";
    const SHA_256: &str = "3333333333333333333333333333333333333333333333333333333333333333";

    struct Fixture {
        _temporary: tempfile::TempDir,
        root: PathBuf,
        workspace: Workspace,
    }

    impl Fixture {
        fn new() -> Self {
            let temporary = tempfile::TempDir::new().unwrap();
            let root = temporary.path().canonicalize().unwrap().join("Project");
            fs::create_dir(&root).unwrap();
            let workspace = Workspace::open(&root).unwrap();
            Self {
                _temporary: temporary,
                root,
                workspace,
            }
        }

        fn write(&self, path: &str, data: impl AsRef<[u8]>) {
            let path = self.root.join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, data).unwrap();
        }

        fn head(&self) -> GitHead {
            self.workspace.git_head()
        }
    }

    fn commit(sha: &str) -> GitHead {
        GitHead::Commit {
            sha: sha.to_owned(),
        }
    }

    #[test]
    fn missing_git_metadata_is_distinct_from_unreadable_or_malformed_layout() {
        let fixture = Fixture::new();
        assert_eq!(fixture.head(), GitHead::Absent);
        fixture.write(".git/HEAD", b"bad data\n");
        assert_eq!(fixture.head(), GitHead::Unavailable);
        fixture.write(".git/HEAD", b"ref: refs/heads/not-created-yet\n");
        assert_eq!(fixture.head(), GitHead::Unavailable);
    }

    #[test]
    fn malformed_empty_gitfile_does_not_reinterpret_a_project_head() {
        let fixture = Fixture::new();
        fixture.write(".git", "gitdir: \n");
        fixture.write("HEAD", format!("{SHA_ONE}\n"));
        assert_eq!(fixture.head(), GitHead::Unavailable);
    }

    #[test]
    fn detached_sha1_and_sha256_are_canonical_and_update_without_source_changes() {
        let fixture = Fixture::new();
        fixture.write("src/main.rs", "source");
        fixture.write(".git/HEAD", format!("{SHA_ONE}\n"));
        assert_eq!(fixture.head(), commit(SHA_ONE));
        fixture.write(".git/HEAD", format!("{SHA_256}\r\n"));
        assert_eq!(fixture.head(), commit(SHA_256));
        assert_eq!(fixture.workspace.read("src/main.rs").unwrap(), "source");

        assert!(commit(SHA_ONE).valid() && commit(SHA_256).valid());
        assert!(!commit(&"0".repeat(40)).valid());
        assert!(!commit(&"A".repeat(40)).valid());
        assert!(!commit("123").valid());
        assert_eq!(
            serde_json::to_value(commit(SHA_ONE)).unwrap(),
            serde_json::json!({"state":"commit","sha":SHA_ONE})
        );
    }

    #[test]
    fn loose_branch_wins_and_only_missing_loose_branch_uses_packed_refs() {
        let fixture = Fixture::new();
        fixture.write(".git/HEAD", "ref: refs/heads/review/main\n");
        fixture.write(".git/refs/heads/review/main", format!("{SHA_ONE}\n"));
        fixture.write(".git/packed-refs", format!(
            "# pack-refs with: peeled fully-peeled sorted\n{SHA_TWO} refs/heads/review/main\n{SHA_ONE} refs/tags/v1\n^{SHA_ONE}\n"
        ));
        assert_eq!(fixture.head(), commit(SHA_ONE));
        fixture.write(".git/refs/heads/review/main", b"malformed\n");
        assert_eq!(fixture.head(), GitHead::Unavailable);
        fs::remove_file(fixture.root.join(".git/refs/heads/review/main")).unwrap();
        assert_eq!(fixture.head(), commit(SHA_TWO));
    }

    #[test]
    fn in_scope_gitfile_and_commondir_resolve_from_their_native_locations() {
        let fixture = Fixture::new();
        fixture.write(".git", "gitdir: metadata/worktrees/local\n");
        fixture.write("metadata/worktrees/local/HEAD", "ref: refs/heads/main\n");
        fixture.write("metadata/worktrees/local/commondir", "../..\n");
        fixture.write(
            "metadata/packed-refs",
            format!("{SHA_TWO} refs/heads/main\n"),
        );
        assert_eq!(fixture.head(), commit(SHA_TWO));

        let absolute = fixture.root.join("metadata/worktrees/local");
        fixture.write(".git", format!("gitdir: {}\n", absolute.display()));
        assert_eq!(fixture.head(), commit(SHA_TWO));
    }

    #[test]
    fn external_metadata_pointer_is_unknown_but_authorized_detached_head_is_readable() {
        let fixture = Fixture::new();
        let outside = tempfile::TempDir::new().unwrap();
        fs::write(outside.path().join("HEAD"), format!("{SHA_ONE}\n")).unwrap();
        fixture.write(".git", format!("gitdir: {}\n", outside.path().display()));
        assert_eq!(fixture.head(), GitHead::Unavailable);

        fs::remove_file(fixture.root.join(".git")).unwrap();
        fixture.write(".git/commondir", format!("{}\n", outside.path().display()));
        fixture.write(".git/HEAD", "ref: refs/heads/main\n");
        // A loose file at the private location cannot replace shared refs.
        fixture.write(".git/refs/heads/main", format!("{SHA_TWO}\n"));
        assert_eq!(fixture.head(), GitHead::Unavailable);
        fixture.write(".git/HEAD", format!("{SHA_256}\n"));
        assert_eq!(fixture.head(), commit(SHA_256));
    }

    #[cfg(unix)]
    #[test]
    fn nofollow_rejects_git_markers_metadata_edges_and_popped_symlinks() {
        let fixture = Fixture::new();
        let outside = tempfile::TempDir::new().unwrap();
        fs::write(outside.path().join("HEAD"), format!("{SHA_ONE}\n")).unwrap();
        std::os::unix::fs::symlink(outside.path(), fixture.root.join(".git")).unwrap();
        assert_eq!(fixture.head(), GitHead::Unavailable);

        fs::remove_file(fixture.root.join(".git")).unwrap();
        fixture.write("metadata/HEAD", format!("{SHA_TWO}\n"));
        std::os::unix::fs::symlink(outside.path(), fixture.root.join("redirect")).unwrap();
        fixture.write(".git", "gitdir: redirect/../metadata\n");
        assert_eq!(fixture.head(), GitHead::Unavailable);

        fs::remove_file(fixture.root.join(".git")).unwrap();
        fixture.write(".git/HEAD", "ref: refs/heads/main\n");
        fs::create_dir_all(fixture.root.join(".git/refs/heads")).unwrap();
        std::os::unix::fs::symlink(
            outside.path().join("HEAD"),
            fixture.root.join(".git/refs/heads/main"),
        )
        .unwrap();
        fixture.write(".git/packed-refs", format!("{SHA_TWO} refs/heads/main\n"));
        assert_eq!(fixture.head(), GitHead::Unavailable);
        let loose = fixture.root.join(".git/refs/heads/main");
        fs::remove_file(&loose).unwrap();
        fs::hard_link(outside.path().join("HEAD"), &loose).unwrap();
        assert_eq!(fixture.head(), GitHead::Unavailable);
    }

    #[test]
    fn malformed_oversized_or_cyclic_metadata_never_makes_a_commit_guess() {
        let fixture = Fixture::new();
        for reference in [
            "refs/heads/../../outside",
            "refs/heads/invalid.lock",
            "refs/heads/has space",
            "refs/heads/.side",
            "refs/heads/double//slash",
            "refs/heads/name@{1}",
            "refs/tags/v1",
        ] {
            fixture.write(".git/HEAD", format!("ref: {reference}\n"));
            assert_eq!(fixture.head(), GitHead::Unavailable, "{reference}");
        }
        fixture.write(".git/HEAD", "ref: refs/heads/main\n");
        fixture.write(".git/refs/heads/main", "ref: refs/heads/alias\n");
        fixture.write(".git/refs/heads/alias", "ref: refs/heads/main\n");
        assert_eq!(fixture.head(), GitHead::Unavailable);
        fs::remove_file(fixture.root.join(".git/refs/heads/main")).unwrap();
        fixture.write(".git/packed-refs", vec![b'x'; PACKED_LIMIT + 1]);
        assert_eq!(fixture.head(), GitHead::Unavailable);
        fixture.write(
            ".git/packed-refs",
            format!("{SHA_ONE} refs/heads/main\n{SHA_TWO} refs/heads/main\n"),
        );
        assert_eq!(fixture.head(), GitHead::Unavailable);
    }

    #[test]
    fn did_not_search_for_repository_above_selected_directory() {
        let fixture = Fixture::new();
        fixture.write(".git/HEAD", format!("{SHA_ONE}\n"));
        fixture.write("subproject/code.rs", "code");
        let child = Workspace::open(&fixture.root.join("subproject")).unwrap();
        assert_eq!(child.git_head(), GitHead::Absent);
    }
}
