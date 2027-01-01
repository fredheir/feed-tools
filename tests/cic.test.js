import { afterEach, describe, expect, test } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import vm from "node:vm";
import { SOURCE_NAMES } from "../lib/source-metadata.ts";

const CLI = join(import.meta.dirname, "..", "bin", "feed-capture-cic");
const tempDirs = [];

function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), "cic-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function run(args) {
  return execFileSync("node", [CLI, ...args], {
    encoding: "utf8",
    timeout: 10000,
  });
}

describe("feed-capture-cic prep", () => {
  test("returns valid JSON for x", () => {
    const output = JSON.parse(run(["prep", "x"]));
    expect(output.source).toBe("x");
    expect(output.url).toBe("https://x.com/home");
    expect(output.urlPrefixes).toContain("https://x.com/");
    expect(output.readyChecks.length).toBeGreaterThan(0);
    expect(output.scrollTopScript).toBeTruthy();
    expect(output.scrollDownScript).toBeTruthy();
    expect(output.itemCountExpression).toBeTruthy();
  });

  test.each(["nonexistent", "toString"])(
    "rejects unsupported source %s",
    (source) => {
      const result = spawnSync("node", [CLI, "prep", source], {
        encoding: "utf8",
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`Source "${source}" is not supported`);
    },
  );
});

describe("feed-capture-cic extract", () => {
  test.each(SOURCE_NAMES)(
    "runs the CLI script on an empty %s feed",
    (source) => {
      const script = run(["extract", source, "4"]);
      const document = {
        querySelectorAll: () => [],
        querySelector: () => null,
        body: { innerText: "" },
      };
      const result = JSON.parse(
        vm.runInNewContext(script, { document, window: {}, URL }),
      );
      expect(result.source).toBe(source);
      expect(result.items ?? result.cards).toEqual([]);
    },
  );

  test.each(["0", "-1", "1.5", "12foo"])(
    "rejects invalid capture limit %s",
    (limit) => {
      const result = spawnSync("node", [CLI, "extract", "x", limit], {
        encoding: "utf8",
      });

      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`Invalid limit: ${limit}`);
    },
  );

  function runDownloadScript(script, querySelectorAll) {
    const links = [];
    const blobs = [];
    const timers = [];
    const windowObj = {};
    let now = 0;
    class FakeDate extends Date {
      static now() {
        return now;
      }
    }
    const promise = vm.runInNewContext(script, {
      document: {
        querySelectorAll,
        createElement: () => {
          const link = {
            style: {},
            clicked: 0,
            removed: false,
            click() {
              this.clicked += 1;
            },
            remove() {
              this.removed = true;
            },
          };
          links.push(link);
          return link;
        },
        body: { appendChild() {} },
      },
      window: windowObj,
      URL: Object.assign(URL, {
        createObjectURL: (blob) => {
          blobs.push(blob);
          return "blob:test";
        },
        revokeObjectURL: () => {},
      }),
      Blob: class {
        constructor(parts) {
          this.text = parts.join("");
        }
      },
      Date: FakeDate,
      setTimeout: (fn) => timers.push(fn),
    });
    return {
      promise,
      links,
      blobs,
      windowObj,
      tick: (advanceMs = 0) => {
        now += advanceMs;
        timers.shift()();
      },
    };
  }

  test("executes download extraction after polling stabilizes and sanitizes filenames", async () => {
    const script = run([
      "extract",
      "x",
      "1",
      "--download",
      "../nested/capture.json",
      "--min-items",
      "2",
      "--stable-ticks",
      "2",
      "--timeout-ms",
      "15000",
    ]);
    const counts = [1, 2, 2, 2];
    let calls = 0;
    const ctx = runDownloadScript(script, (selector) => {
      if (selector !== "article") return [];
      const count = counts[Math.min(calls++, counts.length - 1)];
      return Array.from({ length: count }, (_, i) => ({
        querySelector: (s) =>
          s === "time"
            ? {
                closest: () => ({ href: `https://x.com/user/status/${i + 1}` }),
              }
            : null,
        querySelectorAll: (s) =>
          s === 'a[href^="/"]' ? [{ textContent: "@user" }] : [],
        innerText: `Post ${i + 1}`,
      }));
    });

    expect(ctx.links).toHaveLength(0);
    ctx.tick();
    expect(ctx.links).toHaveLength(0);
    ctx.tick();
    expect(ctx.links).toHaveLength(0);
    ctx.tick();

    const resolved = JSON.parse(await ctx.promise);
    expect(ctx.links).toEqual([
      expect.objectContaining({
        download: "..-nested-capture.json",
        clicked: 1,
        removed: true,
      }),
    ]);
    expect(resolved).toMatchObject({
      ok: true,
      source: "x",
      filename: "..-nested-capture.json",
    });
    expect(ctx.windowObj.__CIC_LAST__).toEqual(resolved);
    expect(JSON.parse(ctx.blobs[0].text)).toMatchObject({
      source: "x",
      items: [expect.objectContaining({ source_item_id: "1" })],
    });
    expect(JSON.parse(ctx.blobs[0].text).items).toHaveLength(1);
  });

  test("fires download on timeout with default filename and rejects on extraction errors", async () => {
    const script = run([
      "extract",
      "x",
      "7",
      "--download",
      "--timeout-ms",
      "500",
    ]);
    const timedOut = runDownloadScript(script, () => []);
    expect(timedOut.links).toHaveLength(0);
    timedOut.tick(600);
    expect(JSON.parse(await timedOut.promise)).toMatchObject({
      ok: true,
      filename: "cic-capture-x.json",
    });
    expect(timedOut.links[0]).toMatchObject({
      download: "cic-capture-x.json",
      clicked: 1,
    });

    let calls = 0;
    const failed = runDownloadScript(script, () => {
      if (++calls > 2) throw new Error("dom unavailable");
      return [];
    });
    failed.tick(600);
    await expect(failed.promise).rejects.toThrow("dom unavailable");
    expect(failed.windowObj.__CIC_LAST__.ok).toBe(false);
    expect(failed.windowObj.__CIC_LAST__.source).toBe("x");
    expect(failed.windowObj.__CIC_LAST__.error).toBe("dom unavailable");
  });

  test("rejects prototype-chain keys", () => {
    const result = spawnSync("node", [CLI, "extract", "toString"], {
      encoding: "utf8",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Source "toString" is not supported');
  });
});

describe("feed-capture-cic ingest", () => {
  test("ingests a minimal document and outputs merged JSON", async () => {
    const tmp = makeTempDir();
    const jsonFile = join(tmp, "capture.json");
    const saveDir = join(tmp, "save");

    writeFileSync(
      jsonFile,
      JSON.stringify({
        schema_version: 1,
        source: "x",
        captured_at: new Date().toISOString(),
        items: [
          {
            source: "x",
            source_item_id: "123456789",
            index: 1,
            url: "https://x.com/user/status/123456789",
            author: {
              handle: "@testuser",
              display_name: "Test User",
              profile_image_url: null,
            },
            content: { text: "Hello from CiC test" },
            stats: { reply: null, share: null, like: "5", view: "100" },
            media: [],
            cards: [],
            thread: {
              has_thread_line: false,
              thread_line_height: null,
              thread_line_x: null,
            },
            embedded_links: [],
          },
        ],
      }),
    );

    const output = run(["ingest", "x", jsonFile, "--save-dir", saveDir]);
    const merged = JSON.parse(output);

    expect(merged.schema_version).toBe(1);
    expect(merged.source).toBe("x");
    expect(merged.items).toHaveLength(1);
    expect(merged.items[0].content.text).toBe("Hello from CiC test");
    expect(merged.items[0].capture_count).toBe(1);
  });

  test("rejects missing json file", () => {
    expect(() => run(["ingest", "x", "/nonexistent.json"])).toThrow();
  });

  test("rejects unknown source before ingest", () => {
    const tmp = makeTempDir();
    const jsonFile = join(tmp, "capture.json");

    writeFileSync(
      jsonFile,
      JSON.stringify({
        schema_version: 1,
        source: "x",
        captured_at: new Date().toISOString(),
        items: [],
      }),
    );

    for (const source of ["xs", "toString"]) {
      const result = spawnSync("node", [CLI, "ingest", source, jsonFile], {
        encoding: "utf8",
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`Source "${source}" is not supported`);
    }
  });

  test("rejects unknown ingest flags", () => {
    const tmp = makeTempDir();
    const jsonFile = join(tmp, "capture.json");

    writeFileSync(
      jsonFile,
      JSON.stringify({
        schema_version: 1,
        source: "x",
        captured_at: new Date().toISOString(),
        items: [],
      }),
    );

    const result = spawnSync(
      process.execPath,
      [CLI, "ingest", "x", jsonFile, "--unexpected-flag"],
      { encoding: "utf8" },
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Unknown argument: --unexpected-flag");
    expect(result.stderr).not.toContain("at ");
    expect(result.stderr).not.toContain("Node.js v");
  });

  test("rejects missing values for ingest flags", () => {
    const tmp = makeTempDir();
    const jsonFile = join(tmp, "capture.json");

    writeFileSync(
      jsonFile,
      JSON.stringify({
        schema_version: 1,
        source: "x",
        captured_at: new Date().toISOString(),
        items: [],
      }),
    );

    expect(() =>
      run(["ingest", "x", jsonFile, "--save-dir", "--assets-dir", tmp]),
    ).toThrow();
  });
});
