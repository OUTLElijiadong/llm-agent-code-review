use super::*;
use crate::desktop_sections::Request;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::sync::{Arc, atomic::{AtomicBool, Ordering}};

#[test]
fn enterprise_sections_verify_bearer_role_and_group_before_reading() {
    let host = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = host.local_addr().unwrap();
    let revoked = Arc::new(AtomicBool::new(false));
    let revoke = revoked.clone();
    let outage = Arc::new(AtomicBool::new(false));
    let directory_down = outage.clone();
    let server = std::thread::spawn(move || {
        let mut business_reads = 0;
        for conn in host.incoming() {
            let mut conn = conn.unwrap();
            let mut reader = BufReader::new(&conn);
            let mut first = String::new();
            reader.read_line(&mut first).unwrap();
            let path = first.split_whitespace().nth(1).unwrap();
            if path == "/done" { break; }
            let mut saw_token = false;
            loop {
                let mut line = String::new();
                assert!(reader.read_line(&mut line).unwrap() > 0);
                if line == "\r\n" { break; }
                saw_token |= line.trim().eq_ignore_ascii_case("Authorization: Bearer synthetic-section-owner");
            }
            assert!(saw_token);
            if path == "/api/enterprises/mine" && directory_down.load(Ordering::SeqCst) {
                write!(conn,"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap();
                continue;
            }
            let company = |id,role| serde_json::json!({"id":id,"role":role,"status":"active","name":"示例","seat_limit":9,"active_member_count":1});
            let group = |id,org,role| serde_json::json!({"id":id,"enterprise_id":org,"my_role":role,"name":"组","status":"active"});
            let data = match path {
                "/api/auth/me" => serde_json::json!({"id":7,"username":"fixture","role":"user"}),
                "/api/rbac/users/7/roles" | "/api/rbac/users/7/permissions" => serde_json::json!([]),
                "/api/enterprises/mine" => serde_json::json!([company(1,"member"),company(2,"owner")]),
                "/api/enterprises/1/groups" => serde_json::json!([
                    group(101,1,if revoke.load(Ordering::SeqCst) { "member" } else { "leader" }),
                    group(109,1,"member"),group(777,2,"leader")
                ]),
                "/api/enterprises/2/groups" => serde_json::json!([group(201,2,"member")]),
                "/api/enterprises/1/groups/101/members" => {
                    business_reads += 1;
                    if business_reads == 2 { revoke.store(true, Ordering::SeqCst); }
                    serde_json::json!([{"user_id":8,"role":"member"}])
                }
                _ => panic!("unexpected business read: {path}"),
            };
            let body = serde_json::json!({"code":0,"data":data}).to_string();
            write!(conn,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).unwrap();
        }
        business_reads
    });
    tauri::async_runtime::block_on(async {
        let account = DesktopAccount { test_origin:Some(format!("http://{address}")),..Default::default() };
        let who = DesktopAccount::session(serde_json::from_value(serde_json::json!({
            "access_token":"synthetic-section-owner","token_type":"bearer","expires_in":120,
            "user":{"id":7,"username":"fixture","role":"user"}
        })).unwrap()).unwrap();
        let scope = who.scope.to_string();
        *account.state.lock().await=Some(who);
        let read = |panel, org:&str, group:Option<&str>| {
            let mut values=serde_json::json!({"enterprise":org});
            if let Some(id) = group { values["group"]=Value::String(id.into()); }
            serde_json::from_value::<Request>(serde_json::json!({"action":"read","key":"/enterprise?section=management","panel":panel,"values":values})).unwrap()
        };
        let menu=Request::Menu.read(&account,&scope).await.unwrap();
        assert!(menu.as_array().unwrap().iter().any(|s|s["key"]=="/enterprise?section=management"));
        let rows=read(1,"1",None).read(&account,&scope).await.unwrap();
        assert_eq!(rows["rows"].as_array().unwrap().len(),1);
        assert_eq!(rows["rows"][0][0],"101");
        assert!(read(0,"1",None).read(&account,&scope).await.is_err());
        for (org,group) in [("3","101"),("1","109"),("1","777"),("2","101")] {
            assert!(read(2,org,Some(group)).read(&account,&scope).await.is_err());
        }
        assert!(read(2,"1",Some("101")).read(&account,&scope).await.is_ok());
        assert!(read(2,"1",Some("101")).read(&account,&scope).await.is_err());
        assert!(revoked.load(Ordering::SeqCst));
        outage.store(true, Ordering::SeqCst);
        let partial = Request::Menu.read(&account,&scope).await.unwrap();
        assert_eq!(partial["enterpriseUnavailable"],true);
        let available = partial["sections"].as_array().unwrap();
        assert!(available.iter().any(|s| s["key"] == "/support?section=maintenance"));
        assert!(!available.iter().any(|s| s["key"] == "/enterprise?section=management"));
    });
    write!(std::net::TcpStream::connect(address).unwrap(),"GET /done HTTP/1.1\r\n\r\n").unwrap();
    assert_eq!(server.join().unwrap(),2);
}
