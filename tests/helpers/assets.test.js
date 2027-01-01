import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import childProcess from "node:child_process";
import { afterEach, describe, expect, test, vi } from "vitest";
import { downloadDocumentAssets } from "../../lib/assets.ts";

const tempDirs = [];
const originalFetch = global.fetch;
const originalPath = process.env.PATH || "";

function assetResponse(contentType = "image/jpeg") {
  return new Response(
    ReadableStream.from([Uint8Array.of(1), Uint8Array.of(2, 3)]),
    {
      headers: { "content-type": contentType },
    },
  );
}

function prependFakeBin(commands) {
  const binDir = fs.mkdtempSync(path.join(os.tmpdir(), "feed-bin-"));
  tempDirs.push(binDir);
  for (const command of commands) {
    fs.writeFileSync(path.join(binDir, command), "");
  }
  process.env.PATH = `${binDir}${path.delimiter}${originalPath}`;
}

function limitPathToFirstEntry() {
  process.env.PATH =
    String(process.env.PATH || "").split(path.delimiter)[0] || "";
}

function hashedAssetPath(assetsDir, prefix, url, ext = "mp4") {
  const hash = crypto.createHash("sha1").update(url).digest("hex").slice(0, 12);
  return path.join(assetsDir, `${prefix}-${hash}.${ext}`);
}

afterEach(() => {
  global.fetch = originalFetch;
  process.env.PATH = originalPath;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("downloadDocumentAssets", () => {
  test("bounds concurrent downloads and drains all jobs before reporting the first error in document order", async () => {
    const assetsDir = fs.mkdtempSync(path.join(os.tmpdir(), "feed-assets-"));
    tempDirs.push(assetsDir);
    const media = Array.from({ length: 18 }, (_, id) => ({
      src: `https://example.com/${id}`,
    }));
    const last = Promise.withResolvers();
    let active = 0;
    let peak = 0;
    global.fetch = vi.fn(async (url) => {
      active++;
      peak = Math.max(peak, active);
      try {
        await new Promise((resolve) => setImmediate(resolve));
        if (url === media[0].src) {
          await last.promise;
          throw new Error("first in document");
        }
        if (url === media[1].src) throw new Error("second in document");
        if (url === media.at(-1).src) last.resolve();
        return assetResponse();
      } finally {
        active--;
      }
    });

    await expect(
      downloadDocumentAssets({ items: [{ index: 1, media }] }, assetsDir),
    ).rejects.toThrow("first in document");
    expect(peak).toBe(8);
    expect(global.fetch).toHaveBeenCalledTimes(media.length);
    expect(fs.readdirSync(assetsDir)).toHaveLength(media.length - 2);
    expect(media.at(-1)).not.toHaveProperty("local_src");
  });

  test("releases an unread response if the cache file cannot be opened", async () => {
    const assetsDir = fs.mkdtempSync(path.join(os.tmpdir(), "feed-assets-"));
    tempDirs.push(assetsDir);
    const cancel = vi.fn();
    global.fetch = vi.fn(
      async () => new Response(new ReadableStream({ cancel })),
    );
    vi.spyOn(fs.promises, "writeFile").mockRejectedValueOnce(
      new Error("cannot open"),
    );
    const media = [{ src: "https://example.com/item.png" }];

    await expect(
      downloadDocumentAssets({ items: [{ index: 1, media }] }, assetsDir),
    ).rejects.toThrow("cannot open");
    expect(cancel).toHaveBeenCalledOnce();
    expect(fs.readdirSync(assetsDir)).toEqual([]);
  });

  test("cancels failed responses without leaving a cached asset", async () => {
    const assetsDir = fs.mkdtempSync(path.join(os.tmpdir(), "feed-assets-"));
    tempDirs.push(assetsDir);
    const cancel = vi.fn();
    global.fetch = vi.fn(
      async () => new Response(new ReadableStream({ cancel }), { status: 503 }),
    );
    const document = {
      items: [{ index: 1, media: [{ src: "https://example.com/photo.png" }] }],
    };

    await expect(downloadDocumentAssets(document, assetsDir)).rejects.toThrow(
      /503/,
    );
    expect(cancel).toHaveBeenCalledOnce();
    expect(fs.readdirSync(assetsDir)).toEqual([]);
  });

  test("discards interrupted streams and only reuses completed downloads", async () => {
    const assetsDir = fs.mkdtempSync(path.join(os.tmpdir(), "feed-assets-"));
    tempDirs.push(assetsDir);
    const document = {
      items: [{ index: 1, media: [{ src: "https://example.com/photo.png" }] }],
    };
    let sent = false;
    const interrupted = new ReadableStream({
      pull(controller) {
        if (sent) throw new Error("interrupted");
        controller.enqueue(Uint8Array.of(9));
        sent = true;
      },
    });
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(interrupted))
      .mockResolvedValueOnce(assetResponse("image/png"));

    await expect(downloadDocumentAssets(document, assetsDir)).rejects.toThrow(
      /interrupted/,
    );
    expect(fs.readdirSync(assetsDir)).toEqual([]);

    const retry = await downloadDocumentAssets(document, assetsDir);
    const cached = await downloadDocumentAssets(document, assetsDir);
    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(cached).toEqual(retry);
    expect(fs.readFileSync(cached.items[0].media[0].local_src)).toEqual(
      Buffer.from([1, 2, 3]),
    );
  });

  test("downloads author, media, and card assets into the assets directory", async () => {
    const assetsDir = fs.mkdtempSync(path.join(os.tmpdir(), "feed-assets-"));
    tempDirs.push(assetsDir);
    global.fetch = vi.fn(async () => assetResponse("image/png"));

    const document = {
      items: [
        {
          index: 1,
          author: { profile_image_url: "https://example.com/profile" },
          media: [{ src: "https://example.com/media.jpg" }],
          cards: [{ image_url: "https://example.com/card" }],
        },
      ],
    };

    const downloadedDocument = await downloadDocumentAssets(
      document,
      assetsDir,
    );

    expect(downloadedDocument.items[0].author.profile_image_local).toContain(
      assetsDir,
    );
    expect(downloadedDocument.items[0].media[0].local_src).toContain(assetsDir);
    expect(downloadedDocument.items[0].cards[0].image_local).toContain(
      assetsDir,
    );
    expect(
      fs.existsSync(downloadedDocument.items[0].author.profile_image_local),
    ).toBe(true);
    expect(fs.existsSync(downloadedDocument.items[0].media[0].local_src)).toBe(
      true,
    );
    expect(
      fs.existsSync(downloadedDocument.items[0].cards[0].image_local),
    ).toBe(true);
  });

  test("does not leak partially materialized local fields on failure", async () => {
    const assetsDir = fs.mkdtempSync(path.join(os.tmpdir(), "feed-assets-"));
    tempDirs.push(assetsDir);
    global.fetch = vi.fn(async (url) => {
      if (String(url).includes("profile")) {
        return assetResponse("image/png");
      }
      throw new Error("offline");
    });

    const document = {
      items: [
        {
          index: 3,
          author: { profile_image_url: "https://example.com/profile" },
          media: [{ src: "https://example.com/media.jpg" }],
          cards: [],
        },
      ],
    };

    await expect(downloadDocumentAssets(document, assetsDir)).rejects.toThrow(
      /offline/,
    );
    expect(document.items[0].author.profile_image_local).toBeUndefined();
    expect(document.items[0].media[0].local_src).toBeUndefined();
  });

  test("reuses cached local x video assets when video media is present", async () => {
    const assetsDir = fs.mkdtempSync(path.join(os.tmpdir(), "feed-assets-"));
    tempDirs.push(assetsDir);
    prependFakeBin(["ffprobe"]);
    global.fetch = vi.fn(async () => assetResponse());

    const downloadedVideo = hashedAssetPath(
      assetsDir,
      "video-7",
      "https://x.com/example/status/123",
    );
    fs.writeFileSync(downloadedVideo, Uint8Array.from([1, 2, 3]));
    const execFileSpy = vi
      .spyOn(childProcess, "execFileSync")
      .mockImplementation((command, args) => {
        const joined = [command, ...(args || [])].join(" ");
        if (joined.includes("-show_entries")) {
          return JSON.stringify({ streams: [{ codec_name: "h264" }] });
        }
        throw new Error(`Unexpected command for a cached video: ${command}`);
      });

    const document = {
      items: [
        {
          index: 7,
          source: "x",
          url: "https://x.com/example/status/123",
          author: {},
          media: [
            {
              src: "https://pbs.twimg.com/ext_tw_video_thumb/123/img/poster.jpg",
              href: "https://x.com/example/status/123",
              media_kind: "video",
            },
          ],
          cards: [],
        },
      ],
    };

    const downloadedDocument = await downloadDocumentAssets(
      document,
      assetsDir,
    );

    expect(downloadedDocument.items[0].media[0].local_video_src).toBe(
      downloadedVideo,
    );
    expect(downloadedDocument.items[0].media[0].local_src).toContain(assetsDir);
    expect(fs.existsSync(downloadedDocument.items[0].media[0].local_src)).toBe(
      true,
    );
    expect(execFileSpy.mock.calls.map(([command]) => command)).toEqual([
      "ffprobe",
    ]);
  });

  test("redownloads a cached file with no video stream", async () => {
    const assetsDir = fs.mkdtempSync(path.join(os.tmpdir(), "feed-assets-"));
    tempDirs.push(assetsDir);
    prependFakeBin(["yt-dlp", "ffprobe", "ffmpeg"]);
    global.fetch = vi.fn(async () => assetResponse());

    const staleAudio = hashedAssetPath(
      assetsDir,
      "video-4",
      "https://www.youtube.com/watch?v=abc123",
      "webm",
    );
    const downloadedVideo = hashedAssetPath(
      assetsDir,
      "video-4",
      "https://www.youtube.com/watch?v=abc123",
    );
    fs.writeFileSync(staleAudio, Uint8Array.from([1, 2, 3]));

    vi.spyOn(childProcess, "execFileSync").mockImplementation(
      (command, args) => {
        const joined = [command, ...(args || [])].join(" ");
        if (joined.includes("after_move:filepath")) {
          fs.writeFileSync(downloadedVideo, Uint8Array.from([7, 8, 9]));
          return `${downloadedVideo}\n`;
        }
        if (joined.includes("-show_entries")) {
          const target = args.at(-1);
          if (target === staleAudio) {
            return JSON.stringify({ streams: [] });
          }
          return JSON.stringify({ streams: [{ codec_name: "h264" }] });
        }
        return "";
      },
    );

    const document = {
      items: [
        {
          index: 4,
          source: "youtube",
          url: "https://www.youtube.com/watch?v=abc123",
          author: {},
          media: [
            {
              src: "https://example.com/cover.jpg",
              href: "https://www.youtube.com/watch?v=abc123",
              media_kind: "video",
            },
          ],
          cards: [],
        },
      ],
    };

    const downloadedDocument = await downloadDocumentAssets(
      document,
      assetsDir,
    );

    expect(fs.existsSync(staleAudio)).toBe(false);
    expect(downloadedDocument.items[0].media[0].local_video_src).toBe(
      downloadedVideo,
    );
  });

  test("ignores interrupted downloads even if they contain a video stream", async () => {
    const assetsDir = fs.mkdtempSync(path.join(os.tmpdir(), "feed-assets-"));
    tempDirs.push(assetsDir);
    prependFakeBin(["yt-dlp", "ffprobe"]);
    const url = "https://www.youtube.com/watch?v=interrupted";
    const document = {
      items: [{ index: 4, url, media: [{ media_kind: "video" }] }],
    };
    const complete = hashedAssetPath(assetsDir, "video-4", url);
    for (const ext of ["f137.mp4", "mp4.part", "temp.mp4", "ytdl"]) {
      fs.writeFileSync(hashedAssetPath(assetsDir, "video-4", url, ext), "part");
    }
    let finished = false;
    vi.spyOn(childProcess, "execFileSync").mockImplementation(
      (command, args) => {
        if (command === "ffprobe") {
          expect(args.at(-1)).toBe(complete);
          return JSON.stringify({ streams: [{ codec_name: "h264" }] });
        }
        if (!finished) return "";
        fs.writeFileSync(complete, "complete");
        return `${complete}\n`;
      },
    );

    await expect(downloadDocumentAssets(document, assetsDir)).rejects.toThrow(
      /yt-dlp did not report/,
    );
    finished = true;
    const downloaded = await downloadDocumentAssets(document, assetsDir);
    expect(downloaded.items[0].media[0].local_video_src).toBe(complete);
  });

  test("retries interrupted transcodes and reuses only a completed video", async () => {
    const assetsDir = fs.mkdtempSync(path.join(os.tmpdir(), "feed-assets-"));
    tempDirs.push(assetsDir);
    prependFakeBin(["yt-dlp", "ffprobe", "ffmpeg"]);
    global.fetch = vi.fn(async () => assetResponse());

    const downloadedVideo = hashedAssetPath(
      assetsDir,
      "video-3",
      "https://www.tiktok.com/@demo/video/123",
    );
    const interruptedVideo = path.join(
      assetsDir,
      `${path.parse(downloadedVideo).name}-browser.mp4`,
    );
    fs.writeFileSync(interruptedVideo, "truncated");
    fs.writeFileSync(downloadedVideo, "original");

    let attempts = 0;
    const execFileSpy = vi
      .spyOn(childProcess, "execFileSync")
      .mockImplementation((command, args) => {
        const joined = [command, ...(args || [])].join(" ");
        if (joined.includes("after_move:filepath")) {
          return `${downloadedVideo}\n`;
        }
        if (joined.includes("-show_entries")) {
          const codec =
            fs.readFileSync(args.at(-1), "utf8") === "complete"
              ? "h264"
              : "hevc";
          return JSON.stringify({ streams: [{ codec_name: codec }] });
        }
        if (joined.includes("-c:v libx264")) {
          if (++attempts === 1) {
            fs.writeFileSync(args.at(-1), "truncated");
            throw new Error("timed out");
          }
          fs.writeFileSync(args.at(-1), "complete");
          return "";
        }
        return "";
      });

    const document = {
      items: [
        {
          index: 3,
          source: "tiktok",
          url: "https://www.tiktok.com/@demo/video/123",
          author: {},
          media: [
            {
              src: "https://example.com/cover.jpg",
              href: "https://www.tiktok.com/@demo/video/123",
              media_kind: "video",
            },
          ],
          cards: [],
        },
      ],
    };

    await expect(downloadDocumentAssets(document, assetsDir)).rejects.toThrow(
      /timed out/,
    );
    expect(fs.readFileSync(downloadedVideo, "utf8")).toBe("original");
    for (let i = 0; i < 2; i++) {
      const result = await downloadDocumentAssets(document, assetsDir);
      const video = result.items[0].media[0].local_video_src;
      expect(fs.readFileSync(video, "utf8")).toBe("complete");
    }
    expect(
      execFileSpy.mock.calls.filter(([command]) => command === "ffprobe"),
    ).toHaveLength(3);
    expect(attempts).toBe(2);
  });

  test("downloads direct video sources when media provides a video_src", async () => {
    const assetsDir = fs.mkdtempSync(path.join(os.tmpdir(), "feed-assets-"));
    tempDirs.push(assetsDir);
    prependFakeBin(["yt-dlp", "ffprobe", "ffmpeg"]);
    global.fetch = vi.fn(async (url) =>
      assetResponse(String(url).includes(".mp4") ? "video/mp4" : "image/jpeg"),
    );
    vi.spyOn(childProcess, "execFileSync").mockImplementation(
      (command, args) => {
        const joined = [command, ...(args || [])].join(" ");
        if (joined.includes("-show_entries")) {
          return JSON.stringify({ streams: [{ codec_name: "h264" }] });
        }
        throw new Error("yt-dlp disabled in tests");
      },
    );

    const fragment = hashedAssetPath(
      assetsDir,
      "video-2",
      "https://example.com/video.mp4",
      "mp4.part",
    );
    fs.writeFileSync(fragment, "partial");
    const document = {
      items: [
        {
          index: 2,
          source: "tiktok",
          url: null,
          author: {},
          media: [
            {
              src: "https://example.com/cover.jpg",
              video_src: "https://example.com/video.mp4",
              media_kind: "video",
            },
          ],
          cards: [],
        },
      ],
    };

    const downloadedDocument = await downloadDocumentAssets(
      document,
      assetsDir,
    );

    expect(downloadedDocument.items[0].media[0].local_video_src).toContain(
      assetsDir,
    );
    expect(
      downloadedDocument.items[0].media[0].local_video_src.endsWith(".mp4"),
    ).toBe(true);
    expect(downloadedDocument.items[0].media[0].local_src).toContain(assetsDir);
  });

  test("fails when video probe cannot establish browser-playable output", async () => {
    const assetsDir = fs.mkdtempSync(path.join(os.tmpdir(), "feed-assets-"));
    tempDirs.push(assetsDir);
    prependFakeBin(["yt-dlp"]);
    limitPathToFirstEntry();

    const downloadedVideo = hashedAssetPath(
      assetsDir,
      "video-5",
      "https://www.tiktok.com/@demo/video/123",
    );
    fs.writeFileSync(downloadedVideo, Uint8Array.from([1, 2, 3]));
    const execFileSpy = vi
      .spyOn(childProcess, "execFileSync")
      .mockImplementation(() => {
        return `${downloadedVideo}\n`;
      });

    global.fetch = vi.fn(async () => assetResponse());

    const document = {
      items: [
        {
          index: 5,
          source: "tiktok",
          url: "https://www.tiktok.com/@demo/video/123",
          author: {},
          media: [
            {
              src: "https://example.com/cover.jpg",
              href: "https://www.tiktok.com/@demo/video/123",
              media_kind: "video",
            },
          ],
          cards: [],
        },
      ],
    };

    await expect(downloadDocumentAssets(document, assetsDir)).rejects.toThrow(
      /ffprobe is unavailable/,
    );
    expect(execFileSpy).not.toHaveBeenCalled();
    expect(fs.existsSync(downloadedVideo)).toBe(true);
  });

  test.each([
    [
      "an inspection error",
      () => {
        throw new Error("no video codec in diagnostic");
      },
    ],
    ["an absent stream list", () => "{}"],
    ["an unidentified stream", () => '{"streams":[{}]}'],
  ])("preserves a cached video on %s", async (_, probe) => {
    const assetsDir = fs.mkdtempSync(path.join(os.tmpdir(), "feed-assets-"));
    tempDirs.push(assetsDir);
    prependFakeBin(["yt-dlp", "ffprobe"]);

    const downloadedVideo = hashedAssetPath(
      assetsDir,
      "video-6",
      "https://www.tiktok.com/@demo/video/456",
    );
    fs.writeFileSync(downloadedVideo, Uint8Array.from([1, 2, 3]));
    const execFileSpy = vi
      .spyOn(childProcess, "execFileSync")
      .mockImplementation((command) => {
        if (command === "ffprobe") {
          return probe();
        }
        return `${downloadedVideo}\n`;
      });

    global.fetch = vi.fn(async () => assetResponse());

    const document = {
      items: [
        {
          index: 6,
          source: "tiktok",
          url: "https://www.tiktok.com/@demo/video/456",
          author: {},
          media: [
            {
              src: "https://example.com/cover.jpg",
              href: "https://www.tiktok.com/@demo/video/456",
              media_kind: "video",
            },
          ],
          cards: [],
        },
      ],
    };

    await expect(downloadDocumentAssets(document, assetsDir)).rejects.toThrow(
      /ffprobe failed for/,
    );
    expect(execFileSpy.mock.calls.map(([command]) => command)).toEqual([
      "ffprobe",
    ]);
    expect(fs.existsSync(downloadedVideo)).toBe(true);
  });

  test("reads video cookies from the profile that sign-in fills", async () => {
    const assetsDir = fs.mkdtempSync(path.join(os.tmpdir(), "feed-assets-"));
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "feed-profile-"));
    tempDirs.push(assetsDir, profile);
    fs.mkdirSync(path.join(profile, "Default"));
    fs.writeFileSync(path.join(profile, "Default", "Cookies"), "");
    vi.stubEnv("FEED_TOOLS_CHROME_PROFILE", profile);
    prependFakeBin(["yt-dlp", "ffprobe"]);

    const url = "https://x.com/demo/status/123";
    const ytUrl = "https://www.youtube.com/watch?v=demo123";
    const downloads = new Map([
      [url, hashedAssetPath(assetsDir, "video-1", url)],
      [ytUrl, hashedAssetPath(assetsDir, "video-2", ytUrl)],
    ]);
    const calls = [];
    vi.spyOn(childProcess, "execFileSync").mockImplementation(
      (command, args) => {
        calls.push([command, args]);
        if (command === "ffprobe") {
          return JSON.stringify({ streams: [{ codec_name: "h264" }] });
        }
        const downloaded = downloads.get(args.at(-1));
        fs.writeFileSync(downloaded, Uint8Array.from([1, 2, 3]));
        return `${downloaded}\n`;
      },
    );
    global.fetch = vi.fn(async () => assetResponse());

    await downloadDocumentAssets(
      {
        items: [
          {
            index: 1,
            source: "x",
            url,
            author: {},
            media: [{ href: url, media_kind: "video" }],
            cards: [],
          },
          {
            index: 2,
            source: "youtube",
            url: ytUrl,
            author: {},
            media: [{ href: ytUrl, media_kind: "video" }],
            cards: [],
          },
        ],
      },
      assetsDir,
    );

    const ytDlpCalls = calls.filter(([command]) => command === "yt-dlp");
    expect(ytDlpCalls.find(([, args]) => args.at(-1) === url)[1]).toContain(
      `chrome:${path.join(profile, "Default")}`,
    );
    expect(
      ytDlpCalls.find(([, args]) => args.at(-1) === ytUrl)[1],
    ).not.toContain("--cookies-from-browser");
  });
});
