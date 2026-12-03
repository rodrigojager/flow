//! File helpers: a lock file shared by several host processes, atomic JSON writes and removal with retries.

use std::fs::{self, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

use serde_json::Value;

const STALE_LOCK: Duration = Duration::from_secs(15);

/// An exclusive lock held while the `<file>.lock` file exists; removed on drop.
pub struct FileLock(PathBuf);

impl FileLock {
    pub fn acquire(target: &Path, timeout: Duration) -> io::Result<FileLock> {
        let lock = PathBuf::from(format!("{}.lock", target.display()));
        if let Some(parent) = lock.parent() {
            fs::create_dir_all(parent)?;
        }
        let deadline = Instant::now() + timeout;
        loop {
            match OpenOptions::new().write(true).create_new(true).open(&lock) {
                Ok(_) => return Ok(FileLock(lock)),
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
                    let stale = fs::metadata(&lock)
                        .and_then(|m| m.modified())
                        .ok()
                        .and_then(|m| SystemTime::now().duration_since(m).ok())
                        .is_some_and(|age| age > STALE_LOCK);
                    if stale {
                        let _ = fs::remove_file(&lock);
                        continue;
                    }
                    if Instant::now() > deadline {
                        return Err(io::Error::new(io::ErrorKind::TimedOut, format!("lock {} is busy", lock.display())));
                    }
                    std::thread::sleep(Duration::from_millis(25));
                }
                Err(e) => return Err(e),
            }
        }
    }
}

impl Drop for FileLock {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

/// Reads a JSON file; `Value::Null` when it is missing or not JSON.
pub fn read_json(path: &Path) -> Value {
    fs::read(path).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or(Value::Null)
}

/// Writes JSON through a temporary file and a rename, so readers never see half a file.
pub fn write_json_atomic(path: &Path, value: &Value) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = PathBuf::from(format!("{}.tmp-{}", path.display(), std::process::id()));
    fs::write(&tmp, serde_json::to_vec_pretty(value).unwrap_or_default())?;
    rename_retry(&tmp, path)
}

/// Rename that retries while another process briefly holds the target (antivirus, a reader).
pub fn rename_retry(from: &Path, to: &Path) -> io::Result<()> {
    let mut last = None;
    for _ in 0..40 {
        match fs::rename(from, to) {
            Ok(()) => return Ok(()),
            Err(e) => last = Some(e),
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let _ = fs::remove_file(from);
    Err(last.unwrap_or_else(|| io::Error::other("rename failed")))
}

/// Removes a folder, retrying while files in it are still in use by a process that is exiting.
pub fn remove_dir_retry(dir: &Path, timeout: Duration) -> io::Result<()> {
    let deadline = Instant::now() + timeout;
    loop {
        match fs::remove_dir_all(dir) {
            Ok(()) => return Ok(()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(e) => {
                if Instant::now() > deadline {
                    return Err(e);
                }
                std::thread::sleep(Duration::from_millis(200));
            }
        }
    }
}

/// A random hex token from the operating system's generator.
pub fn random_token(bytes: usize) -> String {
    let mut buf = vec![0u8; bytes];
    getrandom::getrandom(&mut buf).expect("system random generator");
    hex::encode(buf)
}

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lock_is_exclusive_until_dropped() {
        let dir = std::env::temp_dir().join(format!("flow-host-lock-{}", random_token(4)));
        let target = dir.join("x.json");
        let first = FileLock::acquire(&target, Duration::from_millis(100)).unwrap();
        assert!(FileLock::acquire(&target, Duration::from_millis(100)).is_err());
        drop(first);
        assert!(FileLock::acquire(&target, Duration::from_millis(100)).is_ok());
        let _ = fs::remove_dir_all(dir);
    }
}
