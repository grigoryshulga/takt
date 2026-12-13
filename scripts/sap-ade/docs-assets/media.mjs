// Deterministic ffmpeg/ffprobe media encoder for PNG, WebP, H.264 MP4 (30fps), and <=3MB GIF.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { GIF_MAX_BYTES, MP4_FPS } from "./manifest.mjs";

const GIF_LADDER = [
  { fps: 18, maxColors: 256, dither: "sierra2_4a" },
  { fps: 15, maxColors: 256, dither: "sierra2_4a" },
  { fps: 15, maxColors: 192, dither: "bayer:bayer_scale=3" },
  { fps: 15, maxColors: 128, dither: "bayer:bayer_scale=3" },
  { fps: 12, maxColors: 128, dither: "bayer:bayer_scale=3" },
  { fps: 12, maxColors: 96, dither: "bayer:bayer_scale=2" },
  { fps: 10, maxColors: 64, dither: "none" },
];

export function runExec(binary, args) {
  const result = NodeChildProcess.spawnSync(binary, args, {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) {
    throw new Error(`Failed to run ${binary}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const tail = (result.stderr || result.stdout || "").trim().split("\n").slice(-10).join("\n");
    throw new Error(`${binary} exited with code ${result.status}:\n${tail}`);
  }
  return result.stdout;
}

export function probeMedia(filePath) {
  const stdout = runExec("ffprobe", [
    "-v",
    "error",
    "-print_format",
    "json",
    "-show_format",
    "-show_streams",
    filePath,
  ]);
  const parsed = JSON.parse(stdout);
  const videoStream =
    (parsed.streams ?? []).find((stream) => stream.codec_type === "video") ?? null;
  const durationSec = Number(parsed.format?.duration ?? videoStream?.duration ?? 0);
  return {
    width: videoStream?.width ?? 0,
    height: videoStream?.height ?? 0,
    codecName: videoStream?.codec_name ?? "",
    pixFmt: videoStream?.pix_fmt ?? "",
    rFrameRate: videoStream?.r_frame_rate ?? "",
    avgFrameRate: videoStream?.avg_frame_rate ?? "",
    durationSec: Number.isFinite(durationSec) ? durationSec : 0,
    sizeBytes: NodeFS.statSync(filePath).size,
  };
}

export function encodeWebp(pngPath, webpPath) {
  NodeFS.mkdirSync(NodePath.dirname(webpPath), { recursive: true });
  runExec("ffmpeg", [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-i",
    pngPath,
    "-c:v",
    "libwebp",
    "-quality",
    "90",
    "-compression_level",
    "6",
    webpPath,
  ]);
}

export function encodeMp4FromFrames({ framesDir, mp4Path, width, height, fps = MP4_FPS }) {
  NodeFS.mkdirSync(NodePath.dirname(mp4Path), { recursive: true });
  runExec("ffmpeg", [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-framerate",
    String(fps),
    "-i",
    NodePath.join(framesDir, "frame-%04d.png"),
    "-vf",
    `scale=${width}:${height}:flags=lanczos`,
    "-c:v",
    "libx264",
    "-preset",
    "slow",
    "-crf",
    "18",
    "-pix_fmt",
    "yuv420p",
    "-r",
    String(fps),
    "-movflags",
    "+faststart",
    mp4Path,
  ]);
}

export function encodeGifFromFrames({
  framesDir,
  gifPath,
  width,
  height,
  fps = MP4_FPS,
  maxBytes = GIF_MAX_BYTES,
}) {
  NodeFS.mkdirSync(NodePath.dirname(gifPath), { recursive: true });
  const palettePath = NodePath.join(framesDir, "palette.png");
  const inputPattern = NodePath.join(framesDir, "frame-%04d.png");

  let lastSize = 0;
  for (const preset of GIF_LADDER) {
    const scaleFilter = `fps=${preset.fps},scale=${width}:${height}:flags=lanczos`;
    runExec("ffmpeg", [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-framerate",
      String(fps),
      "-i",
      inputPattern,
      "-vf",
      `${scaleFilter},palettegen=max_colors=${preset.maxColors}:stats_mode=diff`,
      palettePath,
    ]);
    runExec("ffmpeg", [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-framerate",
      String(fps),
      "-i",
      inputPattern,
      "-i",
      palettePath,
      "-lavfi",
      `${scaleFilter}[x];[x][1:v]paletteuse=dither=${preset.dither}:diff_mode=rectangle`,
      "-loop",
      "0",
      gifPath,
    ]);
    lastSize = NodeFS.statSync(gifPath).size;
    if (lastSize <= maxBytes) {
      return { sizeBytes: lastSize, preset };
    }
  }

  throw new Error(
    `GIF ${gifPath} exceeded ${maxBytes} bytes (${lastSize} bytes) even at lowest quality preset.`,
  );
}

/**
 * Helper to record deterministic 30fps frame sequences with crisp Retina screenshots.
 */
export function createFrameRecorder({ framesDir, page, clip }) {
  NodeFS.rmSync(framesDir, { recursive: true, force: true });
  NodeFS.mkdirSync(framesDir, { recursive: true });
  let frameIndex = 0;
  let lastFramePath = null;

  const nextPath = () => {
    frameIndex += 1;
    return NodePath.join(framesDir, `frame-${String(frameIndex).padStart(4, "0")}.png`);
  };

  return {
    get count() {
      return frameIndex;
    },
    async capture(repeat = 1) {
      const firstPath = nextPath();
      await page.screenshot({
        path: firstPath,
        type: "png",
        ...(clip ? { clip } : {}),
      });
      lastFramePath = firstPath;
      for (let i = 1; i < repeat; i += 1) {
        const dupPath = nextPath();
        try {
          NodeFS.linkSync(firstPath, dupPath);
        } catch {
          NodeFS.copyFileSync(firstPath, dupPath);
        }
      }
      return firstPath;
    },
    hold(repeat) {
      if (!lastFramePath) {
        throw new Error("Cannot hold before capturing an initial frame.");
      }
      for (let i = 0; i < repeat; i += 1) {
        const dupPath = nextPath();
        try {
          NodeFS.linkSync(lastFramePath, dupPath);
        } catch {
          NodeFS.copyFileSync(lastFramePath, dupPath);
        }
      }
    },
    framePath(oneBasedIndex) {
      const clamped = Math.max(1, Math.min(frameIndex, oneBasedIndex));
      return NodePath.join(framesDir, `frame-${String(clamped).padStart(4, "0")}.png`);
    },
  };
}
