import path from "node:path";
import { describe, expect, test } from "vitest";
import { getSourceStoragePaths } from "../../lib/storage.ts";

describe("storage helpers", () => {
  test("builds stable per-source storage paths", () => {
    const saveDir = path.join("/tmp", "feed-storage");
    const paths = getSourceStoragePaths(saveDir, "x", "2026-04-03T10:11:12Z");

    expect(paths).toEqual({
      sourceRoot: path.join(saveDir, "x"),
      snapshotsDir: path.join(saveDir, "x", "snapshots"),
      snapshotPath: path.join(
        saveDir,
        "x",
        "snapshots",
        "x-feed-2026-04-03-101112.json",
      ),
      latestPath: path.join(saveDir, "x", "latest.json"),
      currentPath: path.join(saveDir, "x", "current.json"),
    });
  });
});
