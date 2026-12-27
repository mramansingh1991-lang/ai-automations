import express from "express";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import helmet from "helmet";
import pino from "pino";
import pinoHttp from "pino-http";
import { env } from "./config/env.js";
import { channels } from "./config/channels.js";
import { evaluateAssetRights } from "./policy/rights.js";
import { generateShortScripts } from "./services/ai.js";
import { runDailyPrivateDraftPipeline, runDailyPublicShortPipeline } from "./services/pipeline.js";
import { createYouTubeAuthorizationRequest, exchangeYouTubeCode, getIndiaPopularVideos, listRecentYouTubeUploads, youtubeOAuthConfigured } from "./services/youtube.js";

const logger = pino({ level: env.LOG_LEVEL });
const dailyJobs = new Map();
let activeDailyJobId = null;
const jobStateRoot = path.resolve(process.env.JOB_STATE_ROOT || path.join(os.tmpdir(), "ai-media-automation", "job-state"));

async function persistDailyJob(job) {
  await mkdir(jobStateRoot, { recursive: true });
  const target = path.join(jobStateRoot, `${job.jobId}.json`);
  const temporary = path.join(jobStateRoot, `.${job.jobId}.${process.pid}.tmp`);
  await writeFile(temporary, JSON.stringify(job), { mode: 0o600 });
  await rename(temporary, target);
}

async function readPersistedDailyJob(jobId) {
  if (!/^[0-9a-f-]{36}$/i.test(jobId)) return null;
  try {
    return JSON.parse(await readFile(path.join(jobStateRoot, `${jobId}.json`), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function recoverInterruptedJob() {
  const entries = await readdir(jobStateRoot, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const jobId = entry.name.slice(0, -5);
    const job = await readPersistedDailyJob(jobId);
    if (job && ["queued", "running"].includes(job.status)) {
      job.status = "interrupted";
      job.error = "Render restarted while this job was active. Check recent YouTube uploads before retrying.";
      job.finishedAt = new Date().toISOString();
      await persistDailyJob(job);
      return jobId;
    }
  }
  return null;
}
export const app = express();

app.disable("x-powered-by");
app.use(helmet());
app.use(express.json({ limit: "100kb" }));
app.use(pinoHttp({ logger, redact: ["req.headers.authorization", "req.headers.x-automation-token", "req.headers.cookie", "req.url"] }));

function requireAutomationToken(req, res, next) {
  if (!env.AUTOMATION_API_TOKEN) return res.status(503).json({ error: "Automation API is locked until AUTOMATION_API_TOKEN is configured in Render" });
  if (req.get("x-automation-token") !== env.AUTOMATION_API_TOKEN) return res.status(401).json({ error: "Unauthorized" });
  return next();
}

app.get("/health", (_req, res) => {
  res.status(200).json({
    status: "ok",
    service: "ai-media-automation",
    environment: env.NODE_ENV,
    publishingEnabled: env.PUBLISHING_ENABLED
  });
});

app.get("/api/status", (_req, res) => {
  res.json({
    service: "ai-media-automation",
    channelCount: channels.length,
    channelLanguage: channels[0]?.language || null,
    providers: {
      geminiConfigured: Boolean(env.GEMINI_API_KEY),
      groqConfigured: Boolean(env.GROQ_API_KEY),
      youtubeDataConfigured: Boolean(env.YOUTUBE_API_KEY),
      stockFootageConfigured: true,
      stockFootageProvider: "Wikimedia Commons (no API key)",
      youtubeOAuthConfigured: youtubeOAuthConfigured(),
      youtubeRefreshTokenConfigured: Boolean(env.YOUTUBE_REFRESH_TOKEN),
      automationApiTokenConfigured: Boolean(env.AUTOMATION_API_TOKEN)
    },
    capabilities: {
      trendDiscovery: Boolean(env.YOUTUBE_API_KEY),
      scriptGeneration: Boolean(env.GEMINI_API_KEY || env.GROQ_API_KEY),
      videoRendering: true,
      privateDraftPipeline: Boolean(env.GEMINI_API_KEY && env.YOUTUBE_API_KEY && env.YOUTUBE_REFRESH_TOKEN && env.YOUTUBE_CHANNEL_ID && youtubeOAuthConfigured() && !env.PUBLISHING_ENABLED),
      publicShortsPipeline: Boolean(env.GEMINI_API_KEY && env.YOUTUBE_API_KEY && env.YOUTUBE_REFRESH_TOKEN && env.YOUTUBE_CHANNEL_ID && youtubeOAuthConfigured() && env.PUBLISHING_ENABLED),
      scheduledPublishing: Boolean(env.PUBLISHING_ENABLED)
    },
    publishingEnabled: env.PUBLISHING_ENABLED
  });
});

app.get("/api/youtube/recent-uploads/github-actions", async (req, res) => {
  try {
    const { verifyGitHubActionsToken } = await import("./services/github-oidc.js");
    await verifyGitHubActionsToken(req.get("authorization"));
    const result = await listRecentYouTubeUploads(10);
    return res.json(result);
  } catch (error) {
    logger.warn({ message: error.message }, "Recent YouTube upload verification failed");
    return res.status(502).json({ error: "Recent YouTube upload verification failed", detail: error.message });
  }
});

app.get("/api/channels", (_req, res) => {
  res.status(200).json({
    channels: channels.map(({ id, displayName, language, market, timezone, enabled, requiresHumanApproval }) => ({
      id, displayName, language, market, timezone, enabled, requiresHumanApproval
    }))
  });
});

app.get("/api/trends/india", requireAutomationToken, async (_req, res) => {
  try {
    const videos = await getIndiaPopularVideos();
    return res.json({ region: "IN", source: "YouTube mostPopular chart", count: videos.length, videos, note: "Popularity signals are discovery leads, not proof of factual claims or permission to reuse footage." });
  } catch (error) {
    logger.warn({ message: error.message }, "Trend discovery failed");
    return res.status(502).json({ error: "Trend discovery failed", detail: error.message });
  }
});

app.post("/api/research/daily", requireAutomationToken, async (_req, res) => {
  try {
    const videos = await getIndiaPopularVideos();
    const leads = videos
      .filter((video) => video.title && video.url)
      .sort((a, b) => b.views - a.views)
      .slice(0, 3)
      .map((video) => ({ topicLead: video.title, sourceVideoUrl: video.url, channel: video.channelTitle, views: video.views }));
    if (leads.length < 1) return res.status(502).json({ error: "No India popularity signals were returned" });
    const result = await generateShortScripts(leads, 5);
    return res.json({
      date: new Date().toISOString().slice(0, 10),
      region: "IN",
      discoveredTopicLeads: leads,
      ...result,
      language: "hi",
      channelId: "hindi-lab",
      requiresHumanApproval: true,
      publishingEnabled: false,
      note: "These are research leads and AI-generated drafts, not verified news or finished videos. Fact-check every claim and independently verify all asset rights before use."
    });
  } catch (error) {
    logger.warn({ message: error.message }, "Daily research failed");
    return res.status(502).json({ error: "Daily research failed", detail: error.message });
  }
});

app.post("/api/scripts/generate", requireAutomationToken, async (req, res) => {
  try {
    const topics = req.body?.topics;
    const count = req.body?.count ?? 5;
    const result = await generateShortScripts(topics, count);
    return res.json({ ...result, language: "hi", channelId: "hindi-lab", requiresHumanApproval: true, publishingEnabled: false });
  } catch (error) {
    logger.warn({ message: error.message }, "Script generation failed");
    return res.status(502).json({ error: "Script generation failed", detail: error.message });
  }
});

app.get("/auth/youtube", (_req, res) => {
  try {
    const request = createYouTubeAuthorizationRequest();
    res.cookie("youtube_oauth_state", request.state, {
      httpOnly: true, secure: true, sameSite: "lax", maxAge: 10 * 60 * 1000,
      path: "/auth/youtube/callback"
    });
    return res.redirect(302, request.url);
  } catch (error) {
    return res.status(503).json({ error: error.message });
  }
});

app.get("/auth/youtube/callback", async (req, res) => {
  if (req.query.error) return res.status(400).send("YouTube authorization was not completed. You can close this page.");
  if (typeof req.query.code !== "string" || typeof req.query.state !== "string") {
    return res.status(400).send("Missing OAuth authorization code or state.");
  }
  try {
    const cookieHeader = req.headers.cookie || "";
    const cookieState = cookieHeader.split(";").map((part) => part.trim()).find((part) => part.startsWith("youtube_oauth_state="))?.slice("youtube_oauth_state=".length);
    res.clearCookie("youtube_oauth_state", { httpOnly: true, secure: true, sameSite: "lax", path: "/auth/youtube/callback" });
    const result = await exchangeYouTubeCode(req.query.code, req.query.state, cookieState ? decodeURIComponent(cookieState) : null);
    logger.info({ channelId: result.channel.id }, "YouTube channel OAuth verified");
    res.set("Cache-Control", "no-store");
    res.set("Referrer-Policy", "no-referrer");
    return res.json({
      connected: true,
      channel: result.channel,
      refreshToken: result.refreshToken,
      refreshTokenAlreadyConfigured: result.refreshTokenAlreadyConfigured,
      instruction: result.refreshToken
        ? "Copy refreshToken directly into the Render YOUTUBE_REFRESH_TOKEN environment variable. Never send it in chat or commit it to GitHub. Then redeploy."
        : "No new refresh token was returned. If the existing token is already configured, you can close this page; otherwise revoke the app grant and repeat OAuth consent."
    });
  } catch (error) {
    logger.warn({ message: error.message }, "YouTube OAuth callback failed");
    return res.status(400).send("YouTube connection failed: " + error.message);
  }
});

async function startDailyJob(req, res, privacyStatus = "private") {
  const count = req.body?.count ?? 5;
  const allowedCategories = ["romantic", "information", "ai", "kids", "random"];
  const categories = Array.isArray(req.body?.categories) ? req.body.categories.slice(0, 5) : [];
  if (categories.some((c) => !allowedCategories.includes(c))) {
    return res.status(400).json({ error: "categories must be from romantic, information, ai, kids, random" });
  }
  if (!Number.isInteger(count) || count < 1 || count > 5) {
    return res.status(400).json({ error: "count must be an integer between 1 and 5" });
  }
  const required = ["GEMINI_API_KEY", "YOUTUBE_API_KEY", "YOUTUBE_CLIENT_ID", "YOUTUBE_CLIENT_SECRET", "YOUTUBE_REDIRECT_URI", "YOUTUBE_REFRESH_TOKEN", "YOUTUBE_CHANNEL_ID"];
  const missing = required.filter((key) => !env[key]);
  if (privacyStatus === "private" && env.PUBLISHING_ENABLED) return res.status(409).json({ error: "Private-draft pipeline is locked while public publishing is enabled." });
  if (privacyStatus === "public" && !env.PUBLISHING_ENABLED) return res.status(409).json({ error: "Public publishing is disabled. Enable it only after verifying YouTube channel and content safeguards." });
  if (missing.length) return res.status(503).json({ error: "Pipeline credentials are incomplete.", missing });
  if (activeDailyJobId) return res.status(409).json({ error: "A daily pipeline is already running.", jobId: activeDailyJobId });
  const interruptedJobId = await recoverInterruptedJob();
  if (interruptedJobId) return res.status(409).json({ error: "A previous pipeline was interrupted. Verify recent YouTube uploads before retrying.", jobId: interruptedJobId });
  const jobId = randomUUID();
  const job = { jobId, status: "queued", createdAt: new Date().toISOString(), requestedCount: count };
  try {
    await persistDailyJob(job);
  } catch (error) {
    logger.error({ message: error.message }, "Could not persist daily job state");
    return res.status(500).json({ error: "Could not persist job state; no pipeline was started." });
  }
  dailyJobs.set(jobId, job);
  activeDailyJobId = jobId;
  res.status(202).json({ ...job, statusUrl: `/api/jobs/daily-${privacyStatus === "public" ? "public-shorts" : "private-drafts"}/${jobId}` });
  setImmediate(async () => {
    job.status = "running";
    job.startedAt = new Date().toISOString();
    try {
      await persistDailyJob(job);
      const result = privacyStatus === "public"
        ? await runDailyPublicShortPipeline({ count, categories })
        : await runDailyPrivateDraftPipeline({ count, categories });
      job.result = result;
      const uploadedCount = privacyStatus === "public" ? result.uploadedPublicCount : result.uploadedPrivateCount;
      job.status = uploadedCount === count && result.failedCount === 0 ? "succeeded" : "partial";
      job.finishedAt = new Date().toISOString();
      await persistDailyJob(job);
      logger.info({ jobId, privacyStatus, uploadedPrivateCount: result.uploadedPrivateCount, uploadedPublicCount: result.uploadedPublicCount, failedCount: result.failedCount }, "Daily Shorts pipeline finished");
    } catch (error) {
      job.status = "failed";
      job.error = String(error?.message || "Pipeline failed").slice(0, 500);
      job.finishedAt = new Date().toISOString();
      await persistDailyJob(job);
      logger.error({ jobId, message: job.error }, "Daily private-draft pipeline failed");
    } finally {
      if (activeDailyJobId === jobId) activeDailyJobId = null;
      while (dailyJobs.size > 25) {
        const oldest = dailyJobs.keys().next().value;
        if (oldest === activeDailyJobId) break;
        dailyJobs.delete(oldest);
      }
    }
  });
}

app.post("/api/jobs/daily-private-drafts", requireAutomationToken, (req, res) => startDailyJob(req, res, "private"));
app.post("/api/jobs/daily-public-shorts", requireAutomationToken, (req, res) => startDailyJob(req, res, "public"));

app.post("/api/jobs/daily-private-drafts/github-actions", async (req, res) => {
  try {
    const { verifyGitHubActionsToken } = await import("./services/github-oidc.js");
    await verifyGitHubActionsToken(req.get("authorization"));
  } catch (error) {
    logger.warn({ message: error.message }, "GitHub Actions authorization rejected");
    return res.status(401).json({ error: "Unauthorized GitHub Actions request" });
  }
  return startDailyJob(req, res, "private");
});


app.post("/api/jobs/daily-public-shorts/github-actions", async (req, res) => {
  try {
    const { verifyGitHubActionsToken } = await import("./services/github-oidc.js");
    await verifyGitHubActionsToken(req.get("authorization"));
  } catch (error) {
    logger.warn({ message: error.message }, "GitHub Actions public Shorts authorization rejected");
    return res.status(401).json({ error: "Unauthorized GitHub Actions request" });
  }
  return startDailyJob(req, res, "public");
});

async function readDailyPrivateDraftJob(req, res) {
  let job = dailyJobs.get(req.params.jobId);
  if (!job) {
    job = await readPersistedDailyJob(req.params.jobId);
    if (job && ["queued", "running"].includes(job.status)) {
      job.status = "interrupted";
      job.error = "Render restarted while this job was active. Check recent YouTube uploads before retrying.";
      job.finishedAt = new Date().toISOString();
      await persistDailyJob(job);
    }
  }
  if (!job) return res.status(404).json({ error: "Job not found in this service instance." });
  return res.json(job);
}

app.get("/api/jobs/daily-private-drafts/:jobId", requireAutomationToken, readDailyPrivateDraftJob);

app.get("/api/jobs/daily-public-shorts/:jobId", requireAutomationToken, readDailyPrivateDraftJob);

app.get("/api/jobs/daily-private-drafts/:jobId/github-actions", async (req, res) => {
  try {
    const { verifyGitHubActionsToken } = await import("./services/github-oidc.js");
    await verifyGitHubActionsToken(req.get("authorization"));
  } catch (error) {
    logger.warn({ message: error.message }, "GitHub Actions status authorization rejected");
    return res.status(401).json({ error: "Unauthorized GitHub Actions request" });
  }
  return readDailyPrivateDraftJob(req, res);
});

app.get("/api/jobs/daily-public-shorts/:jobId/github-actions", async (req, res) => {
  try {
    const { verifyGitHubActionsToken } = await import("./services/github-oidc.js");
    await verifyGitHubActionsToken(req.get("authorization"));
  } catch (error) {
    logger.warn({ message: error.message }, "GitHub Actions public Shorts status authorization rejected");
    return res.status(401).json({ error: "Unauthorized GitHub Actions request" });
  }
  return readDailyPrivateDraftJob(req, res);
});

app.post("/api/rights/check", (req, res) => {
  const destination = typeof req.body?.destination === "string" ? req.body.destination : "youtube";
  if (!["youtube", "instagram", "tiktok"].includes(destination)) {
    return res.status(400).json({ error: "Unsupported destination" });
  }
  const result = evaluateAssetRights(req.body?.asset, { destination });
  return res.status(200).json(result);
});

app.use((err, _req, res, _next) => {
  logger.error({ err }, "Unhandled request error");
  res.status(500).json({ error: "Internal server error" });
});

export default app;
