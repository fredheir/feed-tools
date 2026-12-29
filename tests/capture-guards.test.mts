import { describe, expect, test, vi } from "vitest";

import {
  SOURCE_ACCESS_POLICIES,
  SOURCE_NAMES,
} from "../lib/source-metadata.ts";
import type { BrowserSession } from "../lib/types.ts";

let currentBlockedUrl = "";

vi.mock("../lib/browser.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/browser.ts")>()),
  jitterTimeout: () => 0,
  createBrowserSession: (): BrowserSession => ({
    getCurrentUrl: () => currentBlockedUrl,
    listTabs: () => [],
    switchToTab: () => {},
    openNewTab: () => {},
    openPathOrUrl: () => {},
    reloadCurrentTab: () => {},
    waitMilliseconds: () => {},
    waitForFunction: () => {},
    tryWaitForFunction: () => true,
    ensureTab: () => currentBlockedUrl,
    ensureUrl: () => currentBlockedUrl,
    evalJson: <T,>() =>
      ({ url: currentBlockedUrl, feedItems: 0, text: "" }) as T,
    evalText: () => "",
    snapshotText: () => "",
    getHtml: () => "",
  }),
}));

const { normalizeBrowserOptions } = await import("../lib/browser.ts");
const { getSourceManifest } = await import("../sources/manifest.ts");

describe("adapter login-wall guards", () => {
  test.each(SOURCE_NAMES)(
    "%s stops on a blocked feed URL before extraction",
    async (sourceName) => {
      const manifest = getSourceManifest(sourceName);
      if (!manifest) throw new Error(`Missing manifest for ${sourceName}`);
      currentBlockedUrl = `https://example.test/${SOURCE_ACCESS_POLICIES[sourceName].blockedUrlPatterns[0]}`;

      await expect(
        manifest.capture.captureDocument({
          limit: 1,
          browserOptions: normalizeBrowserOptions({}),
        }),
      ).rejects.toThrow(/before extraction/);
    },
  );
});
