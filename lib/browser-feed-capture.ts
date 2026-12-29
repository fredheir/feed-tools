import { createBrowserSession, jitterTimeout } from "./browser.ts";
import { browserUrlMatchesTarget } from "./browser/session.ts";
import { collectPage } from "./feed-item-collection.ts";
import { FEEDS } from "./feed-config.ts";
import type { FeedSourceName } from "./source-metadata.ts";
import type { SourceManifest } from "./source-manifest.ts";
import type {
  BrowserSession,
  FeedDocument,
  FeedItem,
  FeedBrowserConfig,
} from "./types.ts";

function showsAccessWall(snapshot: string, labels: string[]) {
  // A post can talk about signing in. Only a labelled control or page heading
  // indicates an access wall, not the post body or the text of an article.
  return snapshot.split("\n").some((line) => {
    const label = line.match(
      /^\s*-\s+(?:button|link|heading|dialog)\s+"([^"]+)"/i,
    )?.[1];
    if (!label) return false;
    const text = label.trim().replace(/\?$/, "").toLowerCase();
    return labels.some((part) => text === part.toLowerCase());
  });
}

function isBlocked(
  name: FeedSourceName,
  browser: BrowserSession,
  empty = false,
) {
  const policy = FEEDS[name];
  const url = browser.getCurrentUrl().toLowerCase();
  return (
    policy.blockedUrlPatterns.some((part) => url.includes(part)) ||
    ((empty || !policy.checkTextOnEmptyOnly) &&
      showsAccessWall(
        browser.snapshotText(["-c"], 5000),
        policy.blockedTextPatterns,
      ))
  );
}

function prepareFeed(name: FeedSourceName, browser: BrowserSession) {
  const feed = FEEDS[name];
  if (feed.exactUrl) browser.ensureUrl(feed.url);
  else browser.ensureTab(feed.urlPrefixes, feed.url);

  // A visible public post does not establish access to the signed-in feed.
  const reuse =
    feed.reload === "empty" &&
    browser.evalJson<number>(feed.itemCountExpression) > 0;
  if (!reuse) {
    if (feed.reload) browser.reloadCurrentTab();
    if (name === "youtube" && isBlocked(name, browser)) {
      for (const tab of browser.listTabs()) {
        if (!tab.url || !browserUrlMatchesTarget(tab.url, feed.url)) continue;
        browser.switchToTab(tab.index);
        browser.tryWaitForFunction(
          "document.readyState === 'complete'",
          jitterTimeout(1000, 250),
        );
        if (!isBlocked(name, browser)) break;
      }
    }
    for (const expression of feed.readyChecks) {
      browser.tryWaitForFunction(expression, jitterTimeout(2500, 600));
    }
    browser.evalText(feed.scrollTopScript);
  }
  if (isBlocked(name, browser))
    throw new Error(
      `Capture failed for ${name}: blocked page state was detected before extraction`,
    );
}

export function captureBrowserFeed(
  adapter: SourceManifest,
  limit: number,
  options: FeedBrowserConfig,
): FeedDocument {
  const browser = createBrowserSession(options);
  const { name } = adapter;
  const feed = FEEDS[name];
  const seen = new Set<string>();
  const items: FeedItem[] = [];
  let script: string | undefined;
  const metric = feed.scrollMetric ?? feed.itemCountExpression;
  const maxScrolls =
    feed.maxScrolls?.(limit) ?? Math.max(4, Math.min(12, limit + 2));
  const maxStagnant = feed.maxStagnant ?? 3;
  for (let attempt = 0; attempt < 2 && !items.length; attempt++) {
    prepareFeed(name, browser);
    let stagnant = 0;
    for (let page = 0; page <= maxScrolls; page++) {
      const raw = adapter.readPage
        ? adapter.readPage(browser, limit)
        : browser.evalJson((script ??= adapter.buildExtractionScript(limit)));
      const fresh = collectPage(adapter, raw, seen).items;
      items.push(...fresh);
      if (page > 0) stagnant = fresh.length ? 0 : stagnant + 1;
      if (
        items.length >= limit ||
        page === maxScrolls ||
        stagnant >= maxStagnant
      )
        break;
      const before = browser.evalJson<number>(metric);
      if (!Number.isFinite(before))
        throw new Error(`Invalid ${name} feed measurement`);
      browser.evalText(feed.scrollDownScript);
      browser.tryWaitForFunction(`(${metric}) > ${before}`, 3000);
    }
  }
  if (!items.length && isBlocked(name, browser, true))
    throw new Error(
      `Capture failed for ${name}: authentication or feed access was not confirmed`,
    );
  return {
    schema_version: 1,
    source: name,
    captured_at: new Date().toISOString(),
    items: items.slice(0, limit),
  };
}
