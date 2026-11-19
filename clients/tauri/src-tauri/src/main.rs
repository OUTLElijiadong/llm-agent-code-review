#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::{webview::NewWindowResponse, Url, WebviewUrl, WebviewWindowBuilder};

const PRISM_START: &str = "https://www.lijiadong.cn/";

fn allows_navigation(start: &Url, destination: &Url) -> bool {
    destination.scheme() == "https"
        && destination.origin() == start.origin()
        && destination.username().is_empty()
        && destination.password().is_none()
}

fn main() -> tauri::Result<()> {
    tauri::Builder::default()
        .setup(|app| {
            let start = Url::parse(PRISM_START)?;
            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(start.clone()))
                .title("Prism")
                .inner_size(1200.0, 800.0)
                .disable_drag_drop_handler()
                .on_navigation(move |destination| allows_navigation(&start, destination))
                .on_new_window(|_, _| NewWindowResponse::Deny)
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
}

#[cfg(test)]
mod navigation_tests;
