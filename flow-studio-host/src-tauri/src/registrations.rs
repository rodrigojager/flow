//! Per-user Windows registrations of an app (HKCU only, no administrator): the Run value, the notification
//! identity, the classic Explorer context menu, the uninstall entry, and Start menu and desktop shortcuts.

use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};
use winreg::enums::{HKEY_CURRENT_USER, KEY_READ};
use winreg::RegKey;

const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const UNINSTALL_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall";
const AUMID_KEY: &str = r"Software\Classes\AppUserModelId";
const FILE_ASSOCIATIONS_KEY: &str = r"Software\Classes\SystemFileAssociations";

/// The names an app registers under, all derived from its id.
#[derive(Debug, Clone)]
pub struct Names {
    pub run_value: String,
    pub aumid: String,
    pub verb: String,
    pub uninstall_key: String,
}

impl Names {
    pub fn for_app(app_id: &str) -> Names {
        Names {
            run_value: format!("FlowApp.{app_id}"),
            aumid: format!("Flow.App.{app_id}"),
            verb: format!("FlowApp.{app_id}"),
            uninstall_key: format!("FlowApp.{app_id}"),
        }
    }
}

fn hkcu() -> RegKey {
    RegKey::predef(HKEY_CURRENT_USER)
}

fn ignore_missing(result: std::io::Result<()>) -> std::io::Result<()> {
    match result {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        other => other,
    }
}

pub fn quoted(exe: &Path) -> String {
    format!("\"{}\"", exe.display())
}

// ---------- Run value ----------

pub fn run_value(name: &str) -> Option<String> {
    hkcu().open_subkey_with_flags(RUN_KEY, KEY_READ).ok()?.get_value::<String, _>(name).ok()
}

pub fn set_run_value(name: &str, command: &str) -> std::io::Result<()> {
    let (key, _) = hkcu().create_subkey(RUN_KEY)?;
    key.set_value(name, &command)
}

pub fn remove_run_value(name: &str) -> std::io::Result<()> {
    match hkcu().open_subkey_with_flags(RUN_KEY, winreg::enums::KEY_SET_VALUE) {
        Ok(key) => ignore_missing(key.delete_value(name)),
        Err(_) => Ok(()),
    }
}

// ---------- notification identity ----------

pub fn register_aumid(aumid: &str, display_name: &str, color: &str, icon: &Path) -> std::io::Result<()> {
    let (key, _) = hkcu().create_subkey(format!(r"{AUMID_KEY}\{aumid}"))?;
    key.set_value("DisplayName", &display_name)?;
    key.set_value("IconBackgroundColor", &color)?;
    key.set_value("IconUri", &icon.display().to_string())
}

pub fn aumid_registered(aumid: &str) -> bool {
    hkcu().open_subkey_with_flags(format!(r"{AUMID_KEY}\{aumid}"), KEY_READ).is_ok()
}

pub fn remove_aumid(aumid: &str) -> std::io::Result<()> {
    ignore_missing(hkcu().delete_subkey_all(format!(r"{AUMID_KEY}\{aumid}")))
}

// ---------- context menu ----------

fn verb_key(ext: &str, verb: &str) -> String {
    format!(r"{FILE_ASSOCIATIONS_KEY}\{ext}\shell\{verb}")
}

/// "Send to <App>" on files with the given extensions; it starts `"<exe>" --send "<file>"`.
pub fn register_context_menu(extensions: &[String], verb: &str, label: &str, exe: &Path) -> std::io::Result<()> {
    for ext in extensions {
        let (key, _) = hkcu().create_subkey(verb_key(ext, verb))?;
        key.set_value("", &label)?;
        key.set_value("Icon", &exe.display().to_string())?;
        let (command, _) = key.create_subkey("command")?;
        command.set_value("", &format!("{} --send \"%1\"", quoted(exe)))?;
    }
    Ok(())
}

/// `{ ".pdf": "<command>" }` for the extensions where the entry exists.
pub fn context_menu(extensions: &[String], verb: &str) -> Value {
    let mut map = Map::new();
    for ext in extensions {
        if let Ok(key) = hkcu().open_subkey_with_flags(format!(r"{}\command", verb_key(ext, verb)), KEY_READ) {
            map.insert(ext.clone(), Value::String(key.get_value::<String, _>("").unwrap_or_default()));
        }
    }
    Value::Object(map)
}

pub fn remove_context_menu(extensions: &[String], verb: &str) -> std::io::Result<()> {
    for ext in extensions {
        ignore_missing(hkcu().delete_subkey_all(verb_key(ext, verb)))?;
    }
    Ok(())
}

// ---------- uninstall entry ----------

pub struct UninstallEntry<'a> {
    pub display_name: &'a str,
    pub version: &'a str,
    pub publisher: &'a str,
    pub install_location: &'a Path,
    pub exe: &'a Path,
    pub size_kb: u32,
}

pub fn set_uninstall_entry(key_name: &str, entry: &UninstallEntry) -> std::io::Result<()> {
    let (key, _) = hkcu().create_subkey(format!(r"{UNINSTALL_KEY}\{key_name}"))?;
    key.set_value("DisplayName", &entry.display_name)?;
    key.set_value("DisplayVersion", &entry.version)?;
    key.set_value("Publisher", &entry.publisher)?;
    key.set_value("InstallLocation", &entry.install_location.display().to_string())?;
    key.set_value("DisplayIcon", &entry.exe.display().to_string())?;
    key.set_value("UninstallString", &format!("{} --uninstall", quoted(entry.exe)))?;
    key.set_value("QuietUninstallString", &format!("{} --uninstall --quiet", quoted(entry.exe)))?;
    key.set_value("NoModify", &1u32)?;
    key.set_value("NoRepair", &1u32)?;
    key.set_value("EstimatedSize", &entry.size_kb)
}

pub fn uninstall_entry(key_name: &str) -> Option<Value> {
    let key = hkcu().open_subkey_with_flags(format!(r"{UNINSTALL_KEY}\{key_name}"), KEY_READ).ok()?;
    let get = |n: &str| key.get_value::<String, _>(n).unwrap_or_default();
    Some(json!({ "displayName": get("DisplayName"), "displayVersion": get("DisplayVersion"), "uninstallString": get("UninstallString"), "installLocation": get("InstallLocation") }))
}

pub fn remove_uninstall_entry(key_name: &str) -> std::io::Result<()> {
    ignore_missing(hkcu().delete_subkey_all(format!(r"{UNINSTALL_KEY}\{key_name}")))
}

// ---------- shortcuts ----------

/// Creates a `.lnk` shortcut to `target` with `args`.
pub fn create_shortcut(link: &Path, target: &Path, args: &str, description: &str) -> Result<(), String> {
    use windows::core::{Interface, HSTRING};
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, IPersistFile, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED};
    use windows::Win32::UI::Shell::{IShellLinkW, ShellLink};
    if let Some(parent) = link.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let shell_link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).map_err(|e| e.to_string())?;
        shell_link.SetPath(&HSTRING::from(target.as_os_str())).map_err(|e| e.to_string())?;
        shell_link.SetArguments(&HSTRING::from(args)).map_err(|e| e.to_string())?;
        shell_link.SetDescription(&HSTRING::from(description)).map_err(|e| e.to_string())?;
        shell_link.SetIconLocation(&HSTRING::from(target.as_os_str()), 0).map_err(|e| e.to_string())?;
        if let Some(dir) = target.parent() {
            shell_link.SetWorkingDirectory(&HSTRING::from(dir.as_os_str())).map_err(|e| e.to_string())?;
        }
        let file: IPersistFile = shell_link.cast().map_err(|e| e.to_string())?;
        file.Save(&HSTRING::from(link.as_os_str()), true).map_err(|e| e.to_string())
    }
}

pub fn shortcut_paths(app_name: &str) -> (PathBuf, PathBuf) {
    let file = format!("{}.lnk", crate::paths::safe_file_name(app_name));
    (crate::paths::start_menu_dir().join(&file), crate::paths::desktop_dir().join(&file))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registrations_are_written_and_removed() {
        let id = format!("flow-host-unit-{}", crate::files::random_token(4));
        let names = Names::for_app(&id);
        let exe = PathBuf::from(r"C:\Apps\Unit\Unit.exe");
        let exts = vec![".flowunittest".to_string()];
        set_run_value(&names.run_value, "\"x\" --autostart").unwrap();
        register_aumid(&names.aumid, "Unit", "FF2563EB", &exe).unwrap();
        register_context_menu(&exts, &names.verb, "Send to Unit", &exe).unwrap();
        set_uninstall_entry(&names.uninstall_key, &UninstallEntry { display_name: "Unit", version: "1.0.0", publisher: "", install_location: Path::new(r"C:\Apps\Unit"), exe: &exe, size_kb: 1 }).unwrap();
        assert_eq!(run_value(&names.run_value).as_deref(), Some("\"x\" --autostart"));
        assert!(aumid_registered(&names.aumid));
        assert_eq!(context_menu(&exts, &names.verb)[".flowunittest"], format!("\"{}\" --send \"%1\"", exe.display()));
        assert!(uninstall_entry(&names.uninstall_key).unwrap()["uninstallString"].as_str().unwrap().ends_with("--uninstall"));

        remove_run_value(&names.run_value).unwrap();
        remove_aumid(&names.aumid).unwrap();
        remove_context_menu(&exts, &names.verb).unwrap();
        remove_uninstall_entry(&names.uninstall_key).unwrap();
        let _ = hkcu().delete_subkey_all(format!(r"{FILE_ASSOCIATIONS_KEY}\.flowunittest"));
        assert!(run_value(&names.run_value).is_none());
        assert!(!aumid_registered(&names.aumid));
        assert_eq!(context_menu(&exts, &names.verb), json!({}));
        assert!(uninstall_entry(&names.uninstall_key).is_none());
        // Removing twice is not an error.
        remove_run_value(&names.run_value).unwrap();
        remove_uninstall_entry(&names.uninstall_key).unwrap();
    }

    #[test]
    fn shortcut_is_created() {
        let dir = std::env::temp_dir().join(format!("flow-host-lnk-{}", crate::files::random_token(4)));
        let link = dir.join("App.lnk");
        create_shortcut(&link, &std::env::current_exe().unwrap(), "--x", "App").unwrap();
        assert!(link.is_file());
        let _ = std::fs::remove_dir_all(dir);
    }
}
