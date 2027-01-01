import { afterEach, describe, expect, test } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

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
