use crate::{desktop_account::DesktopAccount, desktop_library::access};
use reqwest::Method;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashSet;

const LIMIT: usize = 4 << 20;
const SIZE: usize = 50;
const INVALID: &str = "项目、文件或任务回执无法核对。";

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Request {
    Projects { page: u32 },
    Files { project: String, page: u32 },
    Start { project: String, files: Vec<String>, name: String },
}

#[derive(Deserialize)]
struct Page<T> {
    page: u32,
    pages: u32,
    items: Vec<T>,
}

#[derive(Deserialize)]
struct Project {
    id: u64,
    project_name: String,
    can_execute: bool,
}

#[derive(Deserialize)]
struct File {
    id: u64,
    project_id: u64,
    file_name: String,
    file_path: Option<String>,
    is_reviewable: bool,
}

#[derive(Deserialize)]
struct Created {
    task_id: u64,
    status: String,
}

fn id(value: &str) -> Result<u64, String> {
    value.parse::<u64>().ok().filter(|n| *n > 0 && n.to_string() == value)
        .ok_or_else(|| INVALID.into())
}

fn list_args(page: u32) -> Result<String, String> {
    if !(1..=1_000_000).contains(&page) {
        return Err(INVALID.into());
    }
    Ok(format!("page={page}&page_size={SIZE}"))
}

fn start_data(project: &str, files: &[String], name: &str) -> Result<Value, String> {
    if files.is_empty() || files.len() > 500 || name.trim().chars().count() > 100 {
        return Err("请选择 1 至 500 个文件，并将任务名称控制在 100 字以内。".into());
    }
    let ids = files.iter().map(|v| id(v)).collect::<Result<Vec<_>,_>>()?;
    if ids.iter().collect::<HashSet<_>>().len() != ids.len() {
        return Err(INVALID.into());
    }
    Ok(json!({"project_id":id(project)?,"file_ids":ids,"review_type":"quick","task_name":name.trim()}))
}

impl Request {
    pub(crate) async fn run(self, account: &DesktopAccount, scope: &str) -> Result<Value, String> {
        if !access(account, scope).await?.allows("review:start") {
            return Err("当前账号无权发起审查。".into());
        }
        match self {
            Self::Projects{page} => {
                let url = format!("/api/projects?{}", list_args(page)?);
                let data: Page<Project> = account.authorized(scope, Method::GET, &url, None, LIMIT).await?;
                if data.page != page || data.items.len() > SIZE || data.items.iter().any(|r| r.id == 0) {
                    return Err(INVALID.into());
                }
                let items = data.items.into_iter().filter(|r| r.can_execute)
                    .map(|r| json!({"id":r.id.to_string(),"name":r.project_name})).collect::<Vec<_>>();
                Ok(json!({"items":items,"more":page<data.pages}))
            }
            Self::Files{project,page} => {
                let pid = id(&project)?;
                let url = format!("/api/code-files?project_id={pid}&{}",list_args(page)?);
                let data: Page<File> = account.authorized(scope, Method::GET,&url,None,LIMIT).await?;
                if data.page != page || data.items.len() > SIZE || data.items.iter().any(|r| r.id == 0 || r.project_id != pid) {
                    return Err(INVALID.into());
                }
                let items = data.items.into_iter().filter(|r| r.is_reviewable)
                    .map(|r| json!({"id":r.id.to_string(),"name":r.file_path.filter(|p| !p.is_empty()).unwrap_or(r.file_name)})).collect::<Vec<_>>();
                Ok(json!({"items":items,"more":page<data.pages}))
            }
            Self::Start{project,files,name} => {
                let payload = start_data(&project,&files,&name)?;
                let task: Created = account.authorized(scope,Method::POST,"/api/review/start",Some(payload),LIMIT).await?;
                if task.task_id == 0 || task.status.is_empty() {
                    return Err(INVALID.into());
                }
                Ok(json!({"task":task.task_id.to_string()}))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quick_review_preserves_ids_and_accepts_only_selected_distinct_files() {
        let ids = vec!["9007199254740993".to_owned()];
        assert_eq!(start_data("3",&ids,"  样例  ").unwrap(), json!({"project_id":3,"file_ids":[9007199254740993u64],"review_type":"quick","task_name":"样例"}));
        assert!(start_data("3",&[],"").is_err());
        assert!(start_data("3",&[ids[0].clone(),ids[0].clone()],"").is_err());
        assert!(start_data("03",&ids,"").is_err());
        assert!(serde_json::from_value::<Request>(json!({"action":"start","project":"3","files":ids,"name":"","review_type":"other"})).is_err());
    }
}
