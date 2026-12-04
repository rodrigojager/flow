//! The host bridge: a loopback endpoint the runtime calls (`POST /notify`, `POST /dialog-open`, `POST /panel-open`, answered 204) and
//! that serves the first-run wizard (`/ui/setup.html`), whose `POST /api/secrets/{name}` calls go on to the app's
//! `flow serve`. Every call except the page itself carries the host token in `x-flow-host-token`.

use std::io::Read;

use serde_json::{json, Value};
use tiny_http::{Header, Request, Response, Server};

use crate::host::host;
use crate::logbook;

pub const TOKEN_HEADER: &str = "x-flow-host-token";
const MAX_BODY: usize = 1024 * 1024;
const SETUP_PAGE: &str = include_str!("../../ui/setup.html");

pub struct Bridge {
    pub endpoint: String,
    pub token: String,
    server: Server,
}

pub fn bind() -> Result<Bridge, String> {
    let server = Server::http("127.0.0.1:0").map_err(|e| e.to_string())?;
    let port = server.server_addr().to_ip().map(|a| a.port()).ok_or("bridge has no port")?;
    Ok(Bridge { endpoint: format!("http://127.0.0.1:{port}"), token: crate::files::random_token(24), server })
}

fn header(req: &Request, name: &str) -> Option<String> {
    req.headers().iter().find(|h| h.field.as_str().as_str().eq_ignore_ascii_case(name)).map(|h| h.value.as_str().to_string())
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn json_response(status: u16, value: &Value) -> Response<std::io::Cursor<Vec<u8>>> {
    Response::from_string(value.to_string())
        .with_status_code(status)
        .with_header("Content-Type: application/json; charset=utf-8".parse::<Header>().unwrap())
        .with_header("Cache-Control: no-store".parse::<Header>().unwrap())
}

fn empty(status: u16) -> Response<std::io::Cursor<Vec<u8>>> {
    Response::from_data(Vec::new()).with_status_code(status)
}

impl Bridge {
    pub fn serve(self) {
        let endpoint = self.endpoint.clone();
        let token = self.token.clone();
        std::thread::spawn(move || {
            for mut req in self.server.incoming_requests() {
                let token = token.clone();
                let endpoint = endpoint.clone();
                std::thread::spawn(move || {
                    let response = handle(&mut req, &endpoint, &token);
                    let _ = req.respond(response);
                });
            }
        });
    }
}

fn handle(req: &mut Request, endpoint: &str, token: &str) -> Response<std::io::Cursor<Vec<u8>>> {
    let method = req.method().as_str().to_uppercase();
    let path = req.url().split('?').next().unwrap_or("").to_string();
    // Pages of other sites must not call the bridge; the wizard is served from this same origin.
    if let Some(origin) = header(req, "origin") {
        if origin != endpoint {
            return empty(403);
        }
    }
    if method == "GET" && path == "/ui/setup.html" {
        return Response::from_string(SETUP_PAGE)
            .with_header("Content-Type: text/html; charset=utf-8".parse::<Header>().unwrap())
            .with_header("Cache-Control: no-store".parse::<Header>().unwrap())
            .with_header("Content-Security-Policy: default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'".parse::<Header>().unwrap());
    }
    if !header(req, TOKEN_HEADER).is_some_and(|given| constant_time_eq(&given, token)) {
        return empty(401);
    }
    let mut raw = Vec::new();
    if req.as_reader().take(MAX_BODY as u64 + 1).read_to_end(&mut raw).is_err() || raw.len() > MAX_BODY {
        return empty(413);
    }
    let body: Value = if raw.is_empty() { json!({}) } else { serde_json::from_slice(&raw).unwrap_or(Value::Null) };
    let host = host();
    match (method.as_str(), path.as_str()) {
        ("POST", "/notify") => {
            host.on_notify(&body);
            empty(204)
        }
        ("POST", "/dialog-open") => {
            host.on_dialog_open(&body);
            empty(204)
        }
        ("POST", "/panel-open") => {
            host.on_panel_open(&body);
            empty(204)
        }
        ("POST", "/host/quit") => {
            logbook::line("quit requested through the bridge");
            if let Some(app) = host.app.get() {
                let app = app.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(100));
                    app.exit(0);
                });
            }
            empty(204)
        }
        ("GET", "/ui/setup-data") => json_response(200, &host.setup_data()),
        ("POST", "/ui/setup-done") => match host.setup_done(&body) {
            Ok(v) => json_response(200, &v),
            Err(e) => json_response(500, &json!({ "ok": false, "error": e })),
        },
        ("POST", p) if p.starts_with("/api/secrets/") => {
            let name = &p["/api/secrets/".len()..];
            if name.is_empty() || name.len() > 128 || !name.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-')) {
                return json_response(400, &json!({ "ok": false }));
            }
            if !host.ctx.manifest().secrets.iter().any(|s| s.name == name) {
                return json_response(404, &json!({ "ok": false }));
            }
            // The value goes on to the vault of the app's runtime; it is never logged or kept here.
            let result = host.ensure_serve().and_then(|_| host.serve.post(&format!("/api/secrets/{name}"), &json!({ "value": body["value"] })));
            match result {
                Ok(res) => json_response(res.status, &json!({ "ok": res.status == 200, "name": name, "present": res.status == 200, "error": res.json()["error"] })),
                Err(e) => json_response(502, &json!({ "ok": false, "error": e })),
            }
        }
        _ => empty(404),
    }
}
