use super::desktop_account::DesktopAccount;
use reqwest::{Method, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const ROUTE: &str = "/api/api-config";
const LIMIT: usize = 128 * 1024;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Provider {
    Deepseek,
    Openai,
    Custom,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Draft {
    provider: Provider,
    base_url: String,
    model: String,
    api_key: String,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Request {
    Read,
    Save { config: Draft },
    Reset { confirmed: bool },
    Test { config: Draft, confirmed: bool },
}

fn display_url(raw: &str) -> Option<String> {
    let url = Url::parse(raw.trim()).ok()?;
    if url.scheme() != "https"
        || url.host_str()?.is_empty()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    Some(url.to_string().trim_end_matches('/').to_owned())
}
impl Draft {
    fn body(mut self, max_key: usize) -> Result<Value, String> {
        self.base_url = display_url(&self.base_url)
            .filter(|v| v.len() <= 512)
            .ok_or("请输入无认证参数的 HTTPS 接口地址。")?;
        self.model = self.model.trim().to_owned();
        self.api_key = self.api_key.trim().to_owned();
        if self.model.is_empty()
            || self.model.chars().count() > 128
            || self.model.chars().any(char::is_control)
            || self.api_key.is_empty()
            || self.api_key.chars().count() > max_key
            || self.api_key.chars().any(char::is_control)
        {
            return Err("请核对模型名称及本次输入的 API Key。".into());
        }
        Ok(json!(self))
    }
}
#[derive(Deserialize)]
struct Config {
    is_custom: bool,
    is_active: bool,
    provider: String,
    model: String,
    base_url: String,
    api_key_masked: String,
}
impl Config {
    fn view(self) -> Value {
        // 仅传递是否配置凭证。即使服务端误把密钥放进掩码字段，界面也无法读到它。
        let has_key = match self.api_key_masked.as_str() {
            "" => Some(false),
            "****" => None, // The service uses the same mask for empty and short keys.
            _ => Some(true),
        };
        json!({"is_custom":self.is_custom,"is_active":self.is_active,"provider":self.provider,"model":self.model,
           "base_url":display_url(&self.base_url),"has_key":has_key})
    }
}
#[derive(Deserialize)]
struct Probe {
    success: bool,
    duration_ms: u64,
}

impl Request {
    pub(crate) async fn run(self, account: &DesktopAccount, scope: &str) -> Result<Value, String> {
        match self {
            Self::Read => {
                let row: Config = account
                    .authorized(scope, Method::GET, ROUTE, None, LIMIT)
                    .await?;
                Ok(row.view())
            }
            Self::Save { config } => {
                let row: Config = account
                    .authorized(scope, Method::PUT, ROUTE, Some(config.body(256)?), LIMIT)
                    .await?;
                if !row.is_custom {
                    return Err("请重新读取账号模型配置。".into());
                }
                Ok(row.view())
            }
            Self::Reset { confirmed: true } => {
                let _: String = account
                    .authorized(scope, Method::DELETE, ROUTE, None, LIMIT)
                    .await?;
                Ok(Value::Null)
            }
            Self::Test {
                config,
                confirmed: true,
            } => {
                let mut payload = config.body(512)?;
                payload["max_retries"] = json!(0);
                payload["timeout_seconds"] = json!(12);
                let probe: Probe = account
                    .authorized(
                        scope,
                        Method::POST,
                        "/api/api-config/test",
                        Some(payload),
                        LIMIT,
                    )
                    .await?;
                Ok(json!({"success":probe.success,"duration_ms":probe.duration_ms}))
            }
            _ => Err("操作需要本人确认。".into()),
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn never_returns_secrets_or_credentials_in_address() {
        let c = Config {
            is_custom: true,
            is_active: true,
            provider: "custom".into(),
            model: "model".into(),
            base_url: "https://user:secret@localhost?token=secret".into(),
            api_key_masked: "accidentally-clear".into(),
        }
        .view();
        assert!(c["base_url"].is_null());
        assert_eq!(c["has_key"], true);
        assert!(!c.to_string().contains("secret") && !c.to_string().contains("accidentally-clear"));
        assert!(display_url("http://api.example.com").is_none());
    }
}
