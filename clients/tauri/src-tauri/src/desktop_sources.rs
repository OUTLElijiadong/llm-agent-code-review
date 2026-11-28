use super::desktop_account::DesktopAccount;
use reqwest::Method;
use serde::Deserialize;
use serde_json::{json, Value};

const FILES: &str = "/api/code-files";
const INVALID: &str = "无法核对项目、文件或版本，请刷新。";

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum SourceQuery {
    Files { project: String, page: u32 },
    Versions { file: String, page: u32 },
    Content { file: String, version: u32 },
}

#[derive(Deserialize)]
struct Page<T> {
    items: Vec<T>,
    page: u32,
    pages: u32,
}
impl<T> Page<T> {
    fn validate(&self, requested: u32) -> Result<(), String> {
        if self.page != requested || self.items.len() > 20 {
            return Err(INVALID.into());
        }
        Ok(())
    }
}
#[derive(Deserialize)]
struct CodeFile {
    id: i64,
    project_id: i64,
    file_name: String,
    file_path: Option<String>,
    language: String,
    version_no: u32,
    is_binary: u8,
}
#[derive(Deserialize)]
struct Revision {
    version_no: u32,
    change_desc: Option<String>,
    create_time: String,
}
#[derive(Deserialize)]
struct RevisionBody {
    file_id: i64,
    version_no: u32,
    content: String,
    change_desc: Option<String>,
}

fn number(text: &str) -> Result<i64, String> {
    text.parse::<i64>().ok().filter(|n| *n > 0 && n.to_string() == text).ok_or_else(|| INVALID.into())
}
fn query_page(page: u32) -> Result<String, String> {
    if !(1..=1_000_000).contains(&page) { return Err("页码无效。".into()); }
    Ok(format!("page={page}&page_size=20"))
}
fn file_item(file: CodeFile, project: i64) -> Result<Value, String> {
    if file.project_id != project || file.id <= 0 || file.file_name.is_empty() {
        return Err(INVALID.into());
    }
    let name = file.file_path.as_deref().filter(|s| !s.is_empty()).unwrap_or(&file.file_name);
    Ok(json!({"id":file.id.to_string(),"label":name,"meta":format!("{} · v{}",file.language,file.version_no),"binary":file.is_binary!=0}))
}
pub(crate) async fn read(account: &DesktopAccount, scope: &str, query: SourceQuery) -> Result<Value, String> {
    const LIST_LIMIT: usize = 2*1024*1024;
    match query {
        SourceQuery::Files { project, page } => {
            let project = number(&project)?;
            let path = format!("{FILES}?project_id={project}&{}",query_page(page)?);
            let list: Page<CodeFile> = account.authorized(scope, Method::GET, &path, None, LIST_LIMIT).await?;
            list.validate(page)?;
            let rows = list.items.into_iter().map(|file| file_item(file,project)).collect::<Result<Vec<_>,_>>()?;
            Ok(json!({"page":page,"pages":list.pages,"items":rows}))
        }
        SourceQuery::Versions { file, page } => {
            let path = format!("{FILES}/{}/versions?{}",number(&file)?,query_page(page)?);
            let list: Page<Revision> = account.authorized(scope, Method::GET, &path, None, LIST_LIMIT).await?;
            list.validate(page)?;
            let rows = list.items.into_iter().map(|v| {
                if v.version_no == 0 {return Err(String::from(INVALID));}
                Ok(json!({"version":v.version_no,"label":v.change_desc,"date":v.create_time}))
            }).collect::<Result<Vec<_>,_>>()?;
            Ok(json!({"page":page,"pages":list.pages,"items":rows}))
        }
        SourceQuery::Content { file, version } => {
            let id = number(&file)?;
            if version == 0 { return Err(INVALID.into()); }
            let path = format!("{FILES}/{id}/versions/{version}");
            // The server accepts up to five million Unicode characters, including JSON escapes.
            let record: RevisionBody = account.authorized(scope, Method::GET, &path, None, 32*1024*1024).await?;
            if record.file_id != id || record.version_no != version {return Err(INVALID.into());}
            Ok(json!({"version":version,"content":record.content,"note":record.change_desc}))
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn file_rows_check_project_and_preserve_full_id() {
        let make = || CodeFile { id: 9_007_199_254_740_993, project_id: 7, file_name:"source.rs".into(),
            file_path:None, language:"Rust".into(), version_no:2, is_binary:0 };
        assert!(file_item(make(),6).is_err());
        assert_eq!(file_item(make(),7).unwrap()["id"],"9007199254740993");
        assert!(number("../7").is_err());
        assert!(query_page(0).is_err());
    }
}
