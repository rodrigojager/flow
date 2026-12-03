//! Flow host: the template executable `flow pack` turns into a Windows app by appending a manifest and payload.
//!
//! Modes: `--install` (also the first launch of an installer app), `--uninstall`, `--self-test`, and the tray host
//! itself (`--autostart` when started by the Run value, `--send <file>` from the context menu).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod app;
mod bridge;
mod daemon;
mod files;
mod hooks;
mod host;
mod hosts;
mod http;
mod i18n;
mod install;
mod launcher;
mod localtime;
mod logbook;
mod manifest;
mod package;
mod paths;
mod registrations;
mod runtime;
mod self_test;
mod serve_api;
mod supervisor;
mod toast;
mod tray;

use std::time::Duration;

use serde_json::json;
use tauri::{RunEvent, WindowEvent};

use crate::app::AppContext;
use crate::host::Host;
use crate::package::Package;

#[derive(Debug, Default)]
struct Args {
    install: bool,
    uninstall: bool,
    self_test: bool,
    no_launch: bool,
    quiet: bool,
    send: Option<String>,
}

fn parse_args(args: &[String]) -> Args {
    let mut parsed = Args::default();
    let mut iter = args.iter().skip(1);
    while let Some(arg) = iter.next() {
        match arg.as_str() {
            "--install" => parsed.install = true,
            "--uninstall" => parsed.uninstall = true,
            "--self-test" => parsed.self_test = true,
            "--no-launch" => parsed.no_launch = true,
            "--quiet" => parsed.quiet = true,
            "--send" => parsed.send = iter.next().cloned(),
            _ => {}
        }
    }
    parsed
}

/// Command-line modes print to the console that started them (the release build has no console of its own).
fn attach_console() {
    unsafe {
        let _ = windows::Win32::System::Console::AttachConsole(windows::Win32::System::Console::ATTACH_PARENT_PROCESS);
    }
}

fn message_box(text: &str) {
    use windows::core::HSTRING;
    use windows::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONINFORMATION, MB_OK};
    unsafe {
        MessageBoxW(None, &HSTRING::from(text), &HSTRING::from("Flow"), MB_OK | MB_ICONINFORMATION);
    }
}

/// Reports a result of a command-line mode: always on the console, in a message box unless quiet or tested.
fn report(text: &str, args: &Args) {
    println!("{text}");
    logbook::line(text);
    if !args.quiet && !launcher::test_hooks_enabled() {
        message_box(text);
    }
}

fn main() {
    std::process::exit(run());
}

fn run() -> i32 {
    let argv: Vec<String> = std::env::args().collect();
    let args = parse_args(&argv);
    if args.install || args.uninstall || args.self_test {
        attach_console();
    }
    let exe = match std::env::current_exe() {
        Ok(p) => p,
        Err(e) => {
            eprintln!("{e}");
            return 3;
        }
    };
    let pkg = match Package::open(&exe) {
        Ok(Some(pkg)) => pkg,
        Ok(None) => {
            report(&i18n::t("error.noPayload", &[]), &args);
            return 2;
        }
        Err(e) => {
            report(&i18n::t("error.badPayload", &[("error", &e)]), &args);
            return 3;
        }
    };
    let ctx = AppContext::new(pkg);
    logbook::open(&ctx.app_dir.join("host.log"));
    logbook::line(format!("start {:?}", &argv[1..]));

    if args.uninstall {
        return match install::uninstall(&ctx) {
            Ok(r) => {
                report(&i18n::t("uninstall.done", &[("app", ctx.name())]), &args);
                logbook::line(r.to_string());
                0
            }
            Err(e) => {
                report(&i18n::t("uninstall.failed", &[("app", ctx.name()), ("error", &e)]), &args);
                1
            }
        };
    }
    if args.self_test {
        return self_test::run(&ctx);
    }
    if args.install || ctx.needs_install() {
        return match install::install(&ctx) {
            Ok(record) => {
                println!("{record}");
                logbook::line(i18n::t("install.done", &[("app", ctx.name())]));
                if !args.no_launch {
                    let mut cmd = std::process::Command::new(&ctx.installed_exe);
                    cmd.current_dir(&ctx.install_dir);
                    if let Err(e) = launcher::spawn_detached(cmd) {
                        logbook::line(format!("could not start the installed app: {e}"));
                    }
                }
                0
            }
            Err(e) => {
                report(&i18n::t("install.failed", &[("app", ctx.name()), ("error", &e)]), &args);
                1
            }
        };
    }
    run_host(ctx, argv, args)
}

fn on_second_instance(argv: Vec<String>) {
    let Some(host) = host::try_host() else { return };
    logbook::line(format!("second instance: {:?}", &argv[1.min(argv.len())..]));
    host.note_second_instance(argv.clone());
    let args = parse_args(&argv);
    std::thread::spawn(move || {
        let host = host::host();
        let result = match &args.send {
            Some(file) => host.send_file(file).map(|_| ()),
            None => host.open_panel(),
        };
        if let Err(e) = result {
            logbook::line(format!("second instance action failed: {e}"));
        }
    });
}

fn run_host(ctx: AppContext, argv: Vec<String>, args: Args) -> i32 {
    if let Err(e) = ctx.prepare_workspace() {
        report(&i18n::t("error.runtime", &[("error", &e)]), &args);
        return 4;
    }
    let runtime = match runtime::prepare(&ctx.pkg, &ctx.app_dir) {
        Ok(r) => r,
        Err(e) => {
            report(&i18n::t("error.runtime", &[("error", &e)]), &args);
            return 4;
        }
    };
    let bridge = match bridge::bind() {
        Ok(b) => b,
        Err(e) => {
            report(&i18n::t("error.runtime", &[("error", &e)]), &args);
            return 4;
        }
    };
    let manifest = ctx.manifest().clone();
    let host = Host::create(ctx, runtime, bridge.endpoint.clone(), bridge.token.clone(), argv);

    let mut context = tauri::generate_context!();
    // One single-instance identity and one webview data folder per app, not per template.
    context.config_mut().identifier = format!("dev.flow.app.{}", manifest.app.id);
    context.config_mut().product_name = Some(manifest.app.name.clone());

    let send = args.send.clone();
    let built = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|_app, argv, _cwd| on_second_instance(argv)))
        .on_window_event(|_window, event| {
            if let WindowEvent::Destroyed = event {
                if let Some(host) = host::try_host() {
                    host.on_window_closed();
                }
            }
        })
        .setup(move |app| {
            let handle = app.handle().clone();
            let host = host::host();
            let _ = host.app.set(handle.clone());
            if !registrations::aumid_registered(&host.ctx.names.aumid) {
                let _ = registrations::register_aumid(&host.ctx.names.aumid, host.name(), &host.ctx.manifest().color(), &host.ctx.exe);
            }
            toast::set_process_identity(&host.ctx.names.aumid);
            bridge.serve();
            host.start_runtime();
            tray::build(&handle, host)?;
            if launcher::test_hooks_enabled() {
                hooks::start(handle.clone());
            }
            std::thread::spawn(move || {
                let host = host::host();
                host.refresh_status();
                match host.needs_setup() {
                    Ok(true) => {
                        if let Err(e) = host.open_setup() {
                            logbook::line(format!("could not open the setup wizard: {e}"));
                        }
                    }
                    Ok(false) => {}
                    Err(e) => logbook::line(format!("could not check the secrets: {e}")),
                }
                if let Some(file) = send {
                    if let Err(e) = host.send_file(&file) {
                        logbook::line(format!("could not start the run for {file}: {e}"));
                    }
                }
                let interval = std::env::var("FLOW_HOST_STATUS_INTERVAL_MS").ok().and_then(|v| v.parse().ok()).unwrap_or(10_000u64);
                loop {
                    std::thread::sleep(Duration::from_millis(interval.clamp(200, 60_000)));
                    host.refresh_status();
                    host.stop_idle_serve();
                }
            });
            logbook::line(json!({ "ready": true, "mode": host.ctx.manifest().runtime.mode }).to_string());
            Ok(())
        })
        .build(context);
    let app = match built {
        Ok(app) => app,
        Err(e) => {
            logbook::line(format!("the host could not start: {e}"));
            host.shutdown();
            return 5;
        }
    };
    app.run(|_app, event| match event {
        // Closing the last window keeps the tray host alive; only Quit (or an uninstall) exits.
        RunEvent::ExitRequested { api, code, .. } if code.is_none() => api.prevent_exit(),
        RunEvent::Exit => host::host().shutdown(),
        _ => {}
    });
    0
}
