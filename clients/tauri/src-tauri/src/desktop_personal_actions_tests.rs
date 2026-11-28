use super::*;
use serde_json::json;

#[test]
fn restricts_actions_ids_and_write_fields() {
    for raw in [
        json!({"action":"save_preferences","changes":{"user_id":3}}),
        json!({"action":"close_ticket","id":"2","path":"/api/admin"}),
        json!({"action":"update_post","id":"2","title":"t","content":"x","category":"admin"}),
        json!({"action":"save_preferences","changes":{"clear_learned":true}}),
    ] {
        assert!(serde_json::from_value::<Request>(raw).is_err());
    }
    for invalid in ["0", "012", "../api", "9223372036854775808"] {
        assert!(record_id(invalid).is_err());
    }
    assert_eq!(record_id("9007199254740993").unwrap(), 9007199254740993);
    assert!(avatar_upload("").is_err());
    assert!(avatar_upload(&"A".repeat(710_000)).is_err());
    assert!(PreferencesPatch::default().body().is_err());
}
#[test]
fn owners_readbacks_and_images_are_checked() {
    let row = json!({"id":4,"user_id":2,"replies":[{"id":9,"user_id":7,"post_id":4}]});
    assert!(owned(&row, 4, 2).is_ok());
    assert!(owned(&row, 4, 7).is_err());
    assert!(owned(&row, 5, 2).is_err());
    assert!(own_reply(&row, 4, 9, 7).is_ok());
    assert!(own_reply(&row, 4, 9, 2).is_err());
    assert!(own_reply(&row, 5, 9, 7).is_err());
    assert_eq!(safe_avatar(Some("builtin:cat")), Some("builtin:cat"));
    assert_eq!(safe_avatar(Some("upload")), Some("upload"));
    assert_eq!(safe_avatar(Some("https://elsewhere/photo")), None);
    let payload = json!({"goals":"Rust","auto_learn":false});
    assert!(matches_write(
        &payload,
        &json!({"goals":"Rust","auto_learn":false,"user_id":3})
    ));
    assert!(!matches_write(
        &payload,
        &json!({"goals":"","auto_learn":false})
    ));
}
