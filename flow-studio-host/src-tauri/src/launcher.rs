//! Starting runtime processes: `flow serve`, `flow daemon ...`, `flow schedule ...`.
//!
//! With `FLOW_HOST_TEST_HOOKS=1`, `FLOW_HOST_TEST_RUNTIME_LAUNCHER` names a program that runs the runtime entry
//! (tests pack a Node script as the runtime and launch it with `node`).

use std::fs::OpenOptions;
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use crate::runtime::RuntimeHandle;

pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const DETACHED_PROCESS: u32 = 0x0000_0008;
const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;

pub fn test_hooks_enabled() -> bool {
    std::env::var("FLOW_HOST_TEST_HOOKS").as_deref() == Ok("1")
}

/// A command running the runtime with `args`, its config directory and the workspace as current folder.
pub fn command(runtime: &RuntimeHandle, workspace: &Path, args: &[&str]) -> Command {
    let launcher = if test_hooks_enabled() { std::env::var_os("FLOW_HOST_TEST_RUNTIME_LAUNCHER").filter(|v| !v.is_empty()) } else { None };
    let mut cmd = match launcher {
        Some(program) => {
            let mut c = Command::new(program);
            c.arg(&runtime.exe);
            c
        }
        None => Command::new(&runtime.exe),
    };
    cmd.args(args)
        .env("FLOW_CONFIG_DIR", &runtime.config_dir)
        .env_remove("FLOW_HOST_ENDPOINT")
        .env_remove("FLOW_HOST_TOKEN")
        .current_dir(workspace)
        .stdin(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW);
    cmd
}

/// Sends the process's output to `log` (appended).
pub fn log_output(cmd: &mut Command, log: &Path) {
    if let Ok(out) = OpenOptions::new().create(true).append(true).open(log) {
        if let Ok(err) = out.try_clone() {
            cmd.stdout(Stdio::from(out)).stderr(Stdio::from(err));
            return;
        }
    }
    cmd.stdout(Stdio::null()).stderr(Stdio::null());
}

/// Runs a short command to its end; returns its exit code and output, or an error after `timeout`.
/// The output goes to `log` (appended), not to pipes: a command such as `flow daemon install` leaves a detached
/// daemon behind, which would keep pipes open long after the command ended.
pub fn run_to_end(mut cmd: Command, log: &Path, timeout: Duration) -> Result<(i32, String), String> {
    if let Some(parent) = log.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let start = std::fs::metadata(log).map(|m| m.len()).unwrap_or(0);
    log_output(&mut cmd, log);
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait().map_err(|e| e.to_string())? {
            Some(status) => break status,
            None if Instant::now() > deadline => {
                let _ = child.kill();
                return Err("the runtime command timed out".into());
            }
            None => std::thread::sleep(Duration::from_millis(30)),
        }
    };
    let text = std::fs::read(log).ok().and_then(|bytes| bytes.get(start as usize..).map(|b| String::from_utf8_lossy(b).to_string())).unwrap_or_default();
    Ok((status.code().unwrap_or(-1), text))
}

/// Runs a runtime command and fails when it exits with an error.
pub fn run_checked(cmd: Command, log: &Path, what: &str) -> Result<String, String> {
    let (code, text) = run_to_end(cmd, log, Duration::from_secs(60))?;
    crate::logbook::line(format!("{what}: exit {code}"));
    if code != 0 {
        return Err(format!("{what} exited with {code}: {}", text.trim()));
    }
    Ok(text)
}

/// Starts a process that outlives the host (the shared daemon, the installed app). It leaves the job the host may
/// run in when the job allows it.
pub fn spawn_detached(mut cmd: Command) -> Result<u32, String> {
    const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
    let flags = CREATE_NO_WINDOW | DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP;
    cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).creation_flags(flags | CREATE_BREAKAWAY_FROM_JOB);
    match cmd.spawn() {
        Ok(c) => Ok(c.id()),
        Err(_) => {
            cmd.creation_flags(flags);
            cmd.spawn().map(|c| c.id()).map_err(|e| e.to_string())
        }
    }
}

/// Ends a process by PID (used only for a daemon that did not stop when asked).
pub fn kill_pid(pid: u32) {
    let _ = Command::new("taskkill").args(["/PID", &pid.to_string(), "/F"]).creation_flags(CREATE_NO_WINDOW).stdout(Stdio::null()).stderr(Stdio::null()).status();
}

pub fn pid_alive(pid: u32) -> bool {
    Command::new("tasklist")
        .args(["/FI", &format!("PID eq {pid}"), "/NH", "/FO", "CSV"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).contains(&format!("\"{pid}\"")))
        .unwrap_or(false)
}
