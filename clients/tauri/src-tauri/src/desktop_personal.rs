use reqwest::Method;
use serde::{Deserialize, Serialize, Serializer};

use super::desktop_account::DesktopAccount;

#[derive(Deserialize)]
#[serde(tag = "view", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum PersonalRequest {
    Profile,
    ChangePassword { old_password: String, new_password: String },
    Logs { days: u8 },
    Ledger { days: u8 },
}

// Account IDs, token counters and milli-credit balances must round-trip above JS's safe integer limit.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(transparent)]
struct Number(u64);

impl Serialize for Number {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.0.to_string())
    }
}

fn personal_avatar<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<String>, D::Error> {
    let value = Option::<String>::deserialize(deserializer)?;
    Ok(super::desktop_personal_actions::safe_avatar(value.as_deref()).map(str::to_owned))
}

#[derive(Deserialize, Serialize)]
pub(crate) struct Profile {
    id: Number,
    username: String,
    nickname: Option<String>,
    #[serde(default, deserialize_with = "personal_avatar")]
    avatar: Option<String>,
    email: Option<String>,
    role: String,
    status: i16,
    last_login: Option<String>,
    create_time: Option<String>,
}

#[derive(Deserialize, Serialize)]
struct LogDay {
    date: String,
    tokens: Option<Number>,
    calls: Number,
    known_calls: Number,
    unknown_calls: Number,
}

#[derive(Deserialize, Serialize)]
struct PlatformDay {
    date: String,
    tokens: Option<Number>,
    input_tokens: Option<Number>,
    output_tokens: Option<Number>,
    calls: Number,
    settled_calls: Number,
    unknown_calls: Number,
    pending_calls: Number,
    actual_cost_cny_micros: Number,
}

#[derive(Deserialize, Serialize)]
struct PlatformUsage {
    timezone: String,
    days: u8,
    start_date: String,
    end_date: String,
    total_tokens: Option<Number>,
    input_tokens: Option<Number>,
    output_tokens: Option<Number>,
    calls: Number,
    settled_calls: Number,
    unknown_calls: Number,
    pending_calls: Number,
    actual_cost_cny_micros: Number,
    daily: Vec<PlatformDay>,
}

#[derive(Deserialize, Serialize)]
pub(crate) struct LogUsage {
    timezone: String,
    days: u8,
    start_date: String,
    end_date: String,
    total_tokens: Number,
    input_tokens: Number,
    output_tokens: Number,
    known_calls: Number,
    unknown_calls: Number,
    component_unknown_calls: Number,
    daily: Vec<LogDay>,
    platform_cost: PlatformUsage,
}

#[derive(Deserialize, Serialize)]
struct LedgerDay {
    date: String,
    input_tokens: Number,
    output_tokens: Number,
    reported_calls: Number,
    unknown_calls: Number,
    pending_calls: Number,
    charged_milli: Number,
    enterprise_wallet_charged_milli: Number,
    personal_wallet_charged_milli: Number,
    server_tool_search_calls: Number,
    server_tool_fetch_calls: Number,
    server_tool_usage_reported_calls: Number,
    search_success_calls: Number,
    fetch_success_calls: Number,
    search_charged_milli: Number,
    fetch_charged_milli: Number,
    search_unknown_calls: Number,
    fetch_unknown_calls: Number,
    search_unknown_milli: Number,
    fetch_unknown_milli: Number,
    search_pending_calls: Number,
    fetch_pending_calls: Number,
    search_pending_milli: Number,
    fetch_pending_milli: Number,
    search_not_billable_calls: Number,
    fetch_not_billable_calls: Number,
    enterprise_personal_fallback_milli: Number,
    personal_wallet_total_milli: Number,
}

#[derive(Deserialize, Serialize)]
pub(crate) struct LedgerUsage {
    timezone: String,
    items: Vec<LedgerDay>,
    scope_note: String,
}

#[derive(Serialize)]
#[serde(untagged)]
pub(crate) enum PersonalReply {
    Profile(Profile),
    PasswordChanged(()),
    Logs(LogUsage),
    Ledger(LedgerUsage),
}

fn days_path(base: &str, days: u8) -> Result<String, String> {
    if !matches!(days, 7 | 30 | 90) {
        return Err("请选择 7、30 或 90 天。".to_owned());
    }
    Ok(format!("{base}?days={days}"))
}

fn validate_password(old: &str, new: &str) -> Result<(), String> {
    if !(6..=64).contains(&old.chars().count()) {
        return Err("旧密码长度应为 6 至 64 个字符。".into());
    }
    if !(15..=64).contains(&new.chars().count()) || new.len() > 72 {
        return Err("新密码应为 15 至 64 个字符，编码后最多 72 字节。".into());
    }
    Ok(())
}

impl PersonalRequest {
    pub(crate) async fn read(self, account: &DesktopAccount, scope: &str) -> Result<PersonalReply, String> {
        let invalid = || "用量回执与所选时间不一致。".to_owned();
        match self {
            Self::Profile => {
                let value = account.authorized(scope, Method::GET, "/api/auth/me", None, 16384).await?;
                Ok(PersonalReply::Profile(value))
            }
            Self::ChangePassword { old_password, new_password } => {
                validate_password(&old_password, &new_password)?;
                account.change_password(scope, &old_password, &new_password).await?;
                Ok(PersonalReply::PasswordChanged(()))
            }
            Self::Logs { days } => {
                let path = days_path("/api/me/token-usage", days)?;
                let value: LogUsage = account.authorized(scope, Method::GET, &path, None, 196608).await?;
                if value.timezone != "UTC" || value.days != days || value.daily.len() != days as usize
                    || value.platform_cost.timezone != "UTC" || value.platform_cost.days != days
                    || value.platform_cost.daily.len() != days as usize {
                    return Err(invalid());
                }
                Ok(PersonalReply::Logs(value))
            }
            Self::Ledger { days } => {
                let path = days_path("/api/billing/usage", days)?;
                let value: LedgerUsage = account.authorized(scope, Method::GET, &path, None, 262144).await?;
                if value.timezone != "UTC" || value.items.len() != days as usize {
                    return Err(invalid());
                }
                Ok(PersonalReply::Ledger(value))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_only_the_current_account_and_permitted_periods() {
        assert!(days_path("/api/me/token-usage", 90).unwrap().ends_with("?days=90"));
        assert!(days_path("/api/me/token-usage", 89).is_err());
        assert!(serde_json::from_value::<PersonalRequest>(json!({"view":"ledger","days":7,"user_id":2})).is_err());
        assert!(serde_json::from_value::<PersonalRequest>(json!({"view":"raw","path":"/api/admin"})).is_err());
    }

    #[test]
    fn checks_unicode_password_length_and_utf8_byte_limit_without_trimming() {
        assert!(validate_password("old-secret", &"语".repeat(24)).is_ok());
        assert!(validate_password("old-secret", &"语".repeat(25)).is_err());
        assert!(validate_password("short", &"x".repeat(16)).is_err());
    }

    #[test]
    fn counts_round_trip_exactly_and_private_response_fields_never_reach_the_renderer() {
        let profile: Profile = serde_json::from_value(json!({
            "id": 9_007_199_254_740_993_u64, "username":"user", "role":"user", "status":1,
            "unrelated_secret":"should never leave Rust"
        })).unwrap();
        let view = serde_json::to_value(profile).unwrap();
        assert_eq!(view["id"], "9007199254740993");
        assert!(view.get("unrelated_secret").is_none());
        let row: LogDay = serde_json::from_value(json!({
            "date":"2026-01-01","tokens":null,"calls":1,"known_calls":0,"unknown_calls":1
        })).unwrap();
        assert!(row.tokens.is_none());
    }
}
