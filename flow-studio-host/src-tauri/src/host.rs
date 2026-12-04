//! The running host of one app: starts and talks to its runtime, keeps the tray status, shows notifications and
//! opens the panel, dialog and setup windows. The runtime's behaviour is never changed here.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};
use windows::UI::Notifications::ToastNotification;

use crate::app::{AppContext, Prefs};
use crate::files::{now_ms, read_json, random_token};
use crate::manifest::{AppOptions, Output, PanelMode};
use crate::registrations as reg;
use crate::runtime::RuntimeHandle;
use crate::serve_api::{free_port, Serve};
use crate::supervisor::Supervised;
use crate::{daemon, hosts, i18n, launcher, logbook, toast};

const SERVE_START_TIMEOUT: Duration = Duration::from_secs(30);
const DEFAULT_SERVE_IDLE: Duration = Duration::from_secs(180);
const MAX_RECORDS: usize = 200;

pub struct Host {
    pub ctx: AppContext,
    pub runtime: RuntimeHandle,
    pub bridge_endpoint: String,
    pub bridge_token: String,
    pub serve: Serve,
    serve_process: Arc<Supervised>,
    daemon_process: Option<Arc<Supervised>>,
    pub prefs: Mutex<Prefs>,
    notifications: Mutex<Vec<Value>>,
    activations: Mutex<Vec<Value>>,
    runs: Mutex<Vec<Value>>,
    toasts: Mutex<Vec<ToastNotification>>,
    pub app: OnceLock<AppHandle>,
    pub status: Mutex<Value>,
    serve_used: Mutex<Instant>,
    windows_closed: Mutex<Option<Instant>>,
    started_at: Instant,
    pub launch_args: Vec<String>,
    second_instances: Mutex<Vec<Vec<String>>>,
}

static HOST: OnceLock<Arc<Host>> = OnceLock::new();

pub fn host() -> &'static Arc<Host> {
    HOST.get().expect("host started")
}

pub fn try_host() -> Option<&'static Arc<Host>> {
    HOST.get()
}

fn serve_idle() -> Duration {
    std::env::var("FLOW_HOST_SERVE_IDLE_MS").ok().and_then(|v| v.parse().ok()).map(Duration::from_millis).unwrap_or(DEFAULT_SERVE_IDLE)
}

fn push_capped(list: &Mutex<Vec<Value>>, value: Value) {
    let mut list = list.lock().unwrap();
    if list.len() >= MAX_RECORDS {
        list.remove(0);
    }
    list.push(value);
}

impl Host {
    /// Prepares the host (runtime located, bridge token, processes defined) without starting anything.
    pub fn create(ctx: AppContext, runtime: RuntimeHandle, bridge_endpoint: String, bridge_token: String, launch_args: Vec<String>) -> Arc<Host> {
        let serve_port = free_port();
        let serve_token = random_token(24);
        let log = ctx.app_dir.join("runtime.log");
        let graph = ctx.graph_path().display().to_string();
        let workspace = ctx.workspace.clone();
        let port_text = serve_port.to_string();
        let shared = runtime.shared;
        let host_env = (bridge_endpoint.clone(), bridge_token.clone());
        // Started by the Run value at sign-in: the first daemon start says so, so its logon triggers fire once.
        let started_at_logon = launch_args.iter().any(|a| a == "--autostart");

        let serve_runtime = runtime.clone();
        let serve_log = log.clone();
        let serve_env = host_env.clone();
        let serve_token_arg = serve_token.clone();
        let serve_workspace = workspace.clone();
        let serve_process = Supervised::new("flow serve", move || {
            let ws = serve_workspace.display().to_string();
            let mut cmd = launcher::command(&serve_runtime, &serve_workspace, &["serve", &graph, "--port", &port_text, "--token", &serve_token_arg, "--workspace", &ws]);
            cmd.env("FLOW_HOST_ENDPOINT", &serve_env.0).env("FLOW_HOST_TOKEN", &serve_env.1);
            launcher::log_output(&mut cmd, &serve_log);
            cmd
        });
        // Embedded mode: this app's own daemon. Shared mode: the version's daemon serves every app (not ours to own).
        let daemon_process = (!shared).then(|| {
            let rt = runtime.clone();
            let ws = workspace.clone();
            let env = host_env.clone();
            let logon_pending = AtomicBool::new(started_at_logon);
            Supervised::new("flow daemon", move || {
                let args: &[&str] = if logon_pending.swap(false, Ordering::SeqCst) { &["daemon", "run", "--logon"] } else { &["daemon", "run"] };
                let mut cmd = launcher::command(&rt, &ws, args);
                cmd.env("FLOW_HOST_ENDPOINT", &env.0).env("FLOW_HOST_TOKEN", &env.1);
                launcher::log_output(&mut cmd, &log);
                cmd
            })
        });
        let prefs = Prefs::load(&ctx.prefs_file());
        let host = Arc::new(Host {
            ctx,
            runtime,
            bridge_endpoint,
            bridge_token,
            serve: Serve::new(serve_port, &serve_token),
            serve_process,
            daemon_process,
            prefs: Mutex::new(prefs),
            notifications: Mutex::new(vec![]),
            activations: Mutex::new(vec![]),
            runs: Mutex::new(vec![]),
            toasts: Mutex::new(vec![]),
            app: OnceLock::new(),
            status: Mutex::new(json!({})),
            serve_used: Mutex::new(Instant::now()),
            windows_closed: Mutex::new(None),
            started_at: Instant::now(),
            launch_args,
            second_instances: Mutex::new(vec![]),
        });
        let _ = HOST.set(host.clone());
        host
    }

    pub fn name(&self) -> &str {
        self.ctx.name()
    }

    fn save_prefs(&self) {
        self.prefs.lock().unwrap().save(&self.ctx.prefs_file());
    }

    // ---------- runtime processes ----------

    /// Starts what this host owns: in embedded mode `flow serve` and `flow daemon`; in shared mode the version's
    /// daemon when it is not running (it then outlives this host), and no server until a window needs one.
    pub fn start_runtime(&self) {
        if let Err(e) = hosts::register(&self.runtime.config_dir, &self.ctx.workspace, &self.bridge_endpoint, &self.bridge_token) {
            logbook::line(format!("could not write hosts.json: {e}"));
        }
        if let Some(daemon) = &self.daemon_process {
            self.serve_process.start();
            daemon.start();
        } else if daemon::status(&self.runtime.config_dir).is_none() {
            let args: &[&str] = if self.launch_args.iter().any(|a| a == "--autostart") { &["daemon", "run", "--logon"] } else { &["daemon", "run"] };
            let cmd = launcher::command(&self.runtime, &self.ctx.workspace, args);
            match launcher::spawn_detached(cmd) {
                Ok(pid) => logbook::line(format!("started the shared daemon {} (pid {pid})", self.runtime.version)),
                Err(e) => logbook::line(format!("could not start the shared daemon: {e}")),
            }
        }
    }

    /// Starts `flow serve` when needed and waits until it answers.
    pub fn ensure_serve(&self) -> Result<(), String> {
        *self.serve_used.lock().unwrap() = Instant::now();
        if !self.serve_process.active() {
            self.serve_process.start();
        }
        if self.serve.wait_healthy(SERVE_START_TIMEOUT) {
            *self.serve_used.lock().unwrap() = Instant::now();
            Ok(())
        } else {
            Err(i18n::t("error.runtime", &[("error", "flow serve did not answer")]))
        }
    }

    /// Shared mode: stops the on-demand server a while after the last window closed.
    pub fn stop_idle_serve(&self) {
        if !self.runtime.shared || !self.serve_process.active() || self.window_count() > 0 {
            return;
        }
        let idle = serve_idle();
        let closed_long_ago = self.windows_closed.lock().unwrap().is_none_or(|t| t.elapsed() >= idle);
        if closed_long_ago && self.serve_used.lock().unwrap().elapsed() >= idle {
            logbook::line("stopping the idle server");
            self.serve_process.stop();
        }
    }

    pub fn shutdown(&self) {
        if let Some(daemon) = &self.daemon_process {
            let _ = daemon::request(&self.runtime.config_dir, "POST", "/stop", None);
            daemon::wait_until_down(&self.runtime.config_dir, Duration::from_secs(3));
            daemon.stop();
        }
        self.serve_process.stop();
        let _ = hosts::unregister(&self.runtime.config_dir, &self.ctx.workspace, Some(&self.bridge_endpoint));
        logbook::line("host stopped");
    }

    // ---------- schedule status ----------

    fn graph_json(&self) -> Value {
        read_json(&self.ctx.graph_path())
    }

    fn graph_relative(&self) -> String {
        self.ctx.manifest().graph.clone()
    }

    fn own_triggers(status: &Value, workspace: &str) -> Vec<Value> {
        let key = workspace.trim_end_matches(['\\', '/']).to_lowercase();
        status["triggers"]
            .as_array()
            .map(|list| list.iter().filter(|t| t["workspace"].as_str().map(|w| w.trim_end_matches(['\\', '/']).to_lowercase()) == Some(key.clone())).cloned().collect())
            .unwrap_or_default()
    }

    /// Recomputes the tray status from the daemon: paused, running, next run and the last run.
    pub fn refresh_status(&self) -> Value {
        let daemon_status = daemon::status(&self.runtime.config_dir);
        let workspace = self.ctx.workspace.display().to_string();
        let triggers = daemon_status.as_ref().map(|s| Host::own_triggers(s, &workspace)).unwrap_or_default();
        let paused = if self.runtime.shared {
            self.prefs.lock().unwrap().paused
        } else {
            daemon_status.as_ref().and_then(|s| s["paused"].as_bool()).unwrap_or(self.prefs.lock().unwrap().paused)
        };
        let enabled: Vec<&Value> = triggers.iter().filter(|t| t["enabled"].as_bool().unwrap_or(true)).collect();
        let next = enabled.iter().filter_map(|t| t["nextRuns"][0].as_str()).min().map(str::to_string);
        let running = triggers.iter().any(|t| t["activeRunId"].is_string()) || self.runs.lock().unwrap().iter().any(|r| r["status"] == "running");
        let last = triggers
            .iter()
            .flat_map(|t| t["history"].as_array().cloned().unwrap_or_default())
            .filter(|h| h["runId"].is_string())
            .max_by(|a, b| a["at"].as_str().cmp(&b["at"].as_str()));
        let status = json!({
            "daemon": daemon_status.as_ref().map(|s| json!({ "running": true, "pid": s["pid"], "paused": s["paused"] })).unwrap_or(json!({ "running": false })),
            "paused": paused,
            "running": running,
            "hasSchedule": !triggers.is_empty(),
            "next": next,
            "lastRun": last.map(|h| json!({ "status": h["runStatus"].as_str().unwrap_or(h["decision"].as_str().unwrap_or("")), "at": h["at"] })),
        });
        *self.status.lock().unwrap() = status.clone();
        if let Some(app) = self.app.get() {
            crate::tray::update(app, self);
        }
        status
    }

    pub fn header_text(&self) -> String {
        let status = self.status.lock().unwrap().clone();
        let state = if status["running"].as_bool().unwrap_or(false) {
            i18n::t("tray.status.running", &[])
        } else if status["paused"].as_bool().unwrap_or(false) {
            i18n::t("tray.status.paused", &[])
        } else if let Some(next) = status["next"].as_str() {
            i18n::t("tray.status.active", &[("next", &crate::localtime::short(next))])
        } else if status["hasSchedule"].as_bool().unwrap_or(false) {
            i18n::t("tray.status.activeNoNext", &[])
        } else {
            i18n::t("tray.status.ready", &[])
        };
        i18n::t("tray.header", &[("app", self.name()), ("status", &state)])
    }

    pub fn last_run_text(&self) -> String {
        let status = self.status.lock().unwrap().clone();
        match status["lastRun"].as_object() {
            Some(last) => {
                let state = last.get("status").and_then(|v| v.as_str()).unwrap_or("");
                let label = i18n::t(&format!("run.status.{state}"), &[]);
                let label = if label.starts_with("run.status.") { state.to_string() } else { label };
                let at = last.get("at").and_then(|v| v.as_str()).map(crate::localtime::short).unwrap_or_default();
                i18n::t("tray.lastRun", &[("status", &label), ("time", &at)])
            }
            None => i18n::t("tray.lastRunNone", &[]),
        }
    }

    // ---------- tray actions ----------

    pub fn on_menu(&self, id: &str) -> Value {
        logbook::line(format!("tray item {id}"));
        let result = match id {
            "run-now" => self.run_now(),
            "pause" => self.toggle_pause(),
            "open-panel" => self.open_panel().map(|_| json!({ "opened": "panel" })),
            "notifications" => {
                let enabled = {
                    let mut prefs = self.prefs.lock().unwrap();
                    prefs.notifications = !prefs.notifications;
                    prefs.notifications
                };
                self.save_prefs();
                Ok(json!({ "notifications": enabled }))
            }
            "autostart" => self.toggle_autostart(),
            "quit" => {
                if let Some(app) = self.app.get() {
                    let app = app.clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(Duration::from_millis(100));
                        app.exit(0);
                    });
                }
                Ok(json!({ "quitting": true }))
            }
            other => Err(format!("menu item {other} has no action")),
        };
        if id != "quit" {
            self.refresh_status();
        }
        match result {
            Ok(v) => json!({ "ok": true, "item": id, "result": v }),
            Err(e) => {
                logbook::line(format!("tray item {id} failed: {e}"));
                json!({ "ok": false, "item": id, "error": e })
            }
        }
    }

    /// Runs the flow now: through the daemon when the graph has a trigger (preset input, schedule history),
    /// otherwise through the app's server.
    pub fn run_now(&self) -> Result<Value, String> {
        let graph = self.graph_json();
        if let Some(trigger) = graph["triggers"][0]["id"].as_str() {
            let body = json!({ "workspace": self.ctx.workspace, "graph": self.graph_relative(), "trigger": trigger });
            return match daemon::request(&self.runtime.config_dir, "POST", "/run-now", Some(&body)) {
                Some((200, answer)) => {
                    let run_id = answer["entry"]["runId"].clone();
                    push_capped(&self.runs, json!({ "via": "daemon", "runId": run_id, "status": "running", "at": now_ms() }));
                    Ok(json!({ "via": "daemon", "runId": run_id, "answer": answer }))
                }
                Some((status, answer)) => Err(format!("daemon refused the run ({status}): {}", answer["error"].as_str().unwrap_or(""))),
                None => Err(i18n::t("error.daemonDown", &[])),
            };
        }
        self.ensure_serve()?;
        let run_id = self.serve.start_run(&graph, None)?;
        push_capped(&self.runs, json!({ "via": "serve", "runId": run_id, "status": "running", "at": now_ms() }));
        Ok(json!({ "via": "serve", "runId": run_id }))
    }

    /// Context menu: a run with the file as the Entry's file field.
    pub fn send_file(&self, file: &str) -> Result<Value, String> {
        self.ensure_serve()?;
        let field = self.ctx.manifest().options.context_menu_field.clone().unwrap_or_else(|| "file".to_string());
        let run_id = self.serve.start_run(&self.graph_json(), Some(json!({ field: file })))?;
        push_capped(&self.runs, json!({ "via": "context-menu", "runId": run_id, "file": file, "status": "running", "at": now_ms() }));
        Ok(json!({ "runId": run_id }))
    }

    /// Pause and resume: the app's own daemon in embedded mode; in shared mode only this app's triggers are
    /// disabled, so the other apps' schedules keep running.
    pub fn toggle_pause(&self) -> Result<Value, String> {
        let pause = !self.status.lock().unwrap()["paused"].as_bool().unwrap_or(self.prefs.lock().unwrap().paused);
        if self.runtime.shared {
            let graph = self.graph_json();
            let graph_path = self.ctx.graph_path().display().to_string();
            let workspace = self.ctx.workspace.display().to_string();
            for trigger in graph["triggers"].as_array().into_iter().flatten().filter_map(|t| t["id"].as_str()) {
                let cmd = launcher::command(&self.runtime, &self.ctx.workspace, &["schedule", if pause { "disable" } else { "enable" }, &graph_path, trigger, "--workspace", &workspace]);
                launcher::run_checked(cmd, &self.ctx.app_dir.join("runtime.log"), "schedule enable/disable")?;
            }
        } else {
            match daemon::request(&self.runtime.config_dir, "POST", if pause { "/pause" } else { "/resume" }, None) {
                Some((200, _)) => {}
                _ => return Err(i18n::t("error.daemonDown", &[])),
            }
        }
        self.prefs.lock().unwrap().paused = pause;
        self.save_prefs();
        Ok(json!({ "paused": pause }))
    }

    pub fn registration_exe(&self) -> std::path::PathBuf {
        if self.ctx.manifest().output == Output::Installer {
            self.ctx.installed_exe.clone()
        } else {
            self.ctx.exe.clone()
        }
    }

    pub fn autostart_enabled(&self) -> bool {
        reg::run_value(&self.ctx.names.run_value).is_some()
    }

    pub fn set_autostart(&self, enabled: bool) -> Result<(), String> {
        if enabled {
            reg::set_run_value(&self.ctx.names.run_value, &format!("{} --autostart", reg::quoted(&self.registration_exe()))).map_err(|e| e.to_string())
        } else {
            reg::remove_run_value(&self.ctx.names.run_value).map_err(|e| e.to_string())
        }
    }

    fn toggle_autostart(&self) -> Result<Value, String> {
        let enabled = !self.autostart_enabled();
        self.set_autostart(enabled)?;
        Ok(json!({ "autostart": enabled }))
    }

    pub fn set_context_menu(&self, enabled: bool) -> Result<(), String> {
        let exts = &self.ctx.manifest().options.context_menu;
        if enabled {
            let label = i18n::t("contextMenu.label", &[("app", self.name())]);
            reg::register_context_menu(exts, &self.ctx.names.verb, &label, &self.registration_exe()).map_err(|e| e.to_string())
        } else {
            reg::remove_context_menu(exts, &self.ctx.names.verb).map_err(|e| e.to_string())
        }
    }

    // ---------- notifications ----------

    fn toasts_enabled() -> bool {
        std::env::var("FLOW_HOST_TOAST").as_deref() != Ok("0")
    }

    fn notify(&self, kind: &str, title: &str, body: &str, image: Option<&str>, actions: Vec<(String, String)>, tag: &str) {
        let with_actions = self.ctx.notification_actions();
        let enabled = self.prefs.lock().unwrap().notifications;
        let mut record = json!({
            "kind": kind, "title": title, "body": body, "tag": tag, "imagePath": image,
            "actions": actions.iter().map(|(id, label)| json!({ "id": id, "label": label })).collect::<Vec<_>>(),
            "buttons": with_actions, "at": now_ms(), "shown": false,
        });
        if !enabled {
            record["reason"] = json!("notifications-off");
        } else if !Host::toasts_enabled() {
            record["reason"] = json!("toast-off");
        } else {
            let xml = toast::toast_xml(&toast::Toast { title, body, image, actions: &actions, tag }, with_actions);
            match toast::show(&self.ctx.names.aumid, &xml, tag, |arguments| host().on_activation(&arguments, "toast")) {
                Ok(t) => {
                    record["shown"] = json!(true);
                    self.toasts.lock().unwrap().push(t);
                }
                Err(e) => record["error"] = json!(e.to_string()),
            }
        }
        logbook::line(format!("notification {kind} shown={}", record["shown"]));
        push_capped(&self.notifications, record);
    }

    /// `POST /notify` from the runtime: `{ title, body, imagePath?, actions: [{ id, label }], tag }`.
    pub fn on_notify(&self, body: &Value) {
        let actions = body["actions"]
            .as_array()
            .map(|list| list.iter().filter_map(|a| Some((a["id"].as_str()?.to_string(), a["label"].as_str().unwrap_or("").to_string()))).collect())
            .unwrap_or_default();
        self.notify("notify", body["title"].as_str().unwrap_or(self.name()), body["body"].as_str().unwrap_or(""), body["imagePath"].as_str(), actions, body["tag"].as_str().unwrap_or(""));
    }

    /// `POST /dialog-open` from the runtime: `{ runId, nodeId, title }` becomes a "Needs you" notification.
    pub fn on_dialog_open(&self, body: &Value) {
        let run_id = body["runId"].as_str().unwrap_or("");
        let title = i18n::t("notify.needsYou", &[("app", self.name())]);
        let text = body["title"].as_str().unwrap_or("").to_string();
        self.notify("dialog", &title, &text, None, vec![("open-dialog".to_string(), i18n::t("notify.answer", &[]))], run_id);
    }

    /// `POST /panel-open` from the runtime: `{ runId, panelId, title }` becomes a notification whose action opens the
    /// panel window on that run's panels. The runtime sends it once per run and panel id.
    pub fn on_panel_open(&self, body: &Value) {
        let run_id = body["runId"].as_str().unwrap_or("");
        let title = i18n::t("notify.panel", &[("app", self.name())]);
        let text = body["title"].as_str().unwrap_or("").to_string();
        self.notify("panel", &title, &text, None, vec![(OPEN_PANEL_RUN.to_string(), i18n::t("notify.openPanel", &[]))], run_id);
    }

    /// A click on a notification or one of its buttons (`action=<id>&tag=<tag>`).
    pub fn on_activation(&self, arguments: &str, source: &str) {
        let (action, tag) = toast::parse_arguments(arguments);
        logbook::line(format!("notification action {action} from {source}"));
        push_capped(&self.activations, json!({ "source": source, "arguments": arguments, "action": action, "tag": tag, "at": now_ms() }));
        let result = if action == "open-dialog" && !tag.is_empty() {
            self.open_dialog(tag.split(':').next().unwrap_or(&tag))
        } else if action == OPEN_PANEL_RUN && !tag.is_empty() {
            self.open_panel_run(&tag)
        } else {
            self.open_panel()
        };
        if let Err(e) = result {
            logbook::line(format!("could not open the window: {e}"));
        }
    }

    pub fn notifications(&self) -> Vec<Value> {
        self.notifications.lock().unwrap().clone()
    }

    pub fn activations(&self) -> Vec<Value> {
        self.activations.lock().unwrap().clone()
    }

    pub fn note_second_instance(&self, argv: Vec<String>) {
        self.second_instances.lock().unwrap().push(argv);
    }

    // ---------- windows ----------

    pub fn window_count(&self) -> usize {
        self.app.get().map(|a| a.webview_windows().len()).unwrap_or(0)
    }

    pub fn on_window_closed(&self) {
        if self.window_count() <= 1 {
            *self.windows_closed.lock().unwrap() = Some(Instant::now());
        }
    }

    fn open_window(&self, label: &str, url: &str, title: &str, size: (f64, f64), on_top: bool) -> Result<(), String> {
        let app = self.app.get().ok_or("the host is not ready")?;
        let parsed: tauri::Url = url.parse().map_err(|e| format!("{e}"))?;
        if let Some(window) = app.get_webview_window(label) {
            let _ = window.navigate(parsed);
            let _ = window.show();
            let _ = window.set_focus();
            return Ok(());
        }
        WebviewWindowBuilder::new(app, label, WebviewUrl::External(parsed))
            .title(title)
            .inner_size(size.0, size.1)
            .always_on_top(on_top)
            .build()
            .map(|_| logbook::line(format!("window {label} opened")))
            .map_err(|e| e.to_string())
    }

    pub fn open_panel(&self) -> Result<(), String> {
        self.ensure_serve()?;
        let url = panel_url(&self.serve.base, &self.serve.token, &self.ctx.manifest().options);
        self.open_window("panel", &url, self.name(), (1100.0, 760.0), false)
    }

    /// Opens the panel window on one run's panels (`<base>/panels/<runId>`), the run id checked as in `open_dialog`.
    pub fn open_panel_run(&self, run_id: &str) -> Result<(), String> {
        let url = panels_url(&self.serve.base, &self.serve.token, run_id)?;
        self.ensure_serve()?;
        self.open_window("panel", &url, self.name(), (1100.0, 760.0), false)
    }

    pub fn open_dialog(&self, run_id: &str) -> Result<(), String> {
        check_run_id(run_id)?;
        self.ensure_serve()?;
        let url = format!("{}/dialog/{run_id}?token={}", self.serve.base, self.serve.token);
        let label = format!("dialog-{}", run_id.replace(':', "-"));
        self.open_window(&label, &url, &i18n::t("window.dialog", &[("app", self.name())]), (520.0, 640.0), true)
    }

    pub fn open_setup(&self) -> Result<(), String> {
        let url = format!("{}/ui/setup.html?token={}", self.bridge_endpoint, self.bridge_token);
        self.open_window("setup", &url, &i18n::t("window.setup", &[("app", self.name())]), (560.0, 620.0), false)
    }

    // ---------- first run ----------

    /// The setup wizard is needed while a declared secret is missing, and once for a portable app (start with
    /// Windows, context menu).
    pub fn needs_setup(&self) -> Result<bool, String> {
        let portable_first = self.ctx.manifest().output == Output::Portable && !self.prefs.lock().unwrap().setup_done;
        if portable_first {
            return Ok(true);
        }
        Ok(self.missing_secrets()?.iter().any(|(_, present)| !present))
    }

    pub fn missing_secrets(&self) -> Result<Vec<(String, bool)>, String> {
        let names: Vec<String> = self.ctx.manifest().secrets.iter().map(|s| s.name.clone()).collect();
        if names.is_empty() {
            return Ok(vec![]);
        }
        self.ensure_serve()?;
        self.serve.secrets_present(&names)
    }

    pub fn setup_data(&self) -> Value {
        let present = self.missing_secrets().unwrap_or_default();
        let secrets: Vec<Value> = self
            .ctx
            .manifest()
            .secrets
            .iter()
            .map(|s| json!({ "name": s.name, "label": s.label.clone().unwrap_or_else(|| s.name.clone()), "present": present.iter().any(|(n, p)| n == &s.name && *p) }))
            .collect();
        let portable = self.ctx.manifest().output == Output::Portable;
        json!({
            "app": self.name(),
            "locale": i18n::locale(),
            "messages": i18n::catalog(),
            "secrets": secrets,
            "choices": if portable { json!({ "autostart": self.autostart_enabled(), "contextMenu": self.ctx.manifest().options.context_menu }) } else { Value::Null },
        })
    }

    /// `POST /ui/setup-done` `{ autostart?, contextMenu? }`: applies the portable choices and closes the wizard.
    pub fn setup_done(&self, body: &Value) -> Result<Value, String> {
        if self.ctx.manifest().output == Output::Portable {
            if let Some(on) = body["autostart"].as_bool() {
                self.set_autostart(on)?;
            }
            if let Some(on) = body["contextMenu"].as_bool() {
                if !self.ctx.manifest().options.context_menu.is_empty() {
                    self.set_context_menu(on)?;
                }
            }
        }
        self.prefs.lock().unwrap().setup_done = true;
        self.save_prefs();
        let app = self.app.get().cloned();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(300));
            if let Some(window) = app.as_ref().and_then(|a| a.get_webview_window("setup")) {
                let _ = window.destroy();
            }
        });
        Ok(json!({ "ok": true }))
    }

    // ---------- test hooks ----------

    pub fn state_json(&self) -> Value {
        let prefs = self.prefs.lock().unwrap().clone();
        json!({
            "pid": std::process::id(),
            "uptimeMs": self.started_at.elapsed().as_millis() as u64,
            "launchArgs": self.launch_args,
            "secondInstances": *self.second_instances.lock().unwrap(),
            "app": { "id": self.ctx.manifest().app.id, "name": self.name(), "output": self.ctx.manifest().output },
            "mode": self.ctx.manifest().runtime.mode,
            "installed": self.ctx.is_installed_copy(),
            "exe": self.ctx.exe,
            "workspace": self.ctx.workspace,
            "runtime": { "exe": self.runtime.exe, "version": self.runtime.version, "configDir": self.runtime.config_dir, "shared": self.runtime.shared },
            // The hooks exist only with FLOW_HOST_TEST_HOOKS=1; tests call the bridge as the runtime does.
            "bridge": { "endpoint": self.bridge_endpoint, "token": self.bridge_token },
            "serve": { "base": self.serve.base, "process": self.serve_process.info(), "healthy": self.serve_process.running() && self.serve.healthy() },
            "daemonProcess": self.daemon_process.as_ref().map(|d| d.info()),
            "status": *self.status.lock().unwrap(),
            "prefs": prefs,
            "autostart": reg::run_value(&self.ctx.names.run_value),
            "runs": *self.runs.lock().unwrap(),
            "windows": self.window_count(),
        })
    }

    pub fn registrations_json(&self) -> Value {
        let names = &self.ctx.names;
        let (start_menu, desktop) = reg::shortcut_paths(self.name());
        json!({
            "names": { "runValue": names.run_value, "aumid": names.aumid, "verb": names.verb, "uninstallKey": names.uninstall_key },
            "runValue": reg::run_value(&names.run_value),
            "aumid": reg::aumid_registered(&names.aumid),
            "uninstall": reg::uninstall_entry(&names.uninstall_key),
            "contextMenu": reg::context_menu(&self.ctx.manifest().options.context_menu, &names.verb),
            "shortcuts": { "startMenu": start_menu.is_file(), "desktop": desktop.is_file() },
            "daemonRunValue": reg::run_value(&crate::install::daemon_run_value(&self.runtime.version)),
        })
    }
}

/// The notification action that opens the panel window on one run's panels; the notification's tag is the run id.
pub const OPEN_PANEL_RUN: &str = "open-panel-run";

/// A run id the host puts in a window address: letters, digits, `-`, `_` and `:`.
fn check_run_id(run_id: &str) -> Result<(), String> {
    if run_id.is_empty() || !run_id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b':')) {
        return Err(format!("run id {run_id:?} is invalid"));
    }
    Ok(())
}

/// The panel window's address: the app's home screen (`<base>/app?token=...`) when the package carries one, else the
/// Studio (`<base>/?token=...`, with `&panel=follow` in follow mode). Never a `theme` parameter: the pages take the
/// system's light or dark mode.
fn panel_url(base: &str, token: &str, options: &AppOptions) -> String {
    if options.home {
        return format!("{base}/app?token={token}");
    }
    let follow = if options.panel == PanelMode::Follow { "&panel=follow" } else { "" };
    format!("{base}/?token={token}{follow}")
}

/// The address of a run's panels on the embedded runtime: `<base>/panels/<runId>?token=<token>`.
fn panels_url(base: &str, token: &str, run_id: &str) -> Result<String, String> {
    check_run_id(run_id)?;
    Ok(format!("{base}/panels/{run_id}?token={token}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn open_panel_run_gives_the_panels_address_of_the_run() {
        let (action, tag) = toast::parse_arguments("action=open-panel-run&tag=run-1a2b");
        assert_eq!(action, OPEN_PANEL_RUN);
        assert_eq!(panels_url("http://127.0.0.1:4100", "tok", &tag).unwrap(), "http://127.0.0.1:4100/panels/run-1a2b?token=tok");
    }

    #[test]
    fn open_panel_opens_the_home_screen_when_the_package_has_one() {
        let base = "http://127.0.0.1:4100";
        let mut options = AppOptions::default();
        assert_eq!(panel_url(base, "tok", &options), "http://127.0.0.1:4100/?token=tok");
        options.panel = PanelMode::Follow;
        assert_eq!(panel_url(base, "tok", &options), "http://127.0.0.1:4100/?token=tok&panel=follow");
        options.home = true;
        assert_eq!(panel_url(base, "tok", &options), "http://127.0.0.1:4100/app?token=tok");
        for home in [false, true] {
            options.home = home;
            assert!(!panel_url(base, "tok", &options).contains("theme"), "no theme parameter");
        }
    }

    #[test]
    fn an_invalid_run_id_is_refused() {
        for run_id in ["", "../settings", "run?x=1", "run/1", "run 1", "run%2F1"] {
            assert!(panels_url("http://127.0.0.1:4100", "tok", run_id).is_err(), "{run_id:?} must be refused");
        }
    }
}
