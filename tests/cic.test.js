import { afterEach, describe, expect, test } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { listCicSources } from "../lib/cic/source-config.ts";
import {
  SOURCE_ACCESS_POLICIES,
  SOURCE_SIGNIN_TARGETS,
} from "../lib/source-metadata.ts";

const CLI = join(import.meta.dirname, "..", "bin", "feed-capture-cic");
const CIC_SOURCES = listCicSources();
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
  test.each(CIC_SOURCES)("returns valid JSON for %s", (source) => {
    const output = JSON.parse(run(["prep", source]));
    expect(output.source).toBe(source);
    expect(output.url).toBe(SOURCE_SIGNIN_TARGETS[source].url);
    expect(output.urlPrefixes).toEqual(
      SOURCE_ACCESS_POLICIES[source].urlPrefixes,
    );
    expect(output.readyChecks.length).toBeGreaterThan(0);
    expect(output.scrollTopScript).toBeTruthy();
    expect(output.scrollDownScript).toBeTruthy();
    expect(output.itemCountExpression).toBeTruthy();
  });

  test.each(["nonexistent", "toString"])(
    "rejects unsupported source %s",
    (source) => {
      expect(() => run(["prep", source])).toThrow();
    },
  );
});

describe("feed-capture-cic extract", () => {
  test.each(CIC_SOURCES)("outputs parseable JavaScript for %s", (source) => {
    const script = run(["extract", source, "4"]);
    expect(script).toContain("(() => {");
    expect(script).toContain("const limit = 4");
    expect(script).toContain(`source: "${source}"`);
    expect(() => new Function(script)).not.toThrow();
  });

  test("defaults limit to 12", () => {
    const script = run(["extract", "x"]);
    expect(script).toContain("const limit = 12");
  });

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

  test("can wrap extraction as a browser download", () => {
    const script = run(["extract", "x", "7", "--download"]);
    expect(script).toContain("new Promise");
    expect(script).toContain("reject(error)");
    expect(script).toContain("new Blob([json]");
    expect(script).toContain('link.download = "cic-capture-x.json"');
    expect(script).toContain("const limit = 7");
    expect(script).toContain('source: "x"');
    expect(script).not.toContain("scheduled");
    expect(() => new Function(script)).not.toThrow();
  });

  test("passes download polling options into the generated script", () => {
    const script = run([
      "extract",
      "x",
      "7",
      "--download",
      "--min-items",
      "6",
      "--stable-ticks",
      "4",
      "--timeout-ms",
      "15000",
    ]);

    expect(script).toContain("count >= 6");
    expect(script).toContain("stableTicks >= 4");
    expect(script).toContain("Date.now() - start > 15000");
    expect(() => new Function(script)).not.toThrow();
  });

  test("sanitizes custom download filenames", () => {
    const script = run([
      "extract",
      "x",
      "--download",
      "../nested/capture.json",
    ]);
    expect(script).toContain('link.download = "..-nested-capture.json"');
    expect(script).not.toContain("../nested/capture.json");
  });

  test("rejects prototype-chain keys", () => {
    expect(() => run(["extract", "toString"])).toThrow();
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

    expect(() => run(["ingest", "xs", jsonFile])).toThrow();
    expect(() => run(["ingest", "toString", jsonFile])).toThrow();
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
