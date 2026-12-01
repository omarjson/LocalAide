// Regression test for the Dec 1 Linux finding: the llama.cpp engine
// download failed at extraction, so no local model could ever load.
// The release tarballs ship files owned by the builder's uid/gid (1001).
// GNU tar tries to restore that ownership, fails with "Cannot change
// ownership to uid 1001, gid 1001: Operation not permitted" (even as
// root in a sandbox/user namespace), and exits non-zero even though
// every file extracted fine — which the app reads as a failed install.
// untar must pass --no-same-owner so the extraction succeeds and the
// files belong to whoever runs the app.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { register } from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

register(new URL("../../electron/electron-stub-loader.mjs", import.meta.url));

const { untar } = await import("../../electron/services/download.mjs");

test("untar extracts a tarball whose entries carry a foreign uid/gid", async () => {
  // Temp dir under the repo, not os.tmpdir(): /tmp is a tmpfs here and
  // tolerates the chown, which would mask the bug the test guards.
  const tmp = fs.mkdtempSync(path.join(process.cwd(), ".tmp-untar-"));
  try {
    const src = path.join(tmp, "src");
    fs.mkdirSync(src);
    fs.writeFileSync(path.join(src, "llama-server"), "#!/bin/sh\necho hi\n");
    const archive = path.join(tmp, "tool.tar.gz");
    // The release tarballs are built by uid 1001; reproduce that here.
    execFileSync("tar", ["--owner=1001", "--group=1001", "-czf", archive, "-C", src, "llama-server"]);
    const into = path.join(tmp, "out");
    fs.mkdirSync(into);
    await untar(archive, into, "targz");
    const extracted = path.join(into, "llama-server");
    assert.equal(fs.existsSync(extracted), true);
    assert.equal(fs.readFileSync(extracted, "utf8"), "#!/bin/sh\necho hi\n");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
