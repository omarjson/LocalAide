//! Native host calls (slice 3 of the Tauri migration).
//!
//! These commands are implemented in the Rust shell instead of proxied to
//! the Node sidecar, because the sidecar has no window, no native dialog
//! and no OS shell — its `electron` stub answers those calls with
//! NOT_IMPLEMENTED. The frontend calls them by the same names and argument
//! shapes as the Electron command table, so no component changed.
//!
//! The commands fall into three groups:
//! - Desktop dialogs + opener (`pick_folder`, `pick_document`,
//!   `chat_thread_export_save`, `chat_export_text_save`, `open_link`,
//!   `files_open`, `files_reveal`, `files_open_with`, `chat_attach_pick`):
//!   the dialog/opener plugins do the OS work. Where a command needs data
//!   only Node can compute (a thread export, a validated chat file path, an
//!   editor entry), it asks the sidecar through the small data-only commands
//!   `chat_thread_export_data`, `files_resolve` and `files_editor`
//!   (electron/ipc.mjs) and does the OS call itself.
//! - UI scale (`ui_scale_set`): the sidecar still owns the saved value
//!   (it writes ui-scale.json and clamps); the shell applies the zoom to
//!   every live webview, which the headless sidecar cannot do.
//! - Windows (`window_popout`, `splash_close`): pop-out chat windows and
//!   the boot splash. These names are not in electron/ipc.mjs at all.
//! - Backend health (`backend_status`, `restart_backend`): also not in
//!   electron/ipc.mjs; the sidecar cannot restart itself.

use std::path::PathBuf;

use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, FilePath};
use tauri_plugin_opener::OpenerExt;

use crate::{forward_to_sidecar, request_args, AppError, SidecarState};

// ---------------------------------------------------------------------------
// Small helpers.
// ---------------------------------------------------------------------------

/// A dialog result as a plain path string. Desktop dialogs answer paths;
// a URL answer (mobile content URIs) has no local path and is dropped.
fn file_path_string(path: FilePath) -> Option<String> {
    match path {
        FilePath::Path(path) => Some(path.to_string_lossy().into_owned()),
        FilePath::Url(url) => url
            .to_file_path()
            .ok()
            .map(|path| path.to_string_lossy().into_owned()),
    }
}

/// The args object of an invoke, read the same way the proxies read it.
fn args_of(request: &tauri::ipc::Request) -> serde_json::Value {
    request_args(request)
}

fn arg_str(args: &serde_json::Value, key: &str) -> String {
    args.get(key)
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string()
}

/// The frontend's `arg is INVALID_INPUT` error, in the AppError shape the
/// UI already renders.
fn invalid_input(message: impl Into<String>) -> AppError {
    AppError {
        code: "INVALID_INPUT".to_string(),
        message: message.into(),
        detail: None,
        retryable: false,
    }
}

/// A file title every file system accepts: the same rule as
/// `fileStem` in electron/services/threads.mjs (Unicode letters, numbers,
/// `_` and `-` kept, everything else becomes `_`, 60 chars max).
fn file_stem(title: &str) -> String {
    let mut cleaned = String::new();
    for ch in title.chars().take(60) {
        if ch.is_alphanumeric() || ch == '_' || ch == '-' {
            cleaned.push(ch);
        } else {
            cleaned.push('_');
        }
    }
    let trimmed = cleaned.trim_matches('_').to_string();
    if trimmed.is_empty() {
        "chat".to_string()
    } else {
        trimmed
    }
}

// ---------------------------------------------------------------------------
// Dialogs.
// ---------------------------------------------------------------------------

/// "Choose a folder": the system directory picker, or null on cancel.
#[tauri::command]
pub async fn pick_folder(app: AppHandle) -> Result<Option<String>, AppError> {
    Ok(app
        .dialog()
        .file()
        .set_title("Choose a folder")
        .blocking_pick_folder()
        .and_then(file_path_string))
}

/// "Choose a document": the system file picker with the document filters
/// the Electron table used, or null on cancel.
#[tauri::command]
pub async fn pick_document(app: AppHandle) -> Result<Option<String>, AppError> {
    Ok(app
        .dialog()
        .file()
        .set_title("Choose a document")
        .add_filter(
            "Documents",
            &["md", "txt", "pdf", "docx", "csv", "json", "html"],
        )
        .blocking_pick_file()
        .and_then(file_path_string))
}

/// Chat attachments: the system picker (up to 8 files, like the Electron
/// table), then the sidecar reads them into ChatAttachment objects — the
/// same `chat_attach_dropped` command drag-and-drop already uses.
#[tauri::command]
pub async fn chat_attach_pick(
    app: AppHandle,
    state: tauri::State<'_, SidecarState>,
) -> Result<serde_json::Value, AppError> {
    let Some(paths) = app
        .dialog()
        .file()
        .set_title("Attach files")
        .blocking_pick_files()
    else {
        return Ok(serde_json::Value::Array(vec![]));
    };
    let paths: Vec<String> = paths.into_iter().filter_map(file_path_string).collect();
    forward_to_sidecar(
        &state,
        "chat_attach_dropped",
        serde_json::json!({ "paths": paths }),
    )
    .await
}

// ---------------------------------------------------------------------------
// Save dialogs: the export data comes from the sidecar, the dialog and the
// write happen here, so a cancelled dialog never touches the disk.
// ---------------------------------------------------------------------------

/// The save dialog for a thread export: JSON gets a JSON filter, anything
/// else Markdown — the same split the Electron table used.
fn export_save_dialog(app: &AppHandle, filename: &str) -> Option<PathBuf> {
    let mut dialog = app
        .dialog()
        .file()
        .set_title("Save chat")
        .set_file_name(filename);
    dialog = if filename.ends_with(".json") {
        dialog.add_filter("JSON", &["json"])
    } else {
        dialog.add_filter("Markdown", &["md"])
    };
    dialog.blocking_save_file().and_then(|path| match path {
        FilePath::Path(path) => Some(path),
        FilePath::Url(url) => url.to_file_path().ok(),
    })
}

#[tauri::command]
pub async fn chat_thread_export_save(
    app: AppHandle,
    state: tauri::State<'_, SidecarState>,
    request: tauri::ipc::Request<'_>,
) -> Result<Option<String>, AppError> {
    let args = args_of(&request);
    let data = forward_to_sidecar(
        &state,
        "chat_thread_export_data",
        serde_json::json!({ "req": args.get("req").cloned().unwrap_or(serde_json::Value::Null) }),
    )
    .await?;
    let filename = data
        .get("filename")
        .and_then(|v| v.as_str())
        .unwrap_or("chat.md")
        .to_string();
    let content = data
        .get("content")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let Some(path) = export_save_dialog(&app, &filename) else {
        return Ok(None);
    };
    std::fs::write(&path, content)
        .map_err(|e| AppError::internal(format!("The chat could not be saved: {e}")))?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

#[tauri::command]
pub async fn chat_export_text_save(
    app: AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<Option<String>, AppError> {
    let args = args_of(&request);
    let content = arg_str(&args, "content");
    if content.len() > 32 * 1024 * 1024 {
        return Err(invalid_input("This chat is too large to save as one file."));
    }
    let file_name = arg_str(&args, "fileName");
    let stem = file_stem(file_name.strip_suffix(".md").unwrap_or(&file_name));
    let suggested = format!("{stem}.md");
    let Some(path) = export_save_dialog(&app, &suggested) else {
        return Ok(None);
    };
    std::fs::write(&path, content)
        .map_err(|e| AppError::internal(format!("The chat could not be saved: {e}")))?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

// ---------------------------------------------------------------------------
// Opener: links and chat files.
// ---------------------------------------------------------------------------

/// Opens a web link in the user's browser. The URL rules are the Electron
/// table's: http(s) only, a hostname, no embedded credentials.
#[tauri::command]
pub async fn open_link(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<(), AppError> {
    let args = args_of(&request);
    let raw = arg_str(&args, "url").trim().to_string();
    let parsed =
        url::Url::parse(&raw).map_err(|_| invalid_input("That link is not a web address."))?;
    if (parsed.scheme() != "https" && parsed.scheme() != "http")
        || parsed.host_str().is_none_or(|h| h.is_empty())
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return Err(invalid_input("Only web links can open."));
    }
    app.opener()
        .open_url(parsed.as_str(), None::<&str>)
        .map_err(|e| AppError::internal(format!("The link could not be opened: {e}")))?;
    Ok(())
}

/// Programs and scripts are never opened with their default app — the same
/// list as `RUNNABLE` in electron/services/assist.mjs.
const RUNNABLE_EXTS: &[&str] = &[
    "exe",
    "bat",
    "cmd",
    "com",
    "msi",
    "msix",
    "appx",
    "ps1",
    "psm1",
    "vbs",
    "vbe",
    "js",
    "jse",
    "wsf",
    "wsh",
    "scr",
    "lnk",
    "url",
    "reg",
    "hta",
    "cpl",
    "pif",
    "sh",
    "bash",
    "zsh",
    "fish",
    "command",
    "tool",
    "app",
    "pkg",
    "dmg",
    "jar",
    "py",
    "pyw",
    "pl",
    "rb",
    "appimage",
    "desktop",
    "run",
    "bin",
    "workflow",
    "scpt",
    "applescript",
    "inf",
];

fn runs_when_opened(path: &str) -> bool {
    let ext = std::path::Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    RUNNABLE_EXTS.contains(&ext.as_str())
}

/// The sidecar-validated chat file path (folder-scoped, must exist). The
/// sidecar answers the same INVALID_INPUT errors the Electron table did.
async fn resolve_chat_file(
    state: &tauri::State<'_, SidecarState>,
    args: &serde_json::Value,
) -> Result<String, AppError> {
    let resolved = forward_to_sidecar(
        state,
        "files_resolve",
        serde_json::json!({
            "folder": args.get("folder").cloned().unwrap_or(serde_json::Value::Null),
            "path": args.get("path").cloned().unwrap_or(serde_json::Value::Null),
        }),
    )
    .await?;
    resolved
        .as_str()
        .map(|s| s.to_string())
        .ok_or_else(|| AppError::internal("The backend did not return a file path."))
}

#[tauri::command]
pub async fn files_open(
    app: AppHandle,
    state: tauri::State<'_, SidecarState>,
    request: tauri::ipc::Request<'_>,
) -> Result<(), AppError> {
    let args = args_of(&request);
    let real = resolve_chat_file(&state, &args).await?;
    if runs_when_opened(&real) {
        return Err(invalid_input(
            "This file is a program or script, so LocalAide does not run it. Open it with an editor, or show it in its folder.",
        ));
    }
    app.opener()
        .open_path(real.as_str(), None::<&str>)
        .map_err(|e| AppError::internal(format!("The file could not be opened: {e}")))?;
    Ok(())
}

#[tauri::command]
pub async fn files_reveal(
    app: AppHandle,
    state: tauri::State<'_, SidecarState>,
    request: tauri::ipc::Request<'_>,
) -> Result<(), AppError> {
    let args = args_of(&request);
    let real = resolve_chat_file(&state, &args).await?;
    if arg_str(&args, "path").trim().is_empty() {
        // No file named: open the folder itself.
        app.opener()
            .open_path(real.as_str(), None::<&str>)
            .map_err(|e| AppError::internal(format!("The folder could not be shown: {e}")))?;
    } else {
        app.opener()
            .reveal_item_in_dir(real.as_str())
            .map_err(|e| AppError::internal(format!("The folder could not be shown: {e}")))?;
    }
    Ok(())
}

#[tauri::command]
pub async fn files_open_with(
    _app: AppHandle,
    state: tauri::State<'_, SidecarState>,
    request: tauri::ipc::Request<'_>,
) -> Result<(), AppError> {
    let args = args_of(&request);
    let real = resolve_chat_file(&state, &args).await?;
    let app_id = arg_str(&args, "appId");
    if app_id == "other" {
        // The system "Open with" chooser. Electron only offered it on
        // Windows (rundll32); on macOS the table refuses it.
        if cfg!(target_os = "windows") {
            let system = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".to_string());
            let rundll32 = format!("{system}\\System32\\rundll32.exe");
            std::process::Command::new(rundll32)
                .args(["shell32.dll,OpenAs_RunDLL", &real])
                .spawn()
                .map_err(|_| AppError::internal("The app chooser did not open."))?;
            return Ok(());
        }
        return Err(invalid_input("Pick one of the listed apps."));
    }
    let editor = forward_to_sidecar(
        &state,
        "files_editor",
        serde_json::json!({ "appId": app_id }),
    )
    .await?;
    let program = editor
        .get("program")
        .and_then(|v| v.as_str())
        .ok_or_else(|| invalid_input("That app is not on this computer."))?;
    if cfg!(target_os = "macos") {
        std::process::Command::new("open")
            .args(["-a", program, &real])
            .spawn()
            .map_err(|_| AppError::internal("The app did not start."))?;
    } else {
        std::process::Command::new(program)
            .arg(&real)
            .spawn()
            .map_err(|_| AppError::internal("The app did not start."))?;
    }
    // Fire-and-forget, like the Electron table's execFile: the app opens
    // on its own; a failure to spawn is the only error reported here.
    Ok(())
}

// ---------------------------------------------------------------------------
// UI scale: the sidecar owns the saved value; the shell owns the zoom.
// ---------------------------------------------------------------------------

/// The saved scale, read from the same ui-scale.json the Node service
/// writes. 1.0 when there is none, clamped to the 0.7–2.5 the UI allows.
pub fn saved_scale() -> f64 {
    let Ok(text) = std::fs::read_to_string(crate::app_dir().join("ui-scale.json")) else {
        return 1.0;
    };
    let Ok(value) = text.trim().parse::<f64>() else {
        return 1.0;
    };
    if !value.is_finite() {
        return 1.0;
    }
    value.clamp(0.7, 2.5)
}

/// Applies a zoom factor to every live webview window. Per-window errors
/// are logged, never fatal: one stuck window must not block the rest.
pub fn apply_zoom(app: &AppHandle, scale: f64) {
    // webview_windows answers (label, window) pairs.
    for (_label, window) in app.webview_windows() {
        if let Err(e) = window.set_zoom(scale) {
            eprintln!(
                "[localaide] could not set the zoom on window {}: {e}",
                window.label()
            );
        }
    }
}

#[tauri::command]
pub async fn ui_scale_set(
    app: AppHandle,
    state: tauri::State<'_, SidecarState>,
    request: tauri::ipc::Request<'_>,
) -> Result<f64, AppError> {
    let args = args_of(&request);
    // The sidecar clamps and persists the value, exactly as before.
    let clamped = forward_to_sidecar(&state, "ui_scale_set", args).await?;
    let scale = clamped
        .as_f64()
        .ok_or_else(|| AppError::internal("The backend did not return a scale."))?;
    apply_zoom(&app, scale);
    Ok(scale)
}

// ---------------------------------------------------------------------------
// Windows: the boot splash and pop-out chats.
// ---------------------------------------------------------------------------

/// Creates the splash window: 360x220, frameless, non-resizable, centred,
/// no taskbar entry — the same shape as `createSplash` in
/// electron/core/splash.mjs. It shows `public/splash.html`, a static page
/// with no scripts, so it can paint before anything else has loaded.
pub fn create_splash_window(app: &AppHandle) {
    let built = tauri::webview::WebviewWindowBuilder::new(
        app,
        "splash",
        tauri::WebviewUrl::App("splash.html".into()),
    )
    .inner_size(360.0, 220.0)
    .resizable(false)
    .minimizable(false)
    .maximizable(false)
    .decorations(false)
    .center()
    .skip_taskbar(true)
    .title("LocalAide")
    .build();
    if let Err(e) = built {
        // Cosmetic: a missing splash must never stop the app starting.
        eprintln!("[localaide] could not show the splash window: {e}");
    }
}

/// Closes the splash window. The frontend calls this (`splash_close`) once
/// the app has mounted; a fallback thread in `run()` closes it after 30s
/// if the frontend never gets there, so a failed load cannot leave a
/// spinner on screen forever.
pub fn close_splash_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("splash") {
        let _ = window.close();
    }
}

#[tauri::command]
pub async fn splash_close(app: AppHandle) {
    close_splash_window(&app);
}

/// The backend's current state (`starting`, `ready`, `restarting`, `failed`),
/// for a window that opened after the last `localaide:backend-state` event.
#[tauri::command]
pub async fn backend_status(
    state: tauri::State<'_, SidecarState>,
) -> Result<crate::BackendInfo, AppError> {
    Ok(state.backend_info())
}

/// The restart-backend action: stops the sidecar, starts a new one and
/// resets the automatic-restart budget. The start blocks for up to the
/// sidecar's ready timeout, so it runs off the async runtime's threads.
#[tauri::command]
pub async fn restart_backend(app: AppHandle) -> Result<crate::BackendInfo, AppError> {
    tauri::async_runtime::spawn_blocking(move || crate::restart_backend_now(&app))
        .await
        .map_err(|e| AppError::internal(format!("The restart did not finish: {e}")))?
        .map_err(AppError::sidecar_unavailable)
}

/// A chat tab in its own window: the same app, booted with the thread id in
/// `window.__LOCALAIDE_POPOUT__` (see src/lib/popout.ts), showing that one
/// chat and nothing else. 900x640, min 640x420. Frameless (the renderer draws
/// the chrome) except on macOS, which keeps the native title bar and its
/// traffic lights. Opening a thread that already has a pop-out focuses it instead
/// of opening a second window.
pub fn create_popout_window(app: &AppHandle, thread_id: &str) -> Result<(), String> {
    let label = format!("popout-{thread_id}");
    if let Some(existing) = app.get_webview_window(&label) {
        let _ = existing.show();
        let _ = existing.set_focus();
        return Ok(());
    }
    let init = format!(
        "window.__LOCALAIDE_POPOUT__ = {};",
        serde_json::to_string(thread_id).unwrap_or_else(|_| "\"\"".to_string())
    );
    let window = tauri::webview::WebviewWindowBuilder::new(
        app,
        label,
        tauri::WebviewUrl::App("index.html".into()),
    )
    .inner_size(900.0, 640.0)
    .min_inner_size(640.0, 420.0)
    .decorations(cfg!(target_os = "macos"))
    .title("LocalAide")
    .initialization_script(&init)
    .build()
    .map_err(|e| format!("Could not open the pop-out window: {e}"))?;
    // A pop-out starts at the saved interface scale, like the main window.
    let scale = saved_scale();
    if scale != 1.0 {
        let _ = window.set_zoom(scale);
    }
    Ok(())
}

#[tauri::command]
pub async fn window_popout(
    app: AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<(), AppError> {
    let args = args_of(&request);
    let thread_id = arg_str(&args, "threadId");
    if thread_id.trim().is_empty() {
        return Err(invalid_input("A chat is needed to pop it out."));
    }
    create_popout_window(&app, thread_id.trim()).map_err(AppError::internal)
}

/// (Re)creates the main window with the options from tauri.conf.json:
/// 1024x720, min 800x560, native title bar (this function is macOS-only,
/// see src-tauri/tauri.macos.conf.json). Used when macOS reopens the app
/// after the main window was closed. macOS-only: the only caller is the
/// dock-click reopen in lib.rs, which is itself cfg(target_os = "macos").
#[cfg(target_os = "macos")]
pub fn create_main_window(app: &AppHandle) -> Result<(), String> {
    if let Some(existing) = app.get_webview_window("main") {
        let _ = existing.show();
        let _ = existing.set_focus();
        return Ok(());
    }
    let window = tauri::webview::WebviewWindowBuilder::new(
        app,
        "main",
        tauri::WebviewUrl::App("index.html".into()),
    )
    .inner_size(1024.0, 720.0)
    .min_inner_size(800.0, 560.0)
    .decorations(true)
    .title("LocalAide")
    .build()
    .map_err(|e| format!("Could not reopen the main window: {e}"))?;
    let scale = saved_scale();
    if scale != 1.0 {
        let _ = window.set_zoom(scale);
    }
    // The menu and the frame events are app-wide, so a recreated window
    // needs nothing else wired up.
    Ok(())
}

/// macOS dock-click reopen: the app is running with no visible main window.
/// Re-show it, or rebuild it if it was closed.
#[cfg(target_os = "macos")]
pub fn reopen_main_window(app: &AppHandle) {
    if let Err(e) = create_main_window(app) {
        eprintln!("[localaide] {e}");
    }
}
