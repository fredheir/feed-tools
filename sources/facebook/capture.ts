import type { SourceManifest } from "../../lib/source-manifest.ts";
import type {
  BrowserSession,
  FeedItem,
  FeedMedia,
  FeedDocument,
} from "../../lib/types.ts";
import { SOURCE_SIGNIN_TARGETS } from "../../lib/source-metadata.ts";
import { buildBrowserRuntimeScript } from "../browser-runtime/core.ts";
import { parseFacebookLink, stripTracking } from "../../lib/item-shape.ts";
import type { FacebookSnapshotLine } from "./parse.ts";
import {
  cleanAuthorHeading,
  cleanBodyText,
  extractCardFromLabel,
  extractHrefFromHtml,
  extractImageSrcFromHtml,
  isAgeLabel,
  isFacebookItemWorthKeeping,
  isFacebookStopHeading,
  isNoiseStaticText,
  parseSnapshotLine,
} from "./parse.ts";

type FacebookEnrichmentRef = {
  ref: string;
  label?: string | null;
  alt?: string | null;
};

type FacebookCaptureItem = FeedItem & {
  _media_refs?: FacebookEnrichmentRef[];
  _author_image_ref?: string | null;
  _link_refs?: FacebookEnrichmentRef[];
};

function findAuthorImageRef(
  lines: FacebookSnapshotLine[],
  index: number,
  authorName: string,
): string | null {
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const line = lines[cursor];
    if (!line) continue;
    if (line.type === "heading" && line.level === 4) break;
    if (isFacebookStopHeading(line)) break;
    if (line.type !== "link" || !line.ref) continue;
    const label = String(line.label || "");
    if (
      label === authorName ||
      label === `${authorName}, view story` ||
      label.startsWith(`${authorName}, `) ||
      label.includes(authorName)
    ) {
      return line.ref;
    }
  }
  return null;
}

function parsePostBlock(
  lines: FacebookSnapshotLine[],
  index: number,
): { item: FacebookCaptureItem; nextIndex: number } {
  const start = lines[index];
  if (!start) {
    throw new Error("Missing Facebook post heading");
  }
  const authorInfo = cleanAuthorHeading(start.label);
  const authorName = authorInfo.author;
  const item: FacebookCaptureItem = {
    source: "facebook",
    id: null,
    source_item_id: null,
    index: null,
    url: null,
    author: {
      handle: authorName || null,
      display_name: authorName || null,
      profile_image_url: null,
      profile_image_local: null,
    },
    content: {
      text: "",
    },
    stats: {
      reply: null,
      share: null,
      like: null,
      view: null,
    },
    media: [],
    cards: [],
    thread: {
      has_thread_line: false,
      thread_line_height: null,
      thread_line_x: null,
      child_candidate_index: null,
      child_candidate_handle: null,
      child_candidate_url: null,
      relationship_confidence: null,
    },
    embedded_links: [],
    _media_refs: [],
    _author_image_ref: findAuthorImageRef(lines, index, authorName),
    _link_refs: [],
  };

  const contentParts: string[] = [];
  const seenContent = new Set<string>();
  const stack: FacebookSnapshotLine[] = [];

  if (authorInfo.impliedText) {
    contentParts.push(authorInfo.impliedText);
    seenContent.add(authorInfo.impliedText);
  }

  let end = index + 1;
  for (; end < lines.length; end += 1) {
    const line = lines[end];
    if (!line) continue;
    if (
      line.type === "heading" &&
      line.level === 4 &&
      line.label &&
      line.label !== start.label
    ) {
      break;
    }
    if (isFacebookStopHeading(line)) break;

    let parent = stack.at(-1);
    while (parent && line.indent <= parent.indent) {
      stack.pop();
      parent = stack.at(-1);
    }
    const buttonAncestor = [...stack]
      .reverse()
      .find((entry) => entry.type === "button");
    const linkAncestor = [...stack]
      .reverse()
      .find((entry) => entry.type === "link");

    if (line.type === "button") {
      stack.push(line);
      continue;
    }

    if (line.type === "statictext") {
      const text = cleanBodyText(line.label);
      if (buttonAncestor) {
        if (!/^\d[\d,.KkMm]*$/.test(text)) {
          stack.push(line);
          continue;
        }
        if (buttonAncestor.label === "Like") item.stats.like = text;
        if (buttonAncestor.label === "Leave a comment") item.stats.reply = text;
        if (/send this to friends|share/i.test(buttonAncestor.label || "")) {
          item.stats.share = text;
        }
        stack.push(line);
        continue;
      }
      if (linkAncestor) {
        stack.push(line);
        continue;
      }
      if (isNoiseStaticText(text)) {
        stack.push(line);
        continue;
      }
      if (!seenContent.has(text)) {
        seenContent.add(text);
        contentParts.push(text);
      }
      stack.push(line);
      continue;
    }

    if (line.type === "link") {
      const label = cleanBodyText(line.label);
      item._link_refs ??= [];
      item._media_refs ??= [];
      if (line.ref) {
        item._link_refs.push({
          ref: line.ref,
          label,
        });
      }
      if (
        !label ||
        label === authorName ||
        label === "updated his profile picture." ||
        label === `${authorName}, view story` ||
        label === "See translation" ||
        label === "hide post" ||
        isAgeLabel(label)
      ) {
        stack.push(line);
        continue;
      }

      const card = extractCardFromLabel(label);
      if (card) {
        item.cards.push(card);
        stack.push(line);
        continue;
      }

      if (
        label === "No photo description available." ||
        label === "May be pop art" ||
        label === "Es ļoti mīlu māksliniekus"
      ) {
        if (line.ref) item._media_refs.push({ ref: line.ref, alt: label });
        stack.push(line);
        continue;
      }

      stack.push(line);
      continue;
    }
  }

  item.content.text = contentParts.join("\n").trim();
  return { item, nextIndex: end - 1 };
}

function parseSnapshotDocument(snapshot: string, limit: number): FeedDocument {
  const lines = String(snapshot || "")
    .split("\n")
    .map((line) => parseSnapshotLine(line))
    .filter((line): line is FacebookSnapshotLine => Boolean(line));

  const feedStart = lines.findIndex(
    (line) =>
      line.type === "heading" &&
      line.level === 3 &&
      line.label === "Feed posts",
  );
  if (feedStart < 0) {
    return {
      schema_version: 1,
      source: "facebook",
      captured_at: new Date().toISOString(),
      items: [],
    };
  }

  const items: FacebookCaptureItem[] = [];
  for (
    let index = feedStart + 1;
    index < lines.length && items.length < limit;
    index += 1
  ) {
    const line = lines[index];
    if (!line) continue;
    if (isFacebookStopHeading(line) && line.label !== "Reels") break;
    if (line.type !== "heading" || line.level !== 4) continue;
    const { item, nextIndex } = parsePostBlock(lines, index);
    if (item.author.handle && item.content.text) {
      item.index = items.length + 1;
      items.push(item);
    }
    index = Math.max(index, nextIndex);
  }

  return {
    schema_version: 1,
    source: "facebook",
    captured_at: new Date().toISOString(),
    items,
  };
}

function enrichFacebookItem(
  item: FacebookCaptureItem,
  browser: BrowserSession,
): FacebookCaptureItem {
  const media: FeedMedia[] = [];
  const embeddedLinks: FeedItem["embedded_links"] = [];
  const seenEmbeddedLinks = new Set<string>();
  for (const ref of item._media_refs ?? []) {
    try {
      const html = browser.getHtml(`@${ref.ref}`);
      const src = extractImageSrcFromHtml(html);
      if (!src) continue;
      media.push({
        src,
        href: null,
        alt: ref.alt || null,
        media_kind: "image",
      });
    } catch (err) {
      // Snapshot ref missing or DOM changed while resolving media.
      void err;
    }
  }

  let profileImageUrl = item.author?.profile_image_url || null;
  if (item._author_image_ref) {
    try {
      const html = browser.getHtml(`@${item._author_image_ref}`);
      profileImageUrl = extractImageSrcFromHtml(html) || profileImageUrl;
    } catch (err) {
      // Author image ref may be stale or missing.
      void err;
    }
  }

  let permalinkUrl = item.url || null;
  let sourceItemId = item.source_item_id || null;
  for (const linkRef of item._link_refs ?? []) {
    if (!linkRef.ref) continue;
    try {
      const html = browser.getHtml(`@${linkRef.ref}`);
      const link = parseFacebookLink(extractHrefFromHtml(html));
      if (!link) continue;
      const { href, kind } = link;
      if (link.sourceItemId) {
        if (!permalinkUrl) {
          permalinkUrl = href;
          sourceItemId = link.sourceItemId;
        }
        continue;
      }
      if (seenEmbeddedLinks.has(href)) continue;
      seenEmbeddedLinks.add(href);
      embeddedLinks.push({
        href,
        text: linkRef.label || null,
        kind,
      });
    } catch (err) {
      void err;
    }
  }

  const { _author_image_ref, _link_refs, _media_refs, ...normalized } = item;
  return {
    ...normalized,
    source_item_id: sourceItemId,
    url: permalinkUrl,
    author: {
      handle: item.author.handle,
      display_name: item.author.display_name,
      profile_image_url: profileImageUrl,
      profile_image_local: item.author.profile_image_local,
    },
    embedded_links: embeddedLinks,
    media,
  };
}

function captureFacebookSnapshot(browser: BrowserSession): string {
  const hasMain = browser.evalJson<boolean>(
    `(() => JSON.stringify(Boolean(document.querySelector("main"))))()`,
  );
  if (hasMain) {
    return browser.snapshotText(["-c", "-s", "main"]);
  }
  return browser.snapshotText(["-c"]);
}

function readPage(browser: BrowserSession, limit: number) {
  const document = parseSnapshotDocument(
    captureFacebookSnapshot(browser),
    limit * 2,
  );
  return {
    ...document,
    items: document.items.map((item) => enrichFacebookItem(item, browser)),
  };
}

// The Chrome adapter reads rendered articles instead of accessibility snapshots.
function buildExtractionScript(limit: number): string {
  return buildBrowserRuntimeScript(
    limit,
    `
    const FB_BASE = ${JSON.stringify(new URL(SOURCE_SIGNIN_TARGETS.facebook.url).origin)};
    const RESERVED_PLAIN_PROFILE_SLUGS = new Set([
      'ads',
      'events',
      'friends',
      'gaming',
      'groups',
      'home',
      'login',
      'marketplace',
      'messages',
      'notifications',
      'pages',
      'plugins',
      'reel',
      'reels',
      'search',
      'sharer',
      'stories',
      'watch',
    ]);

    function articleLinks(root) {
      const links=[];
      for(const anchor of root.querySelectorAll('a[href]')) {
        const link=parseFacebookLink(anchor.getAttribute('href'));
        if(link) links.push({...link, text:textOf(anchor) || null});
      }
      return links;
    }

    function pickAuthorLink(root) {
      const links = Array.from(root.querySelectorAll('h2 a[href], h3 a[href], h4 a[href], strong a[href]'));
      for (const link of links) {
        const text = textOf(link);
        if (text && text.length > 1) return link;
      }
      return pickPlainAuthorLink(root);
    }

    function pickPlainAuthorLink(root) {
      // Fallback: first profile/page link with non-empty text.
      const fallback = Array.from(root.querySelectorAll('a[href]')).find((link) => {
        const href = link.getAttribute('href') || '';
        const text = textOf(link);
        return text.length > 1 && isPlainProfileHref(href);
      });
      return fallback || null;
    }

    function isPlainProfileHref(href) {
      const value = String(href || '');
      if (parseFacebookLink(value)?.sourceItemId) return false;
      const match = value.match(/^\\/([A-Za-z0-9._-]+)\\/?(?:$|[?#])/);
      if (!match) return false;
      const slug = match[1].toLowerCase();
      return !RESERVED_PLAIN_PROFILE_SLUGS.has(slug);
    }

    function pickAuthorImage(root, authorName) {
      const images = Array.from(root.querySelectorAll('image[xlink\\\\:href], svg image, img[src]'));
      for (const img of images) {
        const alt = String(img.getAttribute('alt') || img.getAttribute('aria-label') || '').trim();
        const xlink = img.getAttribute('xlink:href') || img.getAttribute('href');
        const src = img.currentSrc || img.src || xlink || null;
        if (!src) continue;
        if (alt && authorName && alt.includes(authorName)) return src;
        if (/profile/i.test(alt)) return src;
      }
      return null;
    }

    function isNoiseRoot(root, permalink) {
      const text = (root.innerText || '').replace(/\\s+/g, ' ').trim();
      if (!text) return true;
      if (/^People you may know/i.test(text)) return true;
      if (/^Suggested for you/i.test(text)) return true;
      if (/^Friend requests/i.test(text)) return true;
      if (/^Stories/i.test(text)) return true;
      if (/^Reels\\b/i.test(text)) return true;
      if (!root.querySelector('h2, h3, h4, strong a[href]') && !(permalink && pickPlainAuthorLink(root))) return true;
      return false;
    }

    function getStats(root) {
      const text = multilineTextOf(root);
      function pick(re) {
        const m = text.match(re);
        return m ? normalizeCount(m[1]) : null;
      }
      return {
        like: pick(/(\\d[\\d,.KkMm]*)\\s+(?:reactions?|likes?)/i),
        reply: pick(/(\\d[\\d,.KkMm]*)\\s+comments?/i),
        share: pick(/(\\d[\\d,.KkMm]*)\\s+shares?/i),
        view: pick(/(\\d[\\d,.KkMm]*)\\s+views?/i),
      };
    }

    function getMedia(root, authorImageUrl) {
      const out = [];
      const seen = new Set();
      for (const video of Array.from(root.querySelectorAll('video[poster], video[src]'))) {
        const src = video.getAttribute('poster') || video.getAttribute('src') || null;
        if (!src || seen.has(src)) continue;
        seen.add(src);
        out.push({
          src,
          href: video.closest('a[href]')?.href || null,
          alt: video.getAttribute('aria-label') || 'video',
          media_kind: 'video',
        });
      }
      for (const img of Array.from(root.querySelectorAll('img[src]'))) {
        const src = img.currentSrc || img.src || '';
        if (!src || src === authorImageUrl || seen.has(src)) continue;
        const rect = img.getBoundingClientRect();
        if (rect.width < 120 && rect.height < 120) continue;
        seen.add(src);
        out.push({
          src,
          href: img.closest('a[href]')?.href || null,
          alt: img.getAttribute('alt') || null,
          media_kind: 'image',
        });
      }
      return out;
    }

    function getPostText(root, authorName) {
      const blocks = Array.from(root.querySelectorAll('[data-ad-preview="message"], [data-ad-comet-preview="message"], div[dir="auto"]'));
      const candidates = blocks
        .map((node) => multilineTextOf(node))
        .filter((text) => text && text !== authorName && text.length > 12);
      candidates.sort((a, b) => b.length - a.length);
      if (candidates[0]) return candidates[0];
      const lines = linesOf(root);
      return lines
        .filter((line) => line && line !== authorName && line.length > 12 && !/^\\d+[smhdwy]$/i.test(line))
        .slice(0, 4)
        .join('\\n');
    }

    function getEmbeddedLinks(links) {
      const out=[];
      const seen=new Set();
      for (const {href,kind,sourceItemId,text} of links) {
        if(sourceItemId || seen.has(href)) continue;
        if (kind==='entity') {
          const pathname=new URL(href).pathname;
          if (/^\\/(?:plugins|sharer|home|login|stories)(?:\\/|$)/i.test(pathname)) continue;
          if (/^\\/[A-Za-z0-9._-]+\\/?$/.test(pathname)) continue;
        }
        seen.add(href);
        out.push({href,text,kind});
      }
      return out;
    }

    function candidateRoots() {
      const seen = new Set();
      const roots = [];
      for (const selector of ['[role="article"]', '[aria-posinset]']) {
        for (const node of Array.from(document.querySelectorAll(selector))) {
          if (seen.has(node)) continue;
          if (selector === '[role="article"]' && node.parentElement?.closest('[role="article"]')) continue;
          seen.add(node);
          roots.push(node);
        }
      }
      return roots;
    }

    const items = candidateRoots()
      .slice(0, limit * 3)
      .map((root) => {
        const links=articleLinks(root);
        const permalink=links.find(link=>link.sourceItemId);
        if (isNoiseRoot(root,permalink)) return null;
        const authorLink = pickAuthorLink(root);
        const authorName = textOf(authorLink) || null;
        const authorHref = authorLink?.href ? makeAbsoluteUrl(authorLink.getAttribute('href'), FB_BASE) : null;
        const authorImageUrl = pickAuthorImage(root, authorName);
        const text = getPostText(root, authorName);
        if (!text || text.length < 12) return null;
        return {
          url: permalink?.href ?? null,
          author: {
            handle: authorName,
            display_name: authorName,
            profile_image_url: authorImageUrl,
            profile_url: authorHref,
          },
          content: { text },
          stats: getStats(root),
          media: getMedia(root, authorImageUrl),
          cards: [],
          embedded_links: getEmbeddedLinks(links),
          thread: {
            has_thread_line: false,
            thread_line_height: null,
            thread_line_x: null,
            child_candidate_index: null,
            child_candidate_handle: null,
            child_candidate_url: null,
            relationship_confidence: null,
          },
        };
      })
      .filter(Boolean)
      .slice(0, limit);

    return JSON.stringify({
      schema_version: 1,
      source: "facebook",
      captured_at: new Date().toISOString(),
      items,
    });
    `,
    [stripTracking, parseFacebookLink],
  );
}

export const source = {
  name: "facebook",
  buildExtractionScript,
  readPage,
  shouldInclude: isFacebookItemWorthKeeping,
} satisfies SourceManifest;
