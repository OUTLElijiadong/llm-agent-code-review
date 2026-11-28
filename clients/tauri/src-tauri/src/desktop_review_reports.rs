use super::{DesktopAccount, EXPIRED, ORIGIN};
use crate::{desktop_library::access, workspace_window::require_workspace};
use reqwest::{header, Method, StatusCode};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{io::Write, path::PathBuf, time::Instant};
use tauri::Webview;
use tauri_plugin_dialog::DialogExt;

const CONTENT: usize = 8 << 20;
const DOWNLOAD: usize = 32 << 20;
const INVALID: &str = "报告回执无法核对。";
const SAVE_ERROR: &str = "无法保存报告文件。";

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Request {
    Detail {
        id: String,
    },
    Issues {
        id: String,
        page: u32,
    },
    Export {
        id: String,
        format: Format,
        template: Template,
    },
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Format {
    Pdf,
    Word,
    Json,
    Html,
}

impl Format {
    fn spec(self) -> (&'static str, &'static str, &'static str) {
        match self {
            Self::Pdf => ("pdf", "pdf", "application/pdf"),
            Self::Word => (
                "word",
                "docx",
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            ),
            Self::Json => ("json", "json", "application/json"),
            Self::Html => ("html", "html", "text/html"),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Template {
    Simple,
    Detailed,
    Compliance,
}

impl Template {
    fn key(self) -> &'static str {
        match self {
            Self::Simple => "simple",
            Self::Detailed => "detailed",
            Self::Compliance => "compliance",
        }
    }
}

fn task_id(raw: &str) -> Result<u64, String> {
    raw.parse::<u64>()
        .ok()
        .filter(|n| *n != 0 && n.to_string() == raw)
        .ok_or_else(|| "无效报告编号。".into())
}

fn validate_detail(detail: &Value, id: u64) -> Result<(), String> {
    let kind = detail.pointer("/task/review_type").and_then(Value::as_str);
    if detail.pointer("/task/id").and_then(Value::as_u64) != Some(id) {
        return Err(INVALID.into());
    }
    let source = &detail["source"];
    let source_kind = source["type"].as_str();
    if source_kind.is_some() && source_kind != kind { return Err(INVALID.into()); }
    let verified = match kind {
        Some("security_scan" | "fullchain_audit") => source_kind == kind && source["security_report"].is_object(),
        Some("sandbox_test" | "pentest") => source_kind == kind
            && source["domain_report_md"].as_str().is_some_and(|md| !md.trim().is_empty()),
        Some("quick" | "standard" | "security" | "performance" | "full" | "roundtable") =>
            ["security_report", "domain_report_md", "domain_findings"].iter().all(|key| source[*key].is_null()),
        _ => false,
    };
    if !verified { return Err(INVALID.into()); }
    if !detail["stats"].is_object()
        || !detail["files"].is_array()
        || !detail["rules_snapshot"].is_array()
    {
        return Err(INVALID.into());
    }
    Ok(())
}

fn preserve_precision(value: &mut Value) {
    match value {
        Value::Object(obj) => obj.values_mut().for_each(preserve_precision),
        Value::Array(items) => items.iter_mut().for_each(preserve_precision),
        Value::Number(n)
            if n.as_u64().is_some_and(|v| v > (1u64 << 53) - 1)
                || n.as_i64().is_some_and(|v| v < -((1i64 << 53) - 1)) =>
        {
            *value = Value::String(n.to_string())
        }
        _ => {}
    }
}

async fn detail(account: &DesktopAccount, scope: &str, id: u64) -> Result<Value, String> {
    let record: Value = account
        .authorized(
            scope,
            Method::GET,
            &format!("/api/reports/{id}"),
            None,
            CONTENT,
        )
        .await?;
    validate_detail(&record, id)?;
    Ok(record)
}

fn checked_content(format: Format, mime: &str, bytes: &[u8]) -> bool {
    if !mime
        .split(';')
        .next()
        .is_some_and(|m| m.trim().eq_ignore_ascii_case(format.spec().2))
    {
        return false;
    }
    match format {
        Format::Pdf => bytes.starts_with(b"%PDF-"),
        Format::Word => bytes.starts_with(b"PK\x03\x04"),
        Format::Html => std::str::from_utf8(bytes).is_ok_and(|s| {
            s.trim_start_matches('\u{feff}')
                .trim_start()
                .starts_with('<')
        }),
        Format::Json => serde_json::from_slice::<Value>(bytes)
            .is_ok_and(|v| v.is_object() && !(v["code"].is_number() && v["message"].is_string())),
    }
}

async fn download(
    account: &DesktopAccount,
    scope: &str,
    id: u64,
    format: Format,
    template: Template,
) -> Result<Vec<u8>, String> {
    #[cfg(test)]
    let origin = account.test_origin.as_deref().unwrap_or(ORIGIN);
    #[cfg(not(test))]
    let origin = ORIGIN;
    let (name, _, _) = format.spec();
    let url = format!(
        "{origin}/api/reports/tasks/{id}/export?format={name}&template_type={}",
        template.key()
    );
    let mut response = account
        .client()?
        .get(url)
        .header(header::AUTHORIZATION, account.proof(scope).await?)
        .send()
        .await
        .map_err(|_| "导出请求未完成，请重试。")?;
    account.proof(scope).await?;
    match response.status() {
        StatusCode::UNAUTHORIZED => {
            account.forget(scope).await;
            return Err(EXPIRED.into());
        }
        StatusCode::FORBIDDEN => return Err("当前账号无权导出该报告或格式。".into()),
        StatusCode::OK => {}
        _ => return Err("未取得导出文件，请稍后重试。".into()),
    }
    if response
        .content_length()
        .is_some_and(|l| l > DOWNLOAD as u64)
    {
        return Err("导出超过 32 MiB。".into());
    }
    let mime = response
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_owned();
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "文件传输中断。")? {
        if chunk.len() > DOWNLOAD - bytes.len() {
            return Err("导出超过 32 MiB。".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    account.proof(scope).await?;
    if !checked_content(format, &mime, &bytes) {
        return Err("主站未返回所选格式的文件。".into());
    }
    Ok(bytes)
}

fn prepare_save(
    path: &PathBuf,
    bytes: &[u8],
    ext: &str,
) -> Result<tempfile::NamedTempFile, String> {
    if !path.is_absolute()
        || !path
            .extension()
            .and_then(|v| v.to_str())
            .is_some_and(|v| v.eq_ignore_ascii_case(ext))
    {
        return Err(format!("请选择扩展名为 .{ext} 的本机文件。"));
    }
    let mut staged = tempfile::NamedTempFile::new_in(path.parent().ok_or(SAVE_ERROR)?)
        .map_err(|_| SAVE_ERROR)?;
    staged
        .write_all(bytes)
        .and_then(|_| staged.as_file().sync_all())
        .map_err(|_| SAVE_ERROR)?;
    Ok(staged)
}

impl Request {
    pub(crate) async fn execute(
        self,
        window: &Webview,
        account: &DesktopAccount,
        scope: &str,
    ) -> Result<Value, String> {
        let id = task_id(match &self {
            Self::Detail { id } | Self::Issues { id, .. } | Self::Export { id, .. } => id,
        })?;
        let rights = access(account, scope).await?;
        if !rights.permits_section("/reports", "report:view") {
            return Err("当前账号无权查看完整审查报告。".into());
        }
        let mut record = detail(account, scope, id).await?;
        let kind = record.pointer("/task/review_type").and_then(Value::as_str);
        let domain = match kind {
            Some("security_scan" | "fullchain_audit") => {
                if !rights.allows("security:view") { return Err("无权查看此安全报告。".into()); }
                true
            }
            Some("pentest") => {
                if !rights.allows("pentest:view") { return Err("无权查看此评估报告。".into()); }
                true
            }
            Some("sandbox_test") => true,
            _ => false,
        };
        let can_view_issues = !domain && rights.permits_section("/reports", "issue:view")
            && record.pointer("/source/overview_only") != Some(&Value::Bool(true));
        let exportable = domain || can_view_issues;
        match self {
            Self::Detail { .. } => {
                let formats: Vec<_> = ["pdf", "word", "json", "html"]
                    .into_iter()
                    .filter(|f| exportable && rights.permits_section("/reports", &format!("report:export:{f}")))
                    .collect();
                preserve_precision(&mut record);
                Ok(json!({"report":record,"formats":formats,"can_view_issues":can_view_issues}))
            }
            Self::Issues { page, .. } => {
                if !can_view_issues {
                    return Err("当前账号无权查看问题明细。".into());
                }
                if !(1..=1_000_000).contains(&page) {
                    return Err("无效页码。".into());
                }
                let path =
                    format!("/api/review/tasks/{id}/issues?status=all&page={page}&page_size=25");
                let mut result: Value = account
                    .authorized(scope, Method::GET, &path, None, CONTENT)
                    .await?;
                if result["page"].as_u64() != Some(page.into())
                    || !result["total"].is_u64()
                    || !result["items"].as_array().is_some_and(|items| {
                        items.len() <= 25
                            && items.iter().all(|row| row["task_id"].as_u64() == Some(id))
                    })
                {
                    return Err(INVALID.into());
                }
                preserve_precision(&mut result);
                Ok(result)
            }
            Self::Export {
                format, template, ..
            } => {
                if !exportable { return Err("账号仅可查看报告概览。".into()); }
                let (name, ext, _) = format.spec();
                if !rights.permits_section("/reports", &format!("report:export:{name}")) {
                    return Err("无权导出此格式。".into());
                }
                let chooser = window.clone();
                let path = tauri::async_runtime::spawn_blocking(move || {
                    chooser
                        .dialog()
                        .file()
                        .set_parent(&chooser.window())
                        .set_title("保存代码审查报告")
                        .set_file_name(format!("Prism-审查-{id}.{ext}"))
                        .add_filter(ext, &[ext])
                        .blocking_save_file()
                })
                .await
                .map_err(|_| SAVE_ERROR)?;
                let Some(path) = path else {
                    return Ok(json!({"saved":false}));
                };
                let path = path.into_path().map_err(|_| SAVE_ERROR)?;
                require_workspace(window)?;
                let payload = download(account, scope, id, format, template).await?;
                let destination = path.clone();
                let staged = tauri::async_runtime::spawn_blocking(move || {
                    prepare_save(&destination, &payload, ext)
                })
                .await
                .map_err(|_| SAVE_ERROR)??;
                require_workspace(window)?;
                let state = account.state.lock().await;
                if !state
                    .as_ref()
                    .is_some_and(|s| s.scope.to_string() == scope && s.expires > Instant::now())
                {
                    return Err(EXPIRED.into());
                }
                staged.persist_noclobber(path).map_err(|e| {
                    if e.error.kind() == std::io::ErrorKind::AlreadyExists {
                        "文件已存在，请选择新的文件名。"
                    } else {
                        SAVE_ERROR
                    }
                })?;
                Ok(json!({"saved":true}))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn report_scope_and_ids_fail_closed() {
        let mut record = json!({"task":{"id":7,"review_type":"standard"},"source":{"type":"standard"},"stats":{},"files":[],"rules_snapshot":[]});
        assert!(validate_detail(&record, 7).is_ok());
        assert!(validate_detail(&record, 9).is_err());
        assert!(task_id("../7").is_err());
        assert!(task_id("07").is_err());
        record["source"]["type"] = json!("unknown_domain");
        assert!(validate_detail(&record, 7).is_err());
        record["source"]["type"] = json!("standard");
        record["source"]["security_report"] = json!({});
        assert!(validate_detail(&record, 7).is_err());
        record["task"]["review_type"] = json!("pentest");
        assert!(validate_detail(&record, 7).is_err());
    }

    #[test]
    fn domain_reader_validates_source_type_and_snapshot() {
        for kind in ["security_scan", "fullchain_audit", "sandbox_test", "pentest"] {
            let mut row = json!({"task":{"id":3,"review_type":kind},"source":{"type":kind},
                                 "stats":{},"rules_snapshot":[],"files":[]});
            assert!(validate_detail(&row, 3).is_err());
            if matches!(kind, "security_scan" | "fullchain_audit") {
                row["source"]["security_report"] = json!({"findings":[]});
            } else {
                row["source"]["domain_report_md"] = json!("报告正文");
            }
            assert!(validate_detail(&row, 3).is_ok());
            row["source"]["type"] = json!("other");
            assert!(validate_detail(&row, 3).is_err());
        }
    }

    #[test]
    fn export_rejects_error_bodies_and_mismatched_formats() {
        assert!(checked_content(Format::Pdf, "application/pdf", b"%PDF-1.7"));
        assert!(!checked_content(
            Format::Pdf,
            "application/pdf",
            br#"{"code":40301,"message":"denied"}"#
        ));
        assert!(!checked_content(
            Format::Json,
            "application/json",
            br#"{"code":40301,"message":"denied"}"#
        ));
        assert!(!checked_content(
            Format::Html,
            "application/json",
            b"<h1>x</h1>"
        ));
        assert!(checked_content(
            Format::Json,
            "application/json;charset=UTF-8",
            br#"{"issues":[]}"#
        ));
    }

    #[test]
    fn export_stages_privately_and_preserves_existing_destination() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("report.json");
        let staged = prepare_save(&path, b"new", "json").unwrap();
        assert!(!path.exists());
        std::fs::write(&path, b"original").unwrap();
        assert!(staged.persist_noclobber(&path).is_err());
        assert_eq!(std::fs::read(path).unwrap(), b"original");
        assert!(prepare_save(&temp.path().join("note.sh"), b"x", "json").is_err());
        let mut ids = json!({"record":9007199254740993u64,"values":[-9007199254740992i64,12]});
        preserve_precision(&mut ids);
        assert_eq!(
            ids,
            json!({"record":"9007199254740993","values":["-9007199254740992",12]})
        );
    }
}
