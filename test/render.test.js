import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { renderHindiShort } from "../src/services/render.js";

test("rejects non-WAV narration when footage is supplied", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "short-render-test-"));
  const audioPath = path.join(workspace, "bad.wav");
  try {
    await writeFile(audioPath, "not audio");
    await assert.rejects(
      renderHindiShort({ audioPath, outputPath: path.join(workspace, "out.mp4"), workspace, title: "शीर्षक", hook: "हुक", clips: Array(5).fill({ path: audioPath }) }),
      /valid WAV/
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("refuses to render title cards when real footage is missing", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "short-render-no-footage-"));
  const audioPath = path.join(workspace, "voice.wav");
  try {
    const { pcmToWav } = await import("../src/services/tts.js");
    await writeFile(audioPath, pcmToWav(Buffer.alloc(24000 * 2 * 6)));
    await assert.rejects(
      renderHindiShort({ audioPath, outputPath: path.join(workspace, "out.mp4"), workspace, title: "शीर्षक", hook: "हुक", clips: [] }),
      /Exactly five licensed scene clips are required/
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
