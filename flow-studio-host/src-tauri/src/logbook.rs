//! The host log: `host.log` in the app's data folder plus the recent lines the test hooks report.
//! Never write secret values or tokens here.

use std::collections::VecDeque;
use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

const RECENT_LINES: usize = 500;
const MAX_LOG_BYTES: u64 = 1024 * 1024;

struct Logbook {
    file: Mutex<Option<PathBuf>>,
    recent: Mutex<VecDeque<String>>,
}

static LOG: OnceLock<Logbook> = OnceLock::new();

fn logbook() -> &'static Logbook {
    LOG.get_or_init(|| Logbook { file: Mutex::new(None), recent: Mutex::new(VecDeque::new()) })
}

/// Starts writing to `file`; a log over 1 MiB is moved to `<file>.1` first.
pub fn open(file: &Path) {
    if let Some(parent) = file.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if std::fs::metadata(file).map(|m| m.len() > MAX_LOG_BYTES).unwrap_or(false) {
        let _ = std::fs::rename(file, format!("{}.1", file.display()));
    }
    *logbook().file.lock().unwrap() = Some(file.to_path_buf());
}

pub fn line(text: impl AsRef<str>) {
    let entry = format!("{} [{}] {}", crate::files::now_ms(), std::process::id(), text.as_ref());
    let book = logbook();
    {
        let mut recent = book.recent.lock().unwrap();
        if recent.len() >= RECENT_LINES {
            recent.pop_front();
        }
        recent.push_back(entry.clone());
    }
    if let Some(path) = book.file.lock().unwrap().as_ref() {
        if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(path) {
            let _ = writeln!(f, "{entry}");
        }
    }
    eprintln!("{entry}");
}

pub fn recent() -> Vec<String> {
    logbook().recent.lock().unwrap().iter().cloned().collect()
}
