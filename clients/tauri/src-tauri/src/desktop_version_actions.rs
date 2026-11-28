use crate::{desktop_account::DesktopAccount, desktop_library::access};
use reqwest::Method;
use serde::Deserialize;
use serde_json::{json, Value};

const CAP: usize = 32 << 20;
const PAGE: usize = 100;
const INVALID: &str = "云端文件或版本发生变化，请重新比较。";
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Request {
    Current {
        file: String,
    },
    SaveCurrent {
        file: String,
        expected: u32,
        content: String,
    },
    VerifySave {
        file: String,
        expected: u32,
        content: String,
    },
    DeleteCurrent {
        file: String,
        expected: u32,
        confirmed: bool,
    },
    CheckDeleted {
        file: String,
    },
    Compare {
        file: String,
        version: u32,
        expected: Option<u32>,
        page: u32,
    },
    Restore {
        file: String,
        version: u32,
        expected: u32,
        confirmed: bool,
    },
    Verify {
        file: String,
        version: u32,
        expected: u32,
    },
}

#[derive(Deserialize)]
struct File {
    id: u64,
    project_id: u64,
    #[serde(default)]
    file_name: String,
    #[serde(default)]
    supports_versioned_delete: bool,
    is_binary: u8,
    version_no: u32,
    content: String,
}
#[derive(Deserialize)]
struct Revision {
    file_id: u64,
    version_no: u32,
    content: String,
}
fn id(raw: &str) -> Result<u64, String> {
    raw.parse::<u64>()
        .ok()
        .filter(|n| *n > 0 && n.to_string() == raw)
        .ok_or_else(|| INVALID.into())
}
async fn revision(
    account: &DesktopAccount,
    scope: &str,
    file: u64,
    version: u32,
) -> Result<String, String> {
    let row: Revision = account
        .authorized(
            scope,
            Method::GET,
            &format!("/api/code-files/{file}/versions/{version}"),
            None,
            CAP,
        )
        .await?;
    if row.file_id != file || row.version_no != version {
        return Err(INVALID.into());
    }
    Ok(row.content)
}
async fn file_permissions(
    account: &DesktopAccount,
    scope: &str,
    project: u64,
) -> Result<(bool, bool), String> {
    let rights = access(account, scope).await?;
    let edit = rights.allows("file:edit");
    let delete = rights.allows("file:delete");
    if !(edit || delete) || !rights.allows("file:view") || !rights.allows("project:view") {
        return Ok((false, false));
    }
    let record: Result<Value, _> = account
        .authorized(
            scope,
            Method::GET,
            &format!("/api/projects/{project}"),
            None,
            1 << 20,
        )
        .await;
    match record {
        Ok(row) => {
            let writable =
                row["id"].as_u64() == Some(project) && row["can_update"].as_bool() == Some(true);
            Ok((writable && edit, writable && delete))
        }
        Err(e) if e == crate::desktop_account::EXPIRED => Err(e),
        Err(_) => Ok((false, false)),
    }
}
fn changed_lines(before: &str, after: &str, page: u32) -> Result<Value, String> {
    if !(1..=100_000).contains(&page) {
        return Err("无效页码。".into());
    }
    let a = before.split_inclusive('\n');
    let b = after.split_inclusive('\n');
    let first = a
        .clone()
        .zip(b.clone())
        .take_while(|(left, right)| left == right)
        .count();
    let a_len = a.clone().count();
    let b_len = b.clone().count();
    let tail = a
        .clone()
        .rev()
        .zip(b.clone().rev())
        .take((a_len - first).min(b_len - first))
        .take_while(|(left, right)| left == right)
        .count();
    let a_count = a_len - first - tail;
    let b_count = b_len - first - tail;
    let offset = (page as usize - 1) * PAGE;
    if page > 1 && offset >= a_count.max(b_count) {
        return Err("无此差异页。".into());
    }
    fn rows(text: &str, first: usize, amount: usize, offset: usize) -> Vec<&str> {
        text.split_inclusive('\n')
            .skip(first)
            .take(amount)
            .skip(offset)
            .take(PAGE)
            .collect()
    }
    Ok(
        json!({"before":rows(before,first,a_count,offset),"after":rows(after,first,b_count,offset),
        "first":first+offset+1,"original_count":a_count,"target_count":b_count,"more":offset+PAGE<a_count.max(b_count),"page":page}),
    )
}
impl Request {
    pub(crate) async fn run(self, account: &DesktopAccount, scope: &str) -> Result<Value, String> {
        let raw = match &self {
            Self::Compare { file, .. }
            | Self::Restore { file, .. }
            | Self::Verify { file, .. }
            | Self::Current { file }
            | Self::SaveCurrent { file, .. }
            | Self::VerifySave { file, .. }
            | Self::DeleteCurrent { file, .. }
            | Self::CheckDeleted { file } => file,
        };
        let file = id(raw)?;
        let path = format!("/api/code-files/{file}");
        if matches!(&self, Self::CheckDeleted { .. }) {
            return match account
                .authorized_status::<File>(scope, Method::GET, &path, None, CAP)
                .await
            {
                Ok(row) if row.id == file => Ok(json!({"visible":true, "version": row.version_no})),
                Err((reqwest::StatusCode::NOT_FOUND, _)) => Ok(json!({"visible":false})),
                Err((_, error)) => Err(error),
                _ => Err(INVALID.into()),
            };
        }
        let latest: File = account
            .authorized(scope, Method::GET, &path, None, CAP)
            .await?;
        if latest.id != file
            || latest.project_id == 0
            || latest.is_binary != 0
            || latest.version_no == 0
        {
            return Err(INVALID.into());
        }
        match self {
            Self::Current { .. } => {
                let (edit, delete) = file_permissions(account, scope, latest.project_id).await?;
                Ok(
                    json!({"version": latest.version_no, "name": latest.file_name, "project":latest.project_id.to_string(), "content": latest.content,
                    "can_edit":edit, "can_delete":delete && latest.supports_versioned_delete}),
                )
            }
            Self::SaveCurrent {
                expected, content, ..
            } => {
                if expected != latest.version_no {
                    return Err("文件版本已变化，请核对最新正文。".into());
                }
                if content == latest.content || content.chars().count() > 5_000_000 {
                    return Err("正文没有变化或超出主站允许的长度。".into());
                }
                if !file_permissions(account, scope, latest.project_id).await?.0 {
                    return Err("当前账号不能编辑该项目文件。".into());
                }
                let next = expected.checked_add(1).ok_or(INVALID)?;
                let result: Value = account.authorized(scope, Method::PUT, &path, Some(json!({
                    "expected_version":expected, "content":content, "change_desc":"客户端编辑源码"
                })), 1 << 20).await?;
                if result["version_no"].as_u64() != Some(u64::from(next)) {
                    return Err("写入回执需要重新核对。".into());
                }
                Ok(json!({"version":next}))
            }
            Self::VerifySave {
                expected, content, ..
            } => {
                let next = expected.checked_add(1).ok_or(INVALID)?;
                if expected == 0
                    || latest.version_no < next
                    || revision(account, scope, file, next).await? != content
                {
                    return Err("对应的新版本尚未保存这份草稿，请核对当前文件。".into());
                }
                Ok(json!({"version":next, "current":latest.version_no}))
            }
            Self::DeleteCurrent {
                expected,
                confirmed,
                ..
            } => {
                if !confirmed || expected != latest.version_no {
                    return Err("删除前请核对当前版本并重新确认。".into());
                }
                if !latest.supports_versioned_delete
                    || !file_permissions(account, scope, latest.project_id).await?.1
                {
                    return Err("当前账号或主站不支持按版本删除该项目文件。".into());
                }
                let receipt: Value = account
                    .authorized(
                        scope,
                        Method::DELETE,
                        &format!("{path}?expected_version={expected}"),
                        None,
                        1 << 20,
                    )
                    .await?;
                if receipt["file_id"].as_u64() != Some(file)
                    || receipt["deleted_version"].as_u64() != Some(u64::from(expected))
                {
                    return Err("删除回执无法核对，请重新读取文件状态。".into());
                }
                Ok(json!({"deleted_version":expected}))
            }
            Self::CheckDeleted { .. } => unreachable!(),
            Self::Compare {
                version: selected,
                expected,
                page,
                ..
            } => {
                if selected == 0
                    || selected > latest.version_no
                    || expected.is_some_and(|v| v != latest.version_no)
                {
                    return Err(INVALID.into());
                }
                let target = revision(account, scope, file, selected).await?;
                let mut data = changed_lines(&latest.content, &target, page)?;
                data["current"] = json!(latest.version_no);
                data["writable"] = json!(
                    selected < latest.version_no
                        && latest.content != target
                        && file_permissions(account, scope, latest.project_id).await?.0
                );
                Ok(data)
            }
            Self::Restore {
                version: selected,
                expected,
                confirmed,
                ..
            } => {
                if !confirmed
                    || selected == 0
                    || selected >= expected
                    || expected != latest.version_no
                {
                    return Err(INVALID.into());
                }
                let target = revision(account, scope, file, selected).await?;
                if latest.content == target {
                    return Err(INVALID.into());
                }
                if !file_permissions(account, scope, latest.project_id).await?.0 {
                    return Err("当前账号不能修改该项目文件。".into());
                }
                let result:Value=account.authorized(scope,Method::PUT,&format!("/api/code-files/{file}"),
                    Some(json!({"expected_version":expected,"content":target,"change_desc":format!("回滚到版本v{selected}")})),1<<20).await?;
                let next = expected.checked_add(1).ok_or(INVALID)?;
                if result["version_no"].as_u64() != Some(u64::from(next)) {
                    return Err("写入回执需要重新核对。".into());
                }
                Ok(json!({"version":next}))
            }
            Self::Verify {
                version: selected,
                expected,
                ..
            } => {
                let saved = expected.checked_add(1).ok_or(INVALID)?;
                if selected == 0 || selected >= expected || latest.version_no < saved {
                    return Err("尚未读取到对应的新版本。".into());
                }
                let content = revision(account, scope, file, saved).await?;
                let target = revision(account, scope, file, selected).await?;
                if content != target {
                    return Err("新版本与所选历史版本内容不同，请重新比较。".into());
                }
                Ok(json!({"version":saved,"current":latest.version_no}))
            }
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ranges_handle_insert_delete_multiple_lines_eof_and_empty() {
        let f = changed_lines("a\nz\n", "a\nβ\nz\n", 1).unwrap();
        assert_eq!(f["first"], 2);
        assert_eq!(f["before"], json!([]));
        assert_eq!(f["after"], json!(["β\n"]));
        let ending = changed_lines("a\r\n", "a", 1).unwrap();
        assert_eq!(ending["before"], json!(["a\r\n"]));
        assert_eq!(changed_lines("a\n", "a\n", 1).unwrap()["original_count"], 0);
        assert_eq!(changed_lines("", "", 1).unwrap()["target_count"], 0);
        assert!(changed_lines("x", "", 2).is_err());
        let many = "B\n".repeat(101);
        assert_eq!(
            changed_lines("A\n", &many, 2).unwrap()["after"],
            json!(["B\n"])
        );
    }
    #[test]
    fn old_server_does_not_enable_conditional_delete() {
        let mut wire = json!({"id":7, "project_id":2, "is_binary":0, "version_no":1, "content":"current"});
        let old: File = serde_json::from_value(wire.clone()).unwrap();
        assert!(!old.supports_versioned_delete);
        wire["supports_versioned_delete"] = json!(true);
        let current: File = serde_json::from_value(wire).unwrap();
        assert!(current.supports_versioned_delete);
        for bad in [
            json!({"action":"delete_current","file":"7","confirmed":true}),
            json!({"action":"delete_current","file":"7","expected":1}),
            json!({"action":"save_current","file":"7","expected":1,"content":"new","can_edit":true}),
        ] {
            assert!(serde_json::from_value::<Request>(bad).is_err());
        }
    }

    #[test]
    fn no_untrusted_content_or_path() {
        assert!(id("../../2").is_err());
        assert!(serde_json::from_value::<Request>(json!({"action":"restore","file":"2","version":1,"expected":3,"confirmed":true,"content":"altered"})).is_err());
    }
}
