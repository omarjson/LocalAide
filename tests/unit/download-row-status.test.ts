import assert from "node:assert/strict";
import { test } from "node:test";
import { downloadRowStatus } from "../../src/lib/modelDownload.ts";

// The backend's download events say "done" when the last file lands
// (download.mjs emits "done", never "complete"). A finished row must flip
// to installed at once, not sit on "Downloading… 100%" with Pause/Cancel.
test("downloadRowStatus: backend 'done' means installed", () => {
  assert.equal(downloadRowStatus("done", "installing"), "installed");
});

test("downloadRowStatus: 'complete' still means installed", () => {
  assert.equal(downloadRowStatus("complete", "installing"), "installed");
});

test("downloadRowStatus: progress samples keep installing, pause keeps pausing", () => {
  assert.equal(downloadRowStatus("downloading", "installing"), "installing");
  assert.equal(downloadRowStatus("paused", "installing"), "paused");
  assert.equal(downloadRowStatus("downloading", "pausing"), "pausing");
  // A late progress sample after the pause request must not clear it.
  assert.equal(downloadRowStatus("downloading", "pausing"), "pausing");
});
