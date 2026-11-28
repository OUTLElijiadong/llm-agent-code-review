use super::{DesktopAccount, EXPIRED, ORIGIN};
use crate::{
    desktop_library::access,
    workspace_window::{bind_local_workspace, require_workspace, WorkspaceState},
};
use reqwest::{header, Method, StatusCode};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs::OpenOptions,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::Command,
    time::Instant,
};
use tauri::Webview;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use uuid::Uuid;

const LIMIT: usize = 32 << 20;
const ARCHIVE_LIMIT: usize = 64 << 20;
const MAX_ARCHIVE_ENTRIES: usize = 2000;
const INVALID: &str = "无法核对所选项目、文件或版本，请刷新项目。";
const PENDING: &str = "未取得完整上传回执。请先刷新项目文件，核对后再决定是否重新上传。";
const IO_ERROR: &str = "本机文件读写失败，请检查文件和目标目录。";
const DENIED: &str = "当前账号没有此项目的文件传输权限。";

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Request {
    Options { project: String },
    Upload { project: String },
    Download { project: String, file: String },
    DownloadArchive { project: String },
    DownloadProjectToLocal { project: String },
}

#[derive(Deserialize)]
struct Project {
    id: i64,
    project_name: String,
    can_update: bool,
}

#[derive(Deserialize)]
struct Meta {
    id: i64,
    project_id: i64,
    file_name: String,
    version_no: u32,
    is_binary: u8,
    sha256_hash: String,
}

#[derive(Deserialize)]
struct Uploaded {
    file_id: i64,
    version_no: u32,
    quarantined: bool,
}

fn number(raw: &str) -> Result<i64, String> {
    raw.parse::<i64>()
        .ok()
        .filter(|n| *n > 0 && n.to_string() == raw)
        .ok_or_else(|| INVALID.into())
}
fn file_name(name: &str) -> Result<&str, String> {
    if name.is_empty()
        || name == "."
        || name == ".."
        || name.chars().count() > 255
        || name.chars().any(|c| {
            c.is_control()
                || matches!(c,'/'|'\\'|'"'|':'|'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
        })
    {
        return Err("请选择名称中没有路径符或控制字符的文件。".into());
    }
    Ok(name)
}
fn read_selected(path: &Path) -> Result<(String, Vec<u8>), String> {
    let name = file_name(path.file_name().and_then(|s| s.to_str()).ok_or(IO_ERROR)?)?.to_owned();
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x00200000); // FILE_FLAG_OPEN_REPARSE_POINT
    }
    let source = options.open(path).map_err(|_| IO_ERROR)?;
    let stat = source.metadata().map_err(|_| IO_ERROR)?;
    if !stat.is_file() || stat.len() > LIMIT as u64 {
        return Err("请选择不超过 32 MiB 的普通文件。".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if stat.file_attributes() & 0x400 != 0 {
            return Err(IO_ERROR.into());
        }
    }
    let mut bytes = Vec::with_capacity(stat.len() as usize);
    source
        .take(LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| IO_ERROR)?;
    if bytes.len() as u64 != stat.len() {
        return Err("文件读取期间发生变化，请重选。".into());
    }
    Ok((name, bytes))
}

async fn meta(a: &DesktopAccount, s: &str, project: i64, file: i64) -> Result<Meta, String> {
    let row: Meta = a
        .authorized(
            s,
            Method::GET,
            &format!("/api/code-files/{file}/meta"),
            None,
            64 << 10,
        )
        .await?;
    if row.id != file
        || row.project_id != project
        || row.version_no == 0
        || row.is_binary > 1
        || row.sha256_hash.len() != 64
        || !row.sha256_hash.bytes().all(|c| c.is_ascii_hexdigit())
    {
        return Err(INVALID.into());
    }
    file_name(&row.file_name)?;
    Ok(row)
}
fn origin(a: &DesktopAccount) -> &str {
    #[cfg(test)]
    if let Some(url) = a.test_origin.as_deref() {
        return url;
    }
    let _ = a;
    ORIGIN
}
fn form(project: i64, name: &str, bytes: Vec<u8>) -> Result<(String, Vec<u8>), String> {
    file_name(name)?;
    let b = format!("prism-{}", Uuid::new_v4());
    let mut body=format!("--{b}\r\nContent-Disposition: form-data; name=\"project_id\"\r\n\r\n{project}\r\n--{b}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\nContent-Type: application/octet-stream\r\n\r\n").into_bytes();
    body.extend(bytes);
    body.extend_from_slice(format!("\r\n--{b}--\r\n").as_bytes());
    Ok((format!("multipart/form-data; boundary={b}"), body))
}
async fn post(
    a: &DesktopAccount,
    s: &str,
    p: i64,
    name: &str,
    bytes: Vec<u8>,
) -> Result<Value, String> {
    let path = "/api/code-files/upload";
    let (mime, body) = form(p, name, bytes)?;
    let req = a
        .client()?
        .post(format!("{}{path}", origin(a)))
        .header(header::AUTHORIZATION, a.proof(s).await?)
        .header(header::CONTENT_TYPE, mime)
        .body(body);
    let reply = DesktopAccount::response::<Uploaded>(req, path, 64 << 10).await;
    a.proof(s).await?;
    let ack = match reply {
        Ok(v) => v,
        Err(e) if e.invalidates => {
            a.forget(s).await;
            return Err(EXPIRED.into());
        }
        Err(e) if e.status.is_client_error() => return Err(e.message),
        Err(_) => return Err(PENDING.into()),
    };
    if ack.quarantined {
        return Ok(json!({"status":"quarantined"}));
    }
    if ack.file_id <= 0 || ack.version_no == 0 {
        return Err(PENDING.into());
    }
    let row = meta(a, s, p, ack.file_id).await.map_err(|_| PENDING)?;
    if row.version_no != ack.version_no {
        return Err(PENDING.into());
    }
    Ok(
        json!({"status":"uploaded","file":row.id.to_string(),"name":row.file_name,"version":row.version_no}),
    )
}
fn save_download(path: &Path, bytes: &[u8]) -> Result<tempfile::NamedTempFile, String> {
    if !path.is_absolute() || path.file_name().is_none() {
        return Err(IO_ERROR.into());
    }
    let mut stage =
        tempfile::NamedTempFile::new_in(path.parent().ok_or(IO_ERROR)?).map_err(|_| IO_ERROR)?;
    stage
        .write_all(bytes)
        .and_then(|_| stage.as_file().sync_all())
        .map_err(|_| IO_ERROR)?;
    Ok(stage)
}
async fn download(a: &DesktopAccount, s: &str, m: &Meta) -> Result<Vec<u8>, String> {
    let representation = if m.is_binary == 1 { "original" } else { "utf8" };
    let path=format!("/api/code-files/{}/download?representation={representation}&project_id={}&expected_version={}",m.id,m.project_id,m.version_no);
    let mut res = a
        .client()?
        .get(format!("{}{path}", origin(a)))
        .header(header::AUTHORIZATION, a.proof(s).await?)
        .send()
        .await
        .map_err(|_| "下载连接失败。")?;
    match res.status() {
        StatusCode::OK => {}
        StatusCode::UNAUTHORIZED => {
            a.forget(s).await;
            return Err(EXPIRED.into());
        }
        StatusCode::FORBIDDEN => return Err(DENIED.into()),
        _ => return Err(INVALID.into()),
    }
    if res
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|h| h.to_str().ok())
        .and_then(|s| s.split(';').next())
        != Some("application/octet-stream")
    {
        return Err("服务端没有返回文件内容。".into());
    }
    if res.content_length().is_some_and(|n| n > LIMIT as u64) {
        return Err("文件超过 32 MiB。".into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|_| "文件下载中断。")? {
        if chunk.len() > LIMIT - bytes.len() {
            return Err("文件超过 32 MiB。".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    a.proof(s).await?;
    if hex::encode(Sha256::digest(&bytes)) != m.sha256_hash.to_ascii_lowercase() {
        return Err("内容摘要已变化，请刷新文件后重新下载。".into());
    }
    Ok(bytes)
}
fn safe_folder_name(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .map(|c| {
            if c.is_control()
                || matches!(c, '/' | '\\' | '"' | ':' | '*' | '?' | '<' | '>' | '|' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
            {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches(|c: char| c == '.' || c == '_' || c.is_whitespace());
    let truncated: String = trimmed.chars().take(80).collect();
    if truncated.is_empty() || truncated == "." || truncated == ".." {
        "prism-project".into()
    } else {
        truncated
    }
}
fn valid_zip_entry_name(name: &str) -> bool {
    if name.is_empty() || name.starts_with('/') || name.starts_with('\\') || name.contains('\\') || name.contains(':') {
        return false;
    }
    if name.chars().any(|c| c.is_control() || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')) {
        return false;
    }
    let normalized = name.strip_suffix('/').unwrap_or(name);
    if normalized.is_empty() {
        return false;
    }
    normalized.split('/').all(|seg| !seg.is_empty() && seg != "." && seg != "..")
}
fn validate_zip_archive(bytes: &[u8]) -> Result<usize, String> {
    if bytes.len() < 22 || bytes.len() > ARCHIVE_LIMIT {
        return Err("项目源码压缩包无效或超过 64 MiB。".into());
    }
    let min_eocd = bytes.len().saturating_sub(22 + 65535);
    let mut eocd_pos = None;
    let mut i = bytes.len() - 22;
    loop {
        if bytes[i..i + 4] == [0x50, 0x4b, 0x05, 0x06] {
            let comment_len = u16::from_le_bytes([bytes[i + 20], bytes[i + 21]]) as usize;
            if i + 22 + comment_len == bytes.len() {
                eocd_pos = Some(i);
                break;
            }
        }
        if i <= min_eocd {
            break;
        }
        i -= 1;
    }
    let eocd = eocd_pos.ok_or_else(|| "压缩包目录头损坏，已拒绝解压。".to_string())?;
    let total_entries = u16::from_le_bytes([bytes[eocd + 10], bytes[eocd + 11]]) as usize;
    let cd_size = u32::from_le_bytes([bytes[eocd + 12], bytes[eocd + 13], bytes[eocd + 14], bytes[eocd + 15]]) as usize;
    let cd_offset = u32::from_le_bytes([bytes[eocd + 16], bytes[eocd + 17], bytes[eocd + 18], bytes[eocd + 19]]) as usize;
    if total_entries > MAX_ARCHIVE_ENTRIES || cd_offset == u32::MAX as usize || cd_size == u32::MAX as usize {
        return Err("压缩包条目数量或格式超出安全限制。".into());
    }
    if cd_offset.checked_add(cd_size).is_none_or(|end| end > eocd) {
        return Err("压缩包索引越界，已拒绝解压。".into());
    }
    let mut cursor = cd_offset;
    let cd_end = cd_offset + cd_size;
    let mut count = 0usize;
    let mut total_uncompressed = 0usize;
    while cursor < cd_end {
        if cursor + 46 > cd_end || bytes[cursor..cursor + 4] != [0x50, 0x4b, 0x01, 0x02] {
            return Err("压缩包中央目录记录无效。".into());
        }
        let uncomp = u32::from_le_bytes([bytes[cursor + 24], bytes[cursor + 25], bytes[cursor + 26], bytes[cursor + 27]]) as usize;
        let name_len = u16::from_le_bytes([bytes[cursor + 28], bytes[cursor + 29]]) as usize;
        let extra_len = u16::from_le_bytes([bytes[cursor + 30], bytes[cursor + 31]]) as usize;
        let comment_len = u16::from_le_bytes([bytes[cursor + 32], bytes[cursor + 33]]) as usize;
        let ext_attr = u32::from_le_bytes([bytes[cursor + 38], bytes[cursor + 39], bytes[cursor + 40], bytes[cursor + 41]]);
        let header_end = cursor + 46 + name_len + extra_len + comment_len;
        if header_end > cd_end {
            return Err("压缩包条目长度异常。".into());
        }
        // Reject Unix symlink mode (0120000) to prevent link traversal on extraction.
        if ((ext_attr >> 16) & 0o170000) == 0o120000 {
            return Err("压缩包内包含符号链接，已拒绝解压。".into());
        }
        let name_bytes = &bytes[cursor + 46..cursor + 46 + name_len];
        let name = std::str::from_utf8(name_bytes).map_err(|_| "压缩包文件名包含非法编码。".to_string())?;
        if !valid_zip_entry_name(name) {
            return Err("压缩包包含非法相对路径，已拒绝解压。".into());
        }
        total_uncompressed = total_uncompressed
            .checked_add(uncomp)
            .filter(|&sum| sum <= ARCHIVE_LIMIT)
            .ok_or_else(|| "压缩包解压总大小超过 64 MiB 限制。".to_string())?;
        count += 1;
        if count > MAX_ARCHIVE_ENTRIES {
            return Err("压缩包文件数量超过安全限制。".into());
        }
        cursor = header_end;
    }
    if count == 0 || count != total_entries {
        return Err("压缩包为空或条目计数不一致。".into());
    }
    Ok(count)
}
fn create_unique_project_dir(parent: &Path, project_name: &str) -> Result<(PathBuf, String), String> {
    if !parent.is_dir() {
        return Err(IO_ERROR.into());
    }
    let base = safe_folder_name(project_name);
    for idx in 1..=99u32 {
        let folder = if idx == 1 { base.clone() } else { format!("{base}-{idx}") };
        let candidate = parent.join(&folder);
        match std::fs::create_dir(&candidate) {
            Ok(()) => return Ok((candidate, folder)),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(_) => return Err(IO_ERROR.into()),
        }
    }
    Err("目标目录同名项目文件夹过多，请清理后重试。".into())
}
fn extract_verified_zip(dest_dir: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut tmp = tempfile::NamedTempFile::new().map_err(|_| IO_ERROR)?;
    tmp.write_all(bytes)
        .and_then(|_| tmp.as_file().sync_all())
        .map_err(|_| IO_ERROR)?;
    #[cfg(target_os = "macos")]
    let status = Command::new("/usr/bin/ditto")
        .arg("-x")
        .arg("-k")
        .arg(tmp.path())
        .arg(dest_dir)
        .status()
        .map_err(|_| "无法启动本机解压程序。".to_string())?;
    #[cfg(not(target_os = "macos"))]
    let status = Command::new("/usr/bin/unzip")
        .arg("-q")
        .arg("-o")
        .arg(tmp.path())
        .arg("-d")
        .arg(dest_dir)
        .status()
        .map_err(|_| "无法启动本机解压程序。".to_string())?;
    if !status.success() {
        return Err("解压项目源码失败，请检查磁盘权限与可用空间。".into());
    }
    Ok(())
}
async fn download_archive(a: &DesktopAccount, s: &str, project_id: i64) -> Result<(Vec<u8>, String), String> {
    let path = format!("/api/projects/{project_id}/source-archive");
    let mut res = a
        .client()?
        .get(format!("{}{path}", origin(a)))
        .header(header::AUTHORIZATION, a.proof(s).await?)
        .send()
        .await
        .map_err(|_| "项目压缩包下载连接失败。")?;
    match res.status() {
        StatusCode::OK => {}
        StatusCode::UNAUTHORIZED => {
            a.forget(s).await;
            return Err(EXPIRED.into());
        }
        StatusCode::FORBIDDEN => return Err(DENIED.into()),
        _ => return Err("当前项目暂无可下载的源码归档或权限不足。".into()),
    }
    let content_type = res
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|h| h.to_str().ok())
        .and_then(|v| v.split(';').next())
        .unwrap_or("");
    if !matches!(content_type, "application/zip" | "application/octet-stream" | "application/x-zip-compressed") {
        return Err("服务端未返回有效项目压缩包。".into());
    }
    if res.content_length().is_some_and(|n| n > ARCHIVE_LIMIT as u64) {
        return Err("项目压缩包超过 64 MiB 限制。".into());
    }
    let expected_sha = res
        .headers()
        .get("X-Prism-Source-SHA256")
        .and_then(|h| h.to_str().ok())
        .map(|v| v.trim().to_ascii_lowercase())
        .filter(|v| v.len() == 64 && v.bytes().all(|b| b.is_ascii_hexdigit()));
    let mut bytes = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|_| "项目压缩包下载中断。")? {
        if chunk.len() > ARCHIVE_LIMIT - bytes.len() {
            return Err("项目压缩包超过 64 MiB 限制。".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    a.proof(s).await?;
    let actual_sha = hex::encode(Sha256::digest(&bytes));
    if let Some(expected) = expected_sha {
        if actual_sha != expected {
            return Err("项目压缩包摘要校验失败，请刷新重试。".into());
        }
    }
    Ok((bytes, actual_sha))
}
impl Request {
    pub(crate) async fn execute(
        self,
        w: &Webview,
        a: &DesktopAccount,
        workspace: &WorkspaceState,
        s: &str,
    ) -> Result<Value, String> {
        require_workspace(w)?;
        let p = number(match &self {
            Self::Options { project }
            | Self::Upload { project }
            | Self::Download { project, .. }
            | Self::DownloadArchive { project }
            | Self::DownloadProjectToLocal { project } => project,
        })?;
        let rights = access(a, s).await?;
        let row: Project = a
            .authorized(s, Method::GET, &format!("/api/projects/{p}"), None, 1 << 20)
            .await?;
        if row.id != p {
            return Err(INVALID.into());
        }
        let upload = row.can_update && rights.permits_section("/projects", "file:upload");
        let can_download = rights.permits_section("/projects", "file:download");
        match self {
            Self::Options { .. } => {
                Ok(json!({"upload":upload,"download":can_download,"name":row.project_name}))
            }
            Self::Upload { .. } if upload => {
                let view = w.clone();
                let selected =
                    tauri::async_runtime::spawn_blocking(move || -> Result<_, String> {
                        let path = view
                            .dialog()
                            .file()
                            .set_parent(&view.window())
                            .set_title("选择上传到项目的文件")
                            .blocking_pick_file();
                        let Some(path) = path else {
                            return Ok(None);
                        };
                        let path = path.into_path().map_err(|_| IO_ERROR)?;
                        let (name, bytes) = read_selected(&path)?;
                        let choice = view
                            .dialog()
                            .message(format!(
                                "将「{name}」上传到「{}」(#{p})？\n文件大小 {} 字节。",
                                row.project_name,
                                bytes.len()
                            ))
                            .title("确认上传")
                            .parent(&view.window())
                            .buttons(MessageDialogButtons::OkCancelCustom(
                                "上传文件".into(),
                                "取消".into(),
                            ))
                            .blocking_show();
                        Ok(choice.then_some((name, bytes)))
                    })
                    .await
                    .map_err(|_| IO_ERROR)??;
                let Some((name, bytes)) = selected else {
                    return Ok(json!({"status":"cancelled"}));
                };
                require_workspace(w)?;
                post(a, s, p, &name, bytes).await
            }
            Self::Download { file, .. } if can_download => {
                let m = meta(a, s, p, number(&file)?).await?;
                let view = w.clone();
                let name = m.file_name.clone();
                let path = tauri::async_runtime::spawn_blocking(move || {
                    view.dialog()
                        .file()
                        .set_parent(&view.window())
                        .set_title("保存项目文件副本")
                        .set_file_name(name)
                        .blocking_save_file()
                })
                .await
                .map_err(|_| IO_ERROR)?;
                let Some(path) = path else {
                    return Ok(json!({"status":"cancelled"}));
                };
                let path: PathBuf = path.into_path().map_err(|_| IO_ERROR)?;
                require_workspace(w)?;
                let bytes = download(a, s, &m).await?;
                let dest = path.clone();
                let stage =
                    tauri::async_runtime::spawn_blocking(move || save_download(&dest, &bytes))
                        .await
                        .map_err(|_| IO_ERROR)??;
                require_workspace(w)?;
                let guard = a.state.lock().await;
                if !guard
                    .as_ref()
                    .is_some_and(|i| i.scope.to_string() == s && i.expires > Instant::now())
                {
                    return Err(EXPIRED.into());
                }
                stage.persist_noclobber(path).map_err(|e| {
                    if e.error.kind() == std::io::ErrorKind::AlreadyExists {
                        "文件已存在，请另选名称。"
                    } else {
                        IO_ERROR
                    }
                })?;
                Ok(json!({"status":"saved"}))
            }
            Self::DownloadArchive { .. } if can_download => {
                let archive_name = format!("{}.zip", safe_folder_name(&row.project_name));
                let view = w.clone();
                let path = tauri::async_runtime::spawn_blocking(move || {
                    view.dialog()
                        .file()
                        .set_parent(&view.window())
                        .set_title("保存云端项目源码包 (.zip)")
                        .set_file_name(archive_name)
                        .blocking_save_file()
                })
                .await
                .map_err(|_| IO_ERROR)?;
                let Some(path) = path else {
                    return Ok(json!({"status":"cancelled"}));
                };
                let path: PathBuf = path.into_path().map_err(|_| IO_ERROR)?;
                require_workspace(w)?;
                let (bytes, sha256) = download_archive(a, s, p).await?;
                let _entries = validate_zip_archive(&bytes)?;
                let byte_len = bytes.len();
                let dest = path.clone();
                let stage =
                    tauri::async_runtime::spawn_blocking(move || save_download(&dest, &bytes))
                        .await
                        .map_err(|_| IO_ERROR)??;
                require_workspace(w)?;
                let guard = a.state.lock().await;
                if !guard
                    .as_ref()
                    .is_some_and(|i| i.scope.to_string() == s && i.expires > Instant::now())
                {
                    return Err(EXPIRED.into());
                }
                let filename = path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("project.zip")
                    .to_owned();
                stage.persist_noclobber(path).map_err(|e| {
                    if e.error.kind() == std::io::ErrorKind::AlreadyExists {
                        "文件已存在，请另选名称。"
                    } else {
                        IO_ERROR
                    }
                })?;
                Ok(json!({"status":"saved","filename":filename,"bytes":byte_len,"sha256":sha256}))
            }
            Self::DownloadProjectToLocal { .. } if can_download => {
                let view = w.clone();
                let picked = tauri::async_runtime::spawn_blocking(move || {
                    view.dialog()
                        .file()
                        .set_parent(&view.window())
                        .set_title("选择云端项目解压并打开的本地目录")
                        .set_can_create_directories(true)
                        .blocking_pick_folder()
                })
                .await
                .map_err(|_| IO_ERROR)?;
                let Some(picked) = picked else {
                    return Ok(json!({"status":"cancelled"}));
                };
                let parent_dir: PathBuf = picked.into_path().map_err(|_| IO_ERROR)?;
                require_workspace(w)?;
                let (bytes, _sha256) = download_archive(a, s, p).await?;
                let file_count = validate_zip_archive(&bytes)?;
                require_workspace(w)?;
                {
                    let guard = a.state.lock().await;
                    if !guard
                        .as_ref()
                        .is_some_and(|i| i.scope.to_string() == s && i.expires > Instant::now())
                    {
                        return Err(EXPIRED.into());
                    }
                }
                let project_title = row.project_name.clone();
                let (dest_dir, folder) = tauri::async_runtime::spawn_blocking(move || -> Result<(PathBuf, String), String> {
                    let (dir, folder_name) = create_unique_project_dir(&parent_dir, &project_title)?;
                    if let Err(err) = extract_verified_zip(&dir, &bytes) {
                        let _ = std::fs::remove_dir_all(&dir);
                        return Err(err);
                    }
                    Ok((dir, folder_name))
                })
                .await
                .map_err(|_| IO_ERROR)??;
                require_workspace(w)?;
                let chosen = bind_local_workspace(w, workspace, &dest_dir)?;
                Ok(json!({
                    "status":"opened",
                    "label":chosen.label,
                    "resume":chosen.resume,
                    "file_count":file_count,
                    "folder":folder,
                }))
            }
            _ => Err(DENIED.into()),
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn build_synthetic_zip(entries: &[(&str, u32, &[u8])]) -> Vec<u8> {
        let mut out = Vec::new();
        let mut central = Vec::new();
        for (name, ext_attr, body) in entries {
            let offset = out.len() as u32;
            let name_b = name.as_bytes();
            let crc = 0u32;
            let size = body.len() as u32;
            out.extend_from_slice(&[0x50, 0x4b, 0x03, 0x04]);
            out.extend_from_slice(&20u16.to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(&crc.to_le_bytes());
            out.extend_from_slice(&size.to_le_bytes());
            out.extend_from_slice(&size.to_le_bytes());
            out.extend_from_slice(&(name_b.len() as u16).to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(name_b);
            out.extend_from_slice(body);

            central.extend_from_slice(&[0x50, 0x4b, 0x01, 0x02]);
            central.extend_from_slice(&0x031eu16.to_le_bytes());
            central.extend_from_slice(&20u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&crc.to_le_bytes());
            central.extend_from_slice(&size.to_le_bytes());
            central.extend_from_slice(&size.to_le_bytes());
            central.extend_from_slice(&(name_b.len() as u16).to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&ext_attr.to_le_bytes());
            central.extend_from_slice(&offset.to_le_bytes());
            central.extend_from_slice(name_b);
        }
        let cd_offset = out.len() as u32;
        let cd_size = central.len() as u32;
        out.extend_from_slice(&central);
        out.extend_from_slice(&[0x50, 0x4b, 0x05, 0x06]);
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        out.extend_from_slice(&cd_size.to_le_bytes());
        out.extend_from_slice(&cd_offset.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out
    }
    #[test]
    fn zip_validator_accepts_safe_entries_and_rejects_traversal_and_symlinks() {
        let valid = build_synthetic_zip(&[("src/main.rs", 0o100644 << 16, b"fn main() {}")]);
        assert_eq!(validate_zip_archive(&valid).unwrap(), 1);
        for bad in ["../escape.txt", "/abs/path.txt", "a\\b.txt", "C:drive.txt", "sub/../top.rs"] {
            let zip = build_synthetic_zip(&[(bad, 0o100644 << 16, b"x")]);
            assert!(validate_zip_archive(&zip).is_err(), "should reject {bad}");
        }
        let symlink_zip = build_synthetic_zip(&[("sym", 0o120777 << 16, b"/etc/passwd")]);
        assert!(validate_zip_archive(&symlink_zip).is_err());
        assert_eq!(safe_folder_name(" ../Prism*Core:v1 "), "Prism_Core_v1");
    }
    #[test]
    fn selected_files_cannot_change_form_headers_or_paths() {
        for s in ["a/b", "../x", "a\r\nx", "a\"b", "a\\b", "..", "a\u{202e}rs"] {
            assert!(form(2, s, vec![]).is_err());
        }
        assert_eq!(number("0002").is_err(), true);
        let (_, raw) = form(9, "示例.rs", vec![0, 255]).unwrap();
        assert!(raw.windows(2).any(|p| p == [0, 255]));
        assert!(serde_json::from_value::<Request>(
            json!({"action":"upload","project":"2","path":"/tmp/unknown"})
        )
        .is_err());
    }
    #[test]
    fn save_preserves_destination_and_rejects_symbolic_source() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("source.txt");
        std::fs::write(&file, b"before").unwrap();
        let tmp = save_download(&file, b"after").unwrap();
        assert!(tmp.persist_noclobber(&file).is_err());
        assert_eq!(std::fs::read(&file).unwrap(), b"before");
        assert_eq!(read_selected(&file).unwrap().1, b"before");
        #[cfg(unix)]
        {
            let link = dir.path().join("link");
            std::os::unix::fs::symlink(&file, &link).unwrap();
            assert!(read_selected(&link).is_err());
        }
    }
}
