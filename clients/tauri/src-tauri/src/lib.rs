#[cfg(not(desktop))]
compile_error!("This package targets desktop. Use the independent iOS or Android application.");

mod desktop_account;
mod desktop_account_wallet;
mod desktop_account_community;
mod desktop_account_assets;
mod desktop_org_actions;
mod desktop_report_templates;
mod desktop_rate_governance;
mod desktop_wallet_admin;
mod desktop_account_provider;
mod desktop_exchange_submissions;
mod desktop_role_assignments;
mod desktop_rbac_center;
mod desktop_parity_ops;
mod desktop_feedback_admin;
mod desktop_version_actions;
mod desktop_beta_codes;
mod desktop_issue_actions;
mod desktop_quality_review;
mod desktop_personal_actions;
mod desktop_admin_actions;
mod desktop_sections;
mod desktop_finance;
mod desktop_finance_records;
mod desktop_library;
mod desktop_sources;
mod desktop_knowledge;
mod desktop_records;
mod desktop_catalog;
mod desktop_personal;
mod desktop_assistant;
mod desktop_analytics;
mod desktop_agent_runtime;
mod desktop_billing;
mod desktop_billing_checkout;
mod desktop_device;
mod desktop_trusted_device;
mod desktop_enterprise_activity;
mod desktop_enterprise_assistant;
mod desktop_enterprise_chat;
mod desktop_enterprise_community;
mod desktop_enterprise_directory;
mod desktop_enterprise_workspace;
mod desktop_hosting;
mod desktop_model;
mod local_assistant;
#[cfg(any(target_os = "linux", target_os = "macos"))]
mod local_edit_journal;
mod local_git_head;
mod local_memory;
mod local_review_rules;
mod local_review_store;
mod local_workspace;
mod local_workspace_snapshot;
mod local_rule_sandbox;
mod workspace_window;

pub fn run() -> tauri::Result<()> {
    use tauri::Emitter;
    use tauri_plugin_notification::NotificationExt;

    let app = workspace_window::configure(tauri::Builder::default())
        .setup(|app| {
            workspace_window::open_or_focus(app.handle())?;
            workspace_window::build_tray(app.handle())?;
            let app_for_notif = app.handle().clone();
            let _ = app.notification().on_action(move |action| {
                let _ = workspace_window::open_or_focus(&app_for_notif);
                if let Some(link) = action
                    .notification()
                    .and_then(|n| n.extra().get("deep_link"))
                    .and_then(|v| v.as_str())
                {
                    if link.starts_with("prism://") {
                        let _ = app_for_notif.emit_to("workspace", "prism:deep-link", link.to_string());
                    }
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!())?;
    app.run(|_app_handle, _event| {
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Opened { urls } = _event {
            let links = urls
                .into_iter()
                .filter(|u| u.scheme() == "prism")
                .map(|u| u.to_string())
                .collect::<Vec<_>>();
            if !links.is_empty() {
                let _ = workspace_window::open_or_focus(_app_handle);
                for link in links {
                    let _ = _app_handle.emit_to("workspace", "prism:deep-link", link);
                }
            }
        }
    });
    Ok(())
}
