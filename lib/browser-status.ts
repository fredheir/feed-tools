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
  if (probe.invalids.length > 0) {
    return {
      ok: false,
      cdp: value,
      versionUrl: probe.urls[0] || null,
      browser: null,
      webSocketDebuggerUrlPresent: false,
      detail: probe.invalids.map((item) => item.detail).join("; "),
    };
  }
  return {
    ok: false,
    cdp: value,
    versionUrl: null,
    browser: null,
    webSocketDebuggerUrlPresent: false,
    detail: `${probe.failures.join(", ")} are not usable CDP endpoints`,
  };
}
