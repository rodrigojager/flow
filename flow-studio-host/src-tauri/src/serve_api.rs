//! Calls to the app's `flow serve` (token header `x-flow-studio-token`): health, runs, dialogs and secrets.

use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::http;

pub const TOKEN_HEADER: &str = "x-flow-studio-token";
const TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Clone)]
pub struct Serve {
    pub base: String,
    pub token: String,
}

impl Serve {
    pub fn new(port: u16, token: &str) -> Serve {
        Serve { base: format!("http://127.0.0.1:{port}"), token: token.to_string() }
    }

    fn headers(&self) -> [(&str, &str); 1] {
        [(TOKEN_HEADER, self.token.as_str())]
    }

    pub fn get(&self, path: &str) -> Result<http::Response, String> {
        http::get_json(&self.base, path, &self.headers(), TIMEOUT)
    }

    pub fn post(&self, path: &str, body: &Value) -> Result<http::Response, String> {
        http::post_json(&self.base, path, &self.headers(), body, TIMEOUT)
    }

    pub fn healthy(&self) -> bool {
        http::get_json(&self.base, "/api/health", &self.headers(), Duration::from_secs(2)).map(|r| r.status == 200).unwrap_or(false)
    }

    pub fn wait_healthy(&self, timeout: Duration) -> bool {
        let deadline = Instant::now() + timeout;
        while Instant::now() < deadline {
            if self.healthy() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(150));
        }
        false
    }

    /// Starts a run of `graph` (`POST /api/runs`); returns the run id.
    pub fn start_run(&self, graph: &Value, input: Option<Value>) -> Result<String, String> {
        let mut body = json!({ "graph": graph });
        if let Some(input) = input {
            body["input"] = input;
        }
        let res = self.post("/api/runs", &body)?;
        let json = res.json();
        match json["run"]["id"].as_str() {
            Some(id) if res.status < 300 => Ok(id.to_string()),
            _ => Err(json["error"].as_str().map(str::to_string).unwrap_or_else(|| format!("HTTP {}", res.status))),
        }
    }

    pub fn run_status(&self, run_id: &str) -> Result<String, String> {
        let res = self.get(&format!("/api/runs/{run_id}"))?;
        res.json()["run"]["status"].as_str().map(str::to_string).ok_or_else(|| format!("HTTP {}", res.status))
    }

    /// Answers the run's open dialog with `action` (the first action when none is given) and `data`.
    pub fn answer_dialog(&self, run_id: &str, action: Option<&str>, data: Option<Value>) -> Result<Value, String> {
        let dialog = self.get(&format!("/api/runs/{run_id}/dialog"))?;
        if dialog.status != 200 {
            return Err(format!("run {run_id} has no open dialog (HTTP {})", dialog.status));
        }
        let open = dialog.json();
        let action = match action {
            Some(a) => a.to_string(),
            None => open["dialog"]["actions"][0]["id"].as_str().ok_or("the dialog has no actions")?.to_string(),
        };
        let res = self.post(&format!("/api/runs/{run_id}/answer"), &json!({ "action": action, "data": data.unwrap_or_else(|| json!({})), "channel": "app" }))?;
        if res.status >= 300 {
            return Err(format!("answer refused (HTTP {}): {}", res.status, res.json()["error"].as_str().unwrap_or("")));
        }
        Ok(json!({ "runId": run_id, "action": action, "status": res.status }))
    }

    /// Presence of the named secrets in the vault (never their values).
    pub fn secrets_present(&self, names: &[String]) -> Result<Vec<(String, bool)>, String> {
        let res = self.get(&format!("/api/secrets?names={}", names.join(",")))?;
        let list = res.json()["secrets"].as_array().cloned().ok_or_else(|| format!("HTTP {}", res.status))?;
        Ok(list.iter().filter_map(|s| Some((s["name"].as_str()?.to_string(), s["present"].as_bool().unwrap_or(false)))).collect())
    }
}

pub fn free_port() -> u16 {
    std::net::TcpListener::bind("127.0.0.1:0").and_then(|l| l.local_addr()).map(|a| a.port()).unwrap_or(0)
}
