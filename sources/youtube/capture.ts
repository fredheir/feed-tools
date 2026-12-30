import type { SourceManifest } from "../../lib/source-manifest.ts";
import { buildBrowserRuntimeScript } from "../browser-runtime/core.ts";

type RawYouTubeCard = {
  kind?: "video" | "short";
  url?: string | null;
  title?: string | null;
  authorName?: string | null;
  authorUrl?: string | null;
  viewText?: string | null;
  publishedText?: string | null;
  durationText?: string | null;
  thumbnailUrl?: string | null;
  profileImageUrl?: string | null;
  sponsored?: boolean | null;
};

function parseDurationSeconds(value: string | null | undefined): number | null {
  const text = String(value || "").trim();
  if (!text || /live/i.test(text)) return null;
  if (text.includes(":")) {
    const parts = text
      .split(":")
      .map((part) => Number.parseInt(part, 10))
      .filter((part) => Number.isFinite(part));
    if (parts.length === 0) return null;
    return parts.reduce((total, part) => total * 60 + part, 0);
  }

  const unitMatches = Array.from(
    text.matchAll(
      /(\d+)\s*(hour|hours|hr|hrs|minute|minutes|min|mins|second|seconds|sec|secs)\b/gi,
    ),
  );
  if (unitMatches.length === 0) return null;

  let totalSeconds = 0;
  for (const match of unitMatches) {
    const amount = Number.parseInt(match[1] || "", 10);
    const unit = String(match[2] || "").toLowerCase();
    if (!Number.isFinite(amount)) continue;
    if (unit.startsWith("hour") || unit === "hr" || unit === "hrs") {
      totalSeconds += amount * 3600;
      continue;
    }
    if (unit.startsWith("min")) {
      totalSeconds += amount * 60;
      continue;
    }
    totalSeconds += amount;
  }

  return totalSeconds > 0 ? totalSeconds : null;
}

function cleanText(value: string | null | undefined): string {
  const rawText = String(value || "");
  if (!rawText) return "";
  return rawText.replace(/\s+/g, " ").trim();
}

function readCards(payload: Record<string, unknown>) {
  if (!Array.isArray(payload.cards))
    throw new Error("Invalid youtube extraction payload");
  return (payload.cards as RawYouTubeCard[])
    .filter((card) => cleanText(card?.title) && cleanText(card?.url))
    .map((card) => ({
      url: card.url,
      author: {
        handle: cleanText(card.authorName),
        display_name: cleanText(card.authorName),
        profile_image_url: cleanText(card.profileImageUrl),
      },
      content: {
        text: `${card.sponsored ? "[Sponsored] " : ""}${cleanText(card.title)}`,
      },
      stats: { view: cleanText(card.viewText) },
      media: [
        {
          src: cleanText(card.thumbnailUrl) || null,
          href: cleanText(card.url),
          alt: cleanText(card.title),
          media_kind: "video",
          download_video: false,
          duration: parseDurationSeconds(card.durationText),
          source: "youtube",
        },
      ],
      embedded_links: card.authorUrl
        ? [
            {
              href: cleanText(card.authorUrl),
              text: cleanText(card.authorName) || null,
              kind: "entity",
            },
          ]
        : [],
    }));
}

function buildExtractionScript(limit: number): string {
  return buildBrowserRuntimeScript(
    limit,
    String.raw`
    function normalizeText(value) {
      return String(value || "").replace(/\s+/g, " ").trim();
    }

    function findText(nodes) {
      for (const node of nodes) {
        const text = normalizeText(textOf(node));
        if (text) return text;
      }
      return null;
    }

    function findHref(root, selectors) {
      for (const selector of selectors) {
        const node = root.querySelector(selector);
        const href = makeAbsoluteUrl(node?.getAttribute("href") || node?.href, "https://www.youtube.com");
        if (href) return href;
      }
      return null;
    }

    function findImage(root, selectors) {
      for (const selector of selectors) {
        const node = root.querySelector(selector);
        const src = node?.currentSrc || node?.src || null;
        if (src) return src;
      }
      return null;
    }

    function firstMatch(text, patterns) {
      for (const pattern of patterns) {
        const match = text.match(pattern);
        if (match?.[1]) return normalizeText(match[1]);
      }
      return null;
    }

    function buildVideoCard(root) {
      const rootText = normalizeText(textOf(root));
      if (/\bSponsored\b/i.test(rootText)) return null;
      const url = findHref(root, [
        'a.ytLockupMetadataViewModelTitle[href]',
        'a#video-title-link[href]',
        'a#thumbnail[href]',
        'a[href*="/watch"]',
      ]);
      const titleNode = root.querySelector('a.ytLockupMetadataViewModelTitle[href]')
        || root.querySelector('a#video-title-link[href]')
        || root.querySelector('a[aria-label][href*="/watch"]');
      const titleLabel = normalizeText(titleNode?.getAttribute("aria-label"));
      const title = normalizeText(titleNode?.getAttribute("title") || textOf(titleNode));
      if (!url || !title) return null;

      const authorLink = root.querySelector('yt-lockup-metadata-view-model a[href^="/@"]')
        || root.querySelector('yt-lockup-metadata-view-model a[href*="/channel/"]')
        || root.querySelector('yt-lockup-metadata-view-model a[href*="/c/"]')
        || root.querySelector('ytd-channel-name a[href^="/@"]')
        || root.querySelector('ytd-channel-name a[href*="/channel/"]')
        || root.querySelector('a[href^="/@"]');
      const metadataItems = Array.from(
        root.querySelectorAll('yt-content-metadata-view-model .yt-content-metadata-view-model-wiz__metadata-text, #metadata-line span')
      )
        .map((node) => normalizeText(textOf(node)))
        .filter(Boolean);

      const imageLink = root.querySelector('a.ytLockupViewModelContentImage[href]');
      const durationNode = imageLink?.querySelector('[aria-label*="minutes"], [aria-label*="seconds"], [aria-label*="hours"]')
        || root.querySelector('badge-shape span')
        || root.querySelector('yt-thumbnail-overlay-time-status-renderer span');

      const authorImage = findImage(root, [
        '.ytLockupMetadataViewModelAvatar img',
        'yt-avatar-shape img',
        'yt-img-shadow img',
      ]);
      const thumbnailUrl = findImage(root, [
        'a.ytLockupViewModelContentImage img',
        'yt-thumbnail-view-model img',
        'a#thumbnail img',
        'img[src*="ytimg.com/vi/"]',
      ]);
      const fallbackViewText =
        firstMatch(rootText, [/(\d[\d.,KMBmkmb]*\s+views?)/i]) || null;
      const fallbackPublishedText =
        firstMatch(
          rootText,
          [/(\d+\s+(?:second|minute|hour|day|week|month|year)s?\s+ago)/i],
        ) || null;
      const fallbackDurationText =
        firstMatch(
          titleLabel,
          [/((?:\d+\s+hours?,\s+)?(?:\d+\s+minutes?)(?:,\s+\d+\s+seconds?)?)/i],
        ) || null;

      return {
        kind: "video",
        url,
        title,
        authorName: normalizeText(textOf(authorLink)),
        authorUrl: makeAbsoluteUrl(authorLink?.getAttribute("href") || authorLink?.href, "https://www.youtube.com"),
        viewText: metadataItems[0] || fallbackViewText,
        publishedText: metadataItems[1] || fallbackPublishedText,
        durationText: normalizeText(textOf(durationNode)) || fallbackDurationText,
        thumbnailUrl,
        profileImageUrl: authorImage,
        sponsored: false,
      };
    }

    function buildShortCard(root) {
      const titleLink = root.querySelector('a.shortsLockupViewModelHostOutsideMetadataEndpoint[href*="/shorts/"]');
      const reelLink = root.querySelector('a.reel-item-endpoint[href*="/shorts/"]');
      const url = makeAbsoluteUrl(
        titleLink?.getAttribute("href") || reelLink?.getAttribute("href") || titleLink?.href || reelLink?.href,
        "https://www.youtube.com",
      );
      const title = normalizeText(
        titleLink?.getAttribute("title") || textOf(titleLink),
      );
      if (!url || !title) return null;

      const thumbnailUrl = findImage(root, [
        'yt-thumbnail-view-model img',
        'img',
        'img[src*="ytimg.com/vi/"]',
      ]);
      const viewText = normalizeText(
        textOf(
          root.querySelector('.shortsLockupViewModelHostOutsideMetadataSubhead')
            || root.querySelector('.shortsLockupViewModelHostMetadataSubhead')
            || root.querySelector('#metadata-line span')
        )
      );

      return {
        kind: "short",
        url,
        title,
        authorName: null,
        authorUrl: null,
        viewText,
        publishedText: null,
        durationText: null,
        thumbnailUrl,
        profileImageUrl: null,
        sponsored: false,
      };
    }

    const roots = Array.from(document.querySelectorAll(
      'div.ytLockupViewModelHost, ytd-rich-item-renderer, ytd-video-renderer, ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2'
    ));
    const seen = new Set();
    const cards = [];

    for (const root of roots) {
      const card = root.matches('div.ytLockupViewModelHost, ytd-rich-item-renderer, ytd-video-renderer')
        ? buildVideoCard(root)
        : buildShortCard(root.matches('ytm-shorts-lockup-view-model') ? root : root.querySelector('ytm-shorts-lockup-view-model') || root);
      if (!card || !card.url || seen.has(card.url)) continue;
      seen.add(card.url);
      cards.push(card);
      if (cards.length >= limit) break;
    }

    return JSON.stringify({
      schema_version: 1,
      source: "youtube",
      captured_at: new Date().toISOString(),
      cards,
    });
    `,
  );
}

export const source = {
  name: "youtube",
  buildExtractionScript,
  readItems: readCards,
} satisfies SourceManifest;
