use super::*;
use crate::desktop_personal_actions::{execute, Request};
use serde_json::json;
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::TcpListener,
};

#[test]
fn personal_action_upload_uses_human_token_fixed_multipart_then_gets_the_profile() {
    let server = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = server.local_addr().unwrap();
    let thread = std::thread::spawn(move || {
        for (method, path, data) in [
            ("POST", "/api/me/avatar/image", json!({"avatar":"upload"})),
            ("GET", "/api/auth/me", json!({"id":21,"avatar":"upload"})),
            (
                "GET",
                "/api/maintenance/9",
                json!({"id":9,"user_id":22,"status":"pending"}),
            ),
            (
                "PUT",
                "/api/me/profile",
                json!({"user_id":21,"goals":"first"}),
            ),
            (
                "GET",
                "/api/me/profile",
                json!({"user_id":21,"goals":"changed elsewhere"}),
            ),
        ] {
            let (mut stream, _) = server.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(4)))
                .unwrap();
            let mut reader = BufReader::new(&stream);
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            assert_eq!(line.trim_end(), format!("{method} {path} HTTP/1.1"));
            let mut headers = String::new();
            loop {
                line.clear();
                assert!(reader.read_line(&mut line).unwrap() > 0);
                if line == "\r\n" {
                    break;
                }
                headers.push_str(&line.to_ascii_lowercase());
            }
            assert!(headers.contains("authorization: bearer isolated-personal-token\r\n"));
            let length = headers
                .lines()
                .find_map(|h| h.strip_prefix("content-length: "))
                .unwrap_or("0")
                .parse::<usize>()
                .unwrap();
            let mut raw = vec![0; length];
            reader.read_exact(&mut raw).unwrap();
            if path.ends_with("/image") {
                let boundary = headers
                    .lines()
                    .find_map(|h| h.strip_prefix("content-type: multipart/form-data; boundary="))
                    .unwrap();
                let body = String::from_utf8(raw).unwrap();
                assert!(body.starts_with(&format!("--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"avatar\"\r\n")));
                assert!(body.ends_with(&format!(
                    "\r\n\r\nisolated-image-bytes\r\n--{boundary}--\r\n"
                )));
            }
            let body = json!({"code":0,"data":data}).to_string();
            write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).unwrap();
        }
    });
    tauri::async_runtime::block_on(async {
        let account = DesktopAccount {
            test_origin: Some(format!("http://{address}")),
            ..Default::default()
        };
        let human = DesktopAccount::session(
            serde_json::from_value(json!({
                "access_token":"isolated-personal-token","token_type":"bearer","expires_in":120,
                "user":{"id":21,"username":"one","role":"user"}
            }))
            .unwrap(),
        )
        .unwrap();
        let scope = human.scope.to_string();
        *account.state.lock().await = Some(human);
        let decode = |value| serde_json::from_value::<Request>(value).unwrap();
        assert_eq!(
            execute(
                &account,
                "stale",
                decode(json!({"action":"close_ticket","id":"9"}))
            )
            .await
            .unwrap_err(),
            EXPIRED
        );
        let result = execute(
            &account,
            &scope,
            decode(
                json!({"action":"upload_avatar","image":STANDARD.encode(b"isolated-image-bytes")}),
            ),
        )
        .await
        .unwrap();
        assert_eq!(result["verified"], true);
        assert!(execute(
            &account,
            &scope,
            decode(json!({"action":"close_ticket","id":"9"}))
        )
        .await
        .unwrap_err()
        .contains("本人"));
        assert!(execute(
            &account,
            &scope,
            decode(json!({"action":"save_preferences","changes":{"goals":"first"}}))
        )
        .await
        .unwrap_err()
        .contains("尚未核对"));
    });
    thread.join().unwrap();
}
