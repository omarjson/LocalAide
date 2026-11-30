//! Build script: Tauri's own codegen plus the proxy-command generator.
//!
//! The frontend calls ~326 commands by name (`invoke("chat_stream", ...)`).
//! Each one is a thin Rust command that forwards `{cmd, args}` to the Node
//! sidecar's `POST /invoke` (see `src/lib.rs`). Hand-writing 326 functions
//! would rot the moment `electron/ipc.mjs` gains a command, so they are
//! generated here, at build time, from the single source of truth: the
//! `commands` table in `electron/ipc.mjs`. The generated file lives in
//! `OUT_DIR/proxy_commands.rs` and is `include!`d by `src/lib.rs`.
//!
//! The parse is deliberately small and strict: it walks the `commands`
//! object with a brace-depth counter (the same shape as the Node services
//! use) and takes the top-level `name:` keys. Anything it cannot make sense
//! of fails the build loudly instead of silently proxying nothing.

use std::env;
use std::fs;
use std::path::PathBuf;

/// Commands in `electron/ipc.mjs` that the Rust shell implements natively
/// (slice 3, `src/native.rs`): the sidecar's `electron` stub answers them
/// with NOT_IMPLEMENTED, because the sidecar has no window, dialog or OS
/// shell. They are excluded from the generated proxies so the native
/// version is the only registration; the generated handler still registers
/// them, from `crate::native`.
const NATIVE_COMMANDS: &[&str] = &[
    "pick_folder",
    "pick_document",
    "chat_thread_export_save",
    "chat_export_text_save",
    "open_link",
    "files_open",
    "files_reveal",
    "files_open_with",
    "chat_attach_pick",
    "ui_scale_set",
];

/// Native-only commands: implemented in `crate::native`, not in
/// `electron/ipc.mjs`, so there is no proxy to exclude.
const NATIVE_ONLY_COMMANDS: &[&str] = &[
    "window_popout",
    "splash_close",
    "backend_status",
    "restart_backend",
];
/// ever appears the build fails with a clear message instead of emitting
/// code that does not compile.
const RUST_KEYWORDS: &[&str] = &[
    "as", "async", "await", "break", "const", "continue", "crate", "dyn", "else", "enum", "extern",
    "false", "fn", "for", "if", "impl", "in", "let", "loop", "match", "mod", "move", "mut", "pub",
    "ref", "return", "self", "Self", "static", "struct", "super", "trait", "true", "type",
    "unsafe", "use", "where", "while",
];

fn main() {
    tauri_build::build();

    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let ipc_path = manifest_dir.join("../electron/ipc.mjs");
    println!("cargo:rerun-if-changed={}", ipc_path.display());
    let source = fs::read_to_string(&ipc_path).unwrap_or_else(|e| {
        panic!(
            "proxy generator: could not read {}: {e}",
            ipc_path.display()
        );
    });
    let names = parse_command_names(&source);
    assert!(
        names.len() >= 100,
        "proxy generator: parsed only {} commands from {}; the table parse is broken",
        names.len(),
        ipc_path.display()
    );
    // Every native command must exist in the table (it is registered under
    // that name instead of a proxy); a stale entry here would silently
    // leave the command unimplemented.
    for name in NATIVE_COMMANDS {
        assert!(
            names.iter().any(|n| n.as_str() == *name),
            "proxy generator: native command `{name}` is not in electron/ipc.mjs; remove it from NATIVE_COMMANDS or add it to the table",
        );
    }

    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR"));
    fs::write(out_dir.join("proxy_commands.rs"), render(&names))
        .expect("proxy generator: could not write proxy_commands.rs");
}

/// Top-level keys of `const commands = { ... }` in `electron/ipc.mjs`.
fn parse_command_names(source: &str) -> Vec<String> {
    let start = source
        .find("const commands = {")
        .expect("proxy generator: `const commands = {` not found in electron/ipc.mjs");
    let body = &source[start..];
    let mut depth = 0i32;
    let mut names = Vec::new();
    for line in body.lines() {
        if depth == 1 {
            if let Some(rest) = line.strip_prefix("  ") {
                if let Some((name, _)) = rest.split_once(':') {
                    let name = name.trim();
                    if !name.is_empty()
                        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
                        && name
                            .chars()
                            .next()
                            .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
                    {
                        if RUST_KEYWORDS.contains(&name) {
                            panic!(
                                "proxy generator: command `{}` is a Rust keyword; \
                                 rename it in electron/ipc.mjs or teach the generator to escape it",
                                name
                            );
                        }
                        if names.iter().any(|n: &String| n == name) {
                            panic!(
                                "proxy generator: duplicate command `{}` in electron/ipc.mjs",
                                name
                            );
                        }
                        names.push(name.to_string());
                    }
                }
            }
        }
        depth += line.matches('{').count() as i32;
        depth -= line.matches('}').count() as i32;
        if depth == 0 && !names.is_empty() {
            break;
        }
    }
    names
}

/// One `#[tauri::command]` per name, plus the handler that registers them.
///
/// Each command takes the raw invoke request (`tauri::ipc::Request` gives the
/// whole args object — the frontend sends its arguments flat, not nested
/// under an `args` key) and forwards it to the sidecar, returning the
/// sidecar's result or its AppError shape unchanged.
///
/// Commands in `NATIVE_COMMANDS` get no proxy: the handler registers the
/// native implementation from `crate::native` instead, under the same name.
fn render(names: &[String]) -> String {
    let proxied: Vec<&String> = names
        .iter()
        .filter(|name| !NATIVE_COMMANDS.contains(&name.as_str()))
        .collect();
    let mut out = String::new();
    out.push_str("// @generated by src-tauri/build.rs from electron/ipc.mjs — DO NOT EDIT.\n");
    out.push_str("// One thin proxy command per name in the IPC command table,\n");
    out.push_str("// except the native commands (see NATIVE_COMMANDS in build.rs),\n");
    out.push_str("// which src/native.rs implements in the Rust shell.\n\n");
    // The name tables exist for the generated coverage test below, which
    // is the only reader; without this, Clippy's -D warnings flags them
    // as dead code in non-test builds.
    out.push_str("#[allow(dead_code)]\n");
    out.push_str("pub const PROXY_COMMAND_NAMES: &[&str] = &[\n");
    for name in &proxied {
        out.push_str(&format!("    \"{name}\",\n"));
    }
    out.push_str("];\n\n");
    out.push_str("#[allow(dead_code)]\n");
    out.push_str("pub const NATIVE_COMMAND_NAMES: &[&str] = &[\n");
    for name in NATIVE_COMMANDS {
        out.push_str(&format!("    \"{name}\",\n"));
    }
    out.push_str("];\n\n");
    out.push_str("#[allow(dead_code)]\n");
    out.push_str("pub const NATIVE_ONLY_COMMAND_NAMES: &[&str] = &[\n");
    for name in NATIVE_ONLY_COMMANDS {
        out.push_str(&format!("    \"{name}\",\n"));
    }
    out.push_str("];\n\n");
    for name in &proxied {
        out.push_str("#[tauri::command]\n");
        out.push_str(&format!("async fn {name}(\n"));
        out.push_str("    state: tauri::State<'_, crate::SidecarState>,\n");
        out.push_str("    request: tauri::ipc::Request<'_>,\n");
        out.push_str(") -> Result<serde_json::Value, crate::AppError> {\n");
        out.push_str(&format!(
            "    crate::forward_to_sidecar(&state, \"{name}\", crate::request_args(&request)).await\n"
        ));
        out.push_str("}\n\n");
    }
    out.push_str("/// The invoke handler the builder registers: every generated proxy\n");
    out.push_str("/// command, plus every native command from `crate::native`.\n");
    out.push_str("pub fn proxy_invoke_handler(\n");
    out.push_str(
        ") -> impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync + 'static {\n",
    );
    out.push_str("    tauri::generate_handler![");
    let mut handler_names: Vec<String> = proxied.iter().map(|n| n.to_string()).collect();
    for name in NATIVE_COMMANDS.iter().chain(NATIVE_ONLY_COMMANDS.iter()) {
        handler_names.push(format!("crate::native::{name}"));
    }
    out.push_str(&handler_names.join(", "));
    out.push_str("]\n}\n\n");
    out.push_str("#[cfg(test)]\nmod tests {\n");
    out.push_str("    #[test]\n    fn command_table_is_covered() {\n");
    out.push_str("        // Every name in the table is either proxied or native, never both.\n");
    out.push_str("        for name in super::NATIVE_COMMAND_NAMES {\n");
    out.push_str("            assert!(\n");
    out.push_str("                !super::PROXY_COMMAND_NAMES.contains(name),\n");
    out.push_str("                \"native command `{name}` must not also have a proxy\"\n");
    out.push_str("            );\n");
    out.push_str("        }\n");
    out.push_str("        // The native desktop commands live in the shell, not the proxy.\n");
    out.push_str("        for name in [\"pick_folder\", \"open_link\", \"files_open\", \"chat_attach_pick\", \"ui_scale_set\"] {\n");
    out.push_str("            assert!(\n");
    out.push_str("                super::NATIVE_COMMAND_NAMES.contains(&name),\n");
    out.push_str(
        "                \"command `{name}` should be native (see NATIVE_COMMANDS in build.rs)\"\n",
    );
    out.push_str("            );\n");
    out.push_str("        }\n");
    out.push_str("        // The data-only commands the natives call stay proxied.\n");
    out.push_str("        for name in [\"chat_thread_export_data\", \"files_resolve\", \"files_editor\"] {\n");
    out.push_str("            assert!(\n");
    out.push_str("                super::PROXY_COMMAND_NAMES.contains(&name),\n");
    out.push_str("                \"command `{name}` from electron/ipc.mjs is missing from the generated proxies\"\n");
    out.push_str("            );\n");
    out.push_str("        }\n");
    out.push_str(
        "        for name in [\"config_load\", \"chat_stream\", \"render_frame_put\"] {\n",
    );
    out.push_str("            assert!(\n");
    out.push_str("                super::PROXY_COMMAND_NAMES.contains(&name),\n");
    out.push_str("                \"command `{name}` from electron/ipc.mjs is missing from the generated proxies\"\n");
    out.push_str("            );\n");
    out.push_str("        }\n");
    out.push_str("        let mut all: Vec<&str> = super::PROXY_COMMAND_NAMES.to_vec();\n");
    out.push_str("        all.extend_from_slice(super::NATIVE_COMMAND_NAMES);\n");
    out.push_str("        let mut sorted = all.clone();\n");
    out.push_str("        sorted.sort_unstable();\n");
    out.push_str("        sorted.dedup();\n");
    out.push_str("        assert_eq!(sorted.len(), all.len(), \"duplicate commands across proxy and native\");\n");
    out.push_str("    }\n");
    out.push_str("}\n");
    out
}
