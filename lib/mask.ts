import { getItemMaskKeys } from "./item.ts";
import { assertFeedDocument } from "./item-shape.ts";
import type {
  FeedDocument,
  FeedItem,
  FeedMask,
  FeedTab,
  FeedTabGroup,
  RawFeedMask,
  RawFeedTab,
} from "./types.ts";

function hasMaskTabs(
  mask: FeedMask | RawFeedMask,
): mask is (FeedMask | RawFeedMask) & { tabs: Array<FeedTab | RawFeedTab> } {
  return "tabs" in mask && Array.isArray(mask.tabs);
}

function hasMaskItemIds(
  mask: FeedMask | RawFeedMask,
): mask is (FeedMask | RawFeedMask) & { item_ids: string[] } {
  return "item_ids" in mask && Array.isArray(mask.item_ids);
}

function getTabGroups(tab: FeedTab | RawFeedTab): FeedTabGroup[] {
  if (Array.isArray(tab.groups)) {
    return tab.groups.map((group) => ({
      ...group,
      item_ids: Array.isArray(group.item_ids) ? group.item_ids : [],
    }));
  }
  if ("item_ids" in tab && Array.isArray(tab.item_ids)) {
    return [{ item_ids: tab.item_ids }];
  }
  return [];
}

function normalizeTab(tab: FeedTab | RawFeedTab): FeedTab {
  const { item_ids: _itemIds, ...normalizedTab } = tab as RawFeedTab;
  return {
    ...normalizedTab,
    groups: getTabGroups(tab),
  };
}

function normalizeMaskTabs(
  mask: FeedMask | RawFeedMask | null | undefined,
): FeedTab[] {
  if (!mask || !hasMaskTabs(mask)) return [];
  return (mask.tabs as Array<FeedTab | RawFeedTab>).map((tab) =>
    normalizeTab(tab),
  );
}

function resolveThreadChild(
  item: FeedItem,
  document: FeedDocument,
  byUrl: Map<string, FeedItem>,
  bySourceAndIndex: Map<string, FeedItem[]>,
): FeedItem | null {
  const thread = item.thread ?? {};
  if (thread.child_candidate_url) {
    return byUrl.get(String(thread.child_candidate_url)) || null;
  }
  if (thread.child_candidate_index == null) {
    return null;
  }

  const source = item.source || document.source || "unknown";
  const key = `${source}:${Number(thread.child_candidate_index)}`;
  const candidates = bySourceAndIndex.get(key) || [];
  return candidates.length === 1 ? (candidates[0] ?? null) : null;
}

function buildThreadLinks(document: FeedDocument): Map<string, string> {
  const items = document.items;
  const byUrl = new Map<string, FeedItem>();
  const bySourceAndIndex = new Map<string, FeedItem[]>();
  const links = new Map<string, string>();

  for (const item of items) {
    if (item?.url) byUrl.set(item.url, item);
    if (item?.index != null) {
      const source = item.source || document.source || "unknown";
      const key = `${source}:${Number(item.index)}`;
      const bucket = bySourceAndIndex.get(key) || [];
      bucket.push(item);
      bySourceAndIndex.set(key, bucket);
    }
  }

  for (const item of items) {
    if (!item?.id) continue;
    const child = resolveThreadChild(item, document, byUrl, bySourceAndIndex);
    if (!child?.id || child.id === item.id) continue;
    links.set(item.id, child.id);
  }

  return links;
}

function orderItemsByThread(
  document: FeedDocument,
  links = buildThreadLinks(document),
): FeedItem[] {
  if (links.size === 0) return document.items;
  const items = new Map(document.items.map((item) => [item.id, item]));
  const parentByChild = new Map<string, string>();
  for (const [parent, child] of links) parentByChild.set(child, parent);

  const ordered: FeedItem[] = [];
  const emitted = new Set<string>();
  for (const item of document.items) {
    if (!item.id) {
      ordered.push(item);
      continue;
    }
    if (emitted.has(item.id)) continue;

    // A row names at most one child. Start at the root, even when a reply came first.
    let root = item.id;
    const ancestors = new Set<string>();
    while (!ancestors.has(root)) {
      const parent = parentByChild.get(root);
      if (!parent) break;
      ancestors.add(root);
      root = parent;
    }
    if (ancestors.has(root)) {
      // Cyclic hints have no root. Keep their capture order.
      emitted.add(item.id);
      ordered.push(item);
      continue;
    }

    let id: string | undefined = root;
    while (id && !emitted.has(id)) {
      ordered.push(items.get(id)!);
      emitted.add(id);
      const child = links.get(id);
      id = child && parentByChild.get(child) === id ? child : undefined;
    }
  }
  return ordered;
}

function indexThreads(document: FeedDocument): Map<string, FeedItem[]> {
  const links = buildThreadLinks(document);
  const threads = new Map<string, FeedItem[]>();
  for (const item of orderItemsByThread(document, links)) {
    if (!item.id) continue;
    // All paths to the same reply share one ordered list, including converging chains.
    let id: string | undefined = item.id;
    const path = new Set<string>();
    while (id && !threads.has(id) && !path.has(id)) {
      path.add(id);
      id = links.get(id);
    }
    const thread = (id && threads.get(id)) || [];
    for (const member of path) threads.set(member, thread);
    thread.push(item);
  }

  // Raw masks may reference aliases. A stable ID always takes precedence.
  for (const item of document.items) {
    if (!item.id) continue;
    const thread = threads.get(item.id);
    if (!thread) continue;
    for (const key of getItemMaskKeys(item)) {
      if (!threads.has(key)) threads.set(key, thread);
    }
  }
  return threads;
}

function applyMask(
  document: FeedDocument,
  mask: FeedMask | RawFeedMask | null,
): FeedDocument {
  if (!mask) return document;
  assertFeedDocument(document, "applyMask");
  if (hasMaskItemIds(mask) && hasMaskTabs(mask)) {
    throw new Error("FeedMask cannot contain both item_ids and tabs");
  }
  if (!hasMaskTabs(mask) && !hasMaskItemIds(mask)) {
    return { ...document, mask };
  }

  const threads = indexThreads(document);
  const items = new Map<string, FeedItem>();
  function select(ids: string[]): string[] {
    const selected = new Set<FeedItem[]>();
    const expanded: string[] = [];
    for (const id of ids) {
      const thread = threads.get(String(id));
      if (!thread || selected.has(thread)) continue;
      selected.add(thread);
      for (const item of thread) {
        if (!item.id) continue;
        expanded.push(item.id);
        items.set(item.id, item);
      }
    }
    return expanded;
  }

  const expandedMask: FeedMask = hasMaskTabs(mask)
    ? {
        ...mask,
        tabs: normalizeMaskTabs(mask).map((tab) => ({
          ...tab,
          groups: tab.groups.map((group) => ({
            ...group,
            item_ids: select(group.item_ids),
          })),
        })),
      }
    : { ...mask, item_ids: select(mask.item_ids) };

  return { ...document, items: [...items.values()], mask: expandedMask };
}

export { applyMask, normalizeMaskTabs, orderItemsByThread };
