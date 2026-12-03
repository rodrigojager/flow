//! The packaged app this executable carries: its manifest and the folders and names derived from it.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::files::{read_json, write_json_atomic};
use crate::manifest::{Manifest, Output, RuntimeMode, WORKSPACE_PREFIX};
use crate::package::{join_relative, Package};
use crate::registrations::Names;

pub struct AppContext {
    pub pkg: Package,
    pub exe: PathBuf,
    pub names: Names,
    pub app_dir: PathBuf,
    pub workspace: PathBuf,
    pub install_dir: PathBuf,
    pub installed_exe: PathBuf,
}

impl AppContext {
    pub fn new(pkg: Package) -> AppContext {
        let id = pkg.manifest.app.id.clone();
        let install_dir = crate::paths::install_dir(&pkg.manifest.app.name);
        let installed_exe = install_dir.join(format!("{}.exe", crate::paths::safe_file_name(&pkg.manifest.app.name)));
        let app_dir = crate::paths::app_data_dir(&id);
        AppContext { exe: pkg.path.clone(), names: Names::for_app(&id), workspace: app_dir.join("workspace"), app_dir, install_dir, installed_exe, pkg }
    }

    pub fn manifest(&self) -> &Manifest {
        &self.pkg.manifest
    }

    pub fn name(&self) -> &str {
        &self.pkg.manifest.app.name
    }

    pub fn shared(&self) -> bool {
        self.manifest().runtime.mode == RuntimeMode::Shared
    }

    /// This process runs the installed copy (not the installer or a portable file).
    pub fn is_installed_copy(&self) -> bool {
        crate::paths::same_path(&self.exe, &self.installed_exe)
    }

    /// Installer apps install themselves on first launch; portable apps never do.
    pub fn needs_install(&self) -> bool {
        self.manifest().output == Output::Installer && !self.is_installed_copy()
    }

    /// Action buttons on notifications only for installed apps (ADR-0006).
    pub fn notification_actions(&self) -> bool {
        self.manifest().output == Output::Installer && self.is_installed_copy()
    }

    pub fn graph_path(&self) -> PathBuf {
        join_relative(&self.workspace, &self.manifest().graph)
    }

    /// Unpacks the workspace files that are not there yet (a person may have edited the graph since).
    pub fn prepare_workspace(&self) -> Result<(), String> {
        std::fs::create_dir_all(&self.workspace).map_err(|e| format!("{}: {e}", self.workspace.display()))?;
        self.pkg.extract_prefix(WORKSPACE_PREFIX, &self.workspace, true).map(|_| ())
    }

    pub fn install_record_file(&self) -> PathBuf {
        self.app_dir.join("install.json")
    }

    pub fn prefs_file(&self) -> PathBuf {
        self.app_dir.join("host-state.json")
    }
}

/// What the host remembers between starts (`host-state.json`).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Prefs {
    #[serde(default)]
    pub paused: bool,
    #[serde(default = "enabled")]
    pub notifications: bool,
    #[serde(default)]
    pub setup_done: bool,
}

fn enabled() -> bool {
    true
}

impl Default for Prefs {
    fn default() -> Self {
        Prefs { paused: false, notifications: true, setup_done: false }
    }
}

impl Prefs {
    pub fn load(file: &Path) -> Prefs {
        serde_json::from_value(read_json(file)).unwrap_or_default()
    }

    pub fn save(&self, file: &Path) {
        if let Err(e) = write_json_atomic(file, &serde_json::to_value(self).unwrap_or_default()) {
            crate::logbook::line(format!("could not save preferences: {e}"));
        }
    }
}
