import { writeFile } from "node:fs/promises";
import { env } from "../config/env.js";

const DEFAULT_SAMPLE_RATE = 24000;

export function pcmToWav(pcm, sampleRate = DEFAULT_SAMPLE_RATE, channels = 1, bitsPerSample = 16) {
  if (!Buffer.isBuffer(pcm) || pcm.length === 0) throw new Error("TTS returned empty audio data");
  if (![1, 2].includes(channels) || bitsPerSample !== 16 || !Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 96000) {
    throw new Error("Unsupported PCM audio format");
  }
  const blockAlign = channels * bitsPerSample / 8;
  if (pcm.length % blockAlign !== 0) throw new Error("PCM audio has an incomplete sample frame");
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * blockAlign, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

function extractAudioParts(response) {
  const parts = response.candidates?.[0]?.content?.parts || [];
  return parts.filter((part) => part.inlineData?.data).map((part) => ({
    data: Buffer.from(part.inlineData.data, "base64"),
    mimeType: part.inlineData.mimeType || "audio/L16;codec=pcm;rate=24000"
  }));
}


/**
 * Generate Hindi narration with Gemini TTS and save it into a job's temporary
 * workspace. The caller is responsible for deleting the workspace according
 * to the retention policy after upload is confirmed.
 */
export async function generateHindiNarration(text, { outputPath, voice = env.GEMINI_TTS_VOICE } = {}) {
  if (!env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY is not configured");
  if (typeof text !== "string" || text.trim().length < 10 || text.length > 7000) {
    throw new Error("Narration text must contain 10 to 7000 characters");
  }
  if (typeof outputPath !== "string" || !outputPath.trim()) {
    throw new Error("A temporary outputPath is required");
  }

  const models = [...new Set([
    env.GEMINI_TTS_MODEL,
    "gemini-3.8-flash-lite-tts",
    "gemini-3.8-flash-tts",
    "gemini-2.5-flash-tts",
    "gemini-2.5-pro-tts"
  ].filter(Boolean))];
  const quotaFailures = [];

  for (const model of models) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
      body: JSON.stringify({
        contents: [{ parts: [{ text: `Read this Hindi narration naturally and clearly. Do not add, omit, or translate words.\n\n${text.trim()}` }] }],
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            languageCode: "hi-IN",
            voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } }
          }
        }
      }),
      signal: AbortSignal.timeout(90000)
    });

    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const message = payload.error?.message || `Gemini TTS failed (${response.status})`;
      if (response.status === 429 || response.status === 404 || /quota exceeded|resource exhausted|model.*not found/i.test(message)) {
        quotaFailures.push(`${model}: ${message}`);
        continue;
      }
      throw new Error(`${model}: ${message}`);
    }

    const audioParts = extractAudioParts(payload);
    if (!audioParts.length) {
      const reason = payload.promptFeedback?.blockReason || payload.candidates?.[0]?.finishReason || "no audio returned";
      throw new Error(`${model} did not return audio: ${reason}`);
    }

    const mimeType = audioParts[0].mimeType.toLowerCase();
    if (audioParts.some((part) => part.mimeType.toLowerCase() !== mimeType)) {
      throw new Error("Gemini TTS returned inconsistent audio formats");
    }
    const rawAudio = Buffer.concat(audioParts.map((part) => part.data));
    const sampleRate = Number(mimeType.match(/rate=(\d+)/)?.[1] || DEFAULT_SAMPLE_RATE);
    const audio = mimeType.includes("wav") || rawAudio.subarray(0, 4).toString() === "RIFF"
      ? rawAudio
      : pcmToWav(rawAudio, sampleRate);

    if (audio.length < 2048) throw new Error("Gemini TTS audio is unexpectedly short");
    await writeFile(outputPath, audio, { flag: "wx" });
    return {
      outputPath,
      mimeType: "audio/wav",
      bytes: audio.length,
      sampleRate,
      voice,
      provider: `gemini:${model}`
    };
  }

  throw new Error(`Gemini TTS quota or model access failed for all fallback models: ${quotaFailures.join(" | ")}. Configure Google Cloud service-account OAuth or a licensed Hindi TTS provider before retrying.`);
}
