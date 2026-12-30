import { isRecord } from "./coerce.ts";
import { buildNormalizedFeedDocument } from "./feed-document-normalize.ts";
import { getPreferredItemKey, normalizeItemShape } from "./item-shape.ts";
import type { SourceManifest } from "./source-manifest.ts";
import type { FeedDocument, FeedItem } from "./types.ts";

function assertMatchingSource(
  value: unknown,
  sourceName: string,
  context: string,
): void {
  if (value == null) return;
  if (typeof value !== "string" || value !== sourceName) {
    throw new Error(
      `Invalid ${sourceName} capture document: ${context} must match source "${sourceName}"`,
    );
  }
}

function assertCapturedAtValue(value: unknown, sourceName: string): void {
  if (value !== undefined && value !== null && typeof value !== "string") {
    throw new Error(
      `Invalid ${sourceName} capture document: captured_at must be a string or null`,
    );
  }
}

function normalizeItem(
  item: unknown,
  fallback: { source: string; index: number },
): FeedItem {
  if (!isRecord(item)) {
    throw new Error(
      `Invalid ${fallback.source} capture document: item ${fallback.index} must be an object`,
    );
  }
  assertMatchingSource(
    item.source,
    fallback.source,
    `item ${fallback.index} source`,
  );
  return normalizeItemShape(item, fallback);
}

export function normalizeDocument(
  document: unknown,
  sourceName: string,
  readItems?: SourceManifest["readItems"],
): FeedDocument {
  if (!isRecord(document))
    throw new Error(`Invalid ${sourceName} capture document`);
  if (document.schema_version !== undefined && document.schema_version !== 1) {
    throw new Error(
      `Invalid ${sourceName} capture document: schema_version must be 1`,
    );
  }

  assertMatchingSource(document.source, sourceName, "document source");
  assertCapturedAtValue(document.captured_at, sourceName);

  const items = readItems ? readItems(document) : document.items;
  if (!Array.isArray(items)) {
    throw new Error(`Invalid ${sourceName} capture document`);
  }

  return buildNormalizedFeedDocument(
    { items },
    {
      source: sourceName,
      schemaVersion: 1,
      capturedAt:
        typeof document.captured_at === "string" && document.captured_at
          ? document.captured_at
          : new Date().toISOString(),
      normalizeItem,
    },
  );
}

export function collectPage(
  adapter: SourceManifest,
  raw: unknown,
  seen = new Set<string>(),
): FeedDocument {
  const source = adapter.name;
  const document = normalizeDocument(raw, source, adapter.readItems);
  const items = document.items.filter((item) => {
    if (adapter.shouldInclude && !adapter.shouldInclude(item)) return false;
    const key = getPreferredItemKey(item, { source });
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { ...document, items };
}
