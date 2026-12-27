import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { openAsBlob } from "node:fs";
import { stat } from "node:fs/promises";
import { env } from "../config/env.js";

const GOOGLE_AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";
const YOUTUBE_API = "https://www.googleapis.com/youtube/v3";
const YOUTUBE_UPLOAD_API = "https://www.googleapis.com/upload/youtube/v3";

function oauthConfigured() {
  return Boolean(env.YOUTUBE_CLIENT_ID && env.YOUTUBE_CLIENT_SECRET && env.YOUTUBE_REDIRECT_URI);
}

function sign(value) {
  return createHmac("sha256", env.YOUTUBE_CLIENT_SECRET).update(value).digest("base64url");
}

function makeState() {
  const payload = Buffer.from(JSON.stringify({ issuedAt: Date.now(), nonce: randomBytes(18).toString("hex") })).toString("base64url");
  return payload + "." + sign(payload);
}

function validState(state) {
  if (typeof state !== "string") return false;
  const [payload, signature, extra] = state.split(".");
  if (!payload || !signature || extra) return false;
  const expected = Buffer.from(sign(payload));
  const received = Buffer.from(signature);
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) return false;
  try {
    const decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return Number.isFinite(decoded.issuedAt) && Date.now() - decoded.issuedAt < 10 * 60 * 1000 && Date.now() >= decoded.issuedAt;
  } catch {
    return false;
  }
}

export function youtubeOAuthConfigured() {
  return oauthConfigured();
}

export function createYouTubeAuthorizationRequest() {
  if (!oauthConfigured()) throw new Error("YouTube OAuth client settings are incomplete");
  const state = makeState();
  const url = new URL(GOOGLE_AUTH);
  url.search = new URLSearchParams({
    client_id: env.YOUTUBE_CLIENT_ID,
    redirect_uri: env.YOUTUBE_REDIRECT_URI,
    response_type: "code",
    scope: "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly",
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state
  }).toString();
  return { url: url.toString(), state };
}

export async function exchangeYouTubeCode(code, state, cookieState) {
  if (!oauthConfigured()) throw new Error("YouTube OAuth client settings are incomplete");
  if (!validState(state) || typeof cookieState !== "string" || cookieState !== state) {
    throw new Error("OAuth state validation failed; restart the connection flow");
  }
  const response = await fetch(GOOGLE_TOKEN, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: env.YOUTUBE_CLIENT_ID,
      client_secret: env.YOUTUBE_CLIENT_SECRET,
      redirect_uri: env.YOUTUBE_REDIRECT_URI,
      grant_type: "authorization_code"
    }),
    signal: AbortSignal.timeout(20000)
  });
  const tokens = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(tokens.error_description || tokens.error || "Google OAuth token exchange failed");
  const channelResponse = await fetch(`${YOUTUBE_API}/channels?part=snippet&mine=true`, {
    headers: { authorization: `Bearer ${tokens.access_token}` },
    signal: AbortSignal.timeout(15000)
  });
  const channelData = await channelResponse.json().catch(() => ({}));
  if (!channelResponse.ok) throw new Error(channelData.error?.message || "Could not verify the authorized YouTube channel");
  const channel = channelData.items?.[0];
  if (!channel) throw new Error("Google account authorized successfully, but no YouTube channel was found");
  return {
    channel: { id: channel.id, title: channel.snippet?.title || "YouTube channel" },
    refreshToken: tokens.refresh_token || null,
    refreshTokenAlreadyConfigured: Boolean(env.YOUTUBE_REFRESH_TOKEN),
    expiresIn: tokens.expires_in
  };
}

export async function getIndiaPopularVideos() {
  if (!env.YOUTUBE_API_KEY) throw new Error("YOUTUBE_API_KEY is not configured");
  const url = new URL(YOUTUBE_API + "/videos");
  url.search = new URLSearchParams({
    part: "snippet,statistics",
    chart: "mostPopular",
    regionCode: "IN",
    maxResults: "25",
    key: env.YOUTUBE_API_KEY
  }).toString();
  const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error?.message || `YouTube trends request failed (${response.status})`);
  return (data.items || []).map((item) => ({
    videoId: item.id,
    title: item.snippet?.title || "",
    channelTitle: item.snippet?.channelTitle || "",
    categoryId: item.snippet?.categoryId || "",
    publishedAt: item.snippet?.publishedAt || null,
    views: Number(item.statistics?.viewCount || 0),
    url: `https://www.youtube.com/watch?v=${encodeURIComponent(item.id)}`
  }));
}

export async function refreshYouTubeAccessToken() {
  if (!oauthConfigured() || !env.YOUTUBE_REFRESH_TOKEN) throw new Error("YouTube OAuth refresh token is not configured");
  const response = await fetch(GOOGLE_TOKEN, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.YOUTUBE_CLIENT_ID,
      client_secret: env.YOUTUBE_CLIENT_SECRET,
      refresh_token: env.YOUTUBE_REFRESH_TOKEN,
      grant_type: "refresh_token"
    }),
    signal: AbortSignal.timeout(20000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error_description || data.error || "YouTube token refresh failed");
  return data.access_token;
}


export async function uploadYouTubeVideo({
  filePath,
  title,
  description = "",
  tags = [],
  privacyStatus = "private",
  publishAt = null,
  madeForKids = false,
  syntheticMedia = false
}) {

  if (!filePath || typeof title !== "string" || !title.trim()) {
    throw new Error("A video file path and non-empty title are required");
  }
  if (!["private", "unlisted", "public"].includes(privacyStatus)) {
    throw new Error("Unsupported YouTube privacy status");
  }
  if (publishAt && (privacyStatus !== "private" || !env.PUBLISHING_ENABLED)) {
    throw new Error("Scheduled public releases require publishing to be enabled and privacyStatus=private");
  }
  if (privacyStatus === "public" && (!env.PUBLISHING_ENABLED)) {
    throw new Error("Public publishing is disabled by configuration");
  }
  if (publishAt) {
    const scheduledTime = Date.parse(publishAt);
    if (!Number.isFinite(scheduledTime) || scheduledTime < Date.now() + 15 * 60 * 1000) {
      throw new Error("publishAt must be at least 15 minutes in the future");
    }
  }
  if (!Array.isArray(tags) || tags.some((tag) => typeof tag !== "string" || tag.length > 100)) {
    throw new Error("Video tags must be an array of strings no longer than 100 characters");
  }
  const details = await stat(filePath);
  if (!details.isFile() || details.size < 1024) throw new Error("Rendered video file is missing or too small");
  const video = await openAsBlob(filePath, { type: "video/mp4" });
  const accessToken = await refreshYouTubeAccessToken();
  const metadata = {
    snippet: {
      title: title.trim().slice(0, 100),
      description: String(description).slice(0, 5000),
      tags: tags.slice(0, 30),
      categoryId: "27"
    },
    status: {
      privacyStatus,
      ...(publishAt ? { publishAt: new Date(publishAt).toISOString() } : {}),
      selfDeclaredMadeForKids: madeForKids === true,
      ...(syntheticMedia ? { containsSyntheticMedia: true } : {})
    }
  };
  const init = await fetch(`${YOUTUBE_UPLOAD_API}/videos?uploadType=resumable&part=snippet,status`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json; charset=UTF-8",
      "x-upload-content-type": "video/mp4",
      "x-upload-content-length": String(video.size)
    },
    body: JSON.stringify(metadata),
    signal: AbortSignal.timeout(30000)
  });
  if (!init.ok) {
    const data = await init.json().catch(() => ({}));
    throw new Error(data.error?.message || `YouTube upload initialization failed (${init.status})`);
  }
  const uploadUrl = init.headers.get("location");
  if (!uploadUrl) throw new Error("YouTube did not return a resumable upload session");
  let response;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      response = await fetch(uploadUrl, {
        method: "PUT",
        headers: {
          "content-type": "video/mp4"
        },
        body: video,
        signal: AbortSignal.timeout(180000)
      });
      if (response.ok) break;
      if (![500, 502, 503, 504].includes(response.status) || attempt === 2) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error?.message || `YouTube video upload failed (${response.status})`);
      }
    } catch (error) {
      if (attempt === 2 || error.message.startsWith("YouTube video upload failed")) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000 * (2 ** attempt)));
  }
  const uploaded = await response.json().catch(() => ({}));
  if (!uploaded.id) throw new Error("YouTube upload completed without returning a video ID");
  return {
    videoId: uploaded.id,
    url: `https://www.youtube.com/shorts/${uploaded.id}`,
    privacyStatus: uploaded.status?.privacyStatus || privacyStatus,
    publishAt: uploaded.status?.publishAt || (publishAt ? new Date(publishAt).toISOString() : null),
    uploadedAt: new Date().toISOString()
  };
}


export async function getYouTubeAuthorizedChannel() {
  const accessToken = await refreshYouTubeAccessToken();
  const response = await fetch(`${YOUTUBE_API}/channels?part=id,snippet&mine=true`, {
    headers: { authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(20000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error?.message || "Could not verify the authorized YouTube channel");
  const channel = data.items?.[0];
  if (!channel?.id) throw new Error("The authorized Google account has no YouTube channel");
  return { id: channel.id, title: channel.snippet?.title || "YouTube channel" };
}


export async function listRecentYouTubeUploads(maxResults = 10) {
  const accessToken = await refreshYouTubeAccessToken();
  const headers = { authorization: `Bearer ${accessToken}` };
  const channelResponse = await fetch(`${YOUTUBE_API}/channels?part=id,snippet,contentDetails&mine=true`, {
    headers,
    signal: AbortSignal.timeout(20000)
  });
  const channelData = await channelResponse.json().catch(() => ({}));
  if (!channelResponse.ok) throw new Error(channelData.error?.message || "Could not read the authorized YouTube channel");
  const channel = channelData.items?.[0];
  if (!channel?.id) throw new Error("The authorized Google account has no YouTube channel");
  if (channel.id !== env.YOUTUBE_CHANNEL_ID) throw new Error("The authorized YouTube channel does not match YOUTUBE_CHANNEL_ID");
  const uploadsPlaylistId = channel.contentDetails?.relatedPlaylists?.uploads;
  if (!uploadsPlaylistId) throw new Error("The channel uploads playlist could not be found");

  const playlistUrl = new URL(`${YOUTUBE_API}/playlistItems`);
  playlistUrl.search = new URLSearchParams({
    part: "snippet,contentDetails",
    playlistId: uploadsPlaylistId,
    maxResults: String(Math.max(1, Math.min(20, Number(maxResults) || 10)))
  }).toString();
  const playlistResponse = await fetch(playlistUrl, { headers, signal: AbortSignal.timeout(20000) });
  const playlistData = await playlistResponse.json().catch(() => ({}));
  if (!playlistResponse.ok) throw new Error(playlistData.error?.message || "Could not read recent YouTube uploads");
  const ids = (playlistData.items || []).map((item) => item.contentDetails?.videoId).filter(Boolean);
  if (!ids.length) return { channel: { id: channel.id, title: channel.snippet?.title || "YouTube channel" }, videos: [] };

  const videosUrl = new URL(`${YOUTUBE_API}/videos`);
  videosUrl.search = new URLSearchParams({ part: "snippet,status", id: ids.join(",") }).toString();
  const videosResponse = await fetch(videosUrl, { headers, signal: AbortSignal.timeout(20000) });
  const videosData = await videosResponse.json().catch(() => ({}));
  if (!videosResponse.ok) throw new Error(videosData.error?.message || "Could not read YouTube video statuses");
  return {
    channel: { id: channel.id, title: channel.snippet?.title || "YouTube channel" },
    videos: (videosData.items || []).map((video) => ({
      id: video.id,
      title: video.snippet?.title || "",
      publishedAt: video.snippet?.publishedAt || null,
      privacyStatus: video.status?.privacyStatus || "unknown",
      url: `https://www.youtube.com/shorts/${video.id}`
    }))
  };
}
