use super::{DesktopAccount, EXPIRED, INVALID, ORIGIN, UNAVAILABLE};
use crate::desktop_enterprise_workspace::{companies, key};
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{header, Method, StatusCode, Url};
use serde::Deserialize;
use serde_json::{json, Value};
use std::io::Write;
use tauri_plugin_dialog::DialogExt;
use uuid::Uuid;

const MAX_FILE: usize = 8 * 1024 * 1024;
const JSON_LIMIT: usize = 2 * 1024 * 1024;
const NO_ACCESS: &str = "当前账号没有此企业的知识库权限。";
const VERIFY: &str = "写入已受理，回读尚未确认。请刷新知识库。";

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Request {
    Companies,
    Entries {
        enterprise: String,
        query: String,
        before: Option<String>,
    },
    Entry {
        enterprise: String,
        id: String,
    },
    Create {
        enterprise: String,
        title: String,
        content: String,
        key: Uuid,
    },
    Update {
        enterprise: String,
        id: String,
        version: u32,
        title: String,
        content: String,
    },
    Delete {
        enterprise: String,
        id: String,
        version: u32,
    },
    Attachments {
        enterprise: String,
        query: String,
        before: Option<String>,
    },
    Upload {
        enterprise: String,
        filename: String,
        encoded: String,
        key: Uuid,
    },
    Download {
        enterprise: String,
        id: String,
        filename: String,
    },
    RemoveAttachment {
        enterprise: String,
        id: String,
        version: u32,
    },
}

fn file_name(s: &str) -> Result<&str, String> {
    if s.is_empty()
        || s.chars().count() > 255
        || s.starts_with('.')
        || s.chars()
            .any(|c| c.is_control() || matches!(c, '/' | '\\' | '"' | ':'))
    {
        return Err("附件名称不合法。".into());
    }
    let ext = s.rsplit_once('.').map(|(_, e)| e.to_lowercase());
    if !matches!(ext.as_deref(), Some("pdf" | "docx" | "md" | "txt")) {
        return Err("请选择 PDF、DOCX、Markdown 或文本文件。".into());
    }
    Ok(s)
}
fn check_text(title: &str, content: &str) -> Result<(), String> {
    if title.trim().is_empty()
        || title.chars().count() > 200
        || content.trim().is_empty()
        || content.chars().count() > 50000
    {
        Err("请核对标题和正文长度。".into())
    } else {
        Ok(())
    }
}
fn page(
    base: &str,
    attachments: bool,
    query: &str,
    before: Option<&str>,
) -> Result<String, String> {
    let q = query.trim();
    if q.chars().count() > 100 {
        return Err("搜索词最多 100 字。".into());
    }
    let path = match (attachments, q.is_empty()) {
        (true, true) => "attachments",
        (true, false) => "attachments/search",
        (false, true) => "entries",
        (false, false) => "search",
    };
    let mut u = Url::parse("https://localhost").map_err(|_| INVALID)?;
    u.set_path(&format!("{base}/{path}"));
    {
        let mut pairs = u.query_pairs_mut();
        pairs.append_pair(
            "limit",
            if attachments && !q.is_empty() {
                "5"
            } else {
                "30"
            },
        );
        if !q.is_empty() {
            pairs.append_pair("q", q);
        }
        if let Some(id) = before {
            key(id)?;
            pairs.append_pair("before_id", id);
        }
    }
    Ok(format!("{}?{}", u.path(), u.query().unwrap_or_default()))
}
fn version(v: u32) -> Result<u32, String> {
    if v == 0 {
        Err(INVALID.into())
    } else {
        Ok(v)
    }
}
fn public_row(mut row: Value, enterprise: i64, hit: bool) -> Result<Value, String> {
    if !hit && row["enterprise_id"].as_i64() != Some(enterprise) {
        return Err(INVALID.into());
    }
    let id = if hit { "attachment_id" } else { "id" };
    if row[id].as_i64().filter(|n| *n > 0).is_none()
        || row["version"].as_u64().filter(|n| *n > 0).is_none()
    {
        return Err(INVALID.into());
    }
    for field in [
        "id",
        "enterprise_id",
        "author_id",
        "updated_by",
        "attachment_id",
    ] {
        if let Some(value) = row.get_mut(field) {
            let n = value.as_i64().filter(|n| *n > 0).ok_or(INVALID)?;
            *value = json!(n.to_string());
        }
    }
    Ok(row)
}
async fn get(account: &DesktopAccount, scope: &str, url: &str) -> Result<Value, String> {
    account
        .authorized(scope, Method::GET, url, None, JSON_LIMIT)
        .await
}
async fn entry(
    account: &DesktopAccount,
    scope: &str,
    base: &str,
    org: i64,
    id: i64,
) -> Result<Value, String> {
    let raw = get(account, scope, &format!("{base}/entries/{id}")).await?;
    if raw["id"].as_i64() != Some(id) || !raw["content"].is_string() {
        return Err(INVALID.into());
    }
    public_row(raw, org, false)
}
async fn saved(
    account: &DesktopAccount,
    scope: &str,
    base: &str,
    org: i64,
    receipt: Value,
) -> Result<Value, String> {
    let id = receipt["id"].as_i64().filter(|i| *i > 0).ok_or(INVALID)?;
    let receipt = public_row(receipt, org, false)?;
    let now = entry(account, scope, base, org, id).await.map_err(|e| {
        if e == EXPIRED {
            e
        } else {
            VERIFY.into()
        }
    })?;
    if receipt["version"] != now["version"]
        || receipt["title"] != now["title"]
        || receipt["content"] != now["content"]
    {
        return Err("条目在提交后发生变化，请重新打开。".into());
    }
    Ok(now)
}
fn origin(a: &DesktopAccount) -> &str {
    #[cfg(test)]
    if let Some(origin) = a.test_origin.as_deref() {
        return origin;
    }
    let _ = a;
    ORIGIN
}
async fn upload(
    a: &DesktopAccount,
    scope: &str,
    base: &str,
    name: &str,
    encoded: String,
    k: Uuid,
) -> Result<Value, String> {
    let name = file_name(name)?;
    if encoded.len() > MAX_FILE.div_ceil(3) * 4 {
        return Err("附件上限为 8 MB。".into());
    }
    let bytes = STANDARD.decode(encoded).map_err(|_| "附件编码无效。")?;
    if bytes.is_empty() || bytes.len() > MAX_FILE {
        return Err("请选择不超过 8 MB 的非空附件。".into());
    }
    let token = a.proof(scope).await?;
    let b = format!("prism-{}", Uuid::new_v4());
    let mut body=format!("--{b}\r\nContent-Disposition: form-data; name=\"client_request_id\"\r\n\r\n{k}\r\n--{b}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\nContent-Type: application/octet-stream\r\n\r\n").into_bytes();
    body.extend(bytes);
    body.extend_from_slice(format!("\r\n--{b}--\r\n").as_bytes());
    let path = format!("{base}/attachments");
    let request = a
        .client()?
        .post(format!("{}{path}", origin(a)))
        .header(header::AUTHORIZATION, token)
        .header(
            header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={b}"),
        )
        .body(body);
    let response = DesktopAccount::response(request, &path, JSON_LIMIT).await;
    a.proof(scope).await?;
    match response {
        Ok(row) => Ok(row),
        Err(e) if e.invalidates => {
            a.forget(scope).await;
            Err(EXPIRED.into())
        }
        Err(e) => Err(e.message),
    }
}
async fn download(
    a: &DesktopAccount,
    scope: &str,
    path: &str,
    name: &str,
    size: u64,
    w: &tauri::Webview,
) -> Result<Value, String> {
    let name = file_name(name)?.to_owned();
    let win = w.clone();
    let dest = tauri::async_runtime::spawn_blocking(move || {
        win.dialog()
            .file()
            .set_parent(&win.window())
            .set_title("保存企业知识附件")
            .set_file_name(name)
            .blocking_save_file()
    })
    .await
    .map_err(|_| "无法打开保存窗口。")?;
    let Some(dest) = dest else {
        return Ok(json!({"saved": false}));
    };
    let dest = dest.into_path().map_err(|_| "请选择本机路径。")?;
    let directory = dest
        .parent()
        .filter(|p| p.is_absolute())
        .ok_or("请选择本机路径。")?;
    let mut file = tempfile::NamedTempFile::new_in(directory).map_err(|_| "无法创建保存文件。")?;
    let token = a.proof(scope).await?;
    let mut r = a
        .client()?
        .get(format!("{}{path}", origin(a)))
        .header(header::AUTHORIZATION, token)
        .send()
        .await
        .map_err(|_| UNAVAILABLE)?;
    a.proof(scope).await?;
    if r.status() == StatusCode::UNAUTHORIZED {
        a.forget(scope).await;
        return Err(EXPIRED.into());
    }
    if r.status() != StatusCode::OK
        || r.headers()
            .get(header::CONTENT_TYPE)
            .and_then(|h| h.to_str().ok())
            .map(|s| s.split(';').next())
            != Some(Some("application/octet-stream"))
    {
        return Err("附件不存在或当前账号无权下载。".into());
    }
    let mut length = 0;
    while let Some(chunk) = r.chunk().await.map_err(|_| UNAVAILABLE)? {
        length += chunk.len();
        if length > MAX_FILE {
            return Err("附件超过大小限制。".into());
        }
        file.write_all(&chunk).map_err(|_| "附件写入失败。")?;
    }
    if length == 0 || length as u64 != size {
        return Err("附件内容长度未能核对。".into());
    }
    file.as_file().sync_all().map_err(|_| "附件写入失败。")?;
    let _guard = a.identity_gate.lock().await;
    a.proof(scope).await?;
    file.persist_noclobber(dest)
        .map_err(|_| "保存失败。请选择尚不存在的文件名。")?;
    Ok(json!({"saved":true}))
}
impl Request {
    pub(crate) async fn execute(
        self,
        a: &DesktopAccount,
        scope: &str,
        window: &tauri::Webview,
    ) -> Result<Value, String> {
        use Request::*;
        let all = companies(a, scope).await?;
        let (id, write) = match &self {
            Companies => {
                return Ok(json!(all
                    .into_iter()
                    .filter(|c| c.status == "active")
                    .collect::<Vec<_>>()))
            }
            Entries { enterprise, .. }
            | Entry { enterprise, .. }
            | Attachments { enterprise, .. }
            | Download { enterprise, .. } => (key(enterprise)?, false),
            Create { enterprise, .. }
            | Update { enterprise, .. }
            | Delete { enterprise, .. }
            | Upload { enterprise, .. }
            | RemoveAttachment { enterprise, .. } => (key(enterprise)?, true),
        };
        let role = all
            .iter()
            .find(|c| c.id == id && c.status == "active")
            .ok_or(NO_ACCESS)?
            .role
            .as_str();
        if write && !matches!(role, "owner" | "admin") {
            return Err(NO_ACCESS.into());
        }
        let base = format!("/api/enterprises/{id}/knowledge");
        let attachment = matches!(&self, Attachments { .. });
        match self {
            Companies => unreachable!(),
            Entries { query, before, .. } | Attachments { query, before, .. } => {
                let path = page(&base, attachment, &query, before.as_deref())?;
                let result = get(a, scope, &path).await?;
                let rows = result["items"].as_array().ok_or(INVALID)?;
                if rows.len() > 30 {
                    return Err(INVALID.into());
                }
                let hit = attachment && !query.trim().is_empty();
                let items = rows
                    .iter()
                    .cloned()
                    .map(|row| public_row(row, id, hit))
                    .collect::<Result<Vec<_>, _>>()?;
                Ok(
                    json!({"items":items,"more":!hit && rows.len()==30,"can_manage":matches!(role,"owner"|"admin")}),
                )
            }
            Entry { id: entry_id, .. } => entry(a, scope, &base, id, key(&entry_id)?).await,
            Create {
                title,
                content,
                key: k,
                ..
            } => {
                check_text(&title, &content)?;
                let row = a
                    .authorized(
                        scope,
                        Method::POST,
                        &format!("{base}/entries"),
                        Some(json!({"title":title,"content":content,"client_request_id":k})),
                        JSON_LIMIT,
                    )
                    .await?;
                saved(a, scope, &base, id, row).await
            }
            Update {
                id: entry_id,
                version: v,
                title,
                content,
                ..
            } => {
                check_text(&title, &content)?;
                let n = key(&entry_id)?;
                let row: Value = a
                    .authorized(
                        scope,
                        Method::PUT,
                        &format!("{base}/entries/{n}"),
                        Some(
                            json!({"title":title,"content":content,"expected_version":version(v)?}),
                        ),
                        JSON_LIMIT,
                    )
                    .await?;
                if row["id"].as_i64() != Some(n) {
                    return Err(INVALID.into());
                }
                saved(a, scope, &base, id, row).await
            }
            Delete {
                id: entry_id,
                version: v,
                ..
            } => {
                let n = key(&entry_id)?;
                let url = format!("{base}/entries/{n}");
                a.authorized::<Value>(
                    scope,
                    Method::DELETE,
                    &format!("{url}?expected_version={}", version(v)?),
                    None,
                    JSON_LIMIT,
                )
                .await?;
                match a
                    .authorized_status::<Value>(scope, Method::GET, &url, None, JSON_LIMIT)
                    .await
                {
                    Err((StatusCode::NOT_FOUND, _)) => Ok(json!({"removed":true})),
                    Err((_, e)) => Err(e),
                    Ok(_) => Err(VERIFY.into()),
                }
            }
            Upload {
                filename,
                encoded,
                key: k,
                ..
            } => {
                let row = upload(a, scope, &base, &filename, encoded, k).await?;
                let n = row["id"].as_i64().filter(|n| *n > 0).ok_or(INVALID)?;
                let row = public_row(row, id, false)?;
                let next = n.checked_add(1).ok_or(INVALID)?;
                let data = get(
                    a,
                    scope,
                    &format!("{base}/attachments?before_id={next}&limit=1"),
                )
                .await?;
                let actual = data["items"]
                    .as_array()
                    .and_then(|rows| rows.first())
                    .ok_or(VERIFY)?;
                if actual["id"].as_i64() != Some(n) || actual["version"] != row["version"] {
                    return Err(VERIFY.into());
                }
                public_row(actual.clone(), id, false)
            }
            RemoveAttachment {
                id: n, version: v, ..
            } => {
                let n = key(&n)?;
                let next = n.checked_add(1).ok_or(INVALID)?;
                a.authorized::<Value>(
                    scope,
                    Method::DELETE,
                    &format!("{base}/attachments/{n}?expected_version={}", version(v)?),
                    None,
                    JSON_LIMIT,
                )
                .await?;
                let data = get(
                    a,
                    scope,
                    &format!("{base}/attachments?before_id={next}&limit=1"),
                )
                .await?;
                let rows = data["items"].as_array().ok_or(INVALID)?;
                if rows.iter().any(|r| r["id"].as_i64() == Some(n)) {
                    return Err(VERIFY.into());
                }
                Ok(json!({"removed":true}))
            }
            Download {
                id: n, filename, ..
            } => {
                let n = key(&n)?;
                let next = n.checked_add(1).ok_or(INVALID)?;
                let raw = get(
                    a,
                    scope,
                    &format!("{base}/attachments?before_id={next}&limit=1"),
                )
                .await?;
                let row = raw["items"]
                    .as_array()
                    .and_then(|r| r.first())
                    .ok_or("附件不存在。")?;
                if row["enterprise_id"].as_i64() != Some(id)
                    || row["id"].as_i64() != Some(n)
                    || row["file_name"].as_str() != Some(filename.as_str())
                {
                    return Err("附件信息已变化，请刷新。".into());
                }
                let size = row["file_size"]
                    .as_u64()
                    .filter(|n| *n > 0 && *n <= MAX_FILE as u64)
                    .ok_or(INVALID)?;
                download(
                    a,
                    scope,
                    &format!("{base}/attachments/{n}/download"),
                    &filename,
                    size,
                    window,
                )
                .await
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn typed_urls_preserve_company_and_query() {
        assert_eq!(
            page(
                "/api/enterprises/9/knowledge",
                false,
                "a&before_id=8",
                Some("19")
            )
            .unwrap(),
            "/api/enterprises/9/knowledge/search?limit=30&q=a%26before_id%3D8&before_id=19"
        );
        assert!(page("/api/enterprises/9/knowledge", true, "", Some("../1")).is_err());
        assert!(file_name("../秘密.pdf").is_err());
        assert!(file_name("申请.txt\r\n").is_err());
        assert_eq!(file_name("内部政策.pdf").unwrap(), "内部政策.pdf");
    }
    #[test]
    fn enterprise_response_must_match_and_preserve_identifier() {
        assert!(public_row(json!({"id":3,"enterprise_id":9,"version":1}), 8, false).is_err());
        let r = public_row(
            json!({"id":9007199254740993i64,"enterprise_id":9,"version":1}),
            9,
            false,
        )
        .unwrap();
        assert_eq!(r["id"], "9007199254740993");
        assert!(serde_json::from_value::<Request>(
            json!({"action":"entry","enterprise":"9","id":"1","url":"bad"})
        )
        .is_err());
    }
}
