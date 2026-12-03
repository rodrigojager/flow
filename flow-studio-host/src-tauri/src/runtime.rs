//! Where the app's Flow runtime lives.
//!
//! - Embedded: unpacked once into `<app data>\runtime\<key>\`, where the key is derived from the files' digests;
//!   a marker lists the verified files, so a later start reuses the folder only when it matches the manifest.
//! - Shared: installed per user and per version under `%LOCALAPPDATA%\Programs\Flow Runtime\<version>\`;
//!   `runtimes.json` there lists each version, its entry and the apps that use it.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};

use crate::files::{read_json, write_json_atomic, FileLock};
use crate::manifest::{Manifest, RuntimeMode, RUNTIME_PREFIX};
use crate::package::{join_relative, Package};

const MARKER: &str = ".flow-runtime.json";
const LOCK_TIMEOUT: Duration = Duration::from_secs(60);

/// A runtime ready to start: its executable, version and the Flow config directory its processes use.
#[derive(Debug, Clone)]
pub struct RuntimeHandle {
    pub exe: PathBuf,
    pub version: String,
    pub config_dir: PathBuf,
    pub shared: bool,
}

fn marker_for(manifest: &Manifest) -> serde_json::Value {
    let files: Vec<_> = manifest.runtime_files().iter().map(|f| json!({ "path": f.path, "sha256": f.sha256.to_lowercase(), "size": f.size })).collect();
    json!({ "version": manifest.runtime.version, "files": files })
}

fn runtime_key(manifest: &Manifest) -> String {
    let mut hasher = Sha256::new();
    for f in manifest.runtime_files() {
        hasher.update(format!("{}:{}\n", f.path, f.sha256.to_lowercase()));
    }
    format!("{}-{}", manifest.runtime.version, &hex::encode(hasher.finalize())[..16])
}

/// True when `dir` holds exactly the verified runtime files of `manifest`.
fn folder_matches(dir: &Path, manifest: &Manifest) -> bool {
    read_json(&dir.join(MARKER)) == marker_for(manifest)
        && manifest.runtime_files().iter().all(|f| {
            fs::metadata(join_relative(dir, &f.path[RUNTIME_PREFIX.len()..])).map(|m| m.len() == f.size).unwrap_or(false)
        })
}

/// Unpacks the package's runtime into a fresh folder and renames it into place once every digest matched.
fn unpack_runtime(pkg: &Package, dir: &Path) -> Result<(), String> {
    let parent = dir.parent().ok_or("runtime folder has no parent")?;
    fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", parent.display()))?;
    let tmp = PathBuf::from(format!("{}.tmp-{}", dir.display(), std::process::id()));
    let _ = fs::remove_dir_all(&tmp);
    pkg.extract_prefix(RUNTIME_PREFIX, &tmp, false)?;
    write_json_atomic(&tmp.join(MARKER), &marker_for(&pkg.manifest)).map_err(|e| e.to_string())?;
    if dir.exists() {
        crate::files::remove_dir_retry(dir, Duration::from_secs(5)).map_err(|e| format!("{}: {e}", dir.display()))?;
    }
    crate::files::rename_retry(&tmp, dir).map_err(|e| format!("{}: {e}", dir.display()))
}

/// The embedded runtime of the app, unpacked into `cache_root` when missing or different.
pub fn ensure_embedded(pkg: &Package, cache_root: &Path) -> Result<PathBuf, String> {
    let manifest = &pkg.manifest;
    if !manifest.carries_runtime() {
        return Err(crate::i18n::t("runtime.missing", &[]));
    }
    let dir = cache_root.join(runtime_key(manifest));
    let _lock = FileLock::acquire(&dir, LOCK_TIMEOUT).map_err(|e| e.to_string())?;
    if !folder_matches(&dir, manifest) {
        crate::logbook::line(format!("unpacking the runtime into {}", dir.display()));
        unpack_runtime(pkg, &dir)?;
    }
    // Older unpacked versions of this app's runtime are no longer used.
    if let Ok(entries) = fs::read_dir(cache_root) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() && path != dir {
                let _ = fs::remove_dir_all(&path);
            }
        }
    }
    Ok(join_relative(&dir, &manifest.runtime.entry))
}

// ---------- shared runtimes ----------

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeRecord {
    pub entry: String,
    #[serde(default)]
    pub apps: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
pub struct RuntimesFile {
    #[serde(default)]
    pub versions: BTreeMap<String, RuntimeRecord>,
}

pub fn runtimes_file(root: &Path) -> PathBuf {
    root.join("runtimes.json")
}

fn load(root: &Path) -> RuntimesFile {
    serde_json::from_value(read_json(&runtimes_file(root))).unwrap_or_default()
}

fn save(root: &Path, file: &RuntimesFile) -> Result<(), String> {
    write_json_atomic(&runtimes_file(root), &serde_json::to_value(file).unwrap_or_default()).map_err(|e| e.to_string())
}

/// The newest installed version with the same major version as `min` and not older than it.
pub fn pick_version(file: &RuntimesFile, min: &str, installed: impl Fn(&str, &RuntimeRecord) -> bool) -> Option<String> {
    let min = semver::Version::parse(min).ok()?;
    file.versions
        .iter()
        .filter_map(|(v, rec)| semver::Version::parse(v).ok().map(|parsed| (parsed, v, rec)))
        .filter(|(parsed, v, rec)| parsed.major == min.major && *parsed >= min && installed(v, rec))
        .max_by(|a, b| a.0.cmp(&b.0))
        .map(|(_, v, _)| v.clone())
}

fn exe_of(root: &Path, version: &str, record: &RuntimeRecord) -> PathBuf {
    join_relative(&root.join(version), &record.entry)
}

pub fn handle_for(root: &Path, version: &str, record: &RuntimeRecord) -> RuntimeHandle {
    RuntimeHandle { exe: exe_of(root, version, record), version: version.to_string(), config_dir: crate::paths::shared_config_dir(version), shared: true }
}

/// The shared version an app is registered with.
pub fn shared_version_of(root: &Path, app_id: &str) -> Option<(String, RuntimeRecord)> {
    load(root).versions.into_iter().find(|(_, rec)| rec.apps.iter().any(|a| a == app_id))
}

pub enum Acquired {
    /// The app already used this version.
    Existing(String),
    /// An installed version satisfies the manifest minimum.
    Reused(String),
    /// The carried runtime was installed.
    Installed(String),
}

impl Acquired {
    pub fn version(&self) -> &str {
        match self {
            Acquired::Existing(v) | Acquired::Reused(v) | Acquired::Installed(v) => v,
        }
    }
}

/// Registers the app with a shared runtime, installing the carried one when no installed version satisfies it.
pub fn acquire_shared(pkg: &Package, root: &Path) -> Result<Acquired, String> {
    let manifest = &pkg.manifest;
    let app_id = &manifest.app.id;
    let _lock = FileLock::acquire(&runtimes_file(root), LOCK_TIMEOUT).map_err(|e| e.to_string())?;
    let mut file = load(root);
    let installed = |v: &str, rec: &RuntimeRecord| exe_of(root, v, rec).is_file();
    if let Some((v, rec)) = file.versions.iter().find(|(_, rec)| rec.apps.iter().any(|a| a == app_id)) {
        if installed(v, rec) {
            return Ok(Acquired::Existing(v.clone()));
        }
    }
    for rec in file.versions.values_mut() {
        rec.apps.retain(|a| a != app_id);
    }
    let result = match pick_version(&file, &manifest.runtime.min_version, installed) {
        Some(v) => Acquired::Reused(v),
        None => {
            if !manifest.carries_runtime() {
                return Err(crate::i18n::t("runtime.missing", &[]));
            }
            let version = manifest.runtime.version.clone();
            crate::logbook::line(format!("installing the shared runtime {version}"));
            unpack_runtime(pkg, &root.join(&version))?;
            file.versions.insert(version.clone(), RuntimeRecord { entry: manifest.runtime.entry.clone(), apps: vec![] });
            Acquired::Installed(version)
        }
    };
    if let Some(rec) = file.versions.get_mut(result.version()) {
        rec.apps.push(app_id.clone());
    }
    save(root, &file)?;
    Ok(result)
}

/// Removes the app from its shared runtime; returns the version, its record and whether no app uses it anymore
/// (the record is then removed and the caller deletes the folder).
pub fn release_shared(root: &Path, app_id: &str) -> Result<Option<(String, RuntimeRecord, bool)>, String> {
    let _lock = FileLock::acquire(&runtimes_file(root), LOCK_TIMEOUT).map_err(|e| e.to_string())?;
    let mut file = load(root);
    let Some(version) = file.versions.iter().find(|(_, rec)| rec.apps.iter().any(|a| a == app_id)).map(|(v, _)| v.clone()) else {
        return Ok(None);
    };
    let rec = file.versions.get_mut(&version).expect("version present");
    rec.apps.retain(|a| a != app_id);
    let record = rec.clone();
    let last = record.apps.is_empty();
    if last {
        file.versions.remove(&version);
    }
    save(root, &file)?;
    Ok(Some((version, record, last)))
}

/// The runtime of an app that is about to run: embedded (unpacked) or the shared version it is registered with
/// (registered now when it is not yet, e.g. an installer started with `--run`).
pub fn prepare(pkg: &Package, app_dir: &Path) -> Result<RuntimeHandle, String> {
    let manifest = &pkg.manifest;
    match manifest.runtime.mode {
        RuntimeMode::Embedded => Ok(RuntimeHandle {
            exe: ensure_embedded(pkg, &app_dir.join("runtime"))?,
            version: manifest.runtime.version.clone(),
            config_dir: app_dir.join("config"),
            shared: false,
        }),
        RuntimeMode::Shared => {
            let root = crate::paths::runtime_root();
            if let Some((v, rec)) = shared_version_of(&root, &manifest.app.id) {
                if exe_of(&root, &v, &rec).is_file() {
                    return Ok(handle_for(&root, &v, &rec));
                }
            }
            let version = acquire_shared(pkg, &root)?.version().to_string();
            let (v, rec) = shared_version_of(&root, &manifest.app.id).filter(|(v, _)| *v == version).ok_or("shared runtime was not registered")?;
            Ok(handle_for(&root, &v, &rec))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(versions: &[(&str, &[&str])]) -> RuntimesFile {
        RuntimesFile {
            versions: versions
                .iter()
                .map(|(v, apps)| (v.to_string(), RuntimeRecord { entry: "flow.exe".into(), apps: apps.iter().map(|a| a.to_string()).collect() }))
                .collect(),
        }
    }

    #[test]
    fn picks_the_newest_compatible_installed_version() {
        let f = file(&[("1.73.0", &[]), ("1.75.2", &[]), ("1.80.0", &[]), ("2.0.0", &[])]);
        assert_eq!(pick_version(&f, "1.74.0", |_, _| true).as_deref(), Some("1.80.0"));
        assert_eq!(pick_version(&f, "1.74.0", |v, _| v != "1.80.0").as_deref(), Some("1.75.2"));
        assert_eq!(pick_version(&f, "1.81.0", |_, _| true), None);
        assert_eq!(pick_version(&f, "2.0.0", |_, _| true).as_deref(), Some("2.0.0"));
    }

    #[test]
    fn shared_runtime_is_installed_once_and_removed_after_the_last_app() {
        let root = std::env::temp_dir().join(format!("flow-host-rt-{}", crate::files::random_token(4)));
        let exe_a = root.join("a.exe");
        fs::create_dir_all(&root).unwrap();
        crate::package::tests::assemble(&exe_a, b"MZ", &[("runtime/flow.exe", b"runtime", true), ("workspace/flow.graph.json", b"{}", false)], "shared", "installer");
        let mut pkg_a = Package::open(&exe_a).unwrap().unwrap();
        let mut pkg_b = pkg_a.clone();
        pkg_a.manifest.app.id = "app-a".into();
        pkg_b.manifest.app.id = "app-b".into();
        let store = root.join("Flow Runtime");

        assert!(matches!(acquire_shared(&pkg_a, &store).unwrap(), Acquired::Installed(v) if v == "1.74.0"));
        assert!(matches!(acquire_shared(&pkg_b, &store).unwrap(), Acquired::Reused(v) if v == "1.74.0"));
        assert!(matches!(acquire_shared(&pkg_a, &store).unwrap(), Acquired::Existing(_)));
        assert_eq!(fs::read(store.join("1.74.0").join("flow.exe")).unwrap(), b"runtime");
        assert_eq!(load(&store).versions["1.74.0"].apps, vec!["app-a", "app-b"]);

        let (v, _, last) = release_shared(&store, "app-a").unwrap().unwrap();
        assert_eq!((v.as_str(), last), ("1.74.0", false));
        let (_, _, last) = release_shared(&store, "app-b").unwrap().unwrap();
        assert!(last);
        assert!(load(&store).versions.is_empty());
        assert!(release_shared(&store, "app-b").unwrap().is_none());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn embedded_runtime_is_reused_when_it_matches() {
        let root = std::env::temp_dir().join(format!("flow-host-emb-{}", crate::files::random_token(4)));
        fs::create_dir_all(&root).unwrap();
        let exe = root.join("app.exe");
        crate::package::tests::assemble(&exe, b"MZ", &[("runtime/flow.exe", b"runtime", false), ("workspace/flow.graph.json", b"{}", false)], "embedded", "portable");
        let pkg = Package::open(&exe).unwrap().unwrap();
        let cache = root.join("cache");
        let first = ensure_embedded(&pkg, &cache).unwrap();
        let modified = fs::metadata(&first).unwrap().modified().unwrap();
        std::thread::sleep(Duration::from_millis(20));
        let second = ensure_embedded(&pkg, &cache).unwrap();
        assert_eq!(first, second);
        assert_eq!(fs::metadata(&second).unwrap().modified().unwrap(), modified);
        fs::write(&first, b"a truncated or replaced runtime").unwrap();
        ensure_embedded(&pkg, &cache).unwrap();
        assert_eq!(fs::read(&first).unwrap(), b"runtime");
        let _ = fs::remove_dir_all(root);
    }
}
