//! A small HTTP/1.1 client for loopback calls to the runtime (`flow serve`, the daemon control endpoint).

use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::time::Duration;

use serde_json::Value;

pub struct Response {
    pub status: u16,
    pub body: String,
}

impl Response {
    pub fn json(&self) -> Value {
        serde_json::from_str(&self.body).unwrap_or(Value::Null)
    }
}

/// Only `http://127.0.0.1:<port>` and `http://localhost:<port>` are called.
fn loopback_address(base: &str) -> Result<String, String> {
    let rest = base.strip_prefix("http://").ok_or_else(|| format!("{base} is not a loopback http endpoint"))?;
    let authority = rest.split('/').next().unwrap_or("");
    let host = authority.rsplit_once(':').map(|(h, _)| h).unwrap_or(authority);
    if host != "127.0.0.1" && host != "localhost" {
        return Err(format!("{base} is not a loopback endpoint"));
    }
    Ok(authority.to_string())
}

fn decode_chunked(mut body: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    loop {
        let Some(pos) = body.windows(2).position(|w| w == b"\r\n") else { break };
        let size_text = String::from_utf8_lossy(&body[..pos]);
        let size = usize::from_str_radix(size_text.split(';').next().unwrap_or("").trim(), 16).unwrap_or(0);
        body = &body[pos + 2..];
        if size == 0 || body.len() < size {
            break;
        }
        out.extend_from_slice(&body[..size]);
        body = body.get(size + 2..).unwrap_or(&[]);
    }
    out
}

/// Sends one request and reads the whole answer.
pub fn request(base: &str, method: &str, path: &str, headers: &[(&str, &str)], body: Option<&str>, timeout: Duration) -> Result<Response, String> {
    let authority = loopback_address(base)?;
    let addr = authority.to_socket_addrs().map_err(|e| e.to_string())?.next().ok_or("no address")?;
    let mut stream = TcpStream::connect_timeout(&addr, timeout).map_err(|e| e.to_string())?;
    stream.set_read_timeout(Some(timeout)).map_err(|e| e.to_string())?;
    stream.set_write_timeout(Some(timeout)).map_err(|e| e.to_string())?;
    let payload = body.unwrap_or("");
    let mut head = format!("{method} {path} HTTP/1.1\r\nHost: {authority}\r\nConnection: close\r\nAccept: application/json\r\n");
    for (name, value) in headers {
        head.push_str(&format!("{name}: {value}\r\n"));
    }
    if body.is_some() {
        head.push_str("Content-Type: application/json\r\n");
    }
    head.push_str(&format!("Content-Length: {}\r\n\r\n", payload.len()));
    stream.write_all(head.as_bytes()).map_err(|e| e.to_string())?;
    stream.write_all(payload.as_bytes()).map_err(|e| e.to_string())?;
    let mut raw = Vec::new();
    stream.read_to_end(&mut raw).map_err(|e| e.to_string())?;
    let split = raw.windows(4).position(|w| w == b"\r\n\r\n").ok_or("malformed HTTP answer")?;
    let head = String::from_utf8_lossy(&raw[..split]).to_string();
    let status = head.split_whitespace().nth(1).and_then(|s| s.parse().ok()).ok_or("malformed HTTP status")?;
    let mut content = raw[split + 4..].to_vec();
    if head.lines().any(|l| l.to_ascii_lowercase().starts_with("transfer-encoding:") && l.to_ascii_lowercase().contains("chunked")) {
        content = decode_chunked(&content);
    }
    Ok(Response { status, body: String::from_utf8_lossy(&content).to_string() })
}

pub fn get_json(base: &str, path: &str, headers: &[(&str, &str)], timeout: Duration) -> Result<Response, String> {
    request(base, "GET", path, headers, None, timeout)
}

pub fn post_json(base: &str, path: &str, headers: &[(&str, &str)], body: &Value, timeout: Duration) -> Result<Response, String> {
    request(base, "POST", path, headers, Some(&body.to_string()), timeout)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_non_loopback_hosts() {
        assert!(loopback_address("http://127.0.0.1:80").is_ok());
        assert!(loopback_address("http://example.com:80").is_err());
        assert!(loopback_address("https://127.0.0.1:80").is_err());
    }

    #[test]
    fn decodes_chunked_bodies() {
        assert_eq!(decode_chunked(b"4\r\nWiki\r\n5\r\npedia\r\n0\r\n\r\n"), b"Wikipedia");
    }

    #[test]
    fn talks_to_a_local_server() {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let port = server.server_addr().to_ip().unwrap().port();
        std::thread::spawn(move || {
            let mut req = server.recv().unwrap();
            let mut body = String::new();
            req.as_reader().read_to_string(&mut body).unwrap();
            let answer = format!("{{\"got\":{body},\"token\":\"{}\"}}", req.headers().iter().find(|h| h.field.equiv("x-token")).map(|h| h.value.as_str()).unwrap_or(""));
            req.respond(tiny_http::Response::from_string(answer).with_status_code(201)).unwrap();
        });
        let res = post_json(&format!("http://127.0.0.1:{port}"), "/x", &[("x-token", "t1")], &serde_json::json!({"a": 1}), Duration::from_secs(5)).unwrap();
        assert_eq!(res.status, 201);
        assert_eq!(res.json()["got"]["a"], 1);
        assert_eq!(res.json()["token"], "t1");
    }
}
