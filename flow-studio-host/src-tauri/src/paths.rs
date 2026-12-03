//! Per-user folders of the host. Every path derives from `LOCALAPPDATA` and `APPDATA`, so a test can point
//! them at temporary folders.

use std::path::{Path, PathBuf};

fn env_dir(name: &str, fallback: &[&str]) -> PathBuf {
    if let Some(value) = std::env::var_os(name).filter(|v| !v.is_empty()) {
        return PathBuf::from(value);
    }
    let mut base = std::env::var_os("USERPROFILE").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("."));
    for part in fallback {
        base.push(part);
    }
    base
}

pub fn local_app_data() -> PathBuf {
    env_dir("LOCALAPPDATA", &["AppData", "Local"])
}

pub fn roaming_app_data() -> PathBuf {
    env_dir("APPDATA", &["AppData", "Roaming"])
}

/// `%LOCALAPPDATA%\Programs`: per-user programs, no administrator needed.
pub fn programs_dir() -> PathBuf {
    local_app_data().join("Programs")
}

/// `%LOCALAPPDATA%\Programs\Flow Runtime`: shared runtimes, one folder per version, and `runtimes.json`.
pub fn runtime_root() -> PathBuf {
    programs_dir().join("Flow Runtime")
}

/// Flow config directory of the daemon and servers of one shared runtime version (vault, daemon files, `hosts.json`).
pub fn shared_config_dir(version: &str) -> PathBuf {
    local_app_data().join("Flow Runtime").join("shared").join(version)
}

/// `%LOCALAPPDATA%\Flow Apps\<id>`: the app's workspace, its own config (embedded mode), preferences and log.
pub fn app_data_dir(app_id: &str) -> PathBuf {
    local_app_data().join("Flow Apps").join(app_id)
}

/// `%LOCALAPPDATA%\Programs\<App name>`: where install mode copies the app.
pub fn install_dir(app_name: &str) -> PathBuf {
    programs_dir().join(safe_file_name(app_name))
}

pub fn start_menu_dir() -> PathBuf {
    roaming_app_data().join("Microsoft").join("Windows").join("Start Menu").join("Programs")
}

/// The desktop folder; `FLOW_HOST_DESKTOP_DIR` replaces it (tests).
pub fn desktop_dir() -> PathBuf {
    if let Some(dir) = std::env::var_os("FLOW_HOST_DESKTOP_DIR").filter(|v| !v.is_empty()) {
        return PathBuf::from(dir);
    }
    known_desktop().unwrap_or_else(|| env_dir("USERPROFILE", &[]).join("Desktop"))
}

fn known_desktop() -> Option<PathBuf> {
    use windows::Win32::System::Com::CoTaskMemFree;
    use windows::Win32::UI::Shell::{FOLDERID_Desktop, SHGetKnownFolderPath, KNOWN_FOLDER_FLAG};
    unsafe {
        let raw = SHGetKnownFolderPath(&FOLDERID_Desktop, KNOWN_FOLDER_FLAG(0), None).ok()?;
        let path = raw.to_string().ok().map(PathBuf::from);
        CoTaskMemFree(Some(raw.0 as *const _));
        path
    }
}

/// A Windows file name made from an app name: reserved characters removed, no trailing dots or spaces.
pub fn safe_file_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*'))
        .collect();
    cleaned.trim().trim_end_matches(['.', ' ']).to_string()
}

/// Case-insensitive comparison of two Windows paths, ignoring trailing separators.
pub fn same_path(left: &Path, right: &Path) -> bool {
    path_key(left) == path_key(right)
}

pub fn path_key(path: &Path) -> String {
    let text = path.to_string_lossy().replace('/', "\\");
    let text = text.strip_prefix(r"\\?\").unwrap_or(&text).to_string();
    text.trim_end_matches('\\').to_lowercase()
}

/// True when `child` is inside `parent` (or is it).
pub fn is_inside(child: &Path, parent: &Path) -> bool {
    let child = path_key(child);
    let parent = path_key(parent);
    child == parent || child.starts_with(&format!("{parent}\\"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn safe_file_name_strips_reserved_characters() {
        assert_eq!(safe_file_name("News: Monitor?. "), "News Monitor");
        assert_eq!(safe_file_name("a/b\\c"), "abc");
    }

    #[test]
    fn paths_compare_without_case_and_separators() {
        assert!(same_path(Path::new(r"C:\Apps\X\"), Path::new("c:/apps/x")));
        assert!(is_inside(Path::new(r"C:\Apps\X\x.exe"), Path::new(r"C:\Apps\X")));
        assert!(!is_inside(Path::new(r"C:\Apps\XY\x.exe"), Path::new(r"C:\Apps\X")));
    }
}
