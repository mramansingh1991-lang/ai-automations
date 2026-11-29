import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { env } from "../config/env.js";

const GOOGLE_AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";
const YOUTUBE_API = "https://www.googleapis.com/youtube/v3";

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
