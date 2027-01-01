import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  loadAllocationFromDb,
  persistSourceDocument,
} from "../lib/sqlite-store.ts";
import { runCli, writeTestConfig } from "./helpers/cli-config.mts";

const tempDirs = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("feed-classify", () => {
  test("prints help including the save-dir option", () => {
    const configPath = writeTestConfig();
    const output = runCli("./bin/feed-classify", ["--help"], configPath);

    expect(output).toContain("Usage: feed-classify");
    expect(output).toContain("[--save-dir DIR]");
  });

  test("writes category assignments to sqlite", () => {
    const saveDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "feed-classify-test-"),
    );
    tempDirs.push(saveDir);
    const configPath = writeTestConfig();
    const outputPath = path.join(saveDir, "workset.json");
    const document = {
      schema_version: 1,
      source: "x",
      captured_at: "2026-04-03T10:00:00Z",
      items: [
        {
          id: "x:1",
          source: "x",
          author: { handle: "@a" },
          content: { text: "A" },
          stats: {},
        },
      ],
    };

    persistSourceDocument(saveDir, {
      sourceName: "x",
      document,
    });
    fs.writeFileSync(
      outputPath,
      `${JSON.stringify(document, null, 2)}\n`,
      "utf8",
    );

    runCli(
      "./bin/feed-classify",
      [outputPath, "--save-dir", saveDir, "--category", "Politics:1"],
      configPath,
    );

    const allocation = loadAllocationFromDb(saveDir, document);
    expect(allocation.items["x:1"].category).toBe("Politics");
  });
});
