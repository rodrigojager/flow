//! The per-user host registry `hosts.json` in the Flow config directory: `{ <workspace>: { endpoint, token } }`.
//! The runtime reads it to send a workspace's notifications and dialog announcements to its host.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::{json, Map, Value};

use crate::files::{read_json, write_json_atomic, FileLock};

pub fn registry_file(config_dir: &Path) -> PathBuf {
    config_dir.join("hosts.json")
}

/// The registry key of a workspace: its absolute path as written; matching ignores case and trailing separators.
fn workspace_key(workspace: &Path) -> String {
    let text = workspace.to_string_lossy().to_string();
    text.strip_prefix(r"\\?\").unwrap_or(&text).trim_end_matches(['\\', '/']).to_string()
}

fn same(left: &str, right: &str) -> bool {
    left.trim_end_matches(['\\', '/']).to_lowercase() == right.trim_end_matches(['\\', '/']).to_lowercase()
}

fn update(config_dir: &Path, change: impl FnOnce(&mut Map<String, Value>)) -> Result<(), String> {
    let file = registry_file(config_dir);
    let _lock = FileLock::acquire(&file, Duration::from_secs(10)).map_err(|e| e.to_string())?;
    let mut map = read_json(&file).as_object().cloned().unwrap_or_default();
    change(&mut map);
    write_json_atomic(&file, &Value::Object(map)).map_err(|e| e.to_string())
}

pub fn register(config_dir: &Path, workspace: &Path, endpoint: &str, token: &str) -> Result<(), String> {
    let key = workspace_key(workspace);
    update(config_dir, |map| {
        map.retain(|k, _| !same(k, &key));
        map.insert(key, json!({ "endpoint": endpoint, "token": token }));
    })
}

/// Removes the workspace's entry, only when it still names `endpoint` (another host may have replaced it).
pub fn unregister(config_dir: &Path, workspace: &Path, endpoint: Option<&str>) -> Result<(), String> {
    let key = workspace_key(workspace);
    update(config_dir, |map| {
        map.retain(|k, v| !(same(k, &key) && endpoint.is_none_or(|e| v["endpoint"].as_str() == Some(e))));
    })
}

pub fn lookup(config_dir: &Path, workspace: &Path) -> Option<(String, String)> {
    let key = workspace_key(workspace);
    let map = read_json(&registry_file(config_dir));
    let (_, entry) = map.as_object()?.iter().find(|(k, _)| same(k, &key))?;
    Some((entry["endpoint"].as_str()?.to_string(), entry["token"].as_str().unwrap_or("").to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn entries_are_written_replaced_and_removed() {
        let dir = std::env::temp_dir().join(format!("flow-host-hosts-{}", crate::files::random_token(4)));
        let a = Path::new(r"C:\Apps\A\workspace");
        let b = Path::new(r"C:\Apps\B\workspace");
        register(&dir, a, "http://127.0.0.1:1", "t1").unwrap();
        register(&dir, b, "http://127.0.0.1:2", "t2").unwrap();
        register(&dir, Path::new(r"c:\apps\a\workspace\"), "http://127.0.0.1:3", "t3").unwrap();
        assert_eq!(lookup(&dir, a), Some(("http://127.0.0.1:3".into(), "t3".into())));
        unregister(&dir, a, Some("http://127.0.0.1:1")).unwrap();
        assert!(lookup(&dir, a).is_some());
        unregister(&dir, a, Some("http://127.0.0.1:3")).unwrap();
        assert!(lookup(&dir, a).is_none());
        assert_eq!(lookup(&dir, b).unwrap().1, "t2");
        let _ = std::fs::remove_dir_all(dir);
    }
}
