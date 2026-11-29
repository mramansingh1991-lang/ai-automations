import { spawn } from "node:child_process";
import { access, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const FONT_PATH = process.env.VIDEO_FONT_PATH || "/usr/share/fonts/truetype/noto/NotoSansDevanagari-Regular.ttf";

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr = (stderr + chunk.toString()).slice(-6000);
    });
    child.once("error", (error) => reject(new Error(`FFmpeg could not start: ${error.message}`)));
    child.once("close", (code) => {
      if (code === 0) return resolve();
      reject(new Error(`FFmpeg exited with code ${code}: ${stderr.slice(-2000)}`));
    });
  });
}

function wrapText(value, maxLength, maxLines) {
  if (typeof value !== "string") return "";
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  const words = cleaned.split(" ");
  const segmenter = new Intl.Segmenter("hi", { granularity: "grapheme" });
  const lines = [];
  let line = "";
  for (const word of words) {
    const candidate = line ? line + " " + word : word;
    const length = [...segmenter.segment(candidate)].length;
    if (length > maxLength && line) {
      lines.push(line);
      line = word;
    } else {
      line = candidate;
    }
    if (lines.length >= maxLines) break;
  }
  if (line && lines.length < maxLines) lines.push(line);
  return lines.join("\n");
}

function escapeFilterPath(value) {
  return path.resolve(value).replace(/\\/g, "\\\\").replace(/:/g, "\\:").replace(/'/g, "\\'");
}

/**
 * Render a vertical 1080x1920 original title-card Short with Hindi captions
 * and supplied narration. It uses no third-party footage or downloaded media.
 */
export async function renderHindiShort({
  audioPath,
  outputPath,
  workspace,
  title,
  hook,
  caption
}) {
  if (!audioPath || !outputPath || !workspace) throw new Error("Audio, output and workspace paths are required");
  const audio = await readFile(audioPath);
  if (audio.length < 44 || audio.subarray(0, 4).toString() !== "RIFF" || audio.subarray(8, 12).toString() !== "WAVE") {
    throw new Error("Narration must be a valid WAV file");
  }
  const sampleRate = audio.readUInt32LE(24);
  const dataBytes = audio.readUInt32LE(40);
  if (!sampleRate || !dataBytes) throw new Error("Narration WAV metadata is invalid");
  const duration = dataBytes / (sampleRate * 2);
  if (duration < 5 || duration > 60) throw new Error("Short narration must be between 5 and 60 seconds");

  await access(FONT_PATH).catch(() => {
    throw new Error("Hindi font is missing. Install fonts-noto-core or configure VIDEO_FONT_PATH.");
  });

  const titleFile = path.join(workspace, "title.txt");
  const hookFile = path.join(workspace, "hook.txt");
  const captionFile = path.join(workspace, "caption.txt");
  await Promise.all([
    writeFile(titleFile, wrapText(title, 20, 4), { flag: "wx" }),
    writeFile(hookFile, wrapText(hook, 23, 6), { flag: "wx" }),
    writeFile(captionFile, wrapText(caption, 30, 4), { flag: "wx" })
  ]);

  const font = escapeFilterPath(FONT_PATH);
  const titlePath = escapeFilterPath(titleFile);
  const hookPath = escapeFilterPath(hookFile);
  const captionPath = escapeFilterPath(captionFile);
  const filter = [
    "drawbox=x=70:y=170:w=940:h=1580:color=0x172554@0.45:t=fill",
    `drawtext=fontfile='${font}':expansion=none:textfile='${titlePath}':fontcolor=0xFDE68A:fontsize=58:line_spacing=16:x=90:y=360:fix_bounds=true:text_shaping=1`,
    `drawtext=fontfile='${font}':expansion=none:textfile='${hookPath}':fontcolor=white:fontsize=48:line_spacing=18:x=90:y=790:fix_bounds=true:text_shaping=1`,
    `drawtext=fontfile='${font}':expansion=none:textfile='${captionPath}':fontcolor=0xBFDBFE:fontsize=34:line_spacing=12:x=90:y=1450:fix_bounds=true:text_shaping=1`,
    "drawbox=x=90:y=1780:w=900:h=8:color=0xF59E0B@0.9:t=fill"
  ].join(",");
  await runFfmpeg([
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", "color=c=0x080F24:s=1080x1920:r=30",
    "-i", audioPath,
    "-vf", filter,
    "-t", String(Math.min(60, duration)),
    "-c:v", "libx264", "-preset", "veryfast", "-tune", "stillimage",
    "-pix_fmt", "yuv420p", "-r", "30",
    "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart",
    "-shortest", outputPath
  ]);

  const result = await readFile(outputPath);
  if (result.length < 10000 || result.subarray(4, 8).toString() !== "ftyp") {
    throw new Error("FFmpeg output is not a valid MP4 video");
  }
  return {
    outputPath,
    bytes: result.length,
    durationSeconds: Math.round(duration),
    width: 1080,
    height: 1920,
    format: "mp4",
    visualSource: "original_procedural_graphics"
  };
}
