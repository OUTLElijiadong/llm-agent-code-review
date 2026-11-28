use std::collections::BTreeMap;
use reqwest::Method;
use serde::{Deserialize, Serialize, Serializer};
use serde_json::json;
use super::desktop_account::DesktopAccount;

#[derive(Deserialize)]
#[serde(tag="action",rename_all="snake_case",deny_unknown_fields)]
pub(crate) enum Request {
    List { page: u32, source: String },
    Stats,
    Add { title: String, content: String },
    Search { query: String },
    Remove { id: String },
    Sync,
}

#[derive(Deserialize,Serialize)]
pub(crate) struct Document {
    #[serde(serialize_with="string_id")]
    id: u64,
    title: String,
    source_type: String,
    char_count: u64,
    chunk_count: u64,
    create_time: String,
    status: String,
}
#[derive(Deserialize,Serialize)]
pub(crate) struct Page {
    items: Vec<Document>,
    total: u64,
    pages: u32,
    page: u32,
    page_size: u32,
}
#[derive(Deserialize,Serialize)]
pub(crate) struct Stats {
    doc_total: u64,
    chunk_total: u64,
    by_source: BTreeMap<String,u64>,
    remote_embedding: bool,
}
#[derive(Deserialize,Serialize)]
pub(crate) struct Hit {
    #[serde(serialize_with="string_id")]
    doc_id: u64,
    title: String,
    source_type: String,
    content: String,
    score: f64,
}
#[derive(Deserialize,Serialize)]
pub(crate) struct Created {
    #[serde(serialize_with="string_id")]
    id: u64,
    chunk_count: u64,
}
#[derive(Deserialize,Serialize)]
pub(crate) struct Synced {
    total:u64, code:u64, issue:u64, forum:u64, feedback:u64, ticket:u64,
}
#[derive(Serialize)]
#[serde(untagged)]
pub(crate) enum Reply {
    Page(Page), Stats(Stats), Hits(Vec<Hit>), Created(Created), Deleted(()), Synced(Synced)
}

fn string_id<S: Serializer>(id: &u64, serializer: S)->Result<S::Ok,S::Error>{
    serializer.serialize_str(&id.to_string())
}
fn doc_id(input: &str) -> Result<i64,String> {
    input.parse::<i64>().ok().filter(|id| *id > 0 && id.to_string()==input)
        .ok_or_else(|| "文档标识无效。".to_owned())
}
fn list_url(page:u32,source:&str)->Result<String,String>{
    if page==0 || !matches!(source,""|"manual"|"preference"|"upload"|"code"|"issue"|"forum"|"feedback"|"ticket"){
        return Err("文档筛选条件无效。".into());
    }
    Ok(format!("/api/knowledge/docs?page={page}&page_size=20&source_type={source}"))
}
fn bounded(text:&str,max:usize)->bool{
    !text.trim().is_empty() && text.chars().take(max+1).count()<=max
}
impl Request {
    pub(crate) async fn execute(self, account:&DesktopAccount, scope:&str) -> Result<Reply,String> {
        match self {
            Self::List { page,source } => {
                let path=list_url(page,&source)?;
                let value:Page=account.authorized(scope,Method::GET,&path,None,131072).await?;
                if value.page!=page || value.page_size!=20 || value.items.len()>20 {
                    return Err("文档分页回执无效。".into());
                }
                Ok(Reply::Page(value))
            }
            Self::Stats => Ok(Reply::Stats(account.authorized(scope,Method::GET,"/api/knowledge/stats",None,16384).await?)),
            Self::Add {title,content} => {
                if !bounded(&title,200) || !bounded(&content,2_000_000) {return Err("请填写 1 至 200 字的标题及最多 200 万字的正文。".into());}
                let receipt=account.authorized(scope,Method::POST,"/api/knowledge/docs",Some(json!({"title":title,"content":content})),8192).await?;
                Ok(Reply::Created(receipt))
            }
            Self::Search {query} => {
                if !bounded(&query,4000){return Err("请输入 1 至 4000 字检索内容。".into());}
                let hits:Vec<Hit>=account.authorized(scope,Method::POST,"/api/knowledge/search",Some(json!({"query":query,"top_k":5})),196608).await?;
                if hits.len()>5{return Err("检索回执无效。".into());}
                Ok(Reply::Hits(hits))
            }
            Self::Remove {id} => {
                let path=format!("/api/knowledge/docs/{}",doc_id(&id)?);
                account.authorized::<()>(scope,Method::DELETE,&path,None,8192).await?;
                Ok(Reply::Deleted(()))
            }
            Self::Sync => Ok(Reply::Synced(account.authorized(scope,Method::POST,"/api/knowledge/sync",Some(json!({})),8192).await?)),
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_fixed_endpoints_and_current_account() {
        assert!(list_url(1,"upload").unwrap().ends_with("source_type=upload"));
        assert!(list_url(0,"upload").is_err());
        assert!(list_url(1,"&user_id=2").is_err());
        assert!(serde_json::from_value::<Request>(json!({"action":"list","page":1,"source":"","user_id":2})).is_err());
        for value in ["0","-1","02","/admin","99999999999999999999"]{assert!(doc_id(value).is_err());}
        assert_eq!(doc_id("9007199254740993").unwrap(),9_007_199_254_740_993);
    }

    #[test]
    fn uses_server_character_limits_and_lossless_document_references() {
        assert!(bounded(&"语".repeat(200),200));
        assert!(!bounded(&"语".repeat(201),200));
        assert!(!bounded("   ",3));
        let receipt=Created{id:9_007_199_254_740_993,chunk_count:1};
        assert_eq!(serde_json::to_value(receipt).unwrap()["id"],"9007199254740993");
    }
}
