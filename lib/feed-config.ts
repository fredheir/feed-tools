import {
  SOURCE_SIGNIN_TARGETS,
  type FeedSourceName,
} from "./source-metadata.ts";

const SCROLL_TOP_SCRIPT = `window.scrollTo({ top: 0, behavior: "instant" })`;
const SCROLL_DOWN_WINDOW = `window.scrollBy({ top: Math.round(window.innerHeight * 0.9), behavior: "instant" })`;

interface FeedConfig {
  url: string;
  urlPrefixes: string[];
  blockedUrlPatterns: string[];
  blockedTextPatterns: string[];
  checkTextOnEmptyOnly?: boolean;
  readyChecks: string[];
  scrollTopScript: string;
  scrollDownScript: string;
  itemCountExpression: string;
  scrollMetric?: string;
  exactUrl?: boolean;
  reload?: "always" | "empty";
  maxScrolls?: (limit: number) => number;
  maxStagnant?: number;
}

export const FEEDS: Record<FeedSourceName, FeedConfig> = {
  x: {
    maxScrolls: () => 0,
    url: SOURCE_SIGNIN_TARGETS.x.url,
    urlPrefixes: ["https://x.com/", "https://twitter.com/"],
    blockedUrlPatterns: ["/i/flow/login"],
    blockedTextPatterns: ["log in", "sign in"],
    readyChecks: [
      "document.readyState === 'complete'",
      `(() => {
        const n = document.querySelectorAll('article').length;
        const t = document.body?.innerText || "";
        return n > 0 || t.includes("For you") || t.includes("Following");
      })()`,
      `(() => {
        const articles = Array.from(document.querySelectorAll('article')).slice(0, 6);
        if (articles.length === 0) return false;
        return articles.some(a => {
          const hasText = Boolean(a.querySelector('[data-testid="tweetText"]'));
          const hasLink = Array.from(a.querySelectorAll('a[href]')).some(l =>
            /\\/status\\/\\d+$/.test(l.href || '') && !/\\/analytics$/.test(l.href || '')
          );
          return hasText && hasLink;
        });
      })()`,
    ],
    scrollTopScript: SCROLL_TOP_SCRIPT,
    scrollDownScript: SCROLL_DOWN_WINDOW,
    itemCountExpression: `document.querySelectorAll('article').length`,
  },

  bluesky: {
    reload: "empty",
    url: SOURCE_SIGNIN_TARGETS.bluesky.url,
    urlPrefixes: [SOURCE_SIGNIN_TARGETS.bluesky.url],
    blockedUrlPatterns: ["/login"],
    blockedTextPatterns: ["sign in", "create account"],
    readyChecks: [
      "document.readyState === 'complete'",
      `(() => {
        const n = document.querySelectorAll('[data-testid^="feedItem-by-"]').length;
        const t = document.body?.innerText || "";
        return n > 0 || t.includes("Home") || t.includes("Discover");
      })()`,
    ],
    scrollTopScript: SCROLL_TOP_SCRIPT,
    scrollDownScript: SCROLL_DOWN_WINDOW,
    itemCountExpression: `document.querySelectorAll('[data-testid^="feedItem-by-"]').length`,
  },

  linkedin: {
    reload: "always",
    maxScrolls: (limit) => Math.max(4, Math.min(14, limit + 2)),
    url: SOURCE_SIGNIN_TARGETS.linkedin.url,
    urlPrefixes: ["https://www.linkedin.com/feed"],
    blockedUrlPatterns: ["/login", "/authwall"],
    blockedTextPatterns: ["sign in", "join now"],
    readyChecks: [
      "document.readyState === 'complete'",
      `(() => {
        const text = document.querySelector('main')?.innerText || '';
        return text.includes('Feed post') || text.includes('Promoted') || text.length > 1000;
      })()`,
    ],
    scrollTopScript: `(document.querySelector("main") || window).scrollTo({ top:0,behavior:"instant" })`,
    scrollMetric: `document.querySelector("main")?.scrollHeight || document.scrollingElement?.scrollHeight || 0`,
    scrollDownScript: `(() => {
      const main = document.querySelector('main');
      if (main) main.scrollBy({ top: Math.round(main.clientHeight * 0.75), behavior: "instant" });
      else window.scrollBy({ top: Math.round(window.innerHeight * 0.9), behavior: "instant" });
    })()`,
    itemCountExpression: `(document.querySelector('main')?.innerText.match(/Feed post/g) || []).length`,
  },

  instagram: {
    url: SOURCE_SIGNIN_TARGETS.instagram.url,
    urlPrefixes: [SOURCE_SIGNIN_TARGETS.instagram.url],
    blockedUrlPatterns: ["/accounts/login", "/challenge/", "/checkpoint/"],
    blockedTextPatterns: ["log in"],
    checkTextOnEmptyOnly: true,
    readyChecks: [
      "document.readyState === 'complete'",
      `(() => {
        const articles = document.querySelectorAll('main article').length;
        const t = document.body?.innerText || "";
        return articles > 0 || t.includes("For you") || t.includes("Following");
      })()`,
    ],
    scrollTopScript: SCROLL_TOP_SCRIPT,
    scrollDownScript: SCROLL_DOWN_WINDOW,
    itemCountExpression: `document.querySelectorAll('main article').length`,
  },

  tiktok: {
    exactUrl: true,
    url: SOURCE_SIGNIN_TARGETS.tiktok.url,
    urlPrefixes: [SOURCE_SIGNIN_TARGETS.tiktok.url],
    blockedUrlPatterns: ["/login", "captcha"],
    blockedTextPatterns: ["log in", "captcha"],
    checkTextOnEmptyOnly: true,
    readyChecks: [
      "document.readyState === 'complete'",
      `(() => {
        const articles = document.querySelectorAll('article[data-e2e="recommend-list-item-container"]').length;
        const videos = document.querySelectorAll('video').length;
        const t = document.body?.innerText || "";
        return articles > 0 || videos > 0 || t.includes("For You");
      })()`,
      `(() => {
        const items = window.__$UNIVERSAL_DATA$__?.__DEFAULT_SCOPE__?.["webapp.updated-items"];
        return Array.isArray(items) && items.length > 0;
      })()`,
    ],
    scrollTopScript: SCROLL_TOP_SCRIPT,
    scrollDownScript: `window.scrollBy({top:Math.round(window.innerHeight*0.92),behavior:"instant"})`,
    itemCountExpression: `document.querySelectorAll('article[data-e2e="recommend-list-item-container"]').length + (window.__$UNIVERSAL_DATA$__?.__DEFAULT_SCOPE__?.["webapp.updated-items"]?.length || 0)`,
  },

  youtube: {
    exactUrl: true,
    maxScrolls: (limit) => Math.max(2, Math.min(6, limit)),
    maxStagnant: 6,
    url: SOURCE_SIGNIN_TARGETS.youtube.url,
    urlPrefixes: [SOURCE_SIGNIN_TARGETS.youtube.url],
    blockedUrlPatterns: ["consent", "sorry"],
    blockedTextPatterns: [
      "Turn on history",
      "Make YouTube your own",
      "Leave history off",
    ],
    readyChecks: [
      "document.readyState === 'complete'",
      `(() => {
        const hasFeedTabs = document.querySelectorAll('[role="tab"]').length > 0;
        const hasVideoCards = document.querySelectorAll('div.ytLockupViewModelHost, ytd-rich-item-renderer, ytd-video-renderer').length > 0;
        const hasShortsCards = document.querySelectorAll('ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2').length > 0;
        return hasFeedTabs && (hasVideoCards || hasShortsCards);
      })()`,
      `(() => {
        const text = document.body?.innerText || "";
        return !text.includes("Turn on history") && !text.includes("Leave history off");
      })()`,
    ],
    scrollTopScript: SCROLL_TOP_SCRIPT,
    scrollDownScript: `window.scrollBy({ top: Math.round(window.innerHeight * 0.8), behavior: "instant" })`,
    itemCountExpression: `document.querySelectorAll('div.ytLockupViewModelHost, ytd-rich-item-renderer, ytd-video-renderer, ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2').length`,
  },

  facebook: {
    exactUrl: true,
    reload: "always",
    maxScrolls: (limit) => Math.max(3, Math.min(8, limit)),
    maxStagnant: 2,
    url: SOURCE_SIGNIN_TARGETS.facebook.url,
    urlPrefixes: ["https://www.facebook.com/", "https://m.facebook.com/"],
    blockedUrlPatterns: ["/login", "/checkpoint"],
    blockedTextPatterns: [
      "log in to facebook",
      "forgotten password",
      "forgot password",
    ],
    readyChecks: [
      "document.readyState === 'complete'",
      `(() => {
        const articles = document.querySelectorAll('[role="feed"],[role="article"],[aria-posinset]').length;
        const t = document.body?.innerText || "";
        return articles > 0 || t.includes("What's on your mind") || t.includes("Stories") || t.includes("Feed posts") || t.includes("Create story") || t.includes("Reels");
      })()`,
    ],
    scrollTopScript: SCROLL_TOP_SCRIPT,
    scrollDownScript: SCROLL_DOWN_WINDOW,
    scrollMetric: `document.scrollingElement?.scrollHeight || document.body?.scrollHeight || 0`,
    itemCountExpression: `document.querySelectorAll('[role="article"],[aria-posinset]').length`,
  },
};

export function getSourceConfig(name: string) {
  return Object.hasOwn(FEEDS, name) ? FEEDS[name as FeedSourceName] : null;
}
