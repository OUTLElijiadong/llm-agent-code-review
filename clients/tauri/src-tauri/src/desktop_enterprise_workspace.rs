use super::desktop_account::DesktopAccount;
use reqwest::Method;
use serde::{de::DeserializeOwned, Deserialize, Serialize, Serializer};

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Request {
    Mine,
    ProactivePolicy { enterprise: String },
    SetProactivePolicy {
        enterprise: String,
        enabled: bool,
        monthly_credits: u32,
        expected_version: u32,
    },
    Limits { enterprise:String, group:Option<String>, period:Option<String> },
    SetLimit { enterprise:String, group:Option<String>, member:Option<String>, period:String, credits:u32, confirmed:bool },
    Groups { enterprise: String },
    Members { enterprise: String, group: Option<String> },
    Usage { enterprise: String, group: Option<String>, member: Option<String>, days: u16, history_after: Option<String> },
}
pub(crate) fn key(text: &str) -> Result<i64, String> {
    text.parse::<i64>().ok().filter(|n| *n > 0 && n.to_string() == text)
        .ok_or_else(|| "企业、小组或成员编号无效。".into())
}
fn decimal<S: Serializer>(n: &i64, s: S) -> Result<S::Ok, S::Error> { s.collect_str(n) }

#[derive(Serialize, Deserialize)]
pub(crate) struct Company {
    #[serde(serialize_with = "decimal")]
    pub(crate) id: i64,
    name: String, pub(crate) role: String, pub(crate) status: String, seat_limit: u32, active_member_count: u32,
}
#[derive(Serialize, Deserialize)]
pub(crate) struct Group {
    #[serde(serialize_with = "decimal")]
    pub(crate) id: i64,
    #[serde(serialize_with = "decimal")]
    pub(crate) enterprise_id: i64,
    name: String, pub(crate) my_role: Option<String>,
    #[serde(default)] pub(crate) status: String,
}
#[derive(Serialize, Deserialize)]
pub(crate) struct Member {
    #[serde(serialize_with = "decimal")]
    user_id: i64, role: String, display_name: Option<String>,
}
#[derive(Serialize, Deserialize)]
pub(crate) struct Usage {
    timezone: String,
    items: Vec<Day>,
    #[serde(default, skip_serializing_if="Option::is_none")]
    historical_members: Option<HistoricalPage>,
}
#[derive(Serialize,Deserialize)]
struct HistoricalPage {
    items: Vec<HistoricalMember>,
    #[serde(serialize_with="optional_decimal")]
    next_after: Option<i64>,
}
fn optional_decimal<S: Serializer>(n:&Option<i64>,s:S)->Result<S::Ok,S::Error>{
    n.map(|v|v.to_string()).serialize(s)
}
#[derive(Serialize,Deserialize)]
struct HistoricalMember {
    #[serde(serialize_with="decimal")]
    user_id:i64,
}
#[derive(Serialize, Deserialize)]
pub(crate) struct Day {
    date: String,
    #[serde(serialize_with = "decimal")]
    input_tokens: i64,
    #[serde(serialize_with = "decimal")]
    output_tokens: i64,
    #[serde(serialize_with = "decimal")]
    reported_calls: i64,
    #[serde(serialize_with = "decimal")]
    unknown_calls: i64,
    #[serde(serialize_with = "decimal")]
    pending_calls: i64,
}
#[derive(Deserialize, Serialize)]
pub(crate) struct LimitRow {
    scope: String,
    #[serde(serialize_with="optional_decimal")] group_id:Option<i64>,
    #[serde(serialize_with="optional_decimal")] member_id:Option<i64>,
    #[serde(serialize_with="decimal")] limit_milli:i64,
    #[serde(serialize_with="decimal")] used_milli:i64,
    #[serde(serialize_with="decimal")] reserved_milli:i64,
    #[serde(serialize_with="decimal")] remaining_milli:i64,
}
#[derive(Deserialize,Serialize)]
pub(crate) struct Limits {period:String,timezone:String,items:Vec<LimitRow>}

#[derive(Serialize, Deserialize)]
pub(crate) struct ProactivePolicy {
    enabled: bool,
    monthly_credits: u32,
    version: u32,
    metering_ready: bool,
    worker_ready: bool,
}

const MAX_POLICY_CREDITS: u32 = 100_000_000;

impl ProactivePolicy {
    fn checked(self) -> Result<Self, String> {
        if self.monthly_credits > MAX_POLICY_CREDITS || (self.enabled && self.monthly_credits == 0) {
            return Err("主动讨论设置异常，请重新读取。".into());
        }
        Ok(self)
    }
}
fn valid_period(value:&str)->bool{
    let b=value.as_bytes();
    b.len()==7 && b[4]==b'-' && b[..4].iter().all(u8::is_ascii_digit)
        && b[..4]!=*b"0000" && value.get(5..).and_then(|m|m.parse::<u8>().ok()).is_some_and(|m|(1..=12).contains(&m))
        && b[5..].iter().all(u8::is_ascii_digit) && value!="9999-12"
}
fn quota_path(org:i64,group:Option<i64>,period:Option<&str>)->Result<String,String>{
    let mut path=format!("/api/billing/enterprises/{org}/limits");
    let mut args=Vec::new();
    if let Some(p)=period{if !valid_period(p){return Err("额度月份无效。".into());}args.push(format!("period={p}"));}
    if let Some(g)=group{args.push(format!("group_id={g}"));}
    if !args.is_empty(){path.push('?');path.push_str(&args.join("&"));}
    Ok(path)
}
fn checked_limits(v:Limits,group:Option<i64>,period:Option<&str>)->Result<Limits,String>{
    let mut seen=std::collections::HashSet::new();
    let valid = v.timezone=="Asia/Shanghai" && valid_period(&v.period) && period.is_none_or(|p| p==v.period) && v.items.iter().all(|r|{
        let scope=if r.member_id.is_some(){"member"}else if r.group_id.is_some(){"group"}else{"enterprise"};
        r.scope==scope && group.is_none_or(|g|r.group_id==Some(g))
            && r.group_id.is_none_or(|n|n>0) && r.member_id.is_none_or(|n|n>0)
            && [r.limit_milli,r.used_milli,r.reserved_milli].iter().all(|n|*n>=0)
            && r.remaining_milli==r.limit_milli.saturating_sub(r.used_milli).saturating_sub(r.reserved_milli).max(0)
            && seen.insert((r.group_id,r.member_id))
    });
    if !valid{return Err("额度账本与所选范围不一致，请重新读取。".into());}
    Ok(v)
}
async fn quota_authority(a:&DesktopAccount,s:&str,org:i64,group:Option<i64>)->Result<bool,String>{
    let company=companies(a,s).await?.into_iter().find(|r|r.id==org && r.status=="active")
        .ok_or("当前账号没有这家企业的额度管理权限。")?;
    let admin=matches!(company.role.as_str(),"admin"|"owner");
    if let Some(g)=group{
        let selected=groups(a,s,org).await?.into_iter().find(|v|v.id==g && v.enterprise_id==org && (v.status.is_empty() || v.status=="active"))
            .ok_or("该小组不可用。")?;
        if !admin && selected.my_role.as_deref()!=Some("leader"){return Err("当前账号没有该小组的额度管理权限。".into());}
    }else if !admin{return Err("只有企业管理员可以管理整个企业的额度。".into());}
    Ok(admin)
}
#[derive(Serialize)]
#[serde(untagged)]
pub(crate) enum Reply { Companies(Vec<Company>), Groups(Vec<Group>), Members(Vec<Member>), Usage(Usage), Limits(Limits), ProactivePolicy(ProactivePolicy) }

pub(crate) async fn companies(account: &DesktopAccount, scope: &str) -> Result<Vec<Company>,String> {
    account.authorized(scope, Method::GET, "/api/enterprises/mine", None, 2 * 1024 * 1024).await
}
pub(crate) async fn groups(account: &DesktopAccount, scope: &str, id: i64) -> Result<Vec<Group>,String> {
    account.authorized(scope, Method::GET, &format!("/api/enterprises/{id}/groups"), None, 2 * 1024 * 1024).await
}

impl Request {
    fn path(&self) -> Result<String, String> {
        let path = match self {
            Self::Mine => "/api/enterprises/mine".into(),
            Self::SetProactivePolicy { enabled, monthly_credits, .. }
                if *monthly_credits > MAX_POLICY_CREDITS || (*enabled && *monthly_credits == 0) => {
                return Err("请核对主动讨论预算。启用时至少需要 1 积分。".into());
            }
            Self::ProactivePolicy { enterprise } | Self::SetProactivePolicy { enterprise, .. } =>
                format!("/api/enterprises/{}/conversations/proactive-settings", key(enterprise)?),
            Self::Limits{enterprise,group,period}=>quota_path(key(enterprise)?,group.as_deref().map(key).transpose()?,period.as_deref())?,
            Self::SetLimit{enterprise,group,member,period,credits,confirmed}=>{
                if !confirmed || *credits>100_000_000 || !valid_period(period) {return Err("请确认月份及 0 至 100000000 的整数积分。".into());}
                group.as_deref().map(key).transpose()?;member.as_deref().map(key).transpose()?;
                quota_path(key(enterprise)?,None,None)?
            }
            Self::Groups { enterprise } => format!("/api/enterprises/{}/groups", key(enterprise)?),
            Self::Members { enterprise, group } => {
                let org = key(enterprise)?;
                match group {
                    Some(group) => format!("/api/enterprises/{org}/groups/{}/members", key(group)?),
                    None => format!("/api/enterprises/{org}/members"),
                }
            }
            Self::Usage { enterprise, group, member, days, history_after } => {
                if !matches!(days, 7 | 30 | 90) { return Err("请选择 7、30 或 90 天。".into()); }
                let mut path = format!("/api/billing/enterprises/{}/usage?days={days}", key(enterprise)?);
                if let Some(id) = group { path.push_str(&format!("&group_id={}", key(id)?)); }
                if let Some(id) = member { path.push_str(&format!("&member_id={}", key(id)?)); }
                if let Some(after)=history_after {
                    let cursor=if after=="0" {0} else {key(after)?};
                    path.push_str(&format!("&history_after={cursor}"));
                }
                path
            }
        };
        Ok(path)
    }

    pub(crate) async fn read(self, account: &DesktopAccount, scope: &str) -> Result<Reply,String> {
        async fn get<T: DeserializeOwned>(account: &DesktopAccount, scope: &str, path: &str) -> Result<T,String> {
            account.authorized(scope, Method::GET, path, None, 2 * 1024 * 1024).await
        }
        let path = self.path()?;
        Ok(match self {
            Self::Mine => Reply::Companies(companies(account,scope).await?),
            Self::ProactivePolicy { .. } => {
                Reply::ProactivePolicy(get::<ProactivePolicy>(account, scope, &path).await?.checked()?)
            }
            Self::SetProactivePolicy { enabled, monthly_credits, expected_version, .. } => {
                let _gate = account.identity_gate.lock().await;
                let input = serde_json::json!({ "enabled": enabled, "monthly_credits": monthly_credits,
                                               "expected_version": expected_version });
                let ack: ProactivePolicy = account.authorized_status(scope, Method::PUT, &path, Some(input), 8192)
                    .await.map_err(|(status, message)| if status == reqwest::StatusCode::CONFLICT {
                        "设置已变化，请重新读取并核对。".to_owned()
                    } else { message })?;
                let uncertain = "设置结果待核对，请重新读取。";
                if ack.enabled != enabled || ack.monthly_credits != monthly_credits
                    || !(expected_version..=expected_version.saturating_add(1)).contains(&ack.version) {
                    return Err(uncertain.into());
                }
                let current = get::<ProactivePolicy>(account, scope, &path).await.map_err(|_| uncertain)?.checked()?;
                if current.version != ack.version || current.enabled != enabled || current.monthly_credits != monthly_credits {
                    return Err(uncertain.into());
                }
                Reply::ProactivePolicy(current)
            }
            Self::Groups { enterprise } => Reply::Groups(groups(account,scope,key(&enterprise)?).await?),
            Self::Members { .. } => Reply::Members(get(account,scope,&path).await?),
            Self::Usage { .. } => Reply::Usage(get(account,scope,&path).await?),
            Self::Limits{enterprise,group,period}=>{
                let org=key(&enterprise)?;
                let g=group.as_deref().map(key).transpose()?;
                quota_authority(account,scope,org,g).await?;
                Reply::Limits(checked_limits(get(account,scope,&path).await?,g,period.as_deref())?)
            }
            Self::SetLimit{enterprise,group,member,period,credits,..}=>{
                let _gate=account.identity_gate.lock().await;
                let org=key(&enterprise)?;
                let g=group.as_deref().map(key).transpose()?;
                let m=member.as_deref().map(key).transpose()?;
                let admin=quota_authority(account,scope,org,g).await?;
                if let Some(id)=m {
                    let members_path=match g{
                        Some(g)=>format!("/api/enterprises/{org}/groups/{g}/members"),
                        None=>format!("/api/enterprises/{org}/members"),
                    };
                    let members:Vec<Member>=get(account,scope,&members_path).await?;
                    if !members.iter().any(|p|p.user_id==id && (admin || p.role!="leader")) {
                        return Err("当前账号无权调整此成员的额度。".into());
                    }
                }
                let kind=if m.is_some(){"member"}else if g.is_some(){"group"}else{"enterprise"};
                let body=serde_json::json!({"period":period,"scope":kind,"limit_credits":credits,"group_id":g,"member_id":m});
                let row:LimitRow=account.authorized_status(scope,Method::PUT,&path,Some(body),256*1024).await.map_err(|(status,message)| {
                    if status.is_server_error() {"额度结果待确认，请刷新原月份核对。".to_string()}else{message}
                })?;
                let matches=|r:&LimitRow|r.scope==kind && r.group_id==g && r.member_id==m && r.limit_milli==i64::from(credits)*1000;
                if !matches(&row){return Err("写入回执的范围或额度不符，请重新核对。".into());}
                let read_path=quota_path(org,g,Some(&period))?;
                let result=get(account,scope,&read_path).await.map_err(|_|"额度结果待确认，请刷新原月份核对。")?;
                let verified=checked_limits(result,g,Some(&period))?;
                if !verified.items.iter().any(matches){return Err("额度已变化，请刷新原月份核对。".into());}
                Reply::Limits(verified)
            }
        })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn monthly_limits_reject_wrong_scope_and_keep_exact_balance() {
        let value = json!({"period":"2026-12","timezone":"Asia/Shanghai","items":[{
            "scope":"member","member_id":9007199254740993_i64,"group_id":7,"limit_milli":4000,
            "used_milli":1599,"reserved_milli":400,"remaining_milli":2001
        }]});
        let parse=||serde_json::from_value::<Limits>(value.clone()).unwrap();
        assert!(checked_limits(parse(),Some(8),Some("2026-12")).is_err());
        assert!(checked_limits(parse(),Some(7),Some("2027-01")).is_err());
        let mut stale=parse();stale.items[0].remaining_milli=2002;
        assert!(checked_limits(stale,None,None).is_err());
        let exact=checked_limits(parse(),Some(7),Some("2026-12")).unwrap();
        assert_eq!(serde_json::to_value(exact).unwrap()["items"][0]["member_id"],"9007199254740993");
        assert!(quota_path(1,None,Some("2026-00")).is_err());
    }
    #[test]
    fn scoped_paths_and_identifiers_are_exact() {
        let make=|v|serde_json::from_value::<Request>(v).unwrap().path();
        assert_eq!(make(json!({"action":"members","enterprise":"9007199254740993","group":"42"})).unwrap(),"/api/enterprises/9007199254740993/groups/42/members");
        assert_eq!(make(json!({"action":"usage","enterprise":"1","group":"2","member":"3","days":90})).unwrap(),"/api/billing/enterprises/1/usage?days=90&group_id=2&member_id=3");
        assert!(make(json!({"action":"usage","enterprise":"1","days":0})).is_err());
        for id in ["0", "-2", "01", "1?user=2", "9223372036854775808"] {assert!(make(json!({"action":"members","enterprise":id})).is_err());}
        assert!(serde_json::from_value::<Request>(json!({"action":"groups","enterprise":"1","url":"https://test"})).is_err());
        let day:Day=serde_json::from_value(json!({"date":"2026-11-20","input_tokens":9007199254740993_i64,"output_tokens":1,"reported_calls":1,"unknown_calls":0,"pending_calls":0})).unwrap();
        assert_eq!(serde_json::to_value(day).unwrap()["input_tokens"],"9007199254740993");
    }
}
