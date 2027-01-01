import type { SourceManifest } from "../../lib/source-manifest.ts";
import { buildBrowserRuntimeScript } from "../browser-runtime/core.ts";
import { instagramPostId } from "../../lib/item-shape.ts";

export function isInstagramProfileUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  if (!URL.canParse(url, "https://www.instagram.com")) return false;
  const parsed = new URL(url, "https://www.instagram.com");
  if (
    !/^https?:$/.test(parsed.protocol) ||
    !/(^|\.)instagram\.com$/.test(parsed.hostname)
  )
    return false;
  const handle = parsed.pathname.match(/^\/([^/?#]+)\/?$/)?.[1];
  if (!handle) return false;
  return ![
    "accounts",
    "about",
    "api",
    "developer",
    "direct",
    "explore",
    "legal",
    "reels",
    "stories",
    "web",
  ].includes(handle.toLowerCase());
}

function instagramIsCountLike(value: unknown): boolean {
  return /^\d[\d,.KkMm]*$/.test(
    String(value || "")
      .replace(/\s+/g, " ")
      .trim(),
  );
}

function instagramIsTimeLike(value: unknown): boolean {
  return /^\d+[smhdwy]$/i.test(
    String(value || "")
      .replace(/\s+/g, " ")
      .trim(),
  );
}

function instagramIsNoiseLine(value: unknown): boolean {
  const text = String(value || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return true;
  return (
    text === "•" ||
    text === "more" ||
    text === "See translation" ||
    text === "Suggested for you" ||
    text === "Follow" ||
    text === "Original audio" ||
    text === "Learn more" ||
    text === "Shop now" ||
    text === "Ad" ||
    instagramIsTimeLike(text)
  );
}

function buildExtractionScript(limit: number): string {
  return buildBrowserRuntimeScript(
    limit,
    `
    function getPermalink(root) {
      const links = Array.from(root.querySelectorAll("a[href]"));
      return links
        .map((link) => makeAbsoluteUrl(link.getAttribute("href"), "https://www.instagram.com"))
        .find((href) => href && instagramPostId(href)) || null;
    }

    function getAuthorLink(root, permalinkUrl) {
      const links = Array.from(root.querySelectorAll("a[href]"));
      return links
        .map((link) => ({
          href: makeAbsoluteUrl(link.getAttribute("href"), "https://www.instagram.com"),
          text: textOf(link),
        }))
        .find((link) => link.href && link.href !== permalinkUrl && isInstagramProfileUrl(link.href) && link.text) || null;
    }

    function getProfileImageUrl(root, authorName) {
      const images = Array.from(root.querySelectorAll("img[src]"));
      const profileMatch = images.find((img) => {
        const alt = String(img.getAttribute("alt") || "").replace(/\\s+/g, " ").trim();
        return /profile picture$/i.test(alt) || (authorName && alt.includes(authorName));
      });
      return profileMatch?.currentSrc || profileMatch?.src || null;
    }

    function getLargeMedia(root, profileImageUrl) {
      const allMedia = Array.from(root.querySelectorAll("img[src], video"));
      const videos = allMedia.filter((node) => node.tagName === "VIDEO");
      const largeImages = allMedia
        .filter((node) => node.tagName === "IMG")
        .map((img) => ({
          src: img.currentSrc || img.src || null,
          alt: String(img.getAttribute("alt") || "").trim() || null,
          width: img.naturalWidth || img.width || 0,
          height: img.naturalHeight || img.height || 0,
        }))
        .filter((img) => img.src && img.src !== profileImageUrl && img.width >= 300 && img.height >= 300);

      if (videos.length > 0) {
        const video = videos[0];
        const poster = video.poster || largeImages[0]?.src || null;
        return [{
          src: poster,
          href: null,
          alt: largeImages[0]?.alt || null,
          media_kind: "video",
          width: video.videoWidth || largeImages[0]?.width || null,
          height: video.videoHeight || largeImages[0]?.height || null,
        }];
      }

      const seen = new Set();
      return largeImages
        .filter((img) => {
          if (!img.src || seen.has(img.src)) return false;
          seen.add(img.src);
          return true;
        })
        .map((img) => ({
          src: img.src,
          href: null,
          alt: img.alt,
          media_kind: "image",
          width: img.width,
          height: img.height,
        }));
    }

    function getEmbeddedLinks(root, permalinkUrl, authorHref) {
      const links = Array.from(root.querySelectorAll("a[href]"));
      const seen = new Set();
      return links
        .map((link) => ({
          href: makeAbsoluteUrl(link.getAttribute("href"), "https://www.instagram.com"),
          text: textOf(link),
        }))
        .filter((link) => {
          if (!link.href || seen.has(link.href)) return false;
          if (link.href === permalinkUrl || link.href === authorHref) return false;
          if (instagramPostId(link.href)) return false;
          seen.add(link.href);
          return true;
        })
        .map((link) => ({
          href: link.href,
          text: link.text || null,
          kind: /\\/reels\\/audio\\//.test(link.href) || /\\/explore\\/locations\\//.test(link.href) ? "entity" : "link",
        }));
    }

    function getStatsAndCaption(root, authorText) {
      const lines = linesOf(root);
      const firstAuthorIndex = lines.findIndex((line) => line === authorText);
      const repeatedAuthorIndex = lines.findIndex((line, index) => index > firstAuthorIndex && line === authorText);
      const countBlock = repeatedAuthorIndex > 0
        ? lines.slice(Math.max(0, firstAuthorIndex + 1), repeatedAuthorIndex).filter(instagramIsCountLike)
        : [];
      const captionStart = repeatedAuthorIndex >= 0 ? repeatedAuthorIndex + 1 : 0;
      const captionLines = lines
        .slice(captionStart)
        .filter((line) => !instagramIsNoiseLine(line) && !instagramIsCountLike(line) && line !== authorText);

      return {
        stats: {
          like: countBlock[0] || null,
          reply: countBlock[1] || null,
          share: countBlock[2] || null,
          view: countBlock[3] || null,
        },
        caption: captionLines.join("\\n").trim(),
      };
    }

    const items = Array.from(document.querySelectorAll("main article"))
      .slice(0, limit * 3)
      .map((article, idx) => {
        const permalinkUrl = getPermalink(article);
        const authorLink = getAuthorLink(article, permalinkUrl);
        const authorText = authorLink?.text || null;
        const authorHref = authorLink?.href || null;
        const profileImageUrl = getProfileImageUrl(article, authorText);
        const parsed = getStatsAndCaption(article, authorText);
        const media = getLargeMedia(article, profileImageUrl)
          .map((item) => ({
            ...item,
            href: permalinkUrl,
          }))
          .filter((item) => item.src || (item.media_kind === "video" && permalinkUrl));
        const embeddedLinks = getEmbeddedLinks(article, permalinkUrl, authorHref);

        return {
          source: "instagram",
          source_item_id: null,
          index: idx + 1,
          url: permalinkUrl,
          author: {
            handle: authorText ? "@" + authorText.replace(/^@/, "") : null,
            display_name: null,
            profile_image_url: profileImageUrl,
          },
          content: {
            text: parsed.caption,
          },
          stats: parsed.stats,
          media,
          cards: [],
          embedded_links: embeddedLinks,
        };
      })
      .filter((item) => item.url || item.content.text || item.media.length > 0);

    return JSON.stringify({
      schema_version: 1,
      source: "instagram",
      captured_at: new Date().toISOString(),
      items,
    });
    `,
    [
      instagramPostId,
      isInstagramProfileUrl,
      instagramIsCountLike,
      instagramIsTimeLike,
      instagramIsNoiseLine,
    ],
  );
}

export const source = {
  name: "instagram",
  buildExtractionScript,
  shouldInclude: (item) => Boolean(item.url && item.source_item_id),
} satisfies SourceManifest;
