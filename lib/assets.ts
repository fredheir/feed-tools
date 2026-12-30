import childProcess from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import fsPromises from "node:fs/promises";
import path from "node:path";
import { defaultChromeProfile } from "./chrome-runtime.ts";
import type { FeedDocument, FeedItem, FeedMedia } from "./types.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const MAX_ASSET_DOWNLOADS = 8;

function extFromUrl(url: string): string {
  try {
    const pathname = new URL(url).pathname;
    return path.extname(pathname) || ".img";
  } catch {
    return ".img";
  }
}

function extFromContentType(contentType: string | null): string | null {
  if (!contentType) return null;
  if (contentType.includes("image/jpeg")) return ".jpg";
  if (contentType.includes("image/png")) return ".png";
  if (contentType.includes("image/webp")) return ".webp";
  if (contentType.includes("image/gif")) return ".gif";
  if (contentType.includes("image/avif")) return ".avif";
  if (contentType.includes("video/mp4")) return ".mp4";
  if (contentType.includes("video/webm")) return ".webm";
  if (contentType.includes("video/quicktime")) return ".mov";
  return null;
}

const commandExistsCache = new Map<string, boolean>();
let commandExistsCachePath: string | null = null;

function commandExists(command: string): boolean {
  const currentPath = String(process.env.PATH || "");
  if (commandExistsCachePath !== currentPath) {
    commandExistsCache.clear();
    commandExistsCachePath = currentPath;
  }
  const cached = commandExistsCache.get(command);
  if (cached !== undefined) return cached;
  const pathEntries = currentPath.split(path.delimiter).filter(Boolean);
  const extensions =
    process.platform === "win32"
      ? String(process.env.PATHEXT || ".EXE;.CMD;.BAT;.COM")
          .split(";")
          .filter(Boolean)
      : [""];
  for (const entry of pathEntries) {
    for (const extension of extensions) {
      const candidate = path.join(entry, `${command}${extension}`);
      if (fs.existsSync(candidate)) {
        commandExistsCache.set(command, true);
        return true;
      }
    }
  }
  commandExistsCache.set(command, false);
  return false;
}

function getYtDlpCommand(): { command: string; args: string[] } | null {
  if (commandExists("yt-dlp")) return { command: "yt-dlp", args: [] };
  if (commandExists("uvx"))
    return { command: "uvx", args: ["--from", "yt-dlp", "yt-dlp"] };
  return null;
}

function getFfprobeCommand(): string | null {
  return commandExists("ffprobe") ? "ffprobe" : null;
}

function getFfmpegCommand(): string | null {
  return commandExists("ffmpeg") ? "ffmpeg" : null;
}

function listCookieProfiles(): string[] {
  const candidates = [
    path.join(REPO_ROOT, ".chrome-cdp", "Default"),
    path.join(defaultChromeProfile(), "Default"),
    path.join(process.env.HOME || "", ".config", "google-chrome", "Default"),
    path.join(process.env.HOME || "", ".config", "chromium", "Default"),
  ];
  return candidates.filter((candidate) => {
    if (!candidate) return false;
    return fs.existsSync(path.join(candidate, "Cookies"));
  });
}

function resolveVideoUrl(item: FeedItem, media: FeedMedia): string | null {
  const candidates =
    item?.source === "youtube"
      ? [item?.url, media?.href]
      : [media?.href, item?.url];
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (!URL.canParse(candidate)) continue;
    const parsed = new URL(candidate);
    if (/^https?:$/i.test(parsed.protocol)) return parsed.toString();
  }
  return null;
}

function hashUrl(url: string): string {
  return crypto.createHash("sha1").update(url).digest("hex").slice(0, 12);
}

function shouldUseCookiesForVideo(item: FeedItem): boolean {
  return item?.source === "x" || item?.source === "instagram";
}

function probeVideoCodec(filePath: string): string | null {
  const ffprobe = getFfprobeCommand();
  if (!ffprobe) {
    throw new Error("ffprobe is unavailable");
  }
  try {
    const output = childProcess.execFileSync(
      ffprobe,
      [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=codec_name",
        "-of",
        "json",
        filePath,
      ],
      {
        cwd: REPO_ROOT,
        encoding: "utf8",
        timeout: 30000,
        maxBuffer: 4 * 1024 * 1024,
      },
    );
    const parsed = JSON.parse(output) as {
      streams?: Array<{ codec_name?: string }>;
    };
    if (Array.isArray(parsed.streams) && parsed.streams.length === 0)
      return null;
    const codec = parsed.streams?.[0]?.codec_name;
    if (typeof codec !== "string" || !codec)
      throw new Error("Missing video codec");
    return codec;
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    throw new Error(`ffprobe failed for ${filePath}: ${error.message}`, {
      cause: error,
    });
  }
}

function ensureBrowserPlayableVideo(
  filePath: string,
  codec = probeVideoCodec(filePath),
): string {
  if (codec === null) throw new Error(`No video stream in ${filePath}`);
  if (["h264", "vp8", "vp9"].includes(codec)) return filePath;
  const ffmpeg = getFfmpegCommand();
  if (!ffmpeg) {
    throw new Error(`ffmpeg is unavailable for transcoding codec ${codec}`);
  }

  const { dir, name } = path.parse(filePath);
  const target = path.join(dir, `${name}.mp4`);
  const temporary = path.join(dir, `.transcode-${crypto.randomUUID()}.mp4`);

  try {
    childProcess.execFileSync(
      ffmpeg,
      [
        "-y",
        "-i",
        filePath,
        "-map",
        "0:v:0",
        "-map",
        "0:a:0?",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        "-c:a",
        "aac",
        temporary,
      ],
      {
        cwd: REPO_ROOT,
        stdio: "ignore",
        timeout: 180000,
        maxBuffer: 20 * 1024 * 1024,
      },
    );
    fs.renameSync(temporary, target);
  } catch (error) {
    if (!(error instanceof Error)) {
      throw error;
    }
    throw new Error(
      `ffmpeg failed to transcode ${filePath}: ${error.message}`,
      { cause: error },
    );
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  return target;
}

function videoCachePaths(assetsDir: string, key: string): string[] {
  // Prefer completed transcodes. Old .f137.mp4 fragments can also pass ffprobe.
  return ["mp4", "webm", "mov", "mkv", "m4v", "avi", "flv", "3gp", "ogv"].map(
    (ext) => path.resolve(assetsDir, `${key}.${ext}`),
  );
}

async function downloadMediaVideo(
  item: FeedItem,
  media: FeedMedia,
  assetsDir: string,
): Promise<string | null> {
  const videoUrl = resolveVideoUrl(item, media);
  const url = videoUrl ?? media.video_src;
  if (!url) return null;

  const prefix = `video-${item.index}`;
  const key = `${prefix}-${hashUrl(url)}`;
  for (const candidate of videoCachePaths(assetsDir, key)) {
    if (!fs.existsSync(candidate)) continue;
    const codec = probeVideoCodec(candidate);
    if (codec !== null) return ensureBrowserPlayableVideo(candidate, codec);
    fs.rmSync(candidate, { force: true });
  }

  const downloaded = videoUrl
    ? downloadVideoWithYtDlp(url, key, assetsDir, {
        useCookies: shouldUseCookiesForVideo(item),
      })
    : await download(url, prefix, assetsDir);
  return downloaded && ensureBrowserPlayableVideo(downloaded);
}

function downloadVideoWithYtDlp(
  url: string,
  key: string,
  assetsDir: string,
  options: { useCookies?: boolean } = {},
): string {
  const home = path.resolve(assetsDir);
  const tool = getYtDlpCommand();
  if (!tool) {
    throw new Error("yt-dlp is unavailable; install yt-dlp or uvx");
  }

  const cookieProfiles = options.useCookies ? listCookieProfiles() : [];
  const cookieArgs = cookieProfiles.length
    ? cookieProfiles.flatMap((profile) => [
        "--cookies-from-browser",
        `chrome:${profile}`,
      ])
    : [];
  const jsRuntimeArgs = commandExists("node") ? ["--js-runtimes", "node"] : [];
  const args = [
    ...tool.args,
    ...jsRuntimeArgs,
    ...cookieArgs,
    "--no-playlist",
    "--no-progress",
    "--format",
    "bv*[vcodec^=avc1][ext=mp4]+ba[acodec^=mp4a][ext=m4a]/b[vcodec^=avc1][ext=mp4]/bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/bv*+ba/b",
    "--merge-output-format",
    "mp4",
    "--paths",
    `home:${home}`,
    "--paths",
    `temp:${path.join(home, ".yt-dlp")}`,
    "--output",
    `${key}.%(ext)s`,
    "--print",
    "after_move:filepath",
    url,
  ];
  const output = childProcess.execFileSync(tool.command, args, {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 180000,
    maxBuffer: 20 * 1024 * 1024,
  });
  const candidates = videoCachePaths(home, key);
  const downloadedPath = String(output || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => candidates.includes(line) && fs.existsSync(line));
  if (downloadedPath) return downloadedPath;

  throw new Error(`yt-dlp did not report a downloaded file for ${url}`);
}

async function download(
  url: string | null | undefined,
  prefix: string,
  assetsDir: string,
  existingFiles?: string[],
): Promise<string | null> {
  if (!url) return null;

  const hash = hashUrl(url);
  const needle = `${prefix}-${hash}.`;
  const existing = existingFiles?.find((name) => name.startsWith(needle));
  if (existing) return path.join(assetsDir, existing);

  const response = await fetch(url);
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(`failed to download ${url}: ${response.status}`);
  }

  const ext =
    extFromContentType(response.headers.get("content-type")) || extFromUrl(url);
  const target = path.join(assetsDir, `${prefix}-${hash}${ext}`);
  // A partial download must never match the cache lookup, even across concurrent captures.
  const temporary = path.join(assetsDir, `.download-${crypto.randomUUID()}`);
  try {
    await fsPromises.writeFile(temporary, response.body, { flag: "wx" });
    await fsPromises.rename(temporary, target);
    return target;
  } catch (error) {
    await fsPromises.rm(temporary, { force: true });
    if (!response.bodyUsed) await response.body.cancel();
    throw error;
  }
}

async function runAssetJobs(jobs: Array<() => Promise<void>>): Promise<void> {
  const pending = jobs.entries();
  let failure: { index: number; reason: unknown } | undefined;

  async function worker() {
    for (const [index, run] of pending) {
      try {
        await run();
      } catch (reason) {
        // Finish every job, then report the first failure in document order.
        if (!failure || index < failure.index) failure = { index, reason };
      }
    }
  }

  const workers = Math.min(MAX_ASSET_DOWNLOADS, jobs.length);
  await Promise.all(Array.from({ length: workers }, worker));
  if (failure) throw failure.reason;
}

async function downloadDocumentAssets(
  document: FeedDocument,
  assetsDir: string,
): Promise<FeedDocument> {
  fs.mkdirSync(assetsDir, { recursive: true });
  const existingFiles = fs.readdirSync(assetsDir);
  const clonedDocument: FeedDocument = {
    ...document,
    items: document.items.map((item) => ({
      ...item,
      author: { ...(item.author || {}) },
      content: { ...(item.content || {}) },
      stats: { ...(item.stats || {}) },
      thread: { ...(item.thread || {}) },
      media: Array.isArray(item.media)
        ? item.media.map((media) => ({ ...media }))
        : [],
      cards: Array.isArray(item.cards)
        ? item.cards.map((card) => ({ ...card }))
        : [],
      embedded_links: Array.isArray(item.embedded_links)
        ? item.embedded_links.map((link) => ({ ...link }))
        : [],
    })),
  };

  const jobs: Array<() => Promise<void>> = [];
  for (const item of clonedDocument.items) {
    if (item.author?.profile_image_url) {
      jobs.push(() =>
        download(
          item.author.profile_image_url,
          `profile-${item.index}`,
          assetsDir,
          existingFiles,
        ).then((local) => {
          if (!local) {
            throw new Error(
              `Failed to materialize author profile image for item ${item.index}`,
            );
          }
          item.author.profile_image_local = local;
        }),
      );
    }
    const mediaItems = Array.isArray(item.media) ? item.media : [];
    for (const [index, media] of mediaItems.entries()) {
      if (media?.media_kind === "video" && media.download_video !== false) {
        jobs.push(() =>
          Promise.resolve()
            .then(() => downloadMediaVideo(item, media, assetsDir))
            .then((local) => {
              if (!local) {
                throw new Error(
                  `Failed to materialize video asset for item ${item.index}`,
                );
              }
              media.local_video_src = local;
            }),
        );
      }
      if (media.src) {
        jobs.push(() =>
          download(
            media.src,
            `media-${item.index}-${index + 1}`,
            assetsDir,
            existingFiles,
          ).then((local) => {
            if (!local) {
              throw new Error(
                `Failed to materialize media asset for item ${item.index}`,
              );
            }
            media.local_src = local;
          }),
        );
      }
    }
    const cards = Array.isArray(item.cards) ? item.cards : [];
    for (const [index, card] of cards.entries()) {
      if (card.image_url) {
        jobs.push(() =>
          download(
            card.image_url,
            `card-${item.index}-${index + 1}`,
            assetsDir,
            existingFiles,
          ).then((local) => {
            if (!local) {
              throw new Error(
                `Failed to materialize card image for item ${item.index}`,
              );
            }
            card.image_local = local;
          }),
        );
      }
    }
  }
  await runAssetJobs(jobs);

  return clonedDocument;
}

export { downloadDocumentAssets };
