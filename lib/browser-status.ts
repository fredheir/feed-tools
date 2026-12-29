import { probeCdpEndpoint } from "./browser.ts";

interface BrowserStatusResult {
  ok: boolean;
  cdp: string;
  versionUrl: string | null;
  browser: string | null;
  webSocketDebuggerUrlPresent: boolean;
  detail: string;
}

const DEFAULT_CDP = "9223";

export function getBrowserStatus(cdp?: string): BrowserStatusResult {
  const value =
    String(cdp || process.env.FEED_TOOLS_CDP || DEFAULT_CDP).trim() ||
    DEFAULT_CDP;
  const probe = probeCdpEndpoint(value);
  if (probe.ok) {
    const browser = probe.browser ?? "Chrome DevTools Protocol endpoint";
    return {
      ok: true,
      cdp: probe.cdp,
      versionUrl: probe.versionUrl,
      browser,
      webSocketDebuggerUrlPresent: true,
      detail: `${browser} at ${probe.versionUrl}`,
    };
  }
  const { invalids, urls } = probe;
  return {
    ok: false,
    cdp: value,
    versionUrl: invalids[0]?.url ?? null,
    browser: null,
    webSocketDebuggerUrlPresent: false,
    detail: invalids.length
      ? invalids.map((item) => item.detail).join("; ")
      : `${urls.join(", ")} are not usable CDP endpoints`,
  };
}
