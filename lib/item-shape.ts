import { isRecord } from "./coerce.ts";
import * as crypto from "node:crypto";
import type {
  FeedCard,
  FeedDocument,
  FeedEmbeddedLink,
  FeedItem,
  FeedMedia,
  FeedThread,
} from "./types.ts";

type LooseFeedItem = Partial<FeedItem> & {
  text?: string | null;
  stats?: Partial<FeedItem["stats"]> | null;
  author?: Partial<FeedItem["author"]> | null;
  content?: Partial<FeedItem["content"]> | null;
  thread?: Partial<FeedThread> | null;
  media?: FeedMedia[] | null;
  cards?: FeedCard[] | null;
  embedded_links?: FeedEmbeddedLink[] | null;
};

function valueOrNull<T>(value: T | null | undefined | ""): T | null {
  return value == null || value === "" ? null : value;
}

function normalizeArray<T>(value: T[] | null | undefined): T[] {
  return Array.isArray(value) ? value : [];
}

function normalizeObject<T extends object>(value: unknown): Partial<T> {
  return isRecord(value) ? (value as Partial<T>) : {};
}

function isFallbackItemId(value: string | null | undefined): boolean {
  return /:(synthetic|row):/.test(String(value || ""));
}

function isGenericLinkedInPostsPath(value: string | null | undefined): boolean {
  return /^\/company\/[^/]+\/posts\/?$/.test(String(value || ""));
}

function isGenericLinkedInPostsId(value: string | null | undefined): boolean {
  return /^linkedin:\/company\/[^/]+\/posts\/?$/.test(String(value || ""));
}

export function sanitizeSourceItemId(
  source: string,
  value: string | null | undefined,
): string | null {
  const normalized = valueOrNull(value);
  if (!normalized) return null;
  if (source === "linkedin" && isGenericLinkedInPostsPath(normalized)) {
    return null;
  }
  return String(normalized);
}

export function sanitizeItemId(
  source: string,
  value: string | null | undefined,
): string | null {
  const normalized = valueOrNull(value);
  if (!normalized) return null;
  if (source === "linkedin" && isGenericLinkedInPostsId(normalized)) {
    return null;
  }
  return String(normalized);
}

export function stripTracking(parsed: URL): void {
  parsed.hash = "";
  for (const key of [...parsed.searchParams.keys()]) {
    if (
      key.startsWith("utm_") ||
      [
        "fbclid",
        "ref",
        "refsrc",
        "trackingId",
        "trk",
        "trkEmail",
        "midToken",
      ].includes(key)
    )
      parsed.searchParams.delete(key);
  }
  if (!parsed.searchParams.size) parsed.search = "";
}

// Both the snapshot extractor and the code sent to Chrome use this function.
export function parseFacebookLink(value: string | null | undefined) {
  if (!value?.trim()) return null;
  let current = value;
  for (let depth = 0; depth < 4; depth++) {
    const base = depth ? undefined : "https://www.facebook.com";
    if (!URL.canParse(current, base)) return null;
    const parsed = new URL(current, base);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:")
      return null;
    stripTracking(parsed);
    const host = parsed.hostname;
    if (host !== "facebook.com" && !host.endsWith(".facebook.com"))
      return { href: parsed.href, kind: "link", sourceItemId: null } as const;
    const path = parsed.pathname.replace(/\/+$/, "");
    const lower = path.toLowerCase();
    const params = parsed.searchParams;
    const redirect = host === "l.facebook.com" || host === "lm.facebook.com";
    if (redirect || lower === "/plugins/post.php") {
      const target = params.get(redirect ? "u" : "href");
      if (!target) return null;
      current = target;
      continue;
    }
    parsed.protocol = "https:";
    parsed.host = "www.facebook.com";
    parsed.pathname = path;
    for (const key of [...params.keys()]) {
      if (
        key.startsWith("__") ||
        ["comment_id", "reply_comment_id", "notif_id"].includes(key)
      )
        params.delete(key);
    }
    let sourceItemId: string | null = null;
    const queryPost =
      lower === "/photo"
        ? (["photo", "fbid"] as const)
        : lower === "/watch"
          ? (["watch", "v"] as const)
          : lower === "/permalink.php"
            ? (["permalink", "story_fbid"] as const)
            : null;
    if (queryPost) {
      parsed.pathname = lower;
      const [kind, key] = queryPost;
      const id = params.get(key);
      if (id) {
        const author = kind === "permalink" ? params.get("id") : null;
        parsed.search = "";
        params.set(key, id);
        if (author) params.set("id", author);
        sourceItemId = `${kind}:${id}`;
      }
    } else {
      const group = path.match(
        /^\/groups\/[^/]+\/(?:posts|permalink)\/([^/]+)/i,
      );
      const reel = path.match(/^\/reel\/(\d+)(?:\/|$)/i);
      const video = path.match(/\/videos\/(\d+)(?:\/|$)/i);
      const post = path.match(/^\/[^/]+\/posts\/([^/]+)/i);
      if (group) sourceItemId = `groups:${group[1]}`;
      else if (reel) sourceItemId = `reel:${reel[1]}`;
      else if (video) sourceItemId = `video:${video[1]}`;
      else if (post) sourceItemId = `posts:${post[1]}`;
    }
    return { href: parsed.href, kind: "entity", sourceItemId } as const;
  }
  return null;
}

export function instagramPostId(url: string | null | undefined): string | null {
  if (!url || !URL.canParse(url, "https://www.instagram.com")) return null;
  const parsed = new URL(url, "https://www.instagram.com");
  if (
    !/^https?:$/.test(parsed.protocol) ||
    !/(^|\.)instagram\.com$/.test(parsed.hostname)
  )
    return null;
  const match = parsed.pathname.match(/^\/(p|reel|tv)\/([^/]+)\/?$/);
  return match ? `${match[1]}:${match[2]}` : null;
}

const socialHosts: Record<string, string> = {
  instagram: "www.instagram.com",
  linkedin: "www.linkedin.com",
  x: "x.com",
  youtube: "www.youtube.com",
};

export function parseItemLink(
  source: string,
  value: string | null | undefined,
) {
  if (!value) return null;
  if (source === "facebook") return parseFacebookLink(value);
  const host = Object.hasOwn(socialHosts, source) ? socialHosts[source] : null;
  const base = host ? `https://${host}` : undefined;
  if (!URL.canParse(value, base)) return null;
  const parsed = new URL(value, base);
  if (!/^https?:$/.test(parsed.protocol)) return null;
  stripTracking(parsed);
  if (!host) return { href: parsed.href };
  const domain = host.replace(/^www\./, "");
  const shortVideo = source === "youtube" && parsed.hostname === "youtu.be";
  const twitter = source === "x" && /(^|\.)twitter\.com$/.test(parsed.hostname);
  if (
    !shortVideo &&
    !twitter &&
    parsed.hostname !== domain &&
    !parsed.hostname.endsWith(`.${domain}`)
  )
    return { href: parsed.href };

  parsed.hostname = host;
  parsed.pathname = parsed.pathname.replace(/\/+$/, "");
  if (source === "x") parsed.search = "";
  if (source === "instagram")
    return { href: parsed.href, sourceItemId: instagramPostId(parsed.href) };
  if (source === "youtube") {
    const short = parsed.pathname.match(/^\/shorts\/([^/]+)/)?.[1];
    if (short && !shortVideo) {
      parsed.pathname = `/shorts/${short}`;
      parsed.search = "";
      return { href: parsed.href, sourceItemId: short };
    }
    if (shortVideo || parsed.pathname === "/watch") {
      const video = shortVideo
        ? parsed.pathname.split("/")[1]
        : parsed.searchParams.get("v");
      const list = parsed.searchParams.get("list");
      parsed.pathname = "/watch";
      parsed.search = "";
      if (video) parsed.searchParams.set("v", video);
      else if (list) parsed.searchParams.set("list", list);
      return { href: parsed.href, sourceItemId: video || null };
    }
  }
  return { href: parsed.href };
}

export function assertFeedDocument(
  document: unknown,
  context = "operation",
): asserts document is FeedDocument {
  if (!isRecord(document) || !Array.isArray(document.items)) {
    throw new Error(
      `Expected standardized feed document with .items array in ${context}`,
    );
  }
}

function isGenericIdentityUrl(
  source: string,
  value: string | null | undefined,
): boolean {
  if (source !== "linkedin" || !value) return false;
  const parsed = new URL(value);
  return (
    parsed.hostname === "www.linkedin.com" &&
    isGenericLinkedInPostsPath(parsed.pathname)
  );
}

function itemIdentity(item: LooseFeedItem, source: string) {
  const link = parseItemLink(source, item.url);
  return {
    url: link?.href ?? null,
    sourceItemId:
      link?.sourceItemId ?? sanitizeSourceItemId(source, item.source_item_id),
  };
}

function getSyntheticItemId(
  item: LooseFeedItem,
  source: string,
  url: string | null,
): string {
  const authorHandle = valueOrNull(item?.author?.handle) || "";
  const contentText =
    valueOrNull(item?.content?.text) || valueOrNull(item?.text) || "";
  const firstLink =
    valueOrNull(item?.embedded_links?.[0]?.href) ||
    valueOrNull(item?.cards?.[0]?.href) ||
    "";
  const firstMedia =
    valueOrNull(item?.media?.[0]?.src) ||
    valueOrNull(item?.media?.[0]?.href) ||
    "";
  const fingerprint = [
    source,
    authorHandle,
    contentText,
    firstLink,
    firstMedia,
    url,
  ].join("\n");
  const hash = crypto
    .createHash("sha1")
    .update(fingerprint)
    .digest("hex")
    .slice(0, 12);
  return `${source}:synthetic:${hash}`;
}

export function getPreferredItemKey(
  item: LooseFeedItem,
  fallback: { source?: string | null; index?: number | null } = {},
): string {
  const source = item?.source || fallback.source || "unknown";
  const itemId = sanitizeItemId(source, item?.id);
  if (itemId && !isFallbackItemId(itemId)) return itemId;
  const { url, sourceItemId } = itemIdentity(item, source);
  if (sourceItemId) return `${source}:${sourceItemId}`;
  if (url && !isGenericIdentityUrl(source, url)) return url;
  if (itemId) return itemId;
  return getSyntheticItemId(item, source, url);
}

export function normalizeItemShape(
  item: LooseFeedItem,
  fallback: { source?: string | null; index?: number | null } = {},
): FeedItem {
  const source = item?.source || fallback.source || "unknown";
  const { url, sourceItemId } = itemIdentity(item, source);
  const author = normalizeObject<FeedItem["author"]>(item?.author);
  const content = normalizeObject<FeedItem["content"]>(item?.content);
  const thread = normalizeObject<FeedThread>(item?.thread);
  const itemId = sanitizeItemId(source, item?.id);

  return {
    id:
      itemId ||
      (sourceItemId
        ? `${source}:${sourceItemId}`
        : getSyntheticItemId(item, source, url)),
    source,
    source_item_id: sourceItemId,
    index: item?.index ?? fallback.index ?? null,
    url,
    author: {
      handle: valueOrNull(author.handle),
      display_name: valueOrNull(author.display_name),
      profile_image_url: valueOrNull(author.profile_image_url),
      profile_image_local: valueOrNull(author.profile_image_local),
    },
    content: {
      text: valueOrNull(content.text) || "",
    },
    stats: {
      reply: valueOrNull(item?.stats?.reply),
      share: valueOrNull(item?.stats?.share),
      like: valueOrNull(item?.stats?.like),
      view: valueOrNull(item?.stats?.view),
    },
    media: normalizeArray(item?.media),
    cards: normalizeArray(item?.cards),
    thread: {
      has_thread_line: Boolean(thread.has_thread_line),
      thread_line_height: valueOrNull(thread.thread_line_height),
      thread_line_x: valueOrNull(thread.thread_line_x),
      child_candidate_index: valueOrNull(thread.child_candidate_index),
      child_candidate_handle: valueOrNull(thread.child_candidate_handle),
      child_candidate_url: valueOrNull(thread.child_candidate_url),
      relationship_confidence: valueOrNull(thread.relationship_confidence),
    },
    embedded_links: normalizeArray(item?.embedded_links),
  };
}
