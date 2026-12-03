//! Talking to a runtime's `flow daemon` through its control endpoint (`daemon-control.json` in the config directory).

use std::path::Path;
use std::time::{Duration, Instant};

use serde_json::Value;

use crate::files::read_json;
use crate::http;

pub const TOKEN_HEADER: &str = "x-flow-daemon-token";
const TIMEOUT: Duration = Duration::from_secs(5);

pub struct ControlInfo {
    pub pid: u32,
    pub endpoint: String,
    pub token: String,
}

pub fn control_info(config_dir: &Path) -> Option<ControlInfo> {
    let raw = read_json(&config_dir.join("daemon-control.json"));
    let endpoint = raw["endpoint"].as_str()?.to_string();
    if !endpoint.starts_with("http://127.0.0.1:") {
        return None;
    }
    Some(ControlInfo { pid: raw["pid"].as_u64()? as u32, endpoint, token: raw["token"].as_str()?.to_string() })
}

/// Calls the daemon; `None` when no daemon answers.
pub fn request(config_dir: &Path, method: &str, path: &str, body: Option<&Value>) -> Option<(u16, Value)> {
    let info = control_info(config_dir)?;
    let headers = [(TOKEN_HEADER, info.token.as_str())];
    let text = body.map(|b| b.to_string());
    let res = http::request(&info.endpoint, method, path, &headers, text.as_deref().or(if method == "POST" { Some("{}") } else { None }), TIMEOUT).ok()?;
    Some((res.status, res.json()))
}

/// The daemon's status (`pid`, `paused`, `workspaces`, `triggers`), when it runs.
pub fn status(config_dir: &Path) -> Option<Value> {
    match request(config_dir, "GET", "/status", None) {
        Some((200, v)) => Some(v),
        _ => None,
    }
}

/// Waits until no daemon of `config_dir` answers.
pub fn wait_until_down(config_dir: &Path, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if status(config_dir).is_none() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    false
}
