//! Exercise the mobile `WebView` handshake on an isolated, unprivileged origin.
use std::fs;
use std::net::{Ipv4Addr, TcpListener};

#[test]
fn embedded_profile_requires_its_own_key() -> Result<(), Box<dyn std::error::Error>> {
    let dir = std::env::temp_dir().join(format!("windlane-mobile-{:032x}", rand::random::<u128>()));
    fs::create_dir(&dir)?;
    let collision = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
    let busy = collision.local_addr()?.port().to_string();
    fs::write(dir.join("web-port"), &busy)?;
    let handshake = windlane::web::start_embedded(&dir)?;
    let (origin, key) = handshake.split_once('\n').ok_or("missing key")?;
    let port = fs::read_to_string(dir.join("web-port"))?;
    assert_ne!(port, busy);
    assert_eq!(origin, format!("http://127.0.0.1:{port}/"));
    assert_eq!(key.len(), 64);
    let agent = ureq::AgentBuilder::new()
        .timeout(std::time::Duration::from_secs(5))
        .build();
    let public = agent.get(origin).call()?.into_string()?;
    assert!(!public.contains(key));
    let home = agent.get(origin).set("X-Pace-Token", key).call()?;
    assert_eq!(home.header("Referrer-Policy"), Some("same-origin"));
    assert!(
        home.into_string()?
            .contains(&format!(r#"name="windlane-bootstrap" content="{key}""#))
    );
    let accounts = format!("{origin}api/accounts");
    for bad in ["", "not-a-session"] {
        assert!(matches!(
            agent.get(&accounts).set("X-Pace-Token", bad).call(),
            Err(ureq::Error::Status(401, _))
        ));
    }
    let data = agent
        .get(&accounts)
        .set("X-Pace-Token", key)
        .call()?
        .into_json::<serde_json::Value>()?;
    assert_eq!(data["data"]["count"], 0);
    let result = agent
        .post(&format!("{origin}api/logout"))
        .set("X-Pace-Token", key)
        .call()?;
    assert_eq!(result.status(), 200);
    fs::remove_dir_all(dir)?;
    Ok(())
}
