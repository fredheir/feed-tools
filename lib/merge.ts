import {
  getPreferredItemKey,
  normalizeItemShape,
  sanitizeItemId,
  sanitizeSourceItemId,
} from "./item-shape.ts";
import type { FeedDocument, FeedItem } from "./types.ts";

type MergeableFeedItem = FeedItem & {
  first_seen_at?: string | null;
  last_seen_at?: string | null;
  capture_count?: number | null;
};

function stableItemKey(item: FeedItem): string {
  return getPreferredItemKey(item, {
    index: item.index,
  });
}

// A new value replaces the stored one unless the new capture left it empty.
function mergeFields<T extends object>(oldValue: T, newValue: T): T {
  const captured = Object.entries(newValue ?? {}).filter(
    ([, value]) =>
      value != null &&
      value !== "" &&
      !(Array.isArray(value) && value.length === 0),
  );
  return { ...oldValue, ...Object.fromEntries(captured) };
}

function mergeItem(
  oldItem: MergeableFeedItem,
  newItem: MergeableFeedItem,
  capturedAt: string | null,
): MergeableFeedItem {
  const previousCaptureCount =
    typeof oldItem.capture_count === "number" &&
    Number.isInteger(oldItem.capture_count)
      ? oldItem.capture_count
      : 1;
  const source = newItem.source || oldItem.source;

  return {
    ...normalizeItemShape({
      ...mergeFields(oldItem, newItem),
      id: sanitizeItemId(source, newItem.id) ?? oldItem.id,
      source_item_id:
        sanitizeSourceItemId(source, newItem.source_item_id) ??
        oldItem.source_item_id,
      author: mergeFields(oldItem.author, newItem.author),
      content: mergeFields(oldItem.content, newItem.content),
      stats: mergeFields(oldItem.stats, newItem.stats),
      thread: mergeFields(oldItem.thread, newItem.thread),
    }),
    first_seen_at: oldItem.first_seen_at || capturedAt,
    last_seen_at: capturedAt,
    capture_count: previousCaptureCount + 1,
  };
}

function normalizeNewItem(
  item: FeedItem,
  source: string | undefined,
  capturedAt: string | null,
): MergeableFeedItem {
  return {
    ...normalizeItemShape(item, {
      source: item.source || source || null,
      index: item.index,
    }),
    first_seen_at: capturedAt,
    last_seen_at: capturedAt,
    capture_count: 1,
  };
}

function normalizeRetainedItem(
  item: MergeableFeedItem,
  source: string | undefined,
  capturedAt: string | null,
): MergeableFeedItem {
  return {
    ...normalizeItemShape(item, {
      source: item.source || source || null,
      index: item.index,
    }),
    first_seen_at: item.first_seen_at || capturedAt,
    last_seen_at: item.last_seen_at || capturedAt,
    capture_count:
      typeof item.capture_count === "number" &&
      Number.isInteger(item.capture_count)
        ? item.capture_count
        : 1,
  };
}

export function mergeDocuments(
  oldDocument: FeedDocument | null | undefined,
  newDocument: FeedDocument,
): { document: FeedDocument; addedIds: string[]; capturedKeys: Set<string> } {
  const previous = oldDocument?.items ?? [];
  const oldByKey = new Map(previous.map((item) => [stableItemKey(item), item]));
  const items: FeedItem[] = [];
  const addedIds: string[] = [];
  const capturedKeys = new Set<string>();

  for (const item of newDocument.items) {
    const key = stableItemKey(item);
    const oldItem = oldByKey.get(key);
    const merged = oldItem
      ? mergeItem(oldItem, item, newDocument.captured_at)
      : normalizeNewItem(item, newDocument.source, newDocument.captured_at);
    if (!oldItem && merged.id) addedIds.push(merged.id);
    items.push(merged);
    capturedKeys.add(key);
  }

  for (const item of previous) {
    if (capturedKeys.has(stableItemKey(item))) continue;
    items.push(
      normalizeRetainedItem(
        item,
        oldDocument?.source,
        oldDocument?.captured_at ?? null,
      ),
    );
  }

  return { document: { ...newDocument, items }, addedIds, capturedKeys };
}
