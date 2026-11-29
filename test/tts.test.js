import test from "node:test";
import assert from "node:assert/strict";
import { pcmToWav } from "../src/services/tts.js";

test("wraps mono PCM samples in a valid 24 kHz WAV header", () => {
  const pcm = Buffer.alloc(4800);
  const wav = pcmToWav(pcm);
  assert.equal(wav.subarray(0, 4).toString(), "RIFF");
  assert.equal(wav.subarray(8, 12).toString(), "WAVE");
  assert.equal(wav.readUInt32LE(24), 24000);
  assert.equal(wav.readUInt16LE(22), 1);
  assert.equal(wav.readUInt32LE(40), pcm.length);
  assert.equal(wav.length, pcm.length + 44);
});

test("rejects invalid PCM inputs", () => {
  assert.throws(() => pcmToWav(Buffer.alloc(0)), /empty audio/);
  assert.throws(() => pcmToWav(Buffer.from([1]), 24000, 1, 16), /incomplete sample frame/);
  assert.throws(() => pcmToWav(Buffer.alloc(4), 7000), /Unsupported PCM/);
});
