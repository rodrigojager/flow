//! The app manifest `flow pack` appends to the host executable (see `package.rs` for the layout).
//!
//! ```json
//! {
//!   "format": 1,
//!   "app": { "id": "news-monitor", "name": "News Monitor", "version": "1.0.0", "publisher": "", "color": "FF2563EB" },
//!   "flowVersion": "1.74.0",
//!   "output": "installer" | "portable",
//!   "runtime": { "mode": "embedded" | "shared", "version": "1.74.0", "minVersion": "1.74.0", "entry": "flow.exe" },
//!   "graph": "flow.graph.json",
//!   "options": { "autostart": false, "tray": true, "notify": true, "contextMenu": [".pdf"], "contextMenuField": "file",
//!                "panel": "edit" | "follow", "desktopShortcut": true, "home": true },
//!   "secrets": [{ "name": "OPENAI_API_KEY", "label": "OpenAI API key" }],
//!   "files": [{ "path": "runtime/flow.exe", "offset": 0, "length": 10, "size": 10, "compression": "none" | "gzip", "sha256": "<hex>" }]
//! }
//! ```
//!
//! `files` paths start with `runtime/` (the Flow runtime; `runtime.entry` is relative to it) or `workspace/` (the
//! app's workspace: the graph and the files it uses). Offsets are relative to the start of the payload; `sha256` and
//! `size` describe the stored file after decompression.

use serde::{Deserialize, Serialize};

pub const FORMAT: u32 = 1;
pub const DEFAULT_COLOR: &str = "FF2563EB";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub format: u32,
    pub app: AppInfo,
    pub flow_version: String,
    pub output: Output,
    pub runtime: RuntimeSpec,
    pub graph: String,
    #[serde(default)]
    pub options: AppOptions,
    #[serde(default)]
    pub secrets: Vec<SecretSpec>,
    pub files: Vec<FileEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub id: String,
    pub name: String,
    pub version: String,
    #[serde(default)]
    pub publisher: String,
    #[serde(default)]
    pub color: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Output {
    Installer,
    Portable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RuntimeMode {
    Embedded,
    Shared,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeSpec {
    pub mode: RuntimeMode,
    pub version: String,
    pub min_version: String,
    pub entry: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum PanelMode {
    #[default]
    Edit,
    Follow,
}

fn yes() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppOptions {
    #[serde(default)]
    pub autostart: bool,
    #[serde(default = "yes")]
    pub tray: bool,
    #[serde(default = "yes")]
    pub notify: bool,
    #[serde(default)]
    pub context_menu: Vec<String>,
    #[serde(default)]
    pub context_menu_field: Option<String>,
    #[serde(default)]
    pub panel: PanelMode,
    #[serde(default = "yes")]
    pub desktop_shortcut: bool,
    /// The package carries a home screen (`workspace/.flow-studio/app/home.json`): the panel window opens `/app`.
    #[serde(default)]
    pub home: bool,
}

impl Default for AppOptions {
    fn default() -> Self {
        AppOptions { autostart: false, tray: true, notify: true, context_menu: vec![], context_menu_field: None, panel: PanelMode::Edit, desktop_shortcut: true, home: false }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SecretSpec {
    pub name: String,
    #[serde(default)]
    pub label: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Compression {
    #[default]
    None,
    Gzip,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    pub path: String,
    pub offset: u64,
    pub length: u64,
    pub size: u64,
    #[serde(default)]
    pub compression: Compression,
    pub sha256: String,
}

pub const RUNTIME_PREFIX: &str = "runtime/";
pub const WORKSPACE_PREFIX: &str = "workspace/";

fn valid_app_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 64
        && bytes[0].is_ascii_alphanumeric()
        && bytes.iter().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-')
}

fn valid_secret_name(name: &str) -> bool {
    !name.is_empty() && name.len() <= 128 && name.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

fn valid_extension(ext: &str) -> bool {
    ext.len() >= 2 && ext.len() <= 17 && ext.starts_with('.') && ext[1..].bytes().all(|b| b.is_ascii_alphanumeric())
}

/// A relative path with forward slashes and plain segments only (no `..`, drive or root).
pub fn valid_relative_path(path: &str) -> bool {
    !path.is_empty()
        && !path.contains('\\')
        && !path.contains(':')
        && path.split('/').all(|seg| !seg.is_empty() && seg != "." && seg != ".." && !seg.chars().any(|c| c.is_control()))
}

impl Manifest {
    pub fn parse(bytes: &[u8], payload_len: u64) -> Result<Manifest, String> {
        let manifest: Manifest = serde_json::from_slice(bytes).map_err(|e| format!("manifest: {e}"))?;
        manifest.validate(payload_len)?;
        Ok(manifest)
    }

    pub fn validate(&self, payload_len: u64) -> Result<(), String> {
        if self.format != FORMAT {
            return Err(format!("manifest format {} is not supported", self.format));
        }
        if !valid_app_id(&self.app.id) {
            return Err(format!("app id {:?} is invalid", self.app.id));
        }
        if crate::paths::safe_file_name(&self.app.name).is_empty() || self.app.name.chars().count() > 64 {
            return Err("app name is invalid".into());
        }
        for (label, v) in [("runtime.version", &self.runtime.version), ("runtime.minVersion", &self.runtime.min_version)] {
            semver::Version::parse(v).map_err(|e| format!("{label} {v:?}: {e}"))?;
        }
        if self.output == Output::Portable && self.runtime.mode != RuntimeMode::Embedded {
            return Err("a portable app always embeds its runtime".into());
        }
        if !valid_relative_path(&self.runtime.entry) || !valid_relative_path(&self.graph) {
            return Err("runtime.entry and graph must be relative paths".into());
        }
        if let Some(color) = &self.app.color {
            if color.len() != 8 || !color.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err("app.color must be 8 hex digits (ARGB)".into());
            }
        }
        for secret in &self.secrets {
            if !valid_secret_name(&secret.name) {
                return Err(format!("secret name {:?} is invalid", secret.name));
            }
        }
        for ext in &self.options.context_menu {
            if !valid_extension(ext) {
                return Err(format!("context menu extension {ext:?} is invalid"));
            }
        }
        for file in &self.files {
            if !valid_relative_path(&file.path) || !(file.path.starts_with(RUNTIME_PREFIX) || file.path.starts_with(WORKSPACE_PREFIX)) {
                return Err(format!("file path {:?} is invalid", file.path));
            }
            let end = file.offset.checked_add(file.length).ok_or("file offset overflows")?;
            if end > payload_len {
                return Err(format!("file {} lies outside the payload", file.path));
            }
            if file.sha256.len() != 64 || !file.sha256.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err(format!("file {} has no sha256 digest", file.path));
            }
            if file.compression == Compression::None && file.length != file.size {
                return Err(format!("file {} has a stored length different from its size", file.path));
            }
        }
        let has = |path: String| self.files.iter().any(|f| f.path == path);
        if self.runtime.mode == RuntimeMode::Embedded && !has(format!("{RUNTIME_PREFIX}{}", self.runtime.entry)) {
            return Err("an embedded app must carry its runtime".into());
        }
        if !has(format!("{WORKSPACE_PREFIX}{}", self.graph)) {
            return Err("the graph is not in the payload".into());
        }
        Ok(())
    }

    pub fn color(&self) -> String {
        self.app.color.clone().unwrap_or_else(|| DEFAULT_COLOR.to_string())
    }

    pub fn runtime_files(&self) -> Vec<&FileEntry> {
        self.files.iter().filter(|f| f.path.starts_with(RUNTIME_PREFIX)).collect()
    }

    pub fn carries_runtime(&self) -> bool {
        self.files.iter().any(|f| f.path == format!("{RUNTIME_PREFIX}{}", self.runtime.entry))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    pub fn sample() -> Manifest {
        serde_json::from_value(serde_json::json!({
            "format": 1,
            "app": { "id": "news", "name": "News", "version": "1.0.0" },
            "flowVersion": "1.74.0",
            "output": "installer",
            "runtime": { "mode": "embedded", "version": "1.74.0", "minVersion": "1.74.0", "entry": "flow.exe" },
            "graph": "flow.graph.json",
            "files": [
                { "path": "runtime/flow.exe", "offset": 0, "length": 4, "size": 4, "sha256": "0".repeat(64) },
                { "path": "workspace/flow.graph.json", "offset": 4, "length": 2, "size": 2, "sha256": "0".repeat(64) }
            ]
        }))
        .unwrap()
    }

    #[test]
    fn accepts_a_valid_manifest() {
        assert!(sample().validate(6).is_ok());
    }

    #[test]
    fn rejects_unsafe_paths_and_offsets() {
        let mut m = sample();
        m.files[1].path = "workspace/../evil".into();
        assert!(m.validate(6).is_err());
        let mut m = sample();
        assert!(m.validate(5).is_err());
        m.files[0].path = "other/flow.exe".into();
        assert!(m.validate(6).is_err());
    }

    #[test]
    fn portable_must_embed_and_embedded_must_carry() {
        let mut m = sample();
        m.output = Output::Portable;
        m.runtime.mode = RuntimeMode::Shared;
        assert!(m.validate(6).is_err());
        let mut m = sample();
        m.files.remove(0);
        m.files[0].offset = 0;
        assert!(m.validate(6).is_err());
        m.runtime.mode = RuntimeMode::Shared;
        assert!(m.validate(6).is_ok());
    }

    #[test]
    fn a_home_screen_option_parses_and_defaults_to_false() {
        assert!(!sample().options.home);
        let mut value = serde_json::to_value(sample()).unwrap();
        value["options"] = serde_json::json!({ "home": true });
        let m: Manifest = serde_json::from_value(value).unwrap();
        assert!(m.options.home);
        assert!(m.options.tray, "the other options keep their defaults");
        assert!(m.validate(6).is_ok());
    }

    #[test]
    fn rejects_bad_ids_and_extensions() {
        let mut m = sample();
        m.app.id = "News App".into();
        assert!(m.validate(6).is_err());
        let mut m = sample();
        m.options.context_menu = vec!["pdf".into()];
        assert!(m.validate(6).is_err());
    }
}
