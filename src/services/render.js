import { spawn } from "node:child_process";
import { access, open, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";

const FONT_PATH = process.env.VIDEO_FONT_PATH || "/usr/share/fonts/truetype/noto/NotoSansDevanagari-Regular.ttf";

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr = (stderr + chunk.toString()).slice(-6000); });
    child.once("error", (error) => reject(new Error(`FFmpeg could not start: ${error.message}`)));
    child.once("close", (code) => code === 0 ? resolve() : reject(new Error(`FFmpeg exited with code ${code}: ${stderr.slice(-2000)}`)));
  });
}

function wrapText(value, maxLength, maxLines) {
  if (typeof value !== "string") return "";
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  const lines = [];
  let line = "";
  for (const word of cleaned.split(" ")) {
    const candidate = line ? line + " " + word : word;
    if ([...new Intl.Segmenter("hi", { granularity: "grapheme" }).segment(candidate)].length > maxLength && line) {
      lines.push(line);
      line = word;
    } else line = candidate;
    if (lines.length >= maxLines) break;
  }
  if (line && lines.length < maxLines) lines.push(line);
  return lines.join("\n");
}

function filterPath(value) {
  return path.resolve(value).replace(/\\/g, "\\\\").replace(/:/g, "\\:").replace(/'/g, "\\'");
}

export async function renderHindiShort({ audioPath, outputPath, workspace, title, hook, clips }) {
  if (!audioPath || !outputPath || !workspace) throw new Error("Audio, output and workspace paths are required");
  if (!Array.isArray(clips) || clips.length !== 5) {
    throw new Error("Exactly five licensed scene clips are required.");
  }
  const audio = await readFile(audioPath);
  if (audio.length < 44 || audio.subarray(0, 4).toString() !== "RIFF" || audio.subarray(8, 12).toString() !== "WAVE") throw new Error("Narration must be a valid WAV file");
  const sampleRate = audio.readUInt32LE(24);
  const dataBytes = audio.readUInt32LE(40);
  if (!sampleRate || !dataBytes) throw new Error("Narration WAV metadata is invalid");
  const duration = dataBytes / (sampleRate * 2);
  if (duration < 5 || duration > 60) throw new Error("Short narration must be between 5 and 60 seconds");
  await access(FONT_PATH).catch(() => { throw new Error("Hindi font is missing. Install fonts-noto-core or configure VIDEO_FONT_PATH."); });

  const sceneDuration = duration / clips.length;
  const titleFile = path.join(workspace, "title-overlay.txt");
  const hookFile = path.join(workspace, "hook-overlay.txt");
  await Promise.all([
    writeFile(titleFile, wrapText(title, 24, 2), { flag: "wx" }),
    writeFile(hookFile, wrapText(hook, 28, 2), { flag: "wx" })
  ]);

  const args = ["-hide_banner", "-loglevel", "error", "-y", "-filter_complex_threads", "1", "-threads", "1"];
  for (const clip of clips) {
    await access(clip.path);
    args.push("-stream_loop", "-1", "-i", clip.path);
  }
  const audioInput = clips.length;
  args.push("-i", audioPath);

  const filters = [];
  const concatInputs = [];
  for (const [index, clip] of clips.entries()) {
    const label = `scene${index}`;
    const captionFile = path.join(workspace, `scene-${index + 1}-caption.txt`);
    const caption = wrapText(clip.caption || "", 22, 2);
    filters.push(`[${index}:v]trim=duration=${sceneDuration.toFixed(3)},setpts=PTS-STARTPTS,scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,setsar=1,fps=24,format=yuv420p[${label}]`);
    if (caption) {
      // A short, restrained lower-third caption appears only during its own scene.
      await writeFile(captionFile, caption, { flag: "wx" });
      const textPath = filterPath(captionFile);
      filters.push(`[${label}]drawtext=fontfile='${filterPath(FONT_PATH)}':textfile='${textPath}':expansion=none:fontcolor=white:fontsize=32:line_spacing=6:box=1:boxcolor=black@0.48:boxborderw=14:x=(w-text_w)/2:y=h-240[cap${index}]`);
      concatInputs.push(`[cap${index}]`);
    } else concatInputs.push(`[${label}]`);
  }
  filters.push(`${concatInputs.join("")}concat=n=5:v=1:a=0[base]`);
  filters.push(`[base]drawtext=fontfile='${filterPath(FONT_PATH)}':textfile='${filterPath(titleFile)}':expansion=none:fontcolor=white:fontsize=42:line_spacing=6:box=1:boxcolor=black@0.42:boxborderw=16:x=(w-text_w)/2:y=100:enable='between(t,0,2.8)'[titled]`);
  filters.push(`[titled]drawtext=fontfile='${filterPath(FONT_PATH)}':textfile='${filterPath(hookFile)}':expansion=none:fontcolor=0xFDE68A:fontsize=32:line_spacing=6:box=1:boxcolor=black@0.38:boxborderw=14:x=(w-text_w)/2:y=220:enable='between(t,0,2.8)'[vout]`);

  args.push(
    "-filter_complex", filters.join(";"),
    "-map", "[vout]", "-map", `${audioInput}:a:0`,
    "-t", String(Math.min(60, duration)),
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "23", "-threads", "1",
    "-pix_fmt", "yuv420p", "-r", "24",
    "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart",
    "-shortest", outputPath
  );
  await runFfmpeg(args);

  const resultStat = await stat(outputPath);
  const handle = await open(outputPath, "r");
  const header = Buffer.alloc(8);
  try {
    await handle.read(header, 0, header.length, 0);
  } finally {
    await handle.close();
  }
  if (resultStat.size < 10000 || header.subarray(4, 8).toString() !== "ftyp") throw new Error("FFmpeg output is not a valid MP4 video");
  return {
    outputPath, bytes: resultStat.size, durationSeconds: Math.round(duration),
    width: 720, height: 1280, format: "mp4",
    visualSource: clips.some((clip) => clip.mediaType === "image-animated") ? "Wikimedia_Commons_mixed_media" : "Wikimedia_Commons_real_video",
    sceneCount: clips.length,
    footageCredits: clips.map(({ title: clipTitle, creator, pageUrl, source, license, licenseUrl }) => ({ title: clipTitle, creator, pageUrl, source, license, licenseUrl }))
  };
}
