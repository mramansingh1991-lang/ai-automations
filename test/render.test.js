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

test("renders a valid vertical MP4 with Hindi text when FFmpeg and fonts are installed", async () => {
  const { pcmToWav } = await import("../src/services/tts.js");
  const { readFile: read } = await import("node:fs/promises");
  const workspace = await mkdtemp(path.join(os.tmpdir(), "short-render-live-"));
  const audioPath = path.join(workspace, "voice.wav");
  const outputPath = path.join(workspace, "short.mp4");
  try {
    const pcm = Buffer.alloc(24000 * 2 * 6);
    await writeFile(audioPath, pcmToWav(pcm));
    const result = await renderHindiShort({
      audioPath,
      outputPath,
      workspace,
      title: "आज की खास जानकारी",
      hook: "क्या आप यह रोचक बात जानते हैं?",
      caption: "मूल हिंदी जानकारी"
    });
    const mp4 = await read(outputPath);
    assert.equal(mp4.subarray(4, 8).toString(), "ftyp");
    assert.equal(result.width, 1080);
    assert.equal(result.height, 1920);
    assert.equal(result.format, "mp4");
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
