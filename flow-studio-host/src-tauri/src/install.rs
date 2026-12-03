//! Install mode (the installer is the host itself, no NSIS): a per-user copy under
//! `%LOCALAPPDATA%\Programs\<App name>`, Start menu and desktop shortcuts, the notification identity, the Run value,
//! the classic context menu and an uninstall entry; in shared mode, the shared runtime and the daemon registration.
//! `--uninstall` removes all of it, and the runtime version when no other app uses it.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::app::AppContext;
use crate::files::{read_json, remove_dir_retry, write_json_atomic};
use crate::launcher;
use crate::manifest::RUNTIME_PREFIX;
use crate::registrations as reg;
use crate::runtime::{self, Acquired, RuntimeHandle};
use crate::{daemon, hosts, i18n, logbook, paths};

/// The Run value of a shared runtime's daemon (one per version).
pub fn daemon_run_value(version: &str) -> String {
    format!("FlowRuntime.{version}")
}

/// The config directory where the running instance of this app registered its host.
fn host_config_dir(ctx: &AppContext) -> Option<PathBuf> {
    if ctx.shared() {
        runtime::shared_version_of(&paths::runtime_root(), &ctx.manifest().app.id).map(|(v, _)| paths::shared_config_dir(&v))
    } else {
        Some(ctx.app_dir.join("config"))
    }
}

/// Asks a running instance of this app to quit, through its host bridge, and waits for it to clean its entry.
pub fn stop_running_instance(ctx: &AppContext) {
    let Some(config) = host_config_dir(ctx) else { return };
    let Some((endpoint, token)) = hosts::lookup(&config, &ctx.workspace) else { return };
    logbook::line("asking the running instance to quit");
    if crate::http::post_json(&endpoint, "/host/quit", &[(crate::bridge::TOKEN_HEADER, &token)], &json!({}), Duration::from_secs(5)).is_err() {
        // Nobody answers: the entry was left by a host that did not exit cleanly.
        let _ = hosts::unregister(&config, &ctx.workspace, Some(&endpoint));
        return;
    }
    let deadline = Instant::now() + Duration::from_secs(15);
    while Instant::now() < deadline && hosts::lookup(&config, &ctx.workspace).is_some() {
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn shared_command(handle: &RuntimeHandle, ctx: &AppContext, args: &[&str], version: &str) -> Command {
    let mut cmd = launcher::command(handle, &ctx.workspace, args);
    cmd.env("FLOW_DAEMON_RUN_VALUE", daemon_run_value(version));
    cmd
}

fn runtime_log(ctx: &AppContext) -> PathBuf {
    ctx.app_dir.join("runtime.log")
}

fn dir_size_kb(dir: &Path) -> u32 {
    let mut total = 0u64;
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            if let Ok(meta) = entry.metadata() {
                total += if meta.is_dir() { dir_size_kb(&entry.path()) as u64 * 1024 } else { meta.len() };
            }
        }
    }
    (total / 1024).min(u32::MAX as u64) as u32
}

/// Installs the app; returns what was registered.
pub fn install(ctx: &AppContext) -> Result<Value, String> {
    let manifest = ctx.manifest();
    stop_running_instance(ctx);
    std::fs::create_dir_all(&ctx.install_dir).map_err(|e| format!("{}: {e}", ctx.install_dir.display()))?;

    // The installed copy carries the runtime only in embedded mode; a shared app keeps its host and flow.
    let shared = ctx.shared();
    if !ctx.is_installed_copy() {
        let tmp = PathBuf::from(format!("{}.new", ctx.installed_exe.display()));
        ctx.pkg.write_copy(&tmp, |entry| !(shared && entry.path.starts_with(RUNTIME_PREFIX)))?;
        if ctx.installed_exe.exists() {
            if let Err(e) = std::fs::remove_file(&ctx.installed_exe) {
                let _ = std::fs::remove_file(&tmp);
                return Err(i18n::t("install.inUse", &[("error", &e.to_string())]));
            }
        }
        crate::files::rename_retry(&tmp, &ctx.installed_exe).map_err(|e| e.to_string())?;
    }
    ctx.prepare_workspace()?;

    let mut record = json!({
        "exe": ctx.installed_exe, "dir": ctx.install_dir, "mode": manifest.runtime.mode, "workspace": ctx.workspace,
        "contextMenu": manifest.options.context_menu, "appName": manifest.app.name,
    });

    if shared {
        let root = paths::runtime_root();
        let acquired = runtime::acquire_shared(&ctx.pkg, &root)?;
        let version = acquired.version().to_string();
        let (_, rec) = runtime::shared_version_of(&root, &manifest.app.id).ok_or("shared runtime was not registered")?;
        let handle = runtime::handle_for(&root, &version, &rec);
        let workspace = ctx.workspace.display().to_string();
        launcher::run_checked(shared_command(&handle, ctx, &["daemon", "register", &workspace], &version), &runtime_log(ctx), "daemon register")?;
        launcher::run_checked(shared_command(&handle, ctx, &["daemon", "install", "--autostart"], &version), &runtime_log(ctx), "daemon install")?;
        record["runtimeVersion"] = json!(version);
        record["runtimeInstalled"] = json!(matches!(acquired, Acquired::Installed(_)));
    }

    let exe = &ctx.installed_exe;
    reg::register_aumid(&ctx.names.aumid, ctx.name(), &manifest.color(), exe).map_err(|e| e.to_string())?;
    reg::set_uninstall_entry(
        &ctx.names.uninstall_key,
        &reg::UninstallEntry {
            display_name: ctx.name(),
            version: &manifest.app.version,
            publisher: &manifest.app.publisher,
            install_location: &ctx.install_dir,
            exe,
            size_kb: dir_size_kb(&ctx.install_dir),
        },
    )
    .map_err(|e| e.to_string())?;
    if manifest.options.autostart {
        reg::set_run_value(&ctx.names.run_value, &format!("{} --autostart", reg::quoted(exe))).map_err(|e| e.to_string())?;
    }
    if !manifest.options.context_menu.is_empty() {
        let label = i18n::t("contextMenu.label", &[("app", ctx.name())]);
        reg::register_context_menu(&manifest.options.context_menu, &ctx.names.verb, &label, exe).map_err(|e| e.to_string())?;
    }
    let (start_menu, desktop) = reg::shortcut_paths(ctx.name());
    let description = i18n::t("shortcut.description", &[("app", ctx.name())]);
    reg::create_shortcut(&start_menu, exe, "", &description)?;
    if manifest.options.desktop_shortcut {
        reg::create_shortcut(&desktop, exe, "", &description)?;
    }
    record["shortcuts"] = json!({ "startMenu": start_menu, "desktop": if manifest.options.desktop_shortcut { json!(desktop) } else { Value::Null } });
    write_json_atomic(&ctx.install_record_file(), &record).map_err(|e| e.to_string())?;
    logbook::line(format!("installed into {}", ctx.install_dir.display()));
    Ok(record)
}

/// Removes the app's registrations and files; the app's data folder (workspace, config) stays.
pub fn uninstall(ctx: &AppContext) -> Result<Value, String> {
    let manifest = ctx.manifest();
    stop_running_instance(ctx);
    let record = read_json(&ctx.install_record_file());
    let mut report = json!({ "runtimeRemoved": false });

    let _ = reg::remove_run_value(&ctx.names.run_value);
    let _ = reg::remove_aumid(&ctx.names.aumid);
    let mut extensions = manifest.options.context_menu.clone();
    for ext in record["contextMenu"].as_array().into_iter().flatten().filter_map(|v| v.as_str()) {
        if !extensions.iter().any(|e| e == ext) {
            extensions.push(ext.to_string());
        }
    }
    let _ = reg::remove_context_menu(&extensions, &ctx.names.verb);
    let _ = reg::remove_uninstall_entry(&ctx.names.uninstall_key);
    let (start_menu, desktop) = reg::shortcut_paths(ctx.name());
    let _ = std::fs::remove_file(start_menu);
    let _ = std::fs::remove_file(desktop);

    if ctx.shared() {
        let root = paths::runtime_root();
        if let Some((version, rec, last)) = runtime::release_shared(&root, &manifest.app.id)? {
            let handle = runtime::handle_for(&root, &version, &rec);
            let config = handle.config_dir.clone();
            if handle.exe.is_file() {
                let workspace = ctx.workspace.display().to_string();
                if let Err(e) = launcher::run_checked(shared_command(&handle, ctx, &["daemon", "forget", &workspace], &version), &runtime_log(ctx), "daemon forget") {
                    logbook::line(e);
                }
                if last {
                    if let Err(e) = launcher::run_checked(shared_command(&handle, ctx, &["daemon", "uninstall"], &version), &runtime_log(ctx), "daemon uninstall") {
                        logbook::line(e);
                    }
                }
            }
            let _ = hosts::unregister(&config, &ctx.workspace, None);
            if last {
                let _ = reg::remove_run_value(&daemon_run_value(&version));
                if let Some(info) = daemon::control_info(&config) {
                    if !daemon::wait_until_down(&config, Duration::from_secs(10)) || launcher::pid_alive(info.pid) {
                        launcher::kill_pid(info.pid);
                    }
                }
                remove_dir_retry(&root.join(&version), Duration::from_secs(20)).map_err(|e| format!("{}: {e}", root.join(&version).display()))?;
                let _ = remove_dir_retry(&config, Duration::from_secs(5));
                report["runtimeRemoved"] = json!(true);
            }
            report["runtimeVersion"] = json!(version);
        }
    } else {
        let _ = remove_dir_retry(&ctx.app_dir.join("runtime"), Duration::from_secs(5));
    }
    let _ = std::fs::remove_file(ctx.install_record_file());

    // A running program cannot delete itself: a hidden shell removes the folder once this process has ended.
    if paths::is_inside(&ctx.exe, &ctx.install_dir) {
        let dir = ctx.install_dir.display().to_string();
        let mut cmd = Command::new("cmd.exe");
        std::os::windows::process::CommandExt::raw_arg(&mut cmd, format!("/d /c ping -n 3 127.0.0.1 >nul & rmdir /s /q \"{dir}\""));
        let _ = launcher::spawn_detached(cmd);
    } else {
        let _ = remove_dir_retry(&ctx.install_dir, Duration::from_secs(10));
    }
    logbook::line("uninstalled");
    Ok(report)
}
