import path from "node:path";
import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { rm } from "node:fs/promises";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

const API_URL = "https://commons.wikimedia.org/w/api.php";
const MAX_CLIPS = 5;
const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;
const USER_AGENT = "AIMediaAutomation/1.0 (automated video production; Wikimedia Commons API client)";

function plainText(value = "") {
  return String(value).replace(/<[^>]*>/g, " ").replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&").replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_match, code) => String.fromCodePoint(Number(code)))
    .replace(/\s+/g, " ").trim();
}

export function isReusableCommonsLicense(label) {
  const value = plainText(label).toLowerCase().replace(/\s+/g, " ").trim();
  if (!value || /non.?commercial|\bnc\b|no.?derivatives|\bnd\b/.test(value)) return false;
  if (/\bcc0\b/.test(value) || /public domain/.test(value)) return true;
  return /^cc by(?:\s|$)/i.test(value);
}

function safeMediaUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      (url.hostname === "upload.wikimedia.org" || url.hostname.endsWith(".wikimedia.org") ||
       url.hostname === "upload.wikimediausercontent.org" || url.hostname.endsWith(".wikimediausercontent.org"));
  } catch { return false; }
}

function searchVariants(query) {
  const clean = query.replace(/[()"]/g, " ").replace(/\s+/g, " ").trim();
  const lower = clean.toLowerCase();
  const variants = [clean];

  // Search the scene, then two short topic terms, then a broad fallback.
  if (/airplane|aircraft|plane|cockpit|flight|runway|pilot/i.test(lower)) {
    variants.push("airplane taking off", "airplane");
  } else if (/phone|scroll|social media|smartphone/i.test(lower)) {
    variants.push("person using smartphone", "mobile phone");
  } else if (/hand|touch|finger|gesture|close[- ]?up/i.test(lower)) {
    variants.push("people holding hands", "hands");
  } else if (/game|gaming|controller|console|playstation/i.test(lower)) {
    variants.push("people playing video games", "video game");
  } else if (/cinema|movie|film|theater|screen|teaser/i.test(lower)) {
    variants.push("cinema", "movie theater");
  } else if (/couple|romantic|love|date|family/i.test(lower)) {
    variants.push("people walking together", "couple");
  } else if (/night|marquee|concert|event/i.test(lower)) {
    variants.push("city at night", "night");
  } else if (/sunset|sunrise|rooftop|skyline|evening|dusk/i.test(lower)) {
    variants.push("sunset time lapse", "sky");
  } else if (/nature|forest|tree|landscape|mountain/i.test(lower)) {
    variants.push("nature time lapse", "forest");
  } else if (/traffic|street|road|city|urban/i.test(lower)) {
    variants.push("city street", "traffic");
  } else if (/looking|sky|person|man|woman|actor|celebrity|scene/i.test(lower)) {
    variants.push("people walking outdoors", "people");
  }

  variants.push("people");
  return [...new Set(variants)].filter((item) => item.length >= 3).slice(0, 4);
}
const searchCache = new Map();
let lastSearchAt = 0;

async function fetchSearchPages(params, variant, failures) {
  const cacheKey = params.toString();
  if (searchCache.has(cacheKey)) return searchCache.get(cacheKey);

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const throttleMs = Math.max(0, 1500 - (Date.now() - lastSearchAt));
    if (throttleMs) await new Promise((resolve) => setTimeout(resolve, throttleMs));
    lastSearchAt = Date.now();

    let response;
    try {
      response = await fetch(`${API_URL}?${params}`, {
        headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
        signal: AbortSignal.timeout(12000)
      });
    } catch (error) {
      failures.push(`${variant}: ${String(error?.message || error).slice(0, 100)}`);
      if (attempt === 2) return [];
      await new Promise((resolve) => setTimeout(resolve, [1500, 3500, 7000][attempt]));
      continue;
    }

    if (response.status === 429 || [500, 502, 503, 504].includes(response.status)) {
      const retryAfter = Number(response.headers.get("retry-after") || 0);
      await response.body?.cancel().catch(() => {});
      if (attempt === 2) {
        failures.push(`${variant}: HTTP ${response.status} after retries`);
        return [];
      }
      const backoff = retryAfter > 0
        ? Math.min(retryAfter * 1000, 15000)
        : [2000, 5000, 10000][attempt];
      await new Promise((resolve) => setTimeout(resolve, backoff));
      continue;
    }

    if (!response.ok) {
      failures.push(`${variant}: HTTP ${response.status}`);
      return [];
    }

    const data = await response.json();
    const rawPages = data.query?.pages;
    const pages = Array.isArray(rawPages) ? rawPages : rawPages && typeof rawPages === "object" ? Object.values(rawPages) : [];
    searchCache.set(cacheKey, pages);
    return pages;
  }
  return [];
}
async function searchScene(query, usedTitles) {
  const failures = [];
  for (const variant of searchVariants(query)) {
    const params = new URLSearchParams({
      action: "query",
      generator: "search",
      gsrsearch: `filetype:video ${variant.slice(0, 100)}`,
      gsrnamespace: "6",
      gsrlimit: "50",
      prop: "imageinfo",
      iiprop: "url|mime|size|extmetadata",
      iiurlwidth: "720",
      format: "json",
      formatversion: "2"
    });
    const pages = await fetchSearchPages(params, variant, failures);
    for (const page of pages) {
      const info = page.imageinfo?.[0];
      const metadata = info?.extmetadata || {};
      const license = plainText(metadata.LicenseShortName?.value);
      const duration = Number(info?.duration || 0);
      if (!info || !String(info.mime || "").startsWith("video/") ||
          !safeMediaUrl(info.url) || Number(info.size) > MAX_DOWNLOAD_BYTES ||
          duration < 3 || usedTitles.has(page.title) ||
          !isReusableCommonsLicense(license)) continue;
      const licenseUrl = plainText(metadata.LicenseUrl?.value);
      const pageUrl = info.descriptionurl;
      if (!pageUrl || !/^https:\/\/commons\.wikimedia\.org\/wiki\/File:/i.test(pageUrl)) continue;
      return {
        title: plainText(page.title.replace(/^File:/, "")),
        creator: plainText(metadata.Artist?.value || metadata.Credit?.value || ""),
        license,
        licenseUrl: /^https:\/\//i.test(licenseUrl) ? licenseUrl : "",
        pageUrl,
        url: info.url,
        mime: info.mime,
        duration,
        size: Number(info.size) || 0
      };
    }
    failures.push(`${variant}: no qualifying files among ${pages.length} results`);
  }
  throw new Error(`No suitable openly licensed moving footage found on Wikimedia Commons for: ${query}. Tried: ${failures.join("; ")}`);
}

async function streamResponseToFile(response, outputPath, minBytes, label) {
  if (!response.body) throw new Error(label + " response had no body");
  let received = 0;
  const sizeLimit = new Transform({
    transform(chunk, _encoding, callback) {
      received += chunk.length;
      if (received > MAX_DOWNLOAD_BYTES) {
        callback(new Error(label + " exceeds the 25 MB download limit"));
        return;
      }
      callback(null, chunk);
    }
  });
  try {
    await pipeline(Readable.fromWeb(response.body), sizeLimit, createWriteStream(outputPath, { flags: "wx" }));
  } catch (error) {
    await rm(outputPath, { force: true }).catch(() => {});
    throw error;
  }
  if (received < minBytes) {
    await rm(outputPath, { force: true }).catch(() => {});
    throw new Error(label + " is empty or too small");
  }
  return received;
}

async function downloadClip(asset, outputPath) {
  let response;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    response = await fetch(asset.url, {
      headers: { "User-Agent": USER_AGENT, Accept: "*/*" },
      signal: AbortSignal.timeout(90000)
    });
    if (response.ok) break;
    const status = response.status;
    const retryAfter = Number(response.headers.get("retry-after") || 0);
    await response.body?.cancel().catch(() => {});
    if (![429, 500, 502, 503, 504].includes(status) || attempt === 3) {
      throw new Error(`Wikimedia Commons video download failed (${status})`);
    }
    const waitMs = retryAfter > 0
      ? Math.min(retryAfter * 1000, 30000)
      : [2000, 5000, 12000][attempt];
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
  if (!response?.ok) throw new Error("Wikimedia Commons video download failed after retries");
  const declaredLength = Number(response.headers.get("content-length") || 0);
  if (declaredLength > MAX_DOWNLOAD_BYTES) throw new Error("Commons video exceeds the 25 MB safety limit");
  await streamResponseToFile(response, outputPath, 10000, "Commons video");
  return {
    path: outputPath,
    title: asset.title,
    creator: asset.creator,
    pageUrl: asset.pageUrl,
    source: "Wikimedia Commons",
    license: asset.license,
    licenseUrl: asset.licenseUrl,
    duration: asset.duration
  };
}

async function searchImageScene(query, usedTitles) {
  const failures = [];
  for (const variant of searchVariants(query)) {
    const params = new URLSearchParams({
      action: "query", generator: "search", gsrsearch: variant.slice(0, 100),
      gsrnamespace: "6", gsrlimit: "50", prop: "imageinfo",
      iiprop: "url|mime|size|extmetadata", iiurlwidth: "1080",
      format: "json", formatversion: "2"
    });
    const pages = await fetchSearchPages(params, variant, failures);
    for (const page of pages) {
      const info = page.imageinfo?.[0];
      const metadata = info?.extmetadata || {};
      const license = plainText(metadata.LicenseShortName?.value);
      if (!info || !["image/jpeg", "image/png", "image/webp"].includes(String(info.mime).toLowerCase()) ||
          !safeMediaUrl(info.url) || Number(info.size) > MAX_DOWNLOAD_BYTES ||
          Number(info.width) < 480 || Number(info.height) < 480 ||
          usedTitles.has(page.title) || !isReusableCommonsLicense(license)) continue;
      const pageUrl = info.descriptionurl;
      if (!pageUrl || !/^https:\/\/commons\.wikimedia\.org\/wiki\/File:/i.test(pageUrl)) continue;
      return {
        title: plainText(page.title.replace(/^File:/, "")),
        creator: plainText(metadata.Artist?.value || metadata.Credit?.value || ""),
        license, licenseUrl: /^https:\/\//i.test(plainText(metadata.LicenseUrl?.value)) ? plainText(metadata.LicenseUrl?.value) : "",
        pageUrl, url: info.url, mime: info.mime, size: Number(info.size) || 0
      };
    }
    failures.push(`${variant}: no reusable image among ${pages.length} results`);
  }
  throw new Error(`No reusable still image found for scene: ${query}. Tried: ${failures.join("; ")}`);
}

async function downloadImage(asset, outputPath) {
  const response = await fetch(asset.url, {
    headers: { "User-Agent": USER_AGENT, Accept: "image/*" },
    signal: AbortSignal.timeout(60000)
  });
  if (!response.ok) throw new Error(`Wikimedia image download failed (${response.status})`);
  const declaredLength = Number(response.headers.get("content-length") || 0);
  if (declaredLength > MAX_DOWNLOAD_BYTES) throw new Error("Commons image exceeds the 25 MB safety limit");
  await streamResponseToFile(response, outputPath, 1000, "Commons image");
}

function createMotionClip(imagePath, outputPath) {
  return new Promise((resolve, reject) => {
    const args = [
      "-hide_banner", "-loglevel", "error", "-y",
      "-threads", "1", "-loop", "1", "-framerate", "24", "-i", imagePath,
      "-t", "5",
      "-vf", "scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,zoompan=z='min(zoom+0.001,1.06)':d=120:s=720x1280:fps=24,format=yuv420p",
      "-an", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "25", "-threads", "1",
      "-pix_fmt", "yuv420p", "-movflags", "+faststart", outputPath
    ];
    const child = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr = (stderr + chunk.toString()).slice(-4000); });
    child.once("error", (error) => reject(new Error(`FFmpeg image animation could not start: ${error.message}`)));
    child.once("close", (code) => code === 0 ? resolve() : reject(new Error(`FFmpeg image animation failed (${code}): ${stderr.slice(-1200)}`)));
  });
}

export async function fetchCommonsSceneClips(visualPlan, workspace) {
  if (!Array.isArray(visualPlan) || visualPlan.length !== MAX_CLIPS) {
    throw new Error(`Exactly ${MAX_CLIPS} scene searches are required for a footage-based Short`);
  }
  const usedTitles = new Set();
  const clips = [];
  for (let index = 0; index < visualPlan.length; index += 1) {
    const scene = visualPlan[index];
    if (!scene || typeof scene.query !== "string" || scene.query.trim().length < 3) {
      throw new Error(`Visual scene ${index + 1} has no usable footage search query`);
    }
    let clip;
    try {
      const asset = await searchScene(scene.query.trim(), usedTitles);
      usedTitles.add(`File:${asset.title}`);
      const extension = asset.mime === "video/mp4" ? "mp4" : asset.mime === "video/ogg" ? "ogv" : "webm";
      const outputPath = path.join(workspace, `scene-${index + 1}.${extension}`);
      clip = await downloadClip(asset, outputPath);
      clip.mediaType = "video";
    } catch (videoError) {
      const asset = await searchImageScene(scene.query.trim(), usedTitles);
      usedTitles.add(`File:${asset.title}`);
      const imageExtension = asset.mime === "image/png" ? "png" : asset.mime === "image/webp" ? "webp" : "jpg";
      const imagePath = path.join(workspace, `scene-${index + 1}-source.${imageExtension}`);
      await downloadImage(asset, imagePath);
      const outputPath = path.join(workspace, `scene-${index + 1}-motion.mp4`);
      await createMotionClip(imagePath, outputPath);
      clip = {
        path: outputPath, title: asset.title, creator: asset.creator, pageUrl: asset.pageUrl,
        source: "Wikimedia Commons image animated with pan/zoom", license: asset.license,
        licenseUrl: asset.licenseUrl, duration: 5, mediaType: "image-animated",
        originalVideoSearchError: String(videoError?.message || videoError).slice(0, 180)
      };
    }
    clips.push({ ...clip, caption: typeof scene.caption === "string" ? scene.caption : "" });
  }
  return clips;
}

// Retry transient Wikimedia download throttling before failing a scene.
