import fs from "node:fs";
import fsPromises from "node:fs/promises";
import { isUnclassified } from "./allocation.ts";
import { downloadDocumentAssets } from "./assets.ts";
import { DEFAULT_CAPTURE_LIMIT } from "./capture-limit.ts";
import { DEFAULT_SAVE_DIR } from "./config.ts";
import { captureBrowserFeed } from "./browser-feed-capture.ts";
import type { SourceManifest } from "./source-manifest.ts";
import { collectPage, normalizeDocument } from "./feed-item-collection.ts";
import { mergeDocuments } from "./merge.ts";
import {
  loadCurrentDocumentFromDb,
  persistSourceDocument,
} from "./sqlite-store.ts";
import { ensureSourceStorage, getSourceStoragePaths } from "./storage.ts";
import type { FeedBrowserConfig, FeedDocument } from "./types.ts";

interface CaptureResult {
  document: FeedDocument;
  needsClassification: boolean;
}

interface PersistOptions {
  assetsDir: string;
  saveDir: string;
}

async function persistCapturedDocument(
  document: FeedDocument,
  { assetsDir, saveDir }: PersistOptions,
): Promise<CaptureResult> {
  const sourceName = document.source;
  if (!document.items.length)
    throw new Error(
      `Capture failed for ${sourceName}: no items were extracted. Check authentication, selectors, and source-specific page state before rendering.`,
    );
  let normalized = document;
  if (assetsDir) {
    normalized = await downloadDocumentAssets(normalized, assetsDir);
  }

  const paths = getSourceStoragePaths(
    saveDir,
    sourceName,
    normalized.captured_at || new Date().toISOString(),
  );
  ensureSourceStorage(paths);
  const serialized = JSON.stringify(normalized, null, 2);
  await Promise.all([
    fsPromises.writeFile(paths.snapshotPath, serialized),
    fsPromises.writeFile(paths.latestPath, serialized),
  ]);

  const stored = loadCurrentDocumentFromDb(saveDir, sourceName);
  let existingCurrent = stored;
  if (!existingCurrent) {
    try {
      existingCurrent = normalizeDocument(
        JSON.parse(fs.readFileSync(paths.currentPath, "utf8")) as unknown,
        sourceName,
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  const {
    document: merged,
    addedIds,
    capturedKeys,
  } = mergeDocuments(existingCurrent, normalized);
  await fsPromises.writeFile(
    paths.currentPath,
    JSON.stringify(merged, null, 2),
  );
  const allocation = persistSourceDocument(saveDir, {
    sourceName,
    document: merged,
    // Bootstrap any retained rows from current.json when SQLite has no snapshot yet.
    capturedKeys,
    importHistory: !stored,
    snapshotPath: paths.snapshotPath,
    latestPath: paths.latestPath,
  });
  return {
    document: merged,
    needsClassification: addedIds.some((id) => isUnclassified(allocation, id)),
  };
}

async function runSourceCapture(
  adapter: SourceManifest,
  options: {
    limit?: number;
    assetsDir?: string;
    saveDir?: string;
    browserOptions?: FeedBrowserConfig;
  } = {},
): Promise<CaptureResult> {
  const {
    limit = DEFAULT_CAPTURE_LIMIT,
    assetsDir = "",
    saveDir = DEFAULT_SAVE_DIR,
    browserOptions = {},
  } = options;
  const document = captureBrowserFeed(adapter, limit, browserOptions);
  return persistCapturedDocument(document, {
    assetsDir,
    saveDir,
  });
}

export async function ingestDocument(
  adapter: SourceManifest,
  raw: unknown,
  { assetsDir, saveDir }: PersistOptions,
) {
  const document = collectPage(adapter, raw);
  return persistCapturedDocument(document, {
    assetsDir,
    saveDir: saveDir || DEFAULT_SAVE_DIR,
  });
}
export { runSourceCapture };
