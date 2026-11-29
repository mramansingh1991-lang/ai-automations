import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, writeFile, rm } from "node:fs/promises";

process.env.YOUTUBE_CLIENT_ID = "test-client";
process.env.YOUTUBE_CLIENT_SECRET = "test-secret";
process.env.YOUTUBE_REDIRECT_URI = "https://example.com/callback";
process.env.YOUTUBE_REFRESH_TOKEN = "test-refresh-token";
process.env.PUBLISHING_ENABLED = "false";

const { uploadYouTubeVideo } = await import("../src/services/youtube.js");

test("uploads private drafts through the official resumable upload endpoint", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "youtube-upload-test-"));
  const videoPath = path.join(workspace, "short.mp4");
  await writeFile(videoPath, Buffer.concat([Buffer.from("0000ftyp"), Buffer.alloc(2048)]));
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (String(url) === "https://oauth2.googleapis.com/token") {
      return new Response(JSON.stringify({ access_token: "temporary-access-token" }), { status: 200 });
    }
    if (String(url).startsWith("https://www.googleapis.com/upload/youtube/v3/videos?")) {
      return new Response("", { status: 200, headers: { location: "https://upload.example.test/session/abc" } });
    }
    if (String(url) === "https://upload.example.test/session/abc") {
      return new Response(JSON.stringify({ id: "video123", status: { privacyStatus: "private" } }), { status: 200 });
    }
    throw new Error("Unexpected URL in upload test");
  };
  try {
    const result = await uploadYouTubeVideo({ filePath: videoPath, title: "Test Hindi Short", privacyStatus: "private" });
    assert.equal(result.videoId, "video123");
    assert.equal(result.privacyStatus, "private");
    assert.ok(calls.some((call) => call.url.startsWith("https://www.googleapis.com/upload/youtube/v3/videos?")));
    const init = calls.find((call) => call.url.startsWith("https://www.googleapis.com/upload/youtube/v3/videos?"));
    const metadata = JSON.parse(init.options.body);
    assert.equal(metadata.status.privacyStatus, "private");
    assert.equal(init.options.headers.authorization, "Bearer temporary-access-token");
    assert.equal(calls.at(-1).options.method, "PUT");
  } finally {
    globalThis.fetch = originalFetch;
    await rm(workspace, { recursive: true, force: true });
  }
});

test("blocks public uploads while publishing is disabled", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "youtube-public-test-"));
  const videoPath = path.join(workspace, "short.mp4");
  await writeFile(videoPath, Buffer.concat([Buffer.from("0000ftyp"), Buffer.alloc(2048)]));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("Fetch must not be called"); };
  try {
    await assert.rejects(
      uploadYouTubeVideo({ filePath: videoPath, title: "Should stay private", privacyStatus: "public" }),
      /Public publishing is disabled/
    );
  } finally {
    globalThis.fetch = originalFetch;
    await rm(workspace, { recursive: true, force: true });
  }
});
