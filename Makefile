.PHONY: all check fmt test lint build smoke release clean

# The same gates CI runs (.github/workflows/ci.yml), in the same order.
all: check fmt lint test smoke

check:
	pnpm run check
	cd src-tauri && cargo check --all-targets

fmt:
	cd src-tauri && cargo fmt --check

test:
	cd src-tauri && cargo test --all-targets
	pnpm run test:unit

lint:
	cd src-tauri && cargo clippy --all-targets -- -D warnings

build:
	pnpm run build

smoke: build
	node scripts/smoke-test.mjs

# Local release packaging: the same steps CI runs. fetch-node-binary.mjs
# stages this machine's Node 24 as a bundled resource (and writes
# src-tauri/tauri.node.conf.json); the Tauri CLI then builds the
# installers for this platform into src-tauri/target/release/bundle/.
# On Linux this needs the WebKitGTK build dependencies (see docs/release.md).
release: build
	node scripts/ci/fetch-node-binary.mjs
	node node_modules/@tauri-apps/cli/tauri.js build --config src-tauri/tauri.node.conf.json

clean:
	rm -rf dist src-tauri/target
