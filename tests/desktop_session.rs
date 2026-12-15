//! A desktop process keeps existing settings, but only its own window can access the API.
use std::fs;
use windlane::config;

#[test]
fn desktop_isolated_from_web_and_other_profiles() -> Result<(), Box<dyn std::error::Error>> {
    let root =
        std::env::temp_dir().join(format!("windlane-window-{:032x}", rand::random::<u128>()));
    let dir = root.join("desktop");
    fs::create_dir_all(&dir)?;
    let mut cfg = config::Config::default();
    cfg.server.data_dir = root.to_string_lossy().to_string();
    cfg.server.token = "standalone-web-test".to_owned();
    config::store(cfg);
    let session = windlane::web::start_desktop(&dir)?;
    let (origin, key) = session.split_once('\n').ok_or("missing window key")?;
    assert!(origin.starts_with("http://127.0.0.1:"));
    assert_eq!(windlane::api::session::data_dir(), root);
    let http = ureq::AgentBuilder::new()
        .timeout(std::time::Duration::from_secs(5))
        .build();
    let logout = format!("{origin}api/logout");
    for unrelated in ["", "standalone-web-test"] {
        assert!(matches!(
            http.post(&logout).set("X-Pace-Token", unrelated).call(),
            Err(ureq::Error::Status(401, _))
        ));
    }
    assert_eq!(
        http.post(&logout).set("X-Pace-Token", key).call()?.status(),
        200
    );
    assert!(!fs::read_to_string(dir.join("web-port"))?.contains(key));
    fs::remove_dir_all(root)?;
    Ok(())
}
