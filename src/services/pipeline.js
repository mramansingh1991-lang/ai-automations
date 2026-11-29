import { mkdtemp, mkdir, readdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { env } from "../config/env.js";
import { getIndiaPopularVideos, getYouTubeAuthorizedChannel, uploadYouTubeVideo } from "./youtube.js";
import { generateShortScripts } from "./ai.js";
import { generateHindiNarration } from "./tts.js";
import { renderHindiShort } from "./render.js";
import {
  cleanupExpiredFailedWorkspaces,
  deleteUploadedJobWorkspace
} from "../privacy/retention.js";

function validateScript(script, index) {
  const required = ["title", "hook", "scriptHindi"];
  for (const key of required) {
    if (typeof script?.[key] !== "string" || script[key].trim().length < 5) {
      throw new Error(`Script ${index + 1} is missing valid ${key}`);
    }
  }
  if (script.scriptHindi.length > 7000) throw new Error(`Script ${index + 1} is too long for narration`);
  if (!Array.isArray(script.factChecks) || script.factChecks.length === 0) {
    throw new Error(`Script ${index + 1} has no fact-check prompts`);
  }
  if (!Array.isArray(script.sourceUrls) || script.sourceUrls.length === 0) {
    throw new Error(`Script ${index + 1} has no source URLs for review`);
  }
  if (script.sourceUrls.some((source) => {
    if (typeof source !== "string") return true;
    try { return new URL(source).protocol !== "https:"; } catch { return true; }
  })) {
    throw new Error(`Script ${index + 1} contains an invalid source URL`);
  }
  return script;
}

function hashtags(script) {
  return Array.isArray(script.hashtags)
    ? script.hashtags.filter((tag) => typeof tag === "string").map((tag) => tag.replace(/^#/, "").replace(/[^\p{L}\p{N}_]/gu, "")).filter(Boolean).slice(0, 15)
    : [];
}

/**
 * One daily run: discover India popularity signals, draft five original Hindi
 * scripts, synthesize narration, render original vertical videos and upload
 * them as PRIVATE YouTube drafts. No public publishing happens here.
 */
export async function runDailyPrivateDraftPipeline({ count = 5 } = {}) {
  if (!Number.isInteger(count) || count < 1 || count > 5) throw new Error("Daily pipeline count must be between 1 and 5");
  if (!env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY is required for Hindi narration");
  if (!env.YOUTUBE_REFRESH_TOKEN) throw new Error("YOUTUBE_REFRESH_TOKEN is required for YouTube draft uploads");
  if (!env.YOUTUBE_CHANNEL_ID) throw new Error("YOUTUBE_CHANNEL_ID must match the channel ID shown by the OAuth callback");
  if (env.PUBLISHING_ENABLED) throw new Error("This private-draft pipeline refuses to run while public publishing is enabled");

  const root = path.resolve(process.env.MEDIA_TEMP_ROOT || path.join(os.tmpdir(), "ai-media-automation"));
  await mkdir(root, { recursive: true });
  const existing = await readdir(root, { withFileTypes: true });
  await cleanupExpiredFailedWorkspaces({
    tempRoot: root,
    jobDirectories: existing.filter((entry) => entry.isDirectory()).map((entry) => path.join(root, entry.name)),
    ttlHours: 24
  });

  const connectedChannel = await getYouTubeAuthorizedChannel();
  if (connectedChannel.id !== env.YOUTUBE_CHANNEL_ID) {
    throw new Error("The connected YouTube channel does not match YOUTUBE_CHANNEL_ID; refusing to upload to the wrong channel");
  }

  const popular = await getIndiaPopularVideos();
  const leads = popular
    .filter((video) => video.title && video.url)
    .sort((a, b) => b.views - a.views)
    .slice(0, 3)
    .map((video) => ({
      topicLead: video.title,
      sourceVideoUrl: video.url,
      channel: video.channelTitle,
      views: video.views
    }));
  if (!leads.length) throw new Error("No India YouTube popularity leads were returned");

  const generated = await generateShortScripts(leads, count);
  if (!Array.isArray(generated.scripts) || generated.scripts.length !== count) {
    throw new Error("AI provider did not return the requested number of scripts");
  }

  const results = [];
  for (let index = 0; index < generated.scripts.length; index += 1) {
    let jobDirectory;
    try {
      const script = validateScript(generated.scripts[index], index);
      jobDirectory = await mkdtemp(path.join(root, "failed-"));
      const audioPath = path.join(jobDirectory, "narration.wav");
      const videoPath = path.join(jobDirectory, "short.mp4");
      await generateHindiNarration(script.scriptHindi, { outputPath: audioPath });
      const rendered = await renderHindiShort({
        audioPath,
        outputPath: videoPath,
        workspace: jobDirectory,
        title: script.title,
        hook: script.hook,
        caption: Array.isArray(script.visualPlan) ? script.visualPlan.filter((item) => typeof item === "string").join(" • ") : (typeof script.visualPlan === "string" ? script.visualPlan : (script.description || "मूल हिंदी जानकारी"))
      });
      const uploaded = await uploadYouTubeVideo({
        filePath: videoPath,
        title: script.title,
        description: [
          script.description || "",
          "",
          "यह वीडियो AI-सहायता से तैयार किया गया मूल हिंदी ड्राफ्ट है। प्रकाशित करने से पहले तथ्यों और सभी दावों की जाँच करें।",
          "",
          "स्रोत जाँचें:",
          ...(script.sourceUrls || []),
          "",
          hashtags(script).map((tag) => "#" + tag).join(" ")
        ].filter(Boolean).join("\n"),
        tags: hashtags(script),
        privacyStatus: "private"
      });
      await deleteUploadedJobWorkspace({ tempRoot: root, jobDirectory });
      results.push({
        index: index + 1,
        status: "uploaded_private",
        videoId: uploaded.videoId,
        url: uploaded.url,
        durationSeconds: rendered.durationSeconds,
        bytes: rendered.bytes,
        aiProvider: generated.provider
      });
    } catch (error) {
      results.push({
        index: index + 1,
        status: "failed",
        reason: error.message.slice(0, 300),
        retainedForRetry: Boolean(jobDirectory)
      });
    }
  }

  return {
    date: new Date().toISOString(),
    region: "IN",
    language: "hi",
    automationChannelId: "hindi-lab",
    youtubeChannel: connectedChannel,
    requestedCount: count,
    uploadedPrivateCount: results.filter((item) => item.status === "uploaded_private").length,
    failedCount: results.filter((item) => item.status === "failed").length,
    results,
    publicPublishing: false,
    note: "Private drafts only. Review factual claims, narration, title and visuals in YouTube Studio before manually publishing."
  };
}
