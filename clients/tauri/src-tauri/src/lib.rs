use tauri::{Url, WebviewUrl, WebviewWindowBuilder};

const PRISM_START: &str = "https://www.lijiadong.cn/";

fn allows_navigation(start: &Url, destination: &Url) -> bool {
    destination.scheme() == "https"
        && destination.origin() == start.origin()
        && destination.username().is_empty()
        && destination.password().is_none()
}

#[cfg(mobile)]
#[tauri::mobile_entry_point]
fn run_mobile() {
    run().expect("failed to run Prism");
}

pub fn run() -> tauri::Result<()> {
    tauri::Builder::default()
        .setup(|app| {
            let start = Url::parse(PRISM_START)?;
            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(start.clone()))
                .title("Prism")
                .disable_drag_drop_handler()
                .on_navigation(move |destination| allows_navigation(&start, destination));

            #[cfg(desktop)]
            let window = window
                .inner_size(1200.0, 800.0)
                .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny);

            window.build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
}

#[cfg(test)]
mod navigation_tests;
