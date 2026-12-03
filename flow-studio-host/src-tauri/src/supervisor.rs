//! A runtime process the host started and keeps alive: restarted at once after a long run, with a doubling
//! backoff (200 ms up to 10 s) in a crash loop, and killed when stopped.

use std::os::windows::io::AsRawHandle;
use std::process::{Child, Command};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use windows::Win32::Foundation::HANDLE;
use windows::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};

/// A job that ends every process the host supervises when the host ends, even when it is killed.
struct KillOnExitJob(HANDLE);

// The job handle is only passed to Win32 calls, which are thread-safe.
unsafe impl Send for KillOnExitJob {}
unsafe impl Sync for KillOnExitJob {}

static JOB: OnceLock<Option<KillOnExitJob>> = OnceLock::new();

fn job() -> Option<HANDLE> {
    JOB.get_or_init(|| unsafe {
        let job = CreateJobObjectW(None, None).ok()?;
        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(job, JobObjectExtendedLimitInformation, &info as *const _ as *const _, std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32).ok()?;
        Some(KillOnExitJob(job))
    })
    .as_ref()
    .map(|j| j.0)
}

pub fn tie_to_host(child: &Child) {
    if let Some(job) = job() {
        if let Err(e) = unsafe { AssignProcessToJobObject(job, HANDLE(child.as_raw_handle())) } {
            crate::logbook::line(format!("could not tie pid {} to the host: {e}", child.id()));
        }
    }
}

pub struct Supervised {
    name: &'static str,
    factory: Box<dyn Fn() -> Command + Send + Sync>,
    child: Mutex<Option<Child>>,
    pid: AtomicU32,
    starts: AtomicU32,
    restarts: AtomicU32,
    active: AtomicBool,
    generation: AtomicU64,
}

impl Supervised {
    pub fn new(name: &'static str, factory: impl Fn() -> Command + Send + Sync + 'static) -> Arc<Supervised> {
        Arc::new(Supervised {
            name,
            factory: Box::new(factory),
            child: Mutex::new(None),
            pid: AtomicU32::new(0),
            starts: AtomicU32::new(0),
            restarts: AtomicU32::new(0),
            active: AtomicBool::new(false),
            generation: AtomicU64::new(0),
        })
    }

    /// Starts the process and its supervision; does nothing when it is already supervised.
    pub fn start(self: &Arc<Self>) {
        if self.active.swap(true, Ordering::SeqCst) {
            return;
        }
        let generation = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        let me = self.clone();
        std::thread::spawn(move || me.supervise(generation));
    }

    fn current(&self, generation: u64) -> bool {
        self.active.load(Ordering::SeqCst) && self.generation.load(Ordering::SeqCst) == generation
    }

    fn supervise(&self, generation: u64) {
        let mut backoff = Duration::from_millis(200);
        while self.current(generation) {
            match (self.factory)().spawn() {
                Ok(child) => {
                    tie_to_host(&child);
                    self.pid.store(child.id(), Ordering::SeqCst);
                    self.starts.fetch_add(1, Ordering::SeqCst);
                    crate::logbook::line(format!("{} started (pid {})", self.name, child.id()));
                    *self.child.lock().unwrap() = Some(child);
                }
                Err(e) => {
                    crate::logbook::line(format!("{} could not start: {e}", self.name));
                    std::thread::sleep(backoff);
                    backoff = (backoff * 2).min(Duration::from_secs(10));
                    continue;
                }
            }
            let started = Instant::now();
            loop {
                std::thread::sleep(Duration::from_millis(150));
                let mut guard = self.child.lock().unwrap();
                let Some(child) = guard.as_mut() else { return };
                match child.try_wait() {
                    Ok(None) => {}
                    Ok(Some(status)) => {
                        crate::logbook::line(format!("{} exited: {status}", self.name));
                        *guard = None;
                        break;
                    }
                    Err(e) => {
                        crate::logbook::line(format!("{} wait failed: {e}", self.name));
                        *guard = None;
                        break;
                    }
                }
            }
            if !self.current(generation) {
                return;
            }
            if started.elapsed() > Duration::from_secs(5) {
                backoff = Duration::from_millis(200);
            }
            self.restarts.fetch_add(1, Ordering::SeqCst);
            std::thread::sleep(backoff);
            backoff = (backoff * 2).min(Duration::from_secs(10));
        }
    }

    /// Stops supervising and kills the process.
    pub fn stop(&self) {
        self.active.store(false, Ordering::SeqCst);
        if let Some(mut child) = self.child.lock().unwrap().take() {
            let _ = child.kill();
            let _ = child.wait();
            crate::logbook::line(format!("{} stopped", self.name));
        }
    }

    pub fn running(&self) -> bool {
        self.child.lock().unwrap().is_some()
    }

    pub fn active(&self) -> bool {
        self.active.load(Ordering::SeqCst)
    }

    pub fn pid(&self) -> u32 {
        if self.running() {
            self.pid.load(Ordering::SeqCst)
        } else {
            0
        }
    }

    pub fn info(&self) -> Value {
        json!({
            "running": self.running(),
            "pid": self.pid(),
            "starts": self.starts.load(Ordering::SeqCst),
            "restarts": self.restarts.load(Ordering::SeqCst),
        })
    }
}
