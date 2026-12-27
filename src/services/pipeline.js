import { mkdtemp, mkdir, readdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { env } from "../config/env.js";
import { getIndiaPopularVideos, getYouTubeAuthorizedChannel, uploadYouTubeVideo } from "./youtube.js";
import { generateShortScripts } from "./ai.js";
import { generateHindiNarration } from "./tts.js";
import { renderHindiShort } from "./render.js";
import { fetchCommonsSceneClips } from "./commons.js";
import { cleanupExpiredFailedWorkspaces, deleteUploadedJobWorkspace } from "../privacy/retention.js";

async function runStage(name, action) {
  console.info(JSON.stringify({ event: "pipeline_stage_started", stage: name, at: new Date().toISOString() }));
  try {
    const result = await action();
    console.info(JSON.stringify({ event: "pipeline_stage_completed", stage: name, at: new Date().toISOString() }));
    return result;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.error(JSON.stringify({ event: "pipeline_stage_failed", stage: name, detail: detail.slice(0, 300) }));
    throw new Error(`${name}: ${detail}`, { cause: error });
  }
}

function validateScript(script, index) {
  for (const key of ["title", "hook", "scriptHindi"]) {
    if (typeof script?.[key] !== "string" || script[key].trim().length < 5) throw new Error(`Script ${index + 1} is missing valid ${key}`);
  }
  if (script.scriptHindi.length > 7000) throw new Error(`Script ${index + 1} is too long for narration`);
  if (!Array.isArray(script.factChecks) || !script.factChecks.length) throw new Error(`Script ${index + 1} has no fact-check prompts`);
  if (!Array.isArray(script.sourceUrls) || !script.sourceUrls.length) throw new Error(`Script ${index + 1} has no source URLs for review`);
  if (script.sourceUrls.some((source) => {
    if (typeof source !== "string") return true;
    try { return new URL(source).protocol !== "https:"; } catch { return true; }
  })) throw new Error(`Script ${index + 1} contains an invalid source URL`);
  if (!Array.isArray(script.visualPlan) || script.visualPlan.length !== 5 ||
      script.visualPlan.some((scene) => !scene || typeof scene.query !== "string" || typeof scene.caption !== "string")) {
    throw new Error(`Script ${index + 1} must contain exactly five footage-led visual scenes`);
  }
  return script;
}

function hashtags(script) {
  return Array.isArray(script.hashtags)
    ? script.hashtags.filter((tag) => typeof tag === "string").map((tag) => tag.replace(/^#/, "").replace(/[^\p{L}\p{N}_]/gu, "")).filter(Boolean).slice(0, 15)
    : [];
}

async function runDailyPipeline({ count = 5, categories = [], privacyStatus = "private" } = {}) {
  if (!Number.isInteger(count) || count < 1 || count > 5) throw new Error("Daily pipeline count must be between 1 and 5");
  if (!env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY is required for Hindi narration");
  if (!env.YOUTUBE_REFRESH_TOKEN || !env.YOUTUBE_CHANNEL_ID) throw new Error("YouTube private-draft credentials are incomplete");
  if (privacyStatus === "private" && env.PUBLISHING_ENABLED) throw new Error("Private-draft pipeline is locked while public publishing is enabled");
  if (privacyStatus === "public" && !env.PUBLISHING_ENABLED) throw new Error("Public publishing is disabled; set PUBLISHING_ENABLED=true only after verifying channel authorization and content policy");

  const root = path.resolve(process.env.MEDIA_TEMP_ROOT || path.join(os.tmpdir(), "ai-media-automation"));
  await mkdir(root, { recursive: true });
  const existing = await readdir(root, { withFileTypes: true });
  await cleanupExpiredFailedWorkspaces({ tempRoot: root, jobDirectories: existing.filter((entry) => entry.isDirectory()).map((entry) => path.join(root, entry.name)), ttlHours: 24 });

  const connectedChannel = await runStage("YouTube OAuth/channel verification", () => getYouTubeAuthorizedChannel());
  if (connectedChannel.id !== env.YOUTUBE_CHANNEL_ID) throw new Error("The connected YouTube channel does not match YOUTUBE_CHANNEL_ID; refusing to upload to the wrong channel");

  const popular = await runStage("India trend discovery", () => getIndiaPopularVideos());
  const leads = popular.filter((video) => video.title && video.url).sort((a, b) => b.views - a.views).slice(0, 3)
    .map((video) => ({ topicLead: video.title, sourceVideoUrl: video.url, channel: video.channelTitle, views: video.views }));
  if (!leads.length) throw new Error("No India YouTube popularity leads were returned");
  const selectedCategories = Array.isArray(categories) ? categories.slice(0, count) : [];
  const generated = await runStage("AI script generation", () => generateShortScripts(leads, count, selectedCategories));
  if (!Array.isArray(generated.scripts) || generated.scripts.length !== count) throw new Error("AI provider did not return the requested number of scripts");

  const results = [];
  for (let index = 0; index < generated.scripts.length; index += 1) {
    let jobDirectory;
    let stage = "script validation";
    try {
      const script = validateScript(generated.scripts[index], index);
      jobDirectory = await mkdtemp(path.join(root, "failed-"));
      const audioPath = path.join(jobDirectory, "narration.wav");
      const videoPath = path.join(jobDirectory, "short.mp4");
      stage = "Hindi text-to-speech";
      await runStage(stage, () => generateHindiNarration(script.scriptHindi, { outputPath: audioPath }));
      stage = "Wikimedia footage search/download";
      const clips = await runStage(stage, () => fetchCommonsSceneClips(script.visualPlan, jobDirectory));
      stage = "FFmpeg video rendering";
      const rendered = await runStage(stage, () => renderHindiShort({ audioPath, outputPath: videoPath, workspace: jobDirectory, title: script.title, hook: script.hook, clips }));
      const credits = rendered.footageCredits.map((item) => `Video: ${item.title}${item.creator ? ` by ${item.creator}` : ""} — ${item.source} — ${item.license} (${item.pageUrl})${item.licenseUrl ? ` | License: ${item.licenseUrl}` : ""}`);
      stage = `YouTube ${privacyStatus} upload`;
      const uploaded = await runStage(stage, () => uploadYouTubeVideo({
        filePath: videoPath,
        title: script.title,
        description: [
          script.description || "",
          "",
          "Footage credits:",
          ...credits,
          "",
          "यह AI-सहायता से तैयार किया गया मूल हिंदी ड्राफ्ट है। प्रकाशित करने से पहले तथ्यों, संदर्भ और वीडियो की समीक्षा करें।",
          "",
          "रिसर्च लीड्स (ये दावों का प्रमाण नहीं हैं; स्वतंत्र रूप से पुष्टि करें):",
          ...(script.sourceUrls || []),
          "",
          hashtags(script).map((tag) => "#" + tag).join(" ")
        ].filter(Boolean).join("\n"),
        tags: hashtags(script),
        privacyStatus,
        madeForKids: selectedCategories[index] === "kids",
        syntheticMedia: true
      }));
      await deleteUploadedJobWorkspace({ tempRoot: root, jobDirectory });
      results.push({ index: index + 1, status: `uploaded_${privacyStatus}`, videoId: uploaded.videoId, url: uploaded.url, durationSeconds: rendered.durationSeconds, bytes: rendered.bytes, sceneCount: rendered.sceneCount, footageSource: "Wikimedia Commons", aiProvider: generated.provider });
    } catch (error) {
      const reason = String(error?.message || error).slice(0, 300);
      console.error(JSON.stringify({ event: "short_video_failed", index: index + 1, stage, reason }));
      results.push({ index: index + 1, status: "failed", stage, reason, retainedForRetry: Boolean(jobDirectory) });
    }
  }

  return {
    date: new Date().toISOString(), region: "IN", language: "hi",
    automationChannelId: "hindi-lab", youtubeChannel: connectedChannel,
    requestedCount: count,
    uploadedPrivateCount: results.filter((item) => item.status === "uploaded_private").length,
    uploadedPublicCount: results.filter((item) => item.status === "uploaded_public").length,
    failedCount: results.filter((item) => item.status === "failed").length,
    results, publicPublishing: privacyStatus === "public", privacyStatus,
    note: privacyStatus === "public"
      ? "Public Shorts were uploaded automatically. Monitor factual accuracy, audience feedback, copyright claims and channel status."
      : "Private drafts only. Every successful video contains five real moving-footage scenes from Wikimedia Commons with reusable-license metadata and attribution. Review factual claims, footage relevance and narration in YouTube Studio before manually publishing."
  };
}


export function runDailyPrivateDraftPipeline(options = {}) {
  return runDailyPipeline({ ...options, privacyStatus: "private" });
}

export function runDailyPublicShortPipeline(options = {}) {
  return runDailyPipeline({ ...options, privacyStatus: "public" });
}
