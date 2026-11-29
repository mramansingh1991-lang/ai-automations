import path from "node:path";
import { writeFile } from "node:fs/promises";

const API_BASE = "https://api.coverr.co";
const MAX_CLIPS = 5;
const MAX_DOWNLOAD_BYTES = 80 * 1024 * 1024;

async function apiRequest(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { "x-api-key": process.env.COVERR_API_KEY, ...(options.headers || {}) },
    signal: options.signal || AbortSignal.timeout(30000)
  });
  if (!response.ok) {
    const detail = (await response.text().catch(() => "")).slice(0, 300);
    throw new Error(`Coverr API request failed (${response.status}): ${detail || response.statusText}`);
  }
  return response;
}

function validDownloadUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "storage.coverr.co";
  } catch {
    return false;
  }
}

async function searchClip(query, usedIds) {
  const url = new URL(API_BASE + "/videos");
  url.search = new URLSearchParams({
    query: query.slice(0, 100),
    page: "0",
    page_size: "8",
    sort: "popular",
    filter: "is_premium:false,-is_ai_generated:true",
    urls: "true"
  }).toString();
  const response = await apiRequest(url);
  const data = await response.json();
  const hits = Array.isArray(data.hits) ? data.hits : [];
  const hit = hits.find((item) =>
    item?.id &&
    !usedIds.has(item.id) &&
    item.is_ai_generated !== true &&
    item.is_premium !== true &&
    Number(item.duration) >= 3 &&
    validDownloadUrl(item.urls?.mp4_download || item.urls?.mp4)
  );
  if (!hit) throw new Error(`No suitable real stock footage found for scene: ${query}`);
  return hit;
}

async function downloadClip(hit, outputPath) {
  const url = hit.urls.mp4_download || hit.urls.mp4;
  const response = await fetch(url, { signal: AbortSignal.timeout(90000) });
  if (!response.ok) throw new Error(`Coverr video download failed (${response.status})`);
  const declaredLength = Number(response.headers.get("content-length") || 0);
  if (declaredLength > MAX_DOWNLOAD_BYTES) throw new Error("Coverr clip exceeds the 80 MB safety limit");
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length < 10000 || bytes.length > MAX_DOWNLOAD_BYTES) {
    throw new Error("Coverr returned an empty or oversized video file");
  }
  await writeFile(outputPath, bytes, { flag: "wx" });

  // Coverr asks API clients to record a download after fetching a clip locally.
  const tracked = await apiRequest(`${API_BASE}/videos/${encodeURIComponent(hit.id)}/stats/downloads`, { method: "PATCH" });
  if (tracked.status !== 204 && !tracked.ok) throw new Error("Coverr download tracking failed");

  return {
    path: outputPath,
    id: hit.id,
    title: hit.title || hit.description || "Stock video",
    creator: hit.user?.name || hit.creator?.name || "",
    pageUrl: `https://coverr.co/videos/${hit.id}`,
    duration: Number(hit.duration),
    source: "Coverr",
    isAiGenerated: false
  };
}

export async function fetchCoverrSceneClips(visualPlan, workspace) {
  if (!process.env.COVERR_API_KEY) {
    throw new Error("COVERR_API_KEY is required. Add a free Coverr API key in Render Environment.");
  }
  if (!Array.isArray(visualPlan) || visualPlan.length !== MAX_CLIPS) {
    throw new Error(`Exactly ${MAX_CLIPS} scene searches are required for a footage-based Short`);
  }
  const usedIds = new Set();
  const clips = [];
  for (let index = 0; index < visualPlan.length; index += 1) {
    const scene = visualPlan[index];
    if (!scene || typeof scene.query !== "string" || scene.query.trim().length < 3) {
      throw new Error(`Visual scene ${index + 1} has no usable footage search query`);
    }
    const hit = await searchClip(scene.query.trim(), usedIds);
    usedIds.add(hit.id);
    const outputPath = path.join(workspace, `scene-${index + 1}.mp4`);
    const clip = await downloadClip(hit, outputPath);
    clips.push({ ...clip, caption: typeof scene.caption === "string" ? scene.caption : "" });
  }
  return clips;
}
