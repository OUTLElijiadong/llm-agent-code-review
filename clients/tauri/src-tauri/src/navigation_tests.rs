use super::{allows_navigation, PRISM_START};
use tauri::Url;

#[test]
fn accepts_routes_on_the_prism_origin() {
    let start = Url::parse(PRISM_START).unwrap();
    for route in ["/", "/login", "/billing", "/enterprise?section=usage", "/#workspace"] {
        assert!(allows_navigation(&start, &start.join(route).unwrap()));
    }
}

#[test]
fn restricts_navigation_to_https_prism_pages() {
    let start = Url::parse(PRISM_START).unwrap();
    for destination in [
        "http://www.lijiadong.cn/",
        "https://lijiadong.cn/",
        "https://www.lijiadong.cn.example.invalid/",
        "https://www.lijiadong.cn:444/",
        "https://user@www.lijiadong.cn/",
        "blob:https://www.lijiadong.cn/preview",
        "file:///tmp/example.html",
        "about:blank",
        "mailto:test@example.invalid",
    ] {
        assert!(!allows_navigation(&start, &Url::parse(destination).unwrap()));
    }
}
