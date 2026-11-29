import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, readFile, rm } from "node:fs/promises";

process.env.GEMINI_API_KEY = "test-gemini-key";
process.env.GEMINI_TTS_MODEL = "gemini-3.8-flash-tts";
process.env.GEMINI_TTS_VOICE = "Kore";

const { generateHindiNarration } = await import("../src/services/tts.js");

test("requests Hindi audio using a header key and writes a WAV file", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "gemini-tts-test-"));
  const outputPath = path.join(workspace, "voice.wav");
  const originalFetch = globalThis.fetch;
  let captured;
  const pcm = Buffer.alloc(4096);
  globalThis.fetch = async (url, options) => {
    captured = { url: String(url), options };
    return new Response(JSON.stringify({
      candidates: [{
        content: {
          parts: [{
            inlineData: {
              mimeType: "audio/L16;codec=pcm;rate=48000",
              data: pcm.toString("base64")
            }
          }]
        }
      }]
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const result = await generateHindiNarration("यह एक परीक्षण हिंदी वाक्य है।", { outputPath });
    const wav = await readFile(outputPath);
    assert.equal(result.mimeType, "audio/wav");
    assert.equal(result.sampleRate, 48000);
    assert.equal(wav.readUInt32LE(24), 48000);
    assert.equal(wav.subarray(0, 4).toString(), "RIFF");
    assert.equal(captured.options.headers["x-goog-api-key"], "test-gemini-key");
    assert.equal(new URL(captured.url).searchParams.has("key"), false);
    const body = JSON.parse(captured.options.body);
    assert.equal(body.generationConfig.speechConfig.languageCode, "hi-IN");
    assert.equal(body.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, "Kore");
  } finally {
    globalThis.fetch = originalFetch;
    await rm(workspace, { recursive: true, force: true });
  }
});
