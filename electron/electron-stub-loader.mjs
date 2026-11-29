// Node module customization hook: resolves the bare specifier `electron` to
// the headless stub (electron-stub.mjs). Registered only by the sidecar
// (electron/sidecar.mjs) via `module.register`, before it imports ./ipc.mjs
// — so the command table and all 45 services load in plain Node with their
// Electron imports satisfied by the stub, and nothing else in the repo is
// affected.

export async function resolve(specifier, context, nextResolve) {
  if (specifier === "electron") {
    return {
      url: new URL("./electron-stub.mjs", import.meta.url).href,
      shortCircuit: true,
    };
  }
  return nextResolve(specifier, context);
}
