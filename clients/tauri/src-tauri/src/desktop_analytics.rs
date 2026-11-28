use super::desktop_account::{DesktopAccount, EXPIRED};
use reqwest::{Method, StatusCode};
use serde::Deserialize;
use serde_json::{json, Value};

const LIMIT: usize = 4 * 1024 * 1024;
const ADMIN_DENIED: &str = "仅管理员可查看系统全景数据。";

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum AnalyticsRequest {
    UserOverview {
        #[serde(default)]
        days: Option<u16>,
    },
    RunningTasks {},
    TokenUsage {
        #[serde(default)]
        days: Option<u16>,
        #[serde(default)]
        enterprise_id: Option<String>,
        #[serde(default)]
        group_id: Option<String>,
    },
    AdminCommandCenter {
        #[serde(default)]
        days: Option<u16>,
    },
}

fn clamp_days(days: Option<u16>) -> u16 {
    match days.unwrap_or(30) {
        1..=7 => 7,
        8..=45 => 30,
        _ => 90,
    }
}

fn valid_opt_id(raw: Option<&str>) -> Result<Option<&str>, String> {
    match raw {
        None => Ok(None),
        Some("") => Ok(None),
        Some(s)
            if !s.is_empty()
                && s.len() <= 20
                && !s.starts_with('0')
                && s.bytes().all(|b| b.is_ascii_digit()) =>
        {
            Ok(Some(s))
        }
        _ => Err("筛选范围编号无效。".into()),
    }
}

async fn optional_get(
    account: &DesktopAccount,
    scope: &str,
    path: &str,
) -> Result<Option<Value>, String> {
    match account
        .authorized_status::<Value>(scope, Method::GET, path, None, LIMIT)
        .await
    {
        Ok(value) => Ok(Some(value)),
        Err((StatusCode::UNAUTHORIZED, _)) => Err(EXPIRED.into()),
        Err(_) => Ok(None),
    }
}

async fn verified_enterprise_role(
    account: &DesktopAccount,
    scope: &str,
    target_eid: Option<&str>,
) -> Result<(Vec<Value>, Option<Value>), String> {
    let companies = optional_get(account, scope, "/api/enterprises/mine")
        .await?
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default();
    let matched = match target_eid {
        Some(want) => companies.iter().find(|c| {
            c["id"]
                .as_i64()
                .map(|n| n.to_string())
                .as_deref()
                == Some(want)
                || c["id"].as_str() == Some(want)
        }).cloned(),
        None => companies.first().cloned(),
    };
    Ok((companies, matched))
}

impl AnalyticsRequest {
    pub(crate) async fn execute(self, account: &DesktopAccount, scope: &str) -> Result<Value, String> {
        let me: Value = account
            .authorized(scope, Method::GET, "/api/auth/me", None, 256 * 1024)
            .await?;
        let role = me["role"].as_str().unwrap_or("user");
        let is_admin = matches!(role, "admin" | "super_admin");
        let is_super_admin = role == "super_admin";

        match self {
            Self::UserOverview { days } => {
                let d = clamp_days(days);
                let summary = optional_get(account, scope, "/api/dashboard/summary").await?;
                let risk = optional_get(
                    account,
                    scope,
                    &format!("/api/dashboard/risk-distribution?days={d}"),
                )
                .await?;
                let issue_types = optional_get(
                    account,
                    scope,
                    &format!("/api/dashboard/issue-type-statistics?days={d}"),
                )
                .await?;
                let score_trend =
                    optional_get(account, scope, "/api/dashboard/score-trend?limit=10").await?;
                let frequency = optional_get(
                    account,
                    scope,
                    &format!("/api/dashboard/review-frequency?days={d}"),
                )
                .await?;
                let running = optional_get(account, scope, "/api/dashboard/running").await?;
                let token_usage =
                    optional_get(account, scope, &format!("/api/me/token-usage?days={d}")).await?;
                let billing_usage =
                    optional_get(account, scope, &format!("/api/billing/usage?days={d}")).await?;
                let wallet = optional_get(account, scope, "/api/billing/wallet").await?;

                Ok(json!({
                    "days": d,
                    "role": role,
                    "summary": summary,
                    "risk_distribution": risk.unwrap_or_else(|| json!([])),
                    "issue_types": issue_types.unwrap_or_else(|| json!([])),
                    "score_trend": score_trend.unwrap_or_else(|| json!([])),
                    "review_frequency": frequency.unwrap_or_else(|| json!([])),
                    "running": running.unwrap_or_else(|| json!({ "reviews": [], "agents": [] })),
                    "token_usage": token_usage,
                    "billing_usage": billing_usage,
                    "wallet": wallet,
                }))
            }
            Self::RunningTasks {} => {
                let running = optional_get(account, scope, "/api/dashboard/running")
                    .await?
                    .unwrap_or_else(|| json!({ "reviews": [], "agents": [] }));
                let recent_tasks = optional_get(
                    account,
                    scope,
                    "/api/review/tasks?page=1&page_size=12",
                )
                .await?;
                let ops_jobs = if is_admin {
                    optional_get(account, scope, "/api/admin/jobs")
                        .await?
                        .unwrap_or_else(|| json!([]))
                } else {
                    json!([])
                };
                let running_ops_runs = if is_admin {
                    optional_get(account, scope, "/api/admin/jobs/runs")
                        .await?
                        .and_then(|v| v.as_array().cloned())
                        .unwrap_or_default()
                        .into_iter()
                        .filter(|r| r["status"] == "running")
                        .collect::<Vec<_>>()
                } else {
                    Vec::new()
                };
                Ok(json!({
                    "running": running,
                    "recent_tasks": recent_tasks.unwrap_or_else(|| json!({ "items": [], "total": 0 })),
                    "ops_jobs": ops_jobs,
                    "running_ops_runs": running_ops_runs,
                }))
            }
            Self::TokenUsage {
                days,
                enterprise_id,
                group_id,
            } => {
                let d = clamp_days(days);
                let eid_opt = valid_opt_id(enterprise_id.as_deref())?;
                let gid_opt = valid_opt_id(group_id.as_deref())?;

                let personal_tokens =
                    optional_get(account, scope, &format!("/api/me/token-usage?days={d}")).await?;
                let billing_usage =
                    optional_get(account, scope, &format!("/api/billing/usage?days={d}")).await?;
                let grant_usage = optional_get(account, scope, "/api/billing/token-usage").await?;
                let wallet = optional_get(account, scope, "/api/billing/wallet").await?;

                let (companies, active_company) =
                    verified_enterprise_role(account, scope, eid_opt).await?;
                let mut enterprise_block = Value::Null;
                if let Some(comp) = active_company {
                    let cid = comp["id"]
                        .as_i64()
                        .map(|n| n.to_string())
                        .or_else(|| comp["id"].as_str().map(str::to_owned))
                        .unwrap_or_default();
                    if !cid.is_empty() {
                        let groups = optional_get(
                            account,
                            scope,
                            &format!("/api/enterprises/{cid}/groups"),
                        )
                        .await?
                        .unwrap_or_else(|| json!([]));
                        let usage_path = match gid_opt {
                            Some(g) => format!("/api/billing/enterprises/{cid}/usage?days={d}&group_id={g}"),
                            None => format!("/api/billing/enterprises/{cid}/usage?days={d}"),
                        };
                        let limits_path = match gid_opt {
                            Some(g) => format!("/api/billing/enterprises/{cid}/limits?group_id={g}"),
                            None => format!("/api/billing/enterprises/{cid}/limits"),
                        };
                        let ent_usage = optional_get(account, scope, &usage_path).await?;
                        let ent_limits = optional_get(account, scope, &limits_path).await?;
                        let ent_wallet = optional_get(
                            account,
                            scope,
                            &format!("/api/billing/enterprises/{cid}/wallet"),
                        )
                        .await?;
                        enterprise_block = json!({
                            "enterprise": comp,
                            "groups": groups,
                            "selected_group_id": gid_opt,
                            "usage": ent_usage,
                            "limits": ent_limits,
                            "wallet": ent_wallet,
                        });
                    }
                }

                let platform_tokens = if is_admin {
                    optional_get(
                        account,
                        scope,
                        &format!("/api/admin/overview/token-usage?days={d}"),
                    )
                    .await?
                } else {
                    None
                };

                Ok(json!({
                    "days": d,
                    "role": role,
                    "personal_tokens": personal_tokens,
                    "billing_usage": billing_usage,
                    "grant_usage": grant_usage,
                    "wallet": wallet,
                    "companies": companies,
                    "enterprise": enterprise_block,
                    "platform_tokens": platform_tokens,
                }))
            }
            Self::AdminCommandCenter { days } => {
                if !is_admin {
                    return Err(ADMIN_DENIED.into());
                }
                let d = clamp_days(days);
                let system = optional_get(account, scope, "/api/admin/overview/system").await?;
                let security = optional_get(account, scope, "/api/admin/overview/security").await?;
                let geo = optional_get(account, scope, "/api/admin/overview/geo")
                    .await?
                    .unwrap_or_else(|| json!([]));
                let agents_activity =
                    optional_get(account, scope, "/api/admin/overview/agents-activity")
                        .await?
                        .unwrap_or_else(|| json!([]));
                let token_usage = optional_get(
                    account,
                    scope,
                    &format!("/api/admin/overview/token-usage?days={d}"),
                )
                .await?;
                let governance =
                    optional_get(account, scope, "/api/admin/governance/overview").await?;
                let promotions =
                    optional_get(account, scope, "/api/admin/governance/temporary-promotions")
                        .await?;
                let ops_jobs = optional_get(account, scope, "/api/admin/jobs")
                    .await?
                    .unwrap_or_else(|| json!([]));
                let ops_runs = optional_get(account, scope, "/api/admin/jobs/runs")
                    .await?
                    .unwrap_or_else(|| json!([]));
                let running_overview =
                    optional_get(account, scope, "/api/dashboard/running").await?;
                let finance = if is_super_admin {
                    optional_get(account, scope, &format!("/api/billing/admin/overview?days={d}"))
                        .await?
                } else {
                    None
                };

                Ok(json!({
                    "days": d,
                    "role": role,
                    "can_view_finance": is_super_admin,
                    "system": system,
                    "security": security,
                    "geo": geo,
                    "agents_activity": agents_activity,
                    "token_usage": token_usage,
                    "governance": governance,
                    "promotions": promotions,
                    "ops_jobs": ops_jobs,
                    "ops_runs": ops_runs,
                    "running": running_overview,
                    "finance": finance,
                }))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clamps_days_to_supported_windows() {
        assert_eq!(clamp_days(None), 30);
        assert_eq!(clamp_days(Some(3)), 7);
        assert_eq!(clamp_days(Some(7)), 7);
        assert_eq!(clamp_days(Some(30)), 30);
        assert_eq!(clamp_days(Some(90)), 90);
        assert_eq!(clamp_days(Some(365)), 90);
    }

    #[test]
    fn validates_optional_scope_ids() {
        assert_eq!(valid_opt_id(None).unwrap(), None);
        assert_eq!(valid_opt_id(Some("")).unwrap(), None);
        assert_eq!(valid_opt_id(Some("42")).unwrap(), Some("42"));
        assert!(valid_opt_id(Some("0")).is_err());
        assert!(valid_opt_id(Some("01")).is_err());
        assert!(valid_opt_id(Some("../1")).is_err());
    }

    #[test]
    fn rejects_unknown_analytics_actions_or_fields() {
        assert!(serde_json::from_value::<AnalyticsRequest>(json!({
            "action": "admin_command_center",
            "days": 30,
            "extra": 1
        }))
        .is_err());
        assert!(serde_json::from_value::<AnalyticsRequest>(json!({
            "action": "user_overview",
            "days": 7
        }))
        .is_ok());
    }
}
