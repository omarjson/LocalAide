//! Tauri shell for LocalAide (slice 2 of the Tauri migration).
//!
//! The 45 Node services in `electron/services/` stay exactly as-is and run
//! in the Node sidecar (`electron/sidecar.mjs`). This shell is deliberately
//! thin: it owns the main window, the native menu, the sidecar's lifecycle,
//! and a generated proxy command per name in the IPC command table.
//!
//! How a frontend call flows:
//!   `invoke("chat_stream", {...})` (frontend, unchanged)
//!     -> the generated `chat_stream` command below (build.rs output)
//!     -> `POST 127.0.0.1:<port>/invoke {cmd, args}` on the sidecar
//!     -> the sidecar's result, or its AppError shape, back to the frontend.
//!
//! Streaming and app events flow the other way over the sidecar's
//! `GET /events` SSE stream: a background thread reconnects to it and
//! re-emits what it reads as Tauri events (`localaide:frame` for channel
//! frames, the event's own name for app events such as `engine-download`).
//! The frontend shim (`src/lib/platform/tauri.ts`) subscribes to
//! `localaide:frame` and routes each frame to the Channel that owns its
//! `channelId`; channel ids are unique per window (a random per-page-load
//! base), so a pop-out chat can never steal the main window's frames.
//!
//! The frontend already speaks Tauri: `src/lib/api/client.ts` invokes
//! through `@tauri-apps/api/core`, which Vite aliases to the shim in
//! `src/lib/platform/tauri.ts`. Under Electron the shim prefers the
//! `__LOCALAIDE__` bridge; under Tauri there is no bridge, so it falls back
//! to `__TAURI_INTERNALS__` — real Tauri invoke, events and window commands.
//!
//! Packaging (slice 4): the release bundle must ship a Node runtime plus
//! the `electron/` tree as app resources, so the sidecar runs on machines
//! without Node installed. This shell already resolves both from the
//! resource dir when they exist there (see `resolve_node` /
//! `resolve_sidecar_script`); `LOCALAIDE_NODE` and `LOCALAIDE_SIDECAR_PATH`
//! override them for development and debugging.

use std::io::{BufRead, BufReader, Read, Write};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, RunEvent};

/// Generated proxy commands, one per name in `electron/ipc.mjs`.
/// See `src-tauri/build.rs`.
mod proxy {
    include!(concat!(env!("OUT_DIR"), "/proxy_commands.rs"));
}

/// Native host calls (slice 3): the desktop commands the sidecar cannot
/// answer, plus pop-out windows and the boot splash. See `src/native.rs`.
mod native;

// ---------------------------------------------------------------------------
// Errors: the AppError shape the frontend reads (code + message + detail).
// ---------------------------------------------------------------------------

/// The error shape the sidecar returns and the frontend reads: `code` and
/// `message`, with optional `detail` and `retryable`. Serializing it as the
/// command error rejects the frontend promise with this exact object.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppError {
    pub code: String,
    pub message: String,
    pub detail: Option<String>,
    pub retryable: bool,
}

impl AppError {
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            detail: None,
            retryable: false,
        }
    }

    pub fn internal(message: impl Into<String>) -> Self {
        Self::new("INTERNAL", message)
    }

    /// The sidecar could not be reached at all (not started, crashed, or
    /// the loopback connection failed). Retryable: a restart may fix it.
    pub fn sidecar_unavailable(message: impl Into<String>) -> Self {
        Self {
            code: "SIDECAR_UNAVAILABLE".to_string(),
            message: message.into(),
            detail: None,
            retryable: true,
        }
    }
}

impl std::fmt::Display for AppError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "[{}] {}", self.code, self.message)
    }
}

impl std::error::Error for AppError {}

// ---------------------------------------------------------------------------
// Sidecar state: the HTTP client, the port the sidecar reported, and the
// child process handle (kept so the app can kill it on exit).
// ---------------------------------------------------------------------------

pub struct SidecarState {
    client: reqwest::Client,
    port: Mutex<Option<u16>>,
    child: Mutex<Option<Child>>,
    /// What the frontend is told about the backend (see `BackendInfo`).
    backend: Mutex<BackendInfo>,
    /// Held while a (re)start runs, so the supervisor and a manual restart
    /// never spawn two sidecars at once.
    restart_lock: Mutex<()>,
    /// Automatic restarts since the backend was last healthy for
    /// `STABLE_AFTER`. At `MAX_RESTART_ATTEMPTS` the supervisor gives up.
    restart_attempts: AtomicU32,
    /// Bumped by every manual restart. A supervisor restart that was waiting
    /// out its backoff compares it and stands down, so it never kills a
    /// backend the user just restarted.
    restart_generation: AtomicU64,
}

/// Locks a mutex even if a panicking thread poisoned it: the data here is
/// plain state that is always safe to read and overwrite.
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// The backend's state as the frontend sees it, from the
/// `localaide:backend-state` event and the `backend_status` command.
/// `state` is one of `starting`, `ready`, `restarting`, `failed`.
#[derive(Debug, Clone, Serialize)]
pub struct BackendInfo {
    pub state: String,
    pub message: Option<String>,
    /// How many times the backend was restarted since the app started.
    pub restarts: u32,
    /// Where the backend's output is logged, for the user to send along.
    pub log_path: String,
}

impl SidecarState {
    fn new() -> Self {
        Self {
            client: reqwest::Client::new(),
            port: Mutex::new(None),
            child: Mutex::new(None),
            backend: Mutex::new(BackendInfo {
                state: "starting".to_string(),
                message: None,
                restarts: 0,
                log_path: sidecar_log_path().display().to_string(),
            }),
            restart_lock: Mutex::new(()),
            restart_attempts: AtomicU32::new(0),
            restart_generation: AtomicU64::new(0),
        }
    }

    fn base_url(&self) -> Option<String> {
        self.port
            .lock()
            .ok()
            .and_then(|port| *port)
            .map(|port| format!("http://127.0.0.1:{port}"))
    }

    pub fn backend_info(&self) -> BackendInfo {
        lock(&self.backend).clone()
    }

    /// Stops the sidecar child, if it is still running.
    fn stop_child(&self) {
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }

    /// True when the child process has exited (or there is none).
    fn child_exited(&self) -> bool {
        match lock(&self.child).as_mut() {
            Some(child) => !matches!(child.try_wait(), Ok(None)),
            None => true,
        }
    }
}

/// Records the backend state and tells every window about it.
fn set_backend_state(app: &AppHandle<tauri::Wry>, state: &str, message: Option<String>) {
    let sidecar = app.state::<SidecarState>();
    let info = {
        let mut guard = lock(&sidecar.backend);
        guard.state = state.to_string();
        guard.message = message;
        guard.clone()
    };
    let _ = app.emit(BACKEND_STATE_EVENT, &info);
}

/// The event the frontend listens to for backend state changes.
const BACKEND_STATE_EVENT: &str = "localaide:backend-state";

/// The whole args object of an invoke, from the raw request. The frontend
/// sends its arguments flat (`invoke("cmd", {a, b})`), not nested under an
/// `args` key, so the generated commands take `tauri::ipc::Request` and
/// read the body instead of declaring named parameters.
pub fn request_args(request: &tauri::ipc::Request) -> serde_json::Value {
    match request.body() {
        tauri::ipc::InvokeBody::Json(value) => value.clone(),
        // The frontend only ever sends JSON; a raw body has no arguments.
        tauri::ipc::InvokeBody::Raw(_) => serde_json::Value::Object(Default::default()),
    }
}

/// One hop to the sidecar: `POST /invoke {cmd, args}`. Returns the
/// sidecar's `result`, or its AppError shape as this shell's AppError.
pub async fn forward_to_sidecar(
    state: &SidecarState,
    cmd: &str,
    args: serde_json::Value,
) -> Result<serde_json::Value, AppError> {
    let base = state.base_url().ok_or_else(|| {
        let info = state.backend_info();
        match info.state.as_str() {
            "restarting" => AppError::sidecar_unavailable(
                "The LocalAide backend is restarting. Try again in a moment.",
            ),
            "failed" => AppError::sidecar_unavailable(
                "The LocalAide backend stopped and could not be restarted. Use Restart backend, and send the log if it keeps happening.",
            ),
            _ => AppError::internal("The LocalAide backend is not running yet."),
        }
    })?;
    let response = state
        .client
        .post(format!("{base}/invoke"))
        .json(&serde_json::json!({ "cmd": cmd, "args": args }))
        .send()
        .await
        .map_err(|e| {
            AppError::sidecar_unavailable(format!("Could not reach the LocalAide backend: {e}"))
        })?;
    let body: serde_json::Value = response.json().await.map_err(|e| {
        AppError::internal(format!(
            "The backend sent a reply that could not be read: {e}"
        ))
    })?;
    if body.get("ok").and_then(|v| v.as_bool()) == Some(true) {
        Ok(body
            .get("result")
            .cloned()
            .unwrap_or(serde_json::Value::Null))
    } else if let Some(error) = body.get("error") {
        Err(AppError {
            code: error
                .get("code")
                .and_then(|v| v.as_str())
                .unwrap_or("INTERNAL")
                .to_string(),
            message: error
                .get("message")
                .and_then(|v| v.as_str())
                .unwrap_or("Something in LocalAide failed. Try again.")
                .to_string(),
            detail: match error.get("detail") {
                None | Some(serde_json::Value::Null) => None,
                Some(value) => Some(
                    value
                        .as_str()
                        .map(|s| s.to_string())
                        .unwrap_or_else(|| value.to_string()),
                ),
            },
            retryable: error
                .get("retryable")
                .and_then(|v| v.as_bool())
                .unwrap_or(false),
        })
    } else {
        Err(AppError::internal(
            "The backend sent a reply without a result or an error.",
        ))
    }
}

// ---------------------------------------------------------------------------
// Paths: the app data dir mirrors the Node side (`LOCALAIDE_HOME` or
// `~/.aiassistant`), so an existing install keeps its data.
// ---------------------------------------------------------------------------

#[cfg(windows)]
fn home_dir() -> PathBuf {
    std::env::var("USERPROFILE")
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::temp_dir())
}

#[cfg(not(windows))]
fn home_dir() -> PathBuf {
    std::env::var("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::temp_dir())
}

pub(crate) fn app_dir() -> PathBuf {
    if let Ok(dir) = std::env::var("LOCALAIDE_HOME") {
        if !dir.trim().is_empty() {
            return PathBuf::from(dir);
        }
    }
    home_dir().join(".aiassistant")
}

// ---------------------------------------------------------------------------
// Process lifecycle: one running copy, no orphaned sidecar, and startup
// failures the user can see. (Single-instance lock and Windows job-object
// handling ported from the v0.2.4 Tauri build.)
// ---------------------------------------------------------------------------

/// Holds the single-instance lock for as long as this process runs.
static INSTANCE_LOCK: OnceLock<std::fs::File> = OnceLock::new();

/// Set once the app starts to close. Background threads check it and stop
/// instead of starting new work while the app is shutting down.
static SHUTTING_DOWN: AtomicBool = AtomicBool::new(false);

/// How long a new start waits for a closing copy to let go of the lock, for
/// example when LocalAide is reopened right after closing it, or the
/// installer starts it while the old copy is still shutting down.
const LOCK_WAIT: Duration = Duration::from_secs(5);

/// Takes the single-instance lock. Returns false when another copy holds it,
/// after telling the user. The OS releases the lock when a process ends, even
/// after a crash, so a leftover lock file never blocks a new start.
fn claim_single_instance() -> bool {
    let dir = app_dir();
    let _ = std::fs::create_dir_all(&dir);
    let file = match std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(dir.join("instance.lock"))
    {
        Ok(file) => file,
        Err(e) => {
            // Starting without the lock beats refusing to start at all.
            eprintln!("[localaide] could not open the instance lock file: {e}");
            return true;
        }
    };
    let started = std::time::Instant::now();
    let mut result = file.try_lock();
    while matches!(result, Err(std::fs::TryLockError::WouldBlock)) && started.elapsed() < LOCK_WAIT
    {
        std::thread::sleep(Duration::from_millis(250));
        result = file.try_lock();
    }
    match result {
        Ok(()) => {
            let _ = INSTANCE_LOCK.set(file);
            true
        }
        Err(std::fs::TryLockError::WouldBlock) => {
            show_message_box(
                "LocalAide",
                "LocalAide is already open. Look for its window on the taskbar.",
            );
            false
        }
        Err(std::fs::TryLockError::Error(e)) => {
            eprintln!("[localaide] could not lock the instance file: {e}");
            true
        }
    }
}

/// Reports a startup failure the user can see, then ends the process. This
/// replaces the old fallback to a temp folder, which would silently lose data
/// at the next restart.
fn fatal_startup_error(message: &str) -> ! {
    eprintln!("[localaide] {message}");
    show_message_box("LocalAide cannot start", message);
    std::process::exit(1)
}

#[cfg(windows)]
fn show_message_box(title: &str, message: &str) {
    use std::ffi::c_void;

    const MB_ICONERROR: u32 = 0x0000_0010;

    #[link(name = "user32")]
    #[allow(non_snake_case)]
    unsafe extern "system" {
        fn MessageBoxW(
            window: *mut c_void,
            text: *const u16,
            caption: *const u16,
            style: u32,
        ) -> i32;
    }

    let wide = |s: &str| -> Vec<u16> { s.encode_utf16().chain(std::iter::once(0)).collect() };
    let text = wide(message);
    let caption = wide(title);
    // SAFETY: both buffers end in a NUL and live until the call returns. A null
    // owner window makes the box a top-level window.
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            text.as_ptr(),
            caption.as_ptr(),
            MB_ICONERROR,
        );
    }
}

#[cfg(not(windows))]
fn show_message_box(_title: &str, message: &str) {
    eprintln!("[localaide] {message}");
}

/// Keeps a console window from opening next to the app for a child process.
fn hide_console_window(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let _ = cmd.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    let _ = cmd;
}

/// Stops a child process when LocalAide exits, even after a crash or a kill
/// from Task Manager. On Windows the child joins a job whose processes end when
/// the job's last handle closes. The OS closes that handle when LocalAide ends.
fn tie_child_to_app(child: &Child) {
    #[cfg(windows)]
    job::assign(child);
    #[cfg(not(windows))]
    let _ = child;
}

#[cfg(windows)]
mod job {
    use std::ffi::c_void;
    use std::os::windows::io::AsRawHandle;
    use std::process::Child;
    use std::sync::OnceLock;

    // Layouts from the Win32 headers. The fields are written, never read.
    #[allow(dead_code)]
    #[repr(C)]
    struct IoCounters {
        read_operations: u64,
        write_operations: u64,
        other_operations: u64,
        read_transfer: u64,
        write_transfer: u64,
        other_transfer: u64,
    }

    #[allow(dead_code)]
    #[repr(C)]
    struct BasicLimitInformation {
        per_process_user_time_limit: i64,
        per_job_user_time_limit: i64,
        limit_flags: u32,
        minimum_working_set_size: usize,
        maximum_working_set_size: usize,
        active_process_limit: u32,
        affinity: usize,
        priority_class: u32,
        scheduling_class: u32,
    }

    #[allow(dead_code)]
    #[repr(C)]
    struct ExtendedLimitInformation {
        basic: BasicLimitInformation,
        io: IoCounters,
        process_memory_limit: usize,
        job_memory_limit: usize,
        peak_process_memory_used: usize,
        peak_job_memory_used: usize,
    }

    const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION: i32 = 9;
    const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x0000_2000;

    #[allow(non_snake_case)]
    unsafe extern "system" {
        fn CreateJobObjectW(attributes: *const c_void, name: *const u16) -> *mut c_void;
        fn SetInformationJobObject(
            job: *mut c_void,
            class: i32,
            info: *const c_void,
            length: u32,
        ) -> i32;
        fn AssignProcessToJobObject(job: *mut c_void, process: *mut c_void) -> i32;
    }

    /// The job handle as an integer (0 when there is none), so it can sit in a
    /// static. It is never closed: the handle must stay open while the app runs.
    static KILL_ON_CLOSE_JOB: OnceLock<usize> = OnceLock::new();

    fn kill_on_close_job() -> usize {
        *KILL_ON_CLOSE_JOB.get_or_init(|| {
            // SAFETY: null arguments ask for an unnamed job with default security.
            let job = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
            if job.is_null() {
                return 0;
            }
            // SAFETY: an all-zero value is valid for this struct, which holds only integers.
            let mut info: ExtendedLimitInformation = unsafe { std::mem::zeroed() };
            info.basic.limit_flags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            // SAFETY: `info` has the layout Windows expects and outlives the call.
            let set = unsafe {
                SetInformationJobObject(
                    job,
                    JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
                    (&info as *const ExtendedLimitInformation).cast(),
                    std::mem::size_of::<ExtendedLimitInformation>() as u32,
                )
            };
            if set == 0 {
                return 0;
            }
            job as usize
        })
    }

    /// Puts `child` into the kill-on-close job. A failure leaves the child
    /// untied, and the normal exit path still stops it.
    pub fn assign(child: &Child) {
        let job = kill_on_close_job();
        if job == 0 {
            return;
        }
        // SAFETY: the job handle comes from CreateJobObjectW and is never closed.
        // The child's handle stays valid while the child object is alive.
        let _ = unsafe { AssignProcessToJobObject(job as *mut c_void, child.as_raw_handle()) };
    }
}

// ---------------------------------------------------------------------------
// Sidecar spawn: where Node and the sidecar script come from, and the
// readiness handshake (the `LOCALAIDE_SIDECAR_READY` stdout line).
// ---------------------------------------------------------------------------

/// The Node binary: `LOCALAIDE_NODE` wins, then a Node shipped with the app
/// (slice 4 puts it in the resource dir), then `node` from PATH (dev).
fn resolve_node(app: &AppHandle<tauri::Wry>) -> PathBuf {
    if let Ok(node) = std::env::var("LOCALAIDE_NODE") {
        if !node.trim().is_empty() {
            return PathBuf::from(node);
        }
    }
    let bundled = app
        .path()
        .resource_dir()
        .map(|dir| dir.join(node_binary_name()));
    if let Ok(path) = bundled {
        if path.is_file() {
            return path;
        }
    }
    PathBuf::from("node")
}

#[cfg(windows)]
fn node_binary_name() -> &'static str {
    "node.exe"
}

#[cfg(not(windows))]
fn node_binary_name() -> &'static str {
    "node"
}

/// The sidecar script: `LOCALAIDE_SIDECAR_PATH` wins, then the copy shipped
/// with the app (slice 4 puts `electron/` in the resource dir), then the
/// repo layout (`<exe>/../../electron/sidecar.mjs` under `cargo run`, or
/// `<cwd>/electron/sidecar.mjs` when run from the repo root).
fn resolve_sidecar_script(app: &AppHandle<tauri::Wry>) -> Option<PathBuf> {
    if let Ok(path) = std::env::var("LOCALAIDE_SIDECAR_PATH") {
        if !path.trim().is_empty() {
            return Some(PathBuf::from(path));
        }
    }
    let mut candidates = Vec::new();
    if let Ok(dir) = app.path().resource_dir() {
        candidates.push(dir.join("electron").join("sidecar.mjs"));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent().and_then(|d| d.parent()) {
            candidates.push(dir.join("electron").join("sidecar.mjs"));
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("electron").join("sidecar.mjs"));
    }
    candidates.into_iter().find(|p| p.is_file())
}

/// How long the shell waits for the sidecar's ready line before giving up.
const SIDECAR_READY_TIMEOUT: Duration = Duration::from_secs(30);

/// The sidecar's combined stdout + stderr, in the app data directory, so a
/// bundled .app (which has no terminal) still leaves something to send.
fn sidecar_log_path() -> PathBuf {
    app_dir().join("logs").join("sidecar.log")
}

/// The log is rotated to `sidecar.log.1` past this size, checked when a start
/// opens it and on every line written.
const SIDECAR_LOG_MAX_BYTES: u64 = 4 * 1024 * 1024;

type SidecarLog = Arc<Mutex<std::fs::File>>;

fn rotate_sidecar_log_if_large(path: &std::path::Path) {
    if std::fs::metadata(path).is_ok_and(|m| m.len() > SIDECAR_LOG_MAX_BYTES) {
        let _ = std::fs::rename(path, path.with_extension("log.1"));
    }
}

/// Opens the sidecar log for appending. A log that cannot be opened must not
/// stop the app, so failure gives `None` and output is only inherited.
fn open_sidecar_log() -> Option<SidecarLog> {
    let path = sidecar_log_path();
    std::fs::create_dir_all(path.parent()?).ok()?;
    rotate_sidecar_log_if_large(&path);
    let file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .ok()?;
    Some(Arc::new(Mutex::new(file)))
}

fn write_log_line(log: &Option<SidecarLog>, source: &str, line: &str) {
    if let Some(log) = log {
        let secs = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let mut file = lock(log);
        // A long-lived sidecar keeps its handle, so rotate here too: the
        // renamed file stays open for this handle, so reopen after renaming.
        if file
            .metadata()
            .is_ok_and(|m| m.len() > SIDECAR_LOG_MAX_BYTES)
        {
            let path = sidecar_log_path();
            rotate_sidecar_log_if_large(&path);
            if let Ok(fresh) = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(&path)
            {
                *file = fresh;
            }
        }
        let _ = writeln!(file, "[{secs}] {source}: {line}");
    }
}

/// Reads `reader` line by line (lossy UTF-8, so odd bytes never end the
/// pump) until it closes, handing each line without its newline to `on_line`.
fn pump_lines<R: Read>(reader: R, mut on_line: impl FnMut(&str)) {
    let mut reader = BufReader::new(reader);
    let mut buf = Vec::new();
    loop {
        buf.clear();
        match reader.read_until(b'\n', &mut buf) {
            Ok(0) | Err(_) => return,
            Ok(_) => {
                let text = String::from_utf8_lossy(&buf);
                on_line(text.trim_end_matches(['\r', '\n']));
            }
        }
    }
}

/// Spawns the Node sidecar and waits for its `LOCALAIDE_SIDECAR_READY`
/// line on stdout, which carries the port. On timeout, early exit, or an
/// unparseable ready line the child is killed and a clear error is returned
/// (the setup step shows it to the user instead of starting half-broken).
/// Everything the sidecar prints is also appended to `sidecar.log` in the
/// app data directory. Returns the port; the child and port are stored.
fn spawn_sidecar(app: &AppHandle<tauri::Wry>) -> Result<u16, String> {
    let node = resolve_node(app);
    let script = resolve_sidecar_script(app).ok_or_else(|| {
        "Could not find electron/sidecar.mjs — set LOCALAIDE_SIDECAR_PATH, or run from the LocalAide repo.".to_string()
    })?;
    let log = open_sidecar_log();
    write_log_line(&log, "shell", &format!("starting {node:?} {script:?}"));
    let mut cmd = Command::new(&node);
    cmd.arg(&script);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide_console_window(&mut cmd);
    let mut child = cmd.spawn().map_err(|e| {
        let message = format!("Could not start the LocalAide backend (`{node:?} {script:?}`): {e}. Is Node installed?");
        write_log_line(&log, "shell", &message);
        message
    })?;
    tie_child_to_app(&child);
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Could not read the backend's output.".to_string())?;
    if let Some(stderr) = child.stderr.take() {
        // Still shown on the terminal when there is one, and always logged.
        let log = log.clone();
        std::thread::spawn(move || {
            pump_lines(stderr, |line| {
                eprintln!("{line}");
                write_log_line(&log, "stderr", line);
            });
        });
    }
    let (tx, rx) = mpsc::channel::<Result<u16, String>>();
    let stdout_log = log.clone();
    std::thread::spawn(move || {
        let mut sent = false;
        // The pump keeps running after the ready line so the pipe never
        // blocks and later stdout lines reach the log.
        pump_lines(stdout, |line| {
            write_log_line(&stdout_log, "stdout", line);
            if sent {
                return;
            }
            if let Some(rest) = line.strip_prefix("LOCALAIDE_SIDECAR_READY ") {
                sent = true;
                let result = match serde_json::from_str::<serde_json::Value>(rest) {
                    Ok(value) => match value.get("port").and_then(|p| p.as_u64()) {
                        Some(port) => u16::try_from(port).map_err(|_| {
                            format!("the backend's ready line has a bad port: {rest}")
                        }),
                        None => Err(format!("the backend's ready line has no port: {rest}")),
                    },
                    Err(e) => Err(format!("the backend's ready line could not be read: {e}")),
                };
                let _ = tx.send(result);
            }
        });
        if !sent {
            let _ = tx.send(Err(
                "the backend closed its output without becoming ready.".to_string()
            ));
        }
    });
    let port = match rx.recv_timeout(SIDECAR_READY_TIMEOUT) {
        Ok(Ok(port)) => port,
        Ok(Err(e)) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("The LocalAide backend stopped while starting: {e}"));
        }
        Err(mpsc::RecvTimeoutError::Timeout) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!(
                "The LocalAide backend did not become ready within {} seconds.",
                SIDECAR_READY_TIMEOUT.as_secs()
            ));
        }
        Err(mpsc::RecvTimeoutError::Disconnected) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err("The LocalAide backend stopped while starting.".to_string());
        }
    };
    let state = app.state::<SidecarState>();
    *lock(&state.port) = Some(port);
    *lock(&state.child) = Some(child);
    write_log_line(&log, "shell", &format!("sidecar ready on 127.0.0.1:{port}"));
    eprintln!("[localaide] sidecar ready on 127.0.0.1:{port}");
    Ok(port)
}

// ---------------------------------------------------------------------------
// Supervisor: the sidecar is one process for the whole app. If it dies after
// becoming ready (or stops answering /health), restart it with backoff and a
// cap, and tell the frontend what is going on. Without this, every invoke
// failed forever once the sidecar was gone.
// ---------------------------------------------------------------------------

/// How often the supervisor checks the sidecar.
const HEALTH_INTERVAL: Duration = Duration::from_secs(5);
/// One /health request may take this long before it counts as a miss.
const HEALTH_TIMEOUT: Duration = Duration::from_secs(3);
/// A running but unresponsive sidecar is restarted after this many misses in a row.
const HEALTH_MISSES_BEFORE_RESTART: u32 = 3;
/// Consecutive automatic restarts before the supervisor gives up and shows
/// `failed` (the user can still press Restart backend).
const MAX_RESTART_ATTEMPTS: u32 = 5;
/// A restarted backend that stays healthy this long resets the attempt count.
const STABLE_AFTER: Duration = Duration::from_secs(60);
/// The wait before restart attempt `n` (1-based): 1s, 2s, 4s, 8s, ... up to 30s.
fn restart_backoff(attempt: u32) -> Duration {
    Duration::from_secs((1u64 << attempt.saturating_sub(1).min(5)).min(30))
}

/// One GET /health against the current sidecar.
fn sidecar_healthy(client: &reqwest::blocking::Client, state: &SidecarState) -> bool {
    let Some(base) = state.base_url() else {
        return false;
    };
    client
        .get(format!("{base}/health"))
        .send()
        .is_ok_and(|r| r.status().is_success())
}

/// Sleeps in short slices so a quitting app is not held up by a backoff.
/// Returns false if the app started shutting down meanwhile.
fn sleep_unless_shutting_down(total: Duration) -> bool {
    let end = Instant::now() + total;
    while Instant::now() < end {
        if SHUTTING_DOWN.load(Ordering::Relaxed) {
            return false;
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    !SHUTTING_DOWN.load(Ordering::Relaxed)
}

/// Replaces the sidecar: stops the old child, starts a new one, stores the
/// new port, and marks the backend ready. Serialized by `restart_lock`.
/// With `expected_generation` (the supervisor), it does nothing and returns
/// `Ok(false)` if a manual restart happened since the supervisor decided.
fn restart_sidecar(
    app: &AppHandle<tauri::Wry>,
    expected_generation: Option<u64>,
) -> Result<bool, String> {
    let state = app.state::<SidecarState>();
    let _guard = lock(&state.restart_lock);
    if SHUTTING_DOWN.load(Ordering::Relaxed) {
        return Err("LocalAide is closing.".to_string());
    }
    if expected_generation.is_some_and(|g| g != state.restart_generation.load(Ordering::SeqCst)) {
        return Ok(false);
    }
    *lock(&state.port) = None;
    state.stop_child();
    spawn_sidecar(app)?;
    lock(&state.backend).restarts += 1;
    set_backend_state(app, "ready", None);
    Ok(true)
}

/// The restart-backend action: a fresh start the user asked for, which also
/// gives the supervisor its full attempt budget back. Blocking.
fn restart_backend_now(app: &AppHandle<tauri::Wry>) -> Result<BackendInfo, String> {
    let state = app.state::<SidecarState>();
    state.restart_generation.fetch_add(1, Ordering::SeqCst);
    state.restart_attempts.store(0, Ordering::Relaxed);
    set_backend_state(
        app,
        "restarting",
        Some("Restarting the backend.".to_string()),
    );
    match restart_sidecar(app, None) {
        Ok(_) => Ok(state.backend_info()),
        Err(e) => {
            set_backend_state(app, "failed", Some(e.clone()));
            Err(e)
        }
    }
}

fn spawn_supervisor(app: AppHandle<tauri::Wry>) {
    std::thread::spawn(move || {
        let client = reqwest::blocking::Client::builder()
            .timeout(HEALTH_TIMEOUT)
            .build()
            .unwrap_or_else(|_| reqwest::blocking::Client::new());
        let mut misses = 0u32;
        let mut last_restart: Option<Instant> = None;
        loop {
            if !sleep_unless_shutting_down(HEALTH_INTERVAL) {
                return;
            }
            let state = app.state::<SidecarState>();
            // After giving up, only a manual restart brings it back.
            if state.backend_info().state == "failed" {
                continue;
            }
            let exited = state.child_exited();
            if !exited && sidecar_healthy(&client, &state) {
                misses = 0;
                if last_restart.is_none_or(|t| t.elapsed() >= STABLE_AFTER) {
                    state.restart_attempts.store(0, Ordering::Relaxed);
                }
                continue;
            }
            misses += 1;
            if !exited && misses < HEALTH_MISSES_BEFORE_RESTART {
                continue;
            }
            let reason = if exited {
                "The LocalAide backend stopped."
            } else {
                "The LocalAide backend stopped responding."
            };
            eprintln!("[localaide] {reason} Restarting it.");
            write_log_line(
                &open_sidecar_log(),
                "shell",
                &format!("{reason} Restarting it."),
            );
            let generation = state.restart_generation.load(Ordering::SeqCst);
            let superseded = || state.restart_generation.load(Ordering::SeqCst) != generation;
            loop {
                // A manual restart owns the state now; leave it alone.
                if superseded() {
                    misses = 0;
                    break;
                }
                let attempt = state.restart_attempts.fetch_add(1, Ordering::Relaxed) + 1;
                if attempt > MAX_RESTART_ATTEMPTS {
                    let message = format!(
                        "The LocalAide backend stopped and did not come back after {MAX_RESTART_ATTEMPTS} tries."
                    );
                    set_backend_state(&app, "failed", Some(message));
                    break;
                }
                set_backend_state(
                    &app,
                    "restarting",
                    Some(format!(
                        "{reason} Restarting (try {attempt} of {MAX_RESTART_ATTEMPTS})."
                    )),
                );
                if !sleep_unless_shutting_down(restart_backoff(attempt)) {
                    return;
                }
                match restart_sidecar(&app, Some(generation)) {
                    Ok(restarted) => {
                        misses = 0;
                        if restarted {
                            last_restart = Some(Instant::now());
                        }
                        break;
                    }
                    Err(e) => {
                        if superseded() {
                            misses = 0;
                            break;
                        }
                        eprintln!("[localaide] restart attempt {attempt} failed: {e}");
                        write_log_line(
                            &open_sidecar_log(),
                            "shell",
                            &format!("restart attempt {attempt} failed: {e}"),
                        );
                    }
                }
            }
        }
    });
}

// ---------------------------------------------------------------------------
// Events: the sidecar's SSE stream, re-emitted as Tauri events.
// ---------------------------------------------------------------------------

/// Connects to `GET /events` and forwards every line: channel frames as a
/// `localaide:frame` event (slice 3 routes them to the owning Channel) and
/// app events under their own name, which the frontend's `listen()` already
/// subscribes to (`engine-download`, `localaide:snapshot-captured`, ...).
/// Reconnects (to the current sidecar port) with backoff if the stream
/// drops, until the app shuts down.
fn spawn_event_forwarder(app: AppHandle<tauri::Wry>) {
    std::thread::spawn(move || {
        let mut backoff = Duration::from_secs(1);
        loop {
            if SHUTTING_DOWN.load(Ordering::Relaxed) {
                return;
            }
            // Read the URL every time: a restarted sidecar has a new port.
            let base_url = app.state::<SidecarState>().base_url();
            if let Some(base_url) = base_url {
                match pump_events(&app, &base_url) {
                    Ok(()) => backoff = Duration::from_secs(1),
                    Err(e) => eprintln!("[localaide] event stream error: {e}"),
                }
            }
            if SHUTTING_DOWN.load(Ordering::Relaxed) {
                return;
            }
            std::thread::sleep(backoff);
            backoff = std::cmp::min(backoff * 2, Duration::from_secs(5));
        }
    });
}

fn pump_events(app: &AppHandle<tauri::Wry>, base_url: &str) -> Result<(), String> {
    let client = reqwest::blocking::Client::new();
    let response = client
        .get(format!("{base_url}/events"))
        .send()
        .map_err(|e| e.to_string())?;
    let mut reader = BufReader::new(response);
    let mut line = String::new();
    loop {
        line.clear();
        let n = reader.read_line(&mut line).map_err(|e| e.to_string())?;
        if n == 0 {
            return Ok(()); // The server closed the stream; the caller reconnects.
        }
        let Some(data) = line.trim_end().strip_prefix("data:") else {
            continue; // Heartbeats (`: ping`) and comments.
        };
        let data = data.trim_start();
        if data.is_empty() {
            continue;
        }
        let Ok(value) = serde_json::from_str::<serde_json::Value>(data) else {
            continue;
        };
        match value.get("type").and_then(|t| t.as_str()) {
            Some("frame") => {
                let _ = app.emit("localaide:frame", &value);
            }
            Some("event") => {
                if let Some(name) = value.get("name").and_then(|n| n.as_str()) {
                    let payload = value
                        .get("payload")
                        .cloned()
                        .unwrap_or(serde_json::Value::Null);
                    let _ = app.emit(name, payload);
                }
            }
            _ => {}
        }
    }
}

// ---------------------------------------------------------------------------
// Native menu: a port of `electron/main.mjs` buildAppMenu. Every action the
// renderer owns is sent as a `localaide:menu-action` DOM event (the same
// event the Electron preload dispatched, so App.svelte's dispatcher and its
// `when` gates apply unchanged). Window Zoom / Close and the GitHub link
// are handled natively, like Electron's roles.
// ---------------------------------------------------------------------------

fn open_external(url: &str) {
    let mut cmd = if cfg!(target_os = "macos") {
        let mut cmd = Command::new("open");
        cmd.arg(url);
        cmd
    } else if cfg!(target_os = "windows") {
        let mut cmd = Command::new("cmd");
        cmd.args(["/C", "start", "", url]);
        cmd
    } else {
        let mut cmd = Command::new("xdg-open");
        cmd.arg(url);
        cmd
    };
    let _ = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
}

fn build_app_menu(app: &AppHandle<tauri::Wry>) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    // Builders own their items (each `.item()` clones the underlying handle
    // into the builder), so temporaries built inline are safe here.
    use tauri::menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder};

    let action = |id: &str, text: &str, accelerator: &str| {
        MenuItemBuilder::with_id(id, text)
            .accelerator(accelerator)
            .build(app)
    };
    let plain = |id: &str, text: &str| MenuItemBuilder::with_id(id, text).build(app);

    let mut menu = MenuBuilder::new(app);
    if cfg!(target_os = "macos") {
        let app_menu = SubmenuBuilder::new(app, "LocalAide")
            .about(None)
            .separator()
            .services()
            .separator()
            .hide()
            .hide_others()
            .show_all()
            .separator()
            .quit()
            .build()?;
        menu = menu.item(&app_menu);
    }

    let mut file = SubmenuBuilder::new(app, "File")
        .item(&action("menu:chat.new", "New Chat", "CmdOrCtrl+N")?)
        .item(&action(
            "menu:view.reopenClosed",
            "Reopen Closed Tab",
            "CmdOrCtrl+Shift+T",
        )?)
        .item(&action("menu:tab.closeActive", "Close Tab", "CmdOrCtrl+W")?)
        .separator();
    if !cfg!(target_os = "macos") {
        file = file.quit();
    }
    let file = file.build()?;
    menu = menu.item(&file);

    // Edit: without it macOS has no Cmd+C / V / X / A / Z at all, because
    // those shortcuts are carried by the predefined items of this menu, not by
    // the webview. Undo and Redo are unsupported on Windows and Linux, so they
    // are macOS-only there; the rest work everywhere.
    let mut edit = SubmenuBuilder::new(app, "Edit");
    if cfg!(target_os = "macos") {
        edit = edit.undo().redo().separator();
    }
    let edit = edit.cut().copy().paste().separator().select_all().build()?;
    menu = menu.item(&edit);

    let view = SubmenuBuilder::new(app, "View")
        .item(&action(
            "menu:sidebar.toggle",
            "Toggle Sidebar",
            "CmdOrCtrl+B",
        )?)
        .item(&action(
            "menu:sidebar.toggleActivity",
            "Activity View",
            "CmdOrCtrl+Alt+U",
        )?)
        .separator()
        .item(&action("menu:navigation.back", "Back", "CmdOrCtrl+[")?)
        .item(&action(
            "menu:navigation.forward",
            "Forward",
            "CmdOrCtrl+]",
        )?)
        .separator()
        .item(&action(
            "menu:commandPalette.toggle",
            "Command Palette",
            "CmdOrCtrl+K",
        )?)
        .item(&action(
            "menu:browser.open",
            "Open In-App Browser",
            "CmdOrCtrl+Alt+B",
        )?)
        .separator()
        .item(&action("menu:zoom.in", "Zoom In", "CmdOrCtrl+=")?)
        .item(&action("menu:zoom.out", "Zoom Out", "CmdOrCtrl+-")?)
        .item(&action("menu:zoom.reset", "Reset Zoom", "CmdOrCtrl+0")?)
        .build()?;
    menu = menu.item(&view);

    let window = if cfg!(target_os = "macos") {
        SubmenuBuilder::new(app, "Window")
            .item(&action("menu:window.minimize", "Minimize", "CmdOrCtrl+M")?)
            .item(&plain("menu:window.zoom", "Zoom")?)
            .bring_all_to_front()
            .build()?
    } else {
        SubmenuBuilder::new(app, "Window")
            .item(&action("menu:window.minimize", "Minimize", "CmdOrCtrl+M")?)
            .item(&action("menu:window.close", "Close", "CmdOrCtrl+Shift+W")?)
            .build()?
    };
    menu = menu.item(&window);

    let help = SubmenuBuilder::new(app, "Help")
        .item(&plain("menu:help.shortcuts", "Keyboard Shortcuts")?)
        .item(&plain("menu:help.github", "LocalAide on GitHub")?)
        .build()?;
    menu = menu.item(&help);

    menu.build()
}

/// Menu clicks: `menu:<action>` dispatches the same DOM event the Electron
/// preload sent, so the frontend dispatcher handles it; Zoom / Close /
/// GitHub are native, like Electron's roles.
fn handle_menu_event(app: &AppHandle<tauri::Wry>, event: tauri::menu::MenuEvent) {
    let id: &str = event.id().as_ref();
    match id {
        "menu:window.zoom" => {
            if let Some(window) = app.get_webview_window("main") {
                let maximized = window.is_maximized().unwrap_or(false);
                let _ = if maximized {
                    window.unmaximize()
                } else {
                    window.maximize()
                };
            }
        }
        "menu:window.close" => {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.close();
            }
        }
        "menu:help.github" => {
            open_external("https://github.com/omarjson/LocalAide");
        }
        _ if let Some(action) = id.strip_prefix("menu:") => {
            if let Some(window) = app.get_webview_window("main") {
                let detail = serde_json::to_string(action).unwrap_or_else(|_| "\"\"".to_string());
                let script = format!(
                    "window.dispatchEvent(new CustomEvent(\"localaide:menu-action\", {{ detail: {detail} }}))"
                );
                let _ = window.eval(&script);
            }
        }
        _ => {}
    }
}

// ---------------------------------------------------------------------------
// Entry point.
// ---------------------------------------------------------------------------

pub fn run() {
    // A second copy would share the database and start a second sidecar.
    if !claim_single_instance() {
        return;
    }

    let context = tauri::generate_context!();
    let app = tauri::Builder::default()
        .manage(SidecarState::new())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .on_menu_event(handle_menu_event)
        .invoke_handler(proxy::proxy_invoke_handler())
        .setup(|app| {
            // The splash covers the boot; the main window closes it once
            // the app has mounted (see `splash_close`), with a 30s
            // fallback here so a failed load cannot leave it up forever.
            native::create_splash_window(app.handle());
            let splash_handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_secs(30));
                if !SHUTTING_DOWN.load(Ordering::Relaxed) {
                    native::close_splash_window(&splash_handle);
                }
            });
            spawn_sidecar(app.handle())?;
            set_backend_state(app.handle(), "ready", None);
            spawn_event_forwarder(app.handle().clone());
            spawn_supervisor(app.handle().clone());
            let menu = build_app_menu(app.handle())?;
            app.set_menu(menu)?;
            Ok(())
        })
        .build(context)
        .unwrap_or_else(|e| fatal_startup_error(&format!("LocalAide could not start: {e}")));

    app.run(|handle, event| {
        if matches!(event, RunEvent::Ready) {
            // The main window exists by now; start it at the saved
            // interface scale (the headless sidecar cannot zoom windows).
            native::apply_zoom(handle, native::saved_scale());
        }
        if matches!(event, RunEvent::Exit) {
            SHUTTING_DOWN.store(true, Ordering::Relaxed);
            handle.state::<SidecarState>().stop_child();
        }
        // macOS dock-click reopen with no visible main window.
        #[cfg(target_os = "macos")]
        if let RunEvent::Reopen { .. } = &event {
            native::reopen_main_window(handle);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restart_backoff_doubles_and_caps() {
        let secs: Vec<u64> = (1..=8).map(|n| restart_backoff(n).as_secs()).collect();
        assert_eq!(secs, vec![1, 2, 4, 8, 16, 30, 30, 30]);
    }

    #[test]
    fn pump_lines_splits_lines_and_survives_bad_utf8() {
        let mut lines = Vec::new();
        pump_lines(&b"one\r\ntwo\n\xff\xfe three"[..], |l| {
            lines.push(l.to_string())
        });
        assert_eq!(lines.len(), 3);
        assert_eq!(lines[0], "one");
        assert_eq!(lines[1], "two");
        assert!(lines[2].ends_with("three"));
    }
}
