import path from "node:path";
import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

const API_URL = "https://commons.wikimedia.org/w/api.php";
const OPENVERSE_API_URL = "https://api.openverse.org/v1/images/";
const MAX_CLIPS = 5;
const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;
const USER_AGENT = "AIMediaAutomation/1.0 (https://github.com/mramansingh1991-lang/ai-automations; open-licensed media client)";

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
      (url.hostname === "api.openverse.org" || url.hostname === "upload.wikimedia.org" || url.hostname.endsWith(".wikimedia.org") ||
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
  return [...new Set(variants)].filter((item) => item.length >= 3).slice(0, 2);
}
const searchCache = new Map();
let lastSearchAt = 0;

async function fetchSearchPages(params, variant, failures) {
  const cacheKey = params.toString();
  if (searchCache.has(cacheKey)) return searchCache.get(cacheKey);

  for (let attempt = 0; attempt < 2; attempt += 1) {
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
      if (attempt === 1) return [];
      await new Promise((resolve) => setTimeout(resolve, [1500, 3500, 7000][attempt]));
      continue;
    }

    if (response.status === 429) {
      failures.push(`${variant}: HTTP 429; switching to Openverse fallback`);
      await response.body?.cancel().catch(() => {});
      return null;
    }
    if ([500, 502, 503, 504].includes(response.status)) {
      const retryAfter = Number(response.headers.get("retry-after") || 0);
      await response.body?.cancel().catch(() => {});
      if (attempt === 1) {
        failures.push(`${variant}: HTTP ${response.status} after retries`);
        return [];
      }
      const backoff = retryAfter > 0
        ? Math.min(retryAfter * 1000, 15000)
        : [4000, 8000][attempt];
      await new Promise((resolve) => setTimeout(resolve, backoff));
      continue;
    }

    if (!response.ok) {
      failures.push(`${variant}: HTTP ${response.status}`);
      return [];
    }

    const data = await response.json();
    if (data.error) {
      failures.push(`${variant}: API ${data.error.code || "error"}: ${String(data.error.info || "").slice(0, 100)}`);
      return [];
    }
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
      gsrlimit: "20",
      prop: "imageinfo",
      iiprop: "url|mime|size|extmetadata",
      iiurlwidth: "720",
      format: "json",
      formatversion: "2"
    });
    const pages = await fetchSearchPages(params, variant, failures);
    if (pages === null) break;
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

async function searchCommonsImageScene(query, usedTitles) {
  const failures = [];
  for (const variant of searchVariants(query)) {
    const params = new URLSearchParams({
      action: "query", generator: "search", gsrsearch: variant.slice(0, 100),
      gsrnamespace: "6", gsrlimit: "20", prop: "imageinfo",
      iiprop: "url|mime|size|extmetadata", iiurlwidth: "1080",
      format: "json", formatversion: "2"
    });
    const pages = await fetchSearchPages(params, variant, failures);
    if (pages === null) break;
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

async function searchOpenverseImageScene(query, usedTitles) {
  const lower = query.toLowerCase();
  let searchTerm = query.replace(/[()"]/g, " ").replace(/\s+/g, " ").trim().split(" ").slice(0, 5).join(" ");
  if (/game|gaming|console|controller|playstation|animation/.test(lower)) searchTerm = "video game controller";
  else if (/laptop|computer|typing|office|technology/.test(lower)) searchTerm = "laptop computer";
  else if (/phone|scroll|social media|smartphone/.test(lower)) searchTerm = "smartphone";
  else if (/traffic|street|road|city|urban/.test(lower)) searchTerm = "city street traffic";
  else if (/nature|forest|tree|landscape|mountain/.test(lower)) searchTerm = "forest landscape";
  else if (/couple|romantic|love|date|family/.test(lower)) searchTerm = "couple walking";
  else if (/food|cooking|kitchen|meal/.test(lower)) searchTerm = "food cooking";

  const params = new URLSearchParams({
    q: searchTerm,
    license: "cc0,by,pdm",
    license_type: "commercial",
    extension: "jpg,png,webp",
    page_size: "20",
    mature: "false"
  });
  let response;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    response = await fetch(`${OPENVERSE_API_URL}?${params}`, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
      signal: AbortSignal.timeout(20000)
    });
    if (response.ok) break;
    const status = response.status;
    const retryAfter = Number(response.headers.get("retry-after") || 0);
    await response.body?.cancel().catch(() => {});
    if (status !== 429 && ![500, 502, 503, 504].includes(status)) {
      throw new Error(`Openverse image search failed (${status})`);
    }
    if (attempt === 1) throw new Error(`Openverse image search rate-limited (${status})`);
    await new Promise((resolve) => setTimeout(resolve, retryAfter > 0 ? Math.min(retryAfter * 1000, 15000) : 5000));
  }

  const data = await response.json();
  const results = Array.isArray(data.results) ? data.results : [];
  console.info(JSON.stringify({ event: "openverse_search_completed", query: searchTerm, resultCount: results.length }));
  for (const result of results) {
    const licenseCode = String(result.license || "").toLowerCase();
    const filetype = String(result.filetype || "").toLowerCase();
    const thumbnail = result.thumbnail;
    if (!result.id || usedTitles.has(result.id) || !["cc0", "by", "pdm"].includes(licenseCode) ||
        !["jpg", "jpeg", "png", "webp", "image/jpeg", "image/png", "image/webp"].includes(filetype) || result.mature === true ||
        Number(result.width) < 480 || Number(result.height) < 480 ||
        !safeMediaUrl(thumbnail)) continue;
    const license = licenseCode === "cc0" ? "CC0" :
      licenseCode === "pdm" ? "Public Domain Mark" :
      `CC BY ${result.license_version || "4.0"}`;
    const pageUrl = result.foreign_landing_url || result.detail_url;
    if (!pageUrl || !/^https:\/\//i.test(pageUrl)) continue;
    console.info(JSON.stringify({ event: "openverse_image_selected", query: searchTerm, license, sourceId: result.id }));
    return {
      title: plainText(result.title || result.id),
      sourceId: result.id,
      source: "Openverse",
      creator: plainText(result.creator || "Unknown creator"),
      license,
      licenseUrl: /^https:\/\//i.test(result.license_url || "") ? result.license_url : "",
      pageUrl,
      url: thumbnail,
      mime: filetype.includes("png") ? "image/png" : filetype.includes("webp") ? "image/webp" : "image/jpeg",
      size: Number(result.filesize) || 0,
      attribution: plainText(result.attribution || "")
    };
  }
  throw new Error(`Openverse found no suitable commercial CC0/CC BY images for: ${searchTerm} (results: ${results.length})`);
}

async function searchImageScene(query, usedTitles) {
  try {
    return await searchOpenverseImageScene(query, usedTitles);
  } catch (openverseError) {
    if (/429|rate-limit/i.test(openverseError.message)) throw openverseError;
    try {
      return await searchCommonsImageScene(query, usedTitles);
    } catch (commonsError) {
      throw new Error(`Openverse fallback: ${openverseError.message}; Commons fallback: ${commonsError.message}`);
    }
  }
}

async function downloadImage(asset, outputPath) {
  const response = await fetch(asset.url, {
    headers: { "User-Agent": USER_AGENT, Accept: "image/*" },
    signal: AbortSignal.timeout(60000)
  });
  if (!response.ok) throw new Error(`Licensed image download failed (${response.status})`);
  const contentType = String(response.headers.get("content-type") || "").toLowerCase();
  if (!contentType.startsWith("image/")) throw new Error("Licensed image endpoint returned a non-image response");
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

async function createSyntheticMotionClip(scene, outputPath, index) {
  const query = String(scene?.query || "Trending insight")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const title = query.split(" ").slice(0, 4).join(" ").toUpperCase() || "TRENDING INSIGHT";
  const titlePath = path.join(path.dirname(outputPath), `scene-${index + 1}-graphic-title.txt`);
  await writeFile(titlePath, title, { flag: "wx" });
  const fontPath = path.resolve(process.env.VIDEO_FONT_PATH || "/usr/share/fonts/truetype/noto/NotoSansDevanagari-Regular.ttf")
    .replace(/\\/g, "\\\\").replace(/:/g, "\\:").replace(/'/g, "\\'");
  const textPath = path.resolve(titlePath).replace(/\\/g, "\\\\").replace(/:/g, "\\:").replace(/'/g, "\\'");
  const lower = query.toLowerCase();
  const bg = ["0x0b1020", "0x101827", "0x0d1b2a", "0x1b1735", "0x10231f"][index % 5];
  const filters = [
    "drawgrid=width=72:height=72:thickness=1:color=white@0.06",
    "drawbox=x='mod(t*110,900)-120':y=150:w=210:h=210:color=0x38bdf8@0.16:t=fill",
    "drawbox=x='720-mod(t*90,900)':y=870:w=170:h=170:color=0xa78bfa@0.18:t=fill",
    "drawbox=x=48:y=360:w=624:h=470:color=white@0.05:t=fill",
    "drawbox=x=48:y=360:w=624:h=5:color=0x38bdf8@0.85:t=fill"
  ];
  if (/game|gaming|console|controller/.test(lower)) {
    filters.push(
      "drawbox=x=155:y=520:w=410:h=185:color=0xe2e8f0@0.95:t=8",
      "drawbox=x=220:y=565:w=76:h=76:color=0x38bdf8@0.9:t=fill",
      "drawbox=x=430:y=560:w=44:h=44:color=0xa78bfa@0.95:t=fill",
      "drawbox=x=485:y=610:w=44:h=44:color=0xf472b6@0.95:t=fill"
    );
  } else if (/phone|smartphone|social media|scroll/.test(lower)) {
    filters.push(
      "drawbox=x=235:y=400:w=250:h=550:color=0xe2e8f0@0.95:t=8",
      "drawbox=x=255:y=435:w=210:h=470:color=0x0f172a:t=fill",
      "drawbox=x=325:y=455:w=70:h=8:color=white@0.85:t=fill",
      "drawbox=x=295:y=555:w=130:h=130:color=0x38bdf8@0.75:t=fill"
    );
  } else if (/laptop|computer|typing|office|technology/.test(lower)) {
    filters.push(
      "drawbox=x=135:y=460:w=450:h=290:color=0xe2e8f0@0.95:t=8",
      "drawbox=x=155:y=480:w=410:h=250:color=0x0f172a:t=fill",
      "drawbox=x=90:y=755:w=540:h=34:color=0xe2e8f0@0.95:t=fill",
      "drawbox=x=185:y=790:w=350:h=8:color=0x38bdf8@0.85:t=fill"
    );
  } else if (/traffic|street|road|city|urban/.test(lower)) {
    filters.push(
      "drawbox=x=70:y=560:w=110:h=310:color=0x334155:t=fill",
      "drawbox=x=205:y=470:w=135:h=400:color=0x475569:t=fill",
      "drawbox=x=365:y=525:w=120:h=345:color=0x334155:t=fill",
      "drawbox=x=510:y=430:w=125:h=440:color=0x475569:t=fill",
      "drawbox=x=0:y=900:w=720:h=280:color=0x020617:t=fill",
      "drawbox=x='mod(t*180,900)-180':y=1060:w=110:h=12:color=0xfde68a:t=fill"
    );
  } else {
    filters.push(
      "drawbox=x=105:y=760:w=82:h='120+45*sin(t*2)':color=0x38bdf8@0.9:t=fill",
      "drawbox=x=235:y=680:w=82:h='200+45*sin(t*2+1)':color=0xa78bfa@0.9:t=fill",
      "drawbox=x=365:y=590:w=82:h='290+45*sin(t*2+2)':color=0xf472b6@0.9:t=fill",
      "drawbox=x=495:y=500:w=82:h='380+45*sin(t*2+3)':color=0x34d399@0.9:t=fill"
    );
  }
  filters.push(
    `drawtext=fontfile='${fontPath}':text='ORIGINAL MOTION GRAPHIC':fontcolor=0x93c5fd:fontsize=24:x=72:y=285`,
    `drawtext=fontfile='${fontPath}':textfile='${textPath}':fontcolor=white:fontsize=46:line_spacing=12:box=1:boxcolor=black@0.28:boxborderw=18:x=(w-text_w)/2:y=970`,
    `drawtext=fontfile='${fontPath}':text='INDIA / TRENDING NOW':fontcolor=0xfde68a:fontsize=24:x=72:y=1090`
  );
  const args = [
    "-hide_banner", "-loglevel", "error", "-y", "-filter_complex_threads", "1",
    "-f", "lavfi", "-i", `color=c=${bg}:s=720x1280:r=24:d=5`,
    "-vf", filters.join(","),
    "-an", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "27", "-threads", "1",
    "-pix_fmt", "yuv420p", "-movflags", "+faststart", outputPath
  ];
  await new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr = (stderr + chunk.toString()).slice(-4000); });
    child.once("error", (error) => reject(new Error(`FFmpeg could not start: ${error.message}`)));
    child.once("close", (code) => code === 0 ? resolve() : reject(new Error(`FFmpeg motion graphic failed (${code}): ${stderr.slice(-1500)}`)));
  });
  return outputPath;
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
      usedTitles.add(asset.sourceId || `File:${asset.title}`);
      const extension = asset.mime === "video/mp4" ? "mp4" : asset.mime === "video/ogg" ? "ogv" : "webm";
      const outputPath = path.join(workspace, `scene-${index + 1}.${extension}`);
      clip = await downloadClip(asset, outputPath);
      clip.mediaType = "video";
    } catch (videoError) {
      try {
        const asset = await searchImageScene(scene.query.trim(), usedTitles);
        usedTitles.add(asset.sourceId || `File:${asset.title}`);
        const imageExtension = asset.mime === "image/png" ? "png" : asset.mime === "image/webp" ? "webp" : "jpg";
        const imagePath = path.join(workspace, `scene-${index + 1}-source.${imageExtension}`);
        await downloadImage(asset, imagePath);
        const outputPath = path.join(workspace, `scene-${index + 1}-motion.mp4`);
        await createMotionClip(imagePath, outputPath);
        clip = {
          path: outputPath, title: asset.title, creator: asset.creator, pageUrl: asset.pageUrl,
          source: `${asset.source || "Wikimedia Commons"} image animated with pan/zoom`, license: asset.license,
          licenseUrl: asset.licenseUrl, duration: 5, mediaType: "image-animated",
          originalVideoSearchError: String(videoError?.message || videoError).slice(0, 180)
        };
      } catch (imageError) {
        const outputPath = path.join(workspace, `scene-${index + 1}-original-motion.mp4`);
        await createSyntheticMotionClip(scene, outputPath, index);
        clip = {
          path: outputPath,
          title: `Original motion graphic ${index + 1}`,
          creator: "AI Media Automation",
          pageUrl: "",
          source: "Original project-generated motion graphic",
          license: "Original project-generated visual",
          licenseUrl: "",
          duration: 5,
          mediaType: "original-motion-graphic",
          fallbackReason: `${String(videoError?.message || videoError).slice(0, 100)}; ${String(imageError?.message || imageError).slice(0, 100)}`
        };
      }
    }
    clips.push({ ...clip, caption: typeof scene.caption === "string" ? scene.caption : "" });
  }
  return clips;
}

// Retry transient Wikimedia download throttling before failing a scene.
