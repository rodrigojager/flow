//! Test hooks (only with `FLOW_HOST_TEST_HOOKS=1`): a loopback endpoint that lists and triggers the tray menu,
//! reports registrations, records notifications with their actions, answers dialogs and exits cleanly.
//! Its port is written to `FLOW_HOST_TEST_HOOKS_FILE` as `{ port, pid }`.

use std::io::Read;
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, Manager};
use tiny_http::{Header, Response, Server};

use crate::host::host;
use crate::logbook;

pub fn start(app: AppHandle) {
    let server = match Server::http("127.0.0.1:0") {
        Ok(s) => s,
        Err(e) => {
            logbook::line(format!("test hooks failed: {e}"));
            return;
        }
    };
    let port = server.server_addr().to_ip().map(|a| a.port()).unwrap_or(0);
    if let Ok(file) = std::env::var("FLOW_HOST_TEST_HOOKS_FILE") {
        let _ = std::fs::write(file, json!({ "port": port, "pid": std::process::id() }).to_string());
    }
    logbook::line(format!("test hooks on 127.0.0.1:{port}"));
    std::thread::spawn(move || {
        for mut request in server.incoming_requests() {
            let app = app.clone();
            std::thread::spawn(move || {
                let mut body = String::new();
                let _ = request.as_reader().take(1024 * 1024).read_to_string(&mut body);
                let input: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
                let refused = request.headers().iter().any(|h| h.field.equiv("origin"));
                let (status, out) = if refused { (403, json!({ "error": "origin refused" })) } else { handle(&app, request.method().as_str(), request.url(), &input) };
                let response = Response::from_string(out.to_string())
                    .with_status_code(status)
                    .with_header("Content-Type: application/json".parse::<Header>().unwrap());
                let _ = request.respond(response);
            });
        }
    });
}

fn handle(app: &AppHandle, method: &str, url: &str, input: &Value) -> (u16, Value) {
    let host = host();
    match (method, url) {
        ("GET", "/state") => (200, host.state_json()),
        ("GET", "/tray") => (200, crate::tray::items_json()),
        ("POST", u) if u.starts_with("/tray/") => {
            let id = u.trim_start_matches("/tray/");
            let result = host.on_menu(id);
            (if result["ok"] == true { 200 } else { 500 }, result)
        }
        ("POST", "/refresh") => (200, host.refresh_status()),
        ("GET", "/notifications") => (200, Value::Array(host.notifications())),
        ("GET", "/activations") => (200, Value::Array(host.activations())),
        // Runs the handler a click on a notification runs, with the arguments its button carries.
        ("POST", "/notification/activate") => {
            host.on_activation(input["arguments"].as_str().unwrap_or(""), "hook");
            (200, json!({ "activated": input["arguments"] }))
        }
        ("GET", "/registrations") => (200, host.registrations_json()),
        ("GET", "/windows") => {
            let windows: Vec<Value> = app
                .webview_windows()
                .iter()
                .map(|(label, w)| json!({ "label": label, "url": w.url().map(|u| u.to_string()).unwrap_or_default(), "visible": w.is_visible().unwrap_or(false) }))
                .collect();
            (200, Value::Array(windows))
        }
        ("POST", "/windows/close") => {
            for (_, w) in app.webview_windows() {
                let _ = w.destroy();
            }
            host.on_window_closed();
            (200, json!({ "closed": true }))
        }
        ("POST", "/setup/open") => match host.open_setup() {
            Ok(()) => (200, json!({ "opened": "setup" })),
            Err(e) => (500, json!({ "error": e })),
        },
        ("POST", "/serve/idle-check") => {
            host.stop_idle_serve();
            (200, json!({ "serveRunning": host.state_json()["serve"]["process"]["running"] }))
        }
        ("POST", "/dialogs/answer") => {
            let run_id = input["runId"].as_str().unwrap_or("");
            let answer = host.ensure_serve().and_then(|_| host.serve.answer_dialog(run_id, input["action"].as_str(), input.get("data").cloned()));
            match answer {
                Ok(v) => (200, v),
                Err(e) => (409, json!({ "error": e })),
            }
        }
        ("POST", "/send") => match host.send_file(input["file"].as_str().unwrap_or("")) {
            Ok(v) => (200, v),
            Err(e) => (500, json!({ "error": e })),
        },
        ("GET", "/log") => (200, json!(logbook::recent())),
        ("POST", "/quit") => {
            let handle = app.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(100));
                handle.exit(0);
            });
            (200, json!({ "quitting": true }))
        }
        _ => (404, json!({ "error": "not found" })),
    }
}
