import type { SourceManifest } from "../../lib/source-manifest.ts";
import { buildBrowserRuntimeScript } from "../browser-runtime/core.ts";

function extractBlueskySourceItemId(
  url: string | null | undefined,
): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url, "https://bsky.app");
    if (!/^https?:$/.test(parsed.protocol) || parsed.hostname !== "bsky.app")
      return null;
    const match = parsed.pathname.match(/\/profile\/([^/]+)\/post\/([^/?#]+)/);
    if (!match) return null;
    return `${match[1]}/post/${match[2]}`;
  } catch {
    return null;
  }
}

function buildExtractionScript(limit: number): string {
  return buildBrowserRuntimeScript(
    limit,
    `
    function getPostUrl(item) {
      return (
        Array.from(item.querySelectorAll('a[href]'))
          .map((link) => link.href || "")
          .find((href) => /\\/profile\\/[^/]+\\/post\\/[^/?#]+/.test(href)) ||
        null
      );
    }

    function getStat(item, testId) {
      const button = item.querySelector('[data-testid="' + testId + '"]');
      const text = textOf(button);
      return text || null;
    }

    function getAuthorLinks(item, postUrl) {
      const links = Array.from(item.querySelectorAll('a[href]'));
      const profileLinks = links.filter((link) => {
        const href = link.href || "";
        return /\\/profile\\//.test(href) && href !== postUrl;
      });
      return {
        handleLink:
          profileLinks.find((link) =>
            textOf(link).replace(/\\u202a|\\u202c|\\u2066|\\u2067|\\u2068|\\u2069/g, "").trim().startsWith("@"),
          ) || null,
        displayLink:
          profileLinks.find((link) => {
            const text = textOf(link).replace(/\\u202a|\\u202c|\\u2066|\\u2067|\\u2068|\\u2069/g, "").trim();
            return text && !text.startsWith("@");
          }) || null,
      };
    }

    function getMedia(item, postUrl, avatarUrl) {
      const images = Array.from(item.querySelectorAll('img[src]'));
      const seen = new Set();
      const media = [];
      for (const img of images) {
        const src = img.currentSrc || img.src || "";
        if (!src || src === avatarUrl || seen.has(src)) continue;
        const rect = img.getBoundingClientRect();
        if (rect.width < 80 || rect.height < 80) continue;
        seen.add(src);
        media.push({
          src,
          href: postUrl,
          alt: img.alt || null,
          media_kind: "image",
        });
      }
      return media;
    }

    function getEmbeddedLinks(item, postUrl) {
      const links = Array.from(item.querySelectorAll('a[href]'));
      const seen = new Set();
      const out = [];
      for (const link of links) {
        const href = link.href || "";
        if (!href || href === postUrl || seen.has(href)) continue;
        if (/\\/profile\\/[^/]+$/.test(href)) continue;
        if (/\\/profile\\/[^/]+\\/post\\//.test(href)) continue;
        seen.add(href);
        out.push({
          href,
          text: textOf(link) || null,
          kind: href.includes("bsky.app") ? "entity" : "link",
        });
      }
      return out;
    }

    function getCards(embeddedLinks) {
      const external = embeddedLinks.find((link) => link.kind === "link");
      if (!external) return [];
      try {
        const url = new URL(external.href);
        return [{
          kind: "external_card",
          href: external.href,
          domain: url.hostname.replace(/^www\\./, ""),
          title: external.text || external.href,
          description: null,
          text: external.text || external.href,
          image_url: null,
        }];
      } catch {
        return [];
      }
    }

    const items = Array.from(document.querySelectorAll('[data-testid^="feedItem-by-"]'))
      .slice(0, limit)
      .map((item, idx) => {
        const postUrl = getPostUrl(item);
        const authorLinks = getAuthorLinks(item, postUrl);
        const handle = textOf(authorLinks.handleLink)
          .replace(/\\u202a|\\u202c|\\u2066|\\u2067|\\u2068|\\u2069/g, "")
          .trim() || null;
        const displayName = textOf(authorLinks.displayLink)
          .replace(/\\u202a|\\u202c|\\u2066|\\u2067|\\u2068|\\u2069/g, "")
          .trim() || null;
        const avatarUrl =
          item.querySelector('[data-testid="userAvatarImage"] img[src]')?.currentSrc ||
          item.querySelector('[data-testid="userAvatarImage"] img[src]')?.src ||
          null;
        const embeddedLinks = getEmbeddedLinks(item, postUrl);
        return {
          source: "bluesky",
          source_item_id: postUrl ? (${extractBlueskySourceItemId.toString()})(postUrl) : null,
          index: idx + 1,
          url: postUrl,
          author: {
            handle,
            display_name: displayName,
            profile_image_url: avatarUrl,
          },
          content: {
            text: multilineTextOf(item.querySelector('[data-testid="postText"]')) || multilineTextOf(item).slice(0, 500),
          },
          stats: {
            reply: getStat(item, "replyBtn"),
            share: getStat(item, "repostBtn"),
            like: getStat(item, "likeBtn"),
            view: null,
          },
          media: getMedia(item, postUrl, avatarUrl),
          cards: getCards(embeddedLinks),
          thread: {
            has_thread_line: false,
            thread_line_height: null,
            thread_line_x: null,
            child_candidate_index: null,
            child_candidate_handle: null,
            child_candidate_url: null,
            relationship_confidence: null,
          },
          embedded_links: embeddedLinks,
        };
      })
      .filter((item) => item.url || item.content.text);

    return JSON.stringify({
      schema_version: 1,
      source: "bluesky",
      captured_at: new Date().toISOString(),
      items,
    });
    `,
  );
}

export const source = {
  name: "bluesky",
  buildExtractionScript,
} satisfies SourceManifest;
export { extractBlueskySourceItemId };
