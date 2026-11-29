import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { renderHindiShort } from "../src/services/render.js";

test("rejects non-WAV narration before invoking FFmpeg", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "short-render-test-"));
  const audioPath = path.join(workspace, "bad.wav");
  try {
    await writeFile(audioPath, "not audio");
    await assert.rejects(
      renderHindiShort({ audioPath, outputPath: path.join(workspace, "out.mp4"), workspace, title: "शीर्षक", hook: "हुक", caption: "कैप्शन" }),
      /valid WAV/
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
