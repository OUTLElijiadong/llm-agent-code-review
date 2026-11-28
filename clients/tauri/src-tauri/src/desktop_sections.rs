use super::{desktop_account::DesktopAccount, desktop_enterprise_workspace as enterprise, desktop_library};
use reqwest::{Method, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::{BTreeMap, HashSet}, sync::OnceLock};

#[derive(Deserialize)]
struct Section {
    key: String, title: String, group: String, access: String, panels: Vec<Panel>,
}
#[derive(Deserialize)]
struct Panel {
    title: String, path: String, items: Option<String>, fields: Vec<(String, String)>,
    #[serde(default)] inputs: Vec<Input>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Input {
    name: String, label: String, #[serde(rename = "type")] kind: String,
    #[serde(skip_serializing)] query: Option<String>,
    #[serde(default)] default: Option<String>,
    #[serde(default)] choices: Vec<(String, String)>,
    source: Option<String>, #[serde(default)] required: bool,
    #[serde(default)] company_roles: Vec<String>, #[serde(default)] managed_groups: bool,
}
fn catalog() -> Result<&'static [Section], String> {
    static DESK: OnceLock<Result<Vec<Section>, String>> = OnceLock::new();
    DESK.get_or_init(|| {
        let mut sections = Vec::new();
        for raw in [include_str!("../../workspace/sections-organization.json"),
                    include_str!("../../workspace/sections-governance.json"),
                    include_str!("../../workspace/sections-operations.json"),
                    include_str!("../../workspace/sections-support.json")] {
            sections.extend(serde_json::from_str::<Vec<Section>>(raw).map_err(|_| "分区目录有误。")?);
        }
        Ok(sections)
    }).as_deref().map_err(Clone::clone)
}
#[derive(Deserialize)]
#[serde(tag="action", rename_all="snake_case", deny_unknown_fields)]
pub(crate) enum Request {
    Menu,
    Read { key: String, panel: usize, values: BTreeMap<String, String> },
}
impl Panel {
    fn path(&self, values: &BTreeMap<String, String>) -> Result<String, String> {
        if values.keys().any(|k| !self.inputs.iter().any(|i| &i.name==k)) {
            return Err("选项不属于当前分区。".into());
        }
        let mut path = self.path.clone();
        let mut params = Vec::new();
        for input in &self.inputs {
            let v = values.get(&input.name).or(input.default.as_ref()).map(String::as_str).unwrap_or("").trim();
            let slot = format!("{{{}}}", input.name);
            if v.is_empty() {
                if input.required || path.contains(&slot) { return Err(format!("请填写{}。", input.label)); }
                continue;
            }
            let valid = match input.kind.as_str() {
                "page" | "id" => v.parse::<i64>().is_ok_and(|n| (n>0 || n==0 && input.query.as_deref()==Some("offset")) && n.to_string()==v),
                "evidence_id" => v.strip_prefix("pt-").is_some_and(|suffix| suffix.len()==16 &&
                    suffix.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))),
                "enum" => input.choices.iter().any(|(k,_)| k==v),
                "text" => input.query.is_some() && v.chars().count()<=128 && !v.chars().any(char::is_control),
                _ => false,
            };
            if !valid { return Err(format!("请核对{}。",input.label)); }
            if let Some(name) = &input.query { params.push((name,v)); }
            else { path=path.replace(&slot,v); }
        }
        if !path.starts_with("/api/") || path.contains(['{','}','#','\\','?']) || path.contains("..") { return Err("分区路径有误。".into()); }
        // Construct the query with URL percent-encoding. Only the static path reaches authorized().
        let mut url=Url::parse("https://localhost").map_err(|_|"路径有误。")?;
        url.set_path(&path);
        if !params.is_empty() { url.query_pairs_mut().extend_pairs(params); }
        Ok(match url.query() { Some(q)=>format!("{}?{}",url.path(),q), None=>url.path().into() })
    }
}
const ENTERPRISE_DENIED: &str = "当前账号无法管理所选企业或小组。";

#[derive(Default)]
struct EnterpriseMenu {
    roles: HashSet<String>,
    manages_groups: bool,
}

impl EnterpriseMenu {
    async fn for_account(account: &DesktopAccount, scope: &str) -> Result<Self,String> {
        let companies = enterprise::companies(account,scope).await?;
        let active: Vec<_> = companies.into_iter().filter(|c| c.status == "active").collect();
        let roles: HashSet<_> = active.iter().map(|c| c.role.clone()).collect();
        let mut manages_groups = roles.contains("owner") || roles.contains("admin");
        if !manages_groups {
            for company in &active {
                if enterprise::groups(account,scope,company.id).await?.iter().any(|g|
                    g.enterprise_id == company.id && g.status == "active" && g.my_role.as_deref() == Some("leader")
                ) {
                    manages_groups = true;
                    break;
                }
            }
        }
        Ok(Self { roles, manages_groups })
    }

    fn permits(&self, panel: &Panel) -> bool {
        let Some(input) = panel.inputs.iter().find(|i| i.source.as_deref() == Some("companies")) else {
            return true;
        };
        !self.roles.is_empty() && (!input.managed_groups || self.manages_groups)
            && (input.company_roles.is_empty() || input.company_roles.iter().any(|r| self.roles.contains(r)))
    }
}

impl Panel {
    async fn checked_groups(
        &self, account: &DesktopAccount, scope: &str, values: &BTreeMap<String,String>,
    ) -> Result<Option<Vec<enterprise::Group>>,String> {
        let Some(input) = self.inputs.iter().find(|i| i.source.as_deref() == Some("companies")) else {
            return Ok(None);
        };
        let id = enterprise::key(values.get(&input.name).ok_or(ENTERPRISE_DENIED)?)?;
        let mine = enterprise::companies(account,scope).await?;
        let company = mine.iter().find(|c| c.id == id && c.status == "active").ok_or(ENTERPRISE_DENIED)?;
        if !input.company_roles.is_empty() && !input.company_roles.contains(&company.role) {
            return Err(ENTERPRISE_DENIED.into());
        }
        if !input.managed_groups { return Ok(None); }
        let admin = matches!(company.role.as_str(),"owner"|"admin");
        let groups: Vec<_> = enterprise::groups(account,scope,id).await?.into_iter()
            .filter(|g| g.enterprise_id == id && g.status == "active" && (admin || g.my_role.as_deref() == Some("leader")))
            .collect();
        if !admin && groups.is_empty() { return Err(ENTERPRISE_DENIED.into()); }
        if let Some(group_input) = self.inputs.iter().find(|i| i.source.as_deref() == Some("managed_groups")) {
            let group = enterprise::key(values.get(&group_input.name).ok_or(ENTERPRISE_DENIED)?)?;
            if !groups.iter().any(|g| g.id == group) { return Err(ENTERPRISE_DENIED.into()); }
        }
        Ok(Some(groups))
    }

    async fn load(&self, account: &DesktopAccount, scope: &str, values: &BTreeMap<String,String>) -> Result<Value,String> {
        let path = self.path(values)?;
        let groups = self.checked_groups(account,scope,values).await?;
        if self.path == "/api/enterprises/{enterprise}/groups" {
            return serde_json::to_value(groups.ok_or(ENTERPRISE_DENIED)?).map_err(|_| "无法读取小组数据。".into());
        }
        let raw = account.authorized(scope,Method::GET,&path,None,4_194_304).await?;
        // The group-members API also serves ordinary group members. Management
        // surfaces must still hold their narrower grant when publishing the reply.
        if self.inputs.iter().any(|i| !i.company_roles.is_empty() || i.managed_groups) {
            self.checked_groups(account,scope,values).await?;
        }
        Ok(raw)
    }
}

fn field<'a>(object: &'a Value, path: &str) -> Option<&'a Value> {
    if path.is_empty() { return Some(object) }
    path.split('.').try_fold(object, |value, key| value.get(key))
}
fn display(value: &Value) -> Option<String> {
    match value {
        Value::String(s)=>Some(s.clone()), Value::Number(n)=>Some(n.to_string()),
        Value::Bool(b)=>Some(if *b {"是"} else {"否"}.into()),
        Value::Array(a) if a.iter().all(Value::is_string)=>Some(a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join("、")),
        _=>None
    }
}
impl Request {
    pub(crate) async fn read(self, account: &DesktopAccount, scope: &str) -> Result<Value,String> {
        let access=desktop_library::access(account,scope).await?;
        let allowed=|s: &&Section| access.permits_section(&s.key,&s.access);
        match self {
            Self::Menu => {
                // Failure of enterprise directory discovery must not block other
                // independent account functions. Enterprise entries fail closed.
                let (menu, incomplete) = match EnterpriseMenu::for_account(account,scope).await {
                    Ok(menu) => (menu,false),
                    Err(message) if message == super::desktop_account::EXPIRED => return Err(message),
                    Err(_) => (EnterpriseMenu::default(),true),
                };
                let mut entries = Vec::new();
                for section in catalog()?.iter().filter(allowed) {
                    let panels: Vec<_> = section.panels.iter().enumerate().filter(|(_,p)| menu.permits(p)).map(|(index,p)| {
                        let inputs: Vec<_> = p.inputs.iter().map(|input| {
                            let mut value = json!(input);
                            value["pathParameter"] = json!(input.query.is_none());
                            value
                        }).collect();
                        json!({"index":index,"title":p.title,"inputs":inputs})
                    }).collect();
                    if !panels.is_empty() {
                        entries.push(json!({"key":section.key,"group":section.group,"title":section.title,"can_assign_roles":access.permits_section("/admin/access", "admin") && section.key == "/admin/access?section=users","can_handle_feedback":section.key == "/support?section=feedback" && access.permits_section("/admin/access","admin"),"panels":panels}));
                    }
                }
                if incomplete {
                    Ok(json!({"sections":entries,"enterpriseUnavailable":true}))
                } else {
                    Ok(json!(entries))
                }
            }
            Self::Read{key,panel,values} => {
                let p=catalog()?.iter().filter(allowed).find(|s|s.key==key).and_then(|s|s.panels.get(panel)).ok_or("当前账户无法打开此分区。")?;
                let raw=p.load(account,scope,&values).await?;
                let records=match &p.items {
                    None => vec![&raw],
                    Some(key) => field(&raw,key).and_then(Value::as_array).ok_or("服务端返回的数据结构已改变，请重新读取。")?.iter().collect()
                };
                let rows=records.into_iter().map(|row|p.fields.iter().map(|(_,k)|field(row,k).and_then(display)).collect::<Vec<_>>()).collect::<Vec<_>>();
                Ok(json!({"columns":p.fields.iter().map(|(label,_)|label).collect::<Vec<_>>(),"rows":rows}))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn catalog_keys_and_input_rules() {
        let sections=catalog().unwrap();
        let mut unique=std::collections::HashSet::new();
        for section in sections { assert!(unique.insert(&section.key)); assert!(!section.panels.is_empty()); }
        assert_eq!(unique.len(),65);
        let p=&sections.iter().find(|s|s.key=="/enterprise?section=chat").unwrap().panels[0];
        for value in ["..","1?admin=true","99999999999999999999","-42"] {
            assert!(p.path(&BTreeMap::from([("enterprise".into(),value.into())])).is_err());
        }
        assert_eq!(p.path(&BTreeMap::from([("enterprise".into(),"23".into())])).unwrap(),"/api/enterprises/23/conversations");
    }
}
