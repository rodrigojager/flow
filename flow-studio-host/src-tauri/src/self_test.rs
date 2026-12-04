//! `--self-test`: runs the app's flow in simulated mode on a private server and answers its dialogs the way
//! the test hooks do (first action), then reports `{ ok, runId, status, dialogsAnswered, durationMs, error? }`
//! on standard output, in `<app data>\self-test.json` and in `FLOW_HOST_SELF_TEST_OUT` when set.

use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::app::AppContext;
use crate::files::{random_token, read_json, remove_dir_retry, write_json_atomic};
use crate::launcher;
use crate::serve_api::{free_port, Serve};

fn timeout() -> Duration {
    std::env::var("FLOW_HOST_SELF_TEST_TIMEOUT_MS").ok().and_then(|v| v.parse().ok()).map(Duration::from_millis).unwrap_or(Duration::from_secs(120))
}

/// The home screen's title from `GET /api/app`, when the answer carries one.
fn home_screen_title(app: &Value) -> Option<String> {
    app["home"]["title"].as_str().filter(|title| !title.is_empty()).map(str::to_string)
}

/// A package with a home screen must answer it on `GET /api/app`; its title goes in the report as `homeScreen`.
fn check_home_screen(ctx: &AppContext, serve: &Serve, report: &mut Value) -> Result<(), String> {
    if !ctx.manifest().options.home {
        return Ok(());
    }
    let res = serve.get("/api/app")?;
    match home_screen_title(&res.json()) {
        Some(title) if res.status == 200 => {
            report["homeScreen"] = json!(title);
            Ok(())
        }
        _ => Err(format!("the packed home screen did not answer (HTTP {})", res.status)),
    }
}

fn execute(ctx: &AppContext, report: &mut Value) -> Result<(), String> {
    let mut runtime = crate::runtime::prepare(&ctx.pkg, &ctx.app_dir)?;
    ctx.prepare_workspace()?;
    // A private config directory: the simulated run never touches the app's vault, daemon or history.
    let config = ctx.app_dir.join("self-test").join(random_token(4));
    runtime.config_dir = config.clone();
    let port = free_port();
    let token = random_token(24);
    let graph_path = ctx.graph_path().display().to_string();
    let workspace = ctx.workspace.display().to_string();
    let port_text = port.to_string();
    let mut cmd = launcher::command(&runtime, &ctx.workspace, &["serve", &graph_path, "--port", &port_text, "--token", &token, "--workspace", &workspace, "--simulate"]);
    launcher::log_output(&mut cmd, &ctx.app_dir.join("runtime.log"));
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    crate::supervisor::tie_to_host(&child);
    let result = (|| {
        let serve = Serve::new(port, &token);
        if !serve.wait_healthy(Duration::from_secs(30)) {
            return Err("flow serve did not answer".to_string());
        }
        let run_id = serve.start_run(&read_json(&ctx.graph_path()), None)?;
        report["runId"] = json!(run_id);
        let deadline = Instant::now() + timeout();
        let mut answered = 0;
        let mut unanswerable_since: Option<Instant> = None;
        loop {
            let status = serve.run_status(&run_id)?;
            report["status"] = json!(status);
            match status.as_str() {
                "completed" => return check_home_screen(ctx, &serve, report),
                "failed" | "cancelled" => return Err(format!("the run ended {status}")),
                "waiting" => match serve.answer_dialog(&run_id, None, None) {
                    Ok(_) => {
                        answered += 1;
                        report["dialogsAnswered"] = json!(answered);
                        unanswerable_since = None;
                    }
                    // Just after an answer the run may still read "waiting"; a wait that is not a dialog
                    // (a gate) stays unanswerable and fails the self-test.
                    Err(e) => {
                        let since = *unanswerable_since.get_or_insert_with(Instant::now);
                        if since.elapsed() > Duration::from_secs(5) {
                            return Err(e);
                        }
                    }
                },
                _ => {}
            }
            if Instant::now() > deadline {
                return Err("the self-test timed out".to_string());
            }
            std::thread::sleep(Duration::from_millis(200));
        }
    })();
    let _ = child.kill();
    let _ = child.wait();
    let _ = remove_dir_retry(&config, Duration::from_secs(5));
    result
}

pub fn run(ctx: &AppContext) -> i32 {
    let started = Instant::now();
    let mut report = json!({ "app": ctx.manifest().app.id, "dialogsAnswered": 0 });
    let outcome = execute(ctx, &mut report);
    report["ok"] = json!(outcome.is_ok());
    if let Err(e) = outcome {
        report["error"] = json!(e);
    }
    report["durationMs"] = json!(started.elapsed().as_millis() as u64);
    let _ = write_json_atomic(&ctx.app_dir.join("self-test.json"), &report);
    if let Some(out) = std::env::var_os("FLOW_HOST_SELF_TEST_OUT") {
        let _ = write_json_atomic(std::path::Path::new(&out), &report);
    }
    println!("{report}");
    crate::logbook::line(format!("self-test ok={}", report["ok"]));
    if report["ok"] == true {
        0
    } else {
        1
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_home_screen_title_is_read_from_the_app_answer() {
        assert_eq!(home_screen_title(&json!({ "ok": true, "home": { "title": "Field notes" } })).as_deref(), Some("Field notes"));
        assert_eq!(home_screen_title(&json!({ "ok": true, "name": "x" })), None);
        assert_eq!(home_screen_title(&json!({ "ok": true, "home": { "title": "" } })), None);
    }
}
