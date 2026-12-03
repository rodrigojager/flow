//! The packaged app inside the host executable. `flow pack` appends, after the template's bytes:
//!
//! ```text
//! [host executable][payload: the stored files, back to back][manifest JSON][trailer: 32 bytes]
//! trailer = "FLOWPAK1" | manifest length (u64 LE) | payload length (u64 LE) | reserved, zero (u64 LE)
//! ```
//!
//! A template without a trailer is a bare host (no app). Every extracted file is checked against its SHA-256.

use std::fs::{self, File};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use flate2::read::GzDecoder;
use sha2::{Digest, Sha256};

use crate::manifest::{Compression, FileEntry, Manifest};

pub const TRAILER_MAGIC: &[u8; 8] = b"FLOWPAK1";
pub const TRAILER_LEN: u64 = 32;
const MAX_MANIFEST: u64 = 16 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct Package {
    pub path: PathBuf,
    pub host_len: u64,
    pub manifest: Manifest,
}

pub fn trailer(manifest_len: u64, payload_len: u64) -> [u8; 32] {
    let mut t = [0u8; 32];
    t[..8].copy_from_slice(TRAILER_MAGIC);
    t[8..16].copy_from_slice(&manifest_len.to_le_bytes());
    t[16..24].copy_from_slice(&payload_len.to_le_bytes());
    t
}

fn le(bytes: &[u8]) -> u64 {
    u64::from_le_bytes(bytes.try_into().unwrap_or([0; 8]))
}

impl Package {
    /// Reads the manifest of `path`; `Ok(None)` when the file has no package (the bare template).
    pub fn open(path: &Path) -> Result<Option<Package>, String> {
        let mut file = File::open(path).map_err(|e| format!("{}: {e}", path.display()))?;
        let len = file.metadata().map_err(|e| e.to_string())?.len();
        if len < TRAILER_LEN {
            return Ok(None);
        }
        let mut t = [0u8; 32];
        file.seek(SeekFrom::End(-(TRAILER_LEN as i64))).map_err(|e| e.to_string())?;
        file.read_exact(&mut t).map_err(|e| e.to_string())?;
        if &t[..8] != TRAILER_MAGIC {
            return Ok(None);
        }
        let manifest_len = le(&t[8..16]);
        let payload_len = le(&t[16..24]);
        if manifest_len > MAX_MANIFEST {
            return Err("package manifest is too large".into());
        }
        let tail = manifest_len
            .checked_add(payload_len)
            .and_then(|n| n.checked_add(TRAILER_LEN))
            .filter(|n| *n <= len)
            .ok_or("package trailer is corrupt")?;
        let host_len = len - tail;
        let mut bytes = vec![0u8; manifest_len as usize];
        file.seek(SeekFrom::Start(host_len + payload_len)).map_err(|e| e.to_string())?;
        file.read_exact(&mut bytes).map_err(|e| e.to_string())?;
        let manifest = Manifest::parse(&bytes, payload_len)?;
        Ok(Some(Package { path: path.to_path_buf(), host_len, manifest }))
    }

    fn stored_reader(&self, entry: &FileEntry) -> io::Result<io::Take<File>> {
        let mut file = File::open(&self.path)?;
        file.seek(SeekFrom::Start(self.host_len + entry.offset))?;
        Ok(file.take(entry.length))
    }

    /// Writes `entry` to `dest` through a temporary file, checking its size and SHA-256 before the rename.
    pub fn extract(&self, entry: &FileEntry, dest: &Path) -> Result<(), String> {
        let raw = self.stored_reader(entry).map_err(|e| e.to_string())?;
        let mut reader: Box<dyn Read> = match entry.compression {
            Compression::None => Box::new(raw),
            Compression::Gzip => Box::new(GzDecoder::new(raw)),
        };
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", parent.display()))?;
        }
        let tmp = PathBuf::from(format!("{}.part-{}", dest.display(), std::process::id()));
        let result = (|| -> Result<(), String> {
            let mut out = File::create(&tmp).map_err(|e| format!("{}: {e}", tmp.display()))?;
            let mut hasher = Sha256::new();
            let mut buf = vec![0u8; 256 * 1024];
            let mut total = 0u64;
            loop {
                let n = reader.read(&mut buf).map_err(|e| format!("{}: {e}", entry.path))?;
                if n == 0 {
                    break;
                }
                total += n as u64;
                if total > entry.size {
                    return Err(format!("{} is larger than its manifest size", entry.path));
                }
                hasher.update(&buf[..n]);
                out.write_all(&buf[..n]).map_err(|e| e.to_string())?;
            }
            out.flush().map_err(|e| e.to_string())?;
            let digest = hex::encode(hasher.finalize());
            if total != entry.size || !digest.eq_ignore_ascii_case(&entry.sha256) {
                return Err(format!("{} does not match its digest", entry.path));
            }
            Ok(())
        })();
        if let Err(e) = result {
            let _ = fs::remove_file(&tmp);
            return Err(e);
        }
        if dest.exists() {
            fs::remove_file(dest).map_err(|e| format!("{}: {e}", dest.display()))?;
        }
        crate::files::rename_retry(&tmp, dest).map_err(|e| format!("{}: {e}", dest.display()))
    }

    /// Extracts every file under `prefix` into `dir` (the prefix removed).
    pub fn extract_prefix(&self, prefix: &str, dir: &Path, only_missing: bool) -> Result<usize, String> {
        let mut count = 0;
        for entry in self.manifest.files.iter().filter(|f| f.path.starts_with(prefix)) {
            let dest = join_relative(dir, &entry.path[prefix.len()..]);
            if only_missing && dest.exists() {
                continue;
            }
            self.extract(entry, &dest)?;
            count += 1;
        }
        Ok(count)
    }

    /// Writes a copy of this package keeping only the files `keep` accepts (stored bytes copied as they are).
    pub fn write_copy(&self, dest: &Path, keep: impl Fn(&FileEntry) -> bool) -> Result<(), String> {
        let io_err = |e: io::Error| format!("{}: {e}", dest.display());
        let mut out = File::create(dest).map_err(io_err)?;
        let mut host = File::open(&self.path).map_err(|e| e.to_string())?.take(self.host_len);
        io::copy(&mut host, &mut out).map_err(io_err)?;
        let mut manifest = self.manifest.clone();
        let mut offset = 0u64;
        let mut files = Vec::new();
        for entry in self.manifest.files.iter().filter(|e| keep(e)) {
            let mut reader = self.stored_reader(entry).map_err(|e| e.to_string())?;
            io::copy(&mut reader, &mut out).map_err(io_err)?;
            let mut moved = entry.clone();
            moved.offset = offset;
            offset += entry.length;
            files.push(moved);
        }
        manifest.files = files;
        let json = serde_json::to_vec(&manifest).map_err(|e| e.to_string())?;
        out.write_all(&json).map_err(io_err)?;
        out.write_all(&trailer(json.len() as u64, offset)).map_err(io_err)?;
        out.flush().map_err(io_err)
    }
}

pub fn join_relative(dir: &Path, relative: &str) -> PathBuf {
    let mut path = dir.to_path_buf();
    for seg in relative.split('/') {
        path.push(seg);
    }
    path
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use flate2::write::GzEncoder;
    use serde_json::json;

    /// Builds a package file: `host` bytes, then the files (gzip when asked), the manifest and the trailer.
    pub fn assemble(dest: &Path, host: &[u8], files: &[(&str, &[u8], bool)], mode: &str, output: &str) {
        let mut payload = Vec::new();
        let mut entries = Vec::new();
        for (path, data, gzip) in files {
            let stored = if *gzip {
                let mut enc = GzEncoder::new(Vec::new(), flate2::Compression::default());
                enc.write_all(data).unwrap();
                enc.finish().unwrap()
            } else {
                data.to_vec()
            };
            entries.push(json!({
                "path": path, "offset": payload.len(), "length": stored.len(), "size": data.len(),
                "compression": if *gzip { "gzip" } else { "none" }, "sha256": hex::encode(Sha256::digest(data))
            }));
            payload.extend_from_slice(&stored);
        }
        let manifest = json!({
            "format": 1,
            "app": { "id": "test-app", "name": "Test App", "version": "1.0.0" },
            "flowVersion": "1.74.0", "output": output,
            "runtime": { "mode": mode, "version": "1.74.0", "minVersion": "1.74.0", "entry": "flow.exe" },
            "graph": "flow.graph.json", "files": entries
        });
        let json = serde_json::to_vec(&manifest).unwrap();
        let mut out = host.to_vec();
        out.extend_from_slice(&payload);
        out.extend_from_slice(&json);
        out.extend_from_slice(&trailer(json.len() as u64, payload.len() as u64));
        fs::write(dest, out).unwrap();
    }

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("flow-host-pkg-{}-{name}", crate::files::random_token(4)));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn bare_template_has_no_package() {
        let dir = temp("bare");
        let exe = dir.join("host.exe");
        fs::write(&exe, b"MZ just a host").unwrap();
        assert!(Package::open(&exe).unwrap().is_none());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn extracts_verified_files_and_strips_the_runtime() {
        let dir = temp("roundtrip");
        let exe = dir.join("app.exe");
        let runtime = vec![7u8; 300_000];
        assemble(&exe, b"MZhost", &[("runtime/flow.exe", &runtime, true), ("workspace/flow.graph.json", b"{}", false)], "shared", "installer");
        let pkg = Package::open(&exe).unwrap().unwrap();
        assert_eq!(pkg.host_len, 6);
        assert_eq!(pkg.extract_prefix("runtime/", &dir.join("rt"), false).unwrap(), 1);
        assert_eq!(fs::read(dir.join("rt").join("flow.exe")).unwrap(), runtime);
        assert_eq!(pkg.extract_prefix("workspace/", &dir.join("ws"), true).unwrap(), 1);
        assert_eq!(pkg.extract_prefix("workspace/", &dir.join("ws"), true).unwrap(), 0);

        let copy = dir.join("installed.exe");
        pkg.write_copy(&copy, |e| !e.path.starts_with("runtime/")).unwrap();
        let stripped = Package::open(&copy).unwrap().unwrap();
        assert_eq!(stripped.manifest.files.len(), 1);
        assert!(!stripped.manifest.carries_runtime());
        stripped.extract_prefix("workspace/", &dir.join("ws2"), false).unwrap();
        assert_eq!(fs::read(dir.join("ws2").join("flow.graph.json")).unwrap(), b"{}");
        assert!(fs::metadata(&copy).unwrap().len() < 1000);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_tampered_file_fails_its_digest() {
        let dir = temp("tamper");
        let exe = dir.join("app.exe");
        assemble(&exe, b"MZhost", &[("runtime/flow.exe", b"runtime!", false), ("workspace/flow.graph.json", b"{}", false)], "embedded", "portable");
        let mut bytes = fs::read(&exe).unwrap();
        bytes[7] ^= 0xff;
        fs::write(&exe, bytes).unwrap();
        let pkg = Package::open(&exe).unwrap().unwrap();
        let err = pkg.extract_prefix("runtime/", &dir.join("rt"), false).unwrap_err();
        assert!(err.contains("digest"), "{err}");
        assert!(!dir.join("rt").join("flow.exe").exists());
        let _ = fs::remove_dir_all(dir);
    }
}
