import type { ChildProcess } from "node:child_process";
import path from "node:path";

import { createBrowserSession } from "./browser.ts";
import { getBrowserStatus } from "./browser-status.ts";
import {
  CHROME_LOG,
  assertChromeBinaryVersion,
  assertSupportedChromeVersion,
  defaultChromeProfile,
  resolveChromeBin,
  spawnChrome,
} from "./chrome-runtime.ts";

const DEFAULT_CDP_PORT = 9223;
const CDP_PROBE_TIMEOUT_MS = 20_000;

interface BrowserStartOptions {
  cdp?: string;
  cdpPort?: number | undefined;
  profileDir?: string;
  chromeBin?: string | undefined;
  urls?: string[];
  reuseExisting?: boolean | undefined;
  logPath?: string;
}

interface BrowserStartResult {
  ok: boolean;
  cdp: string;
  profileDir: string;
  chromeBin: string;
  logPath: string;
  launched: boolean;
  pid?: number;
  version?: string | null;
  detail: string;
}

function sleepMilliseconds(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function defaultCdp(): string {
  const raw = process.env.FEED_TOOLS_CDP || String(DEFAULT_CDP_PORT);
  const port = Number.parseInt(raw, 10);
  return Number.isInteger(port) && port > 0 ? String(port) : raw;
}

function cdpLaunchPort(cdp: string): string {
  const value = cdp.trim();
  if (/^\d+$/.test(value)) return value;
  const parsed = new URL(
    /^https?:\/\//i.test(value) ? value : `http://${value}`,
  );
  if (parsed.port) return parsed.port;
  throw new Error(`CDP endpoint ${cdp} does not include a launchable port.`);
}

function openUrls(cdp: string, urls: string[] | undefined): void {
  if (!urls || urls.length === 0) return;
  const browser = createBrowserSession({ cdp, autoConnect: false });
  for (const url of urls) {
    browser.openNewTab(url);
  }
}

export async function waitForChromeCdp(
  child: ChildProcess,
  cdpPort: string,
  logPath: string,
): Promise<ReturnType<typeof getBrowserStatus>> {
  let childError: Error | null = null;
  child.once("error", (error) => {
    childError = error;
  });

  const deadline = Date.now() + CDP_PROBE_TIMEOUT_MS;
  let detail = "CDP did not respond";
  while (Date.now() < deadline) {
    const status = getBrowserStatus(cdpPort);
    if (status.ok) {
      try {
        assertSupportedChromeVersion(status.browser || "unknown");
      } catch (error) {
        child.kill("SIGTERM");
        throw error;
      }
      return status;
    }
    detail = status.detail;
    if (childError) throw childError;
    if (child.exitCode !== null) {
      throw new Error(`Chrome exited before CDP was ready; see ${logPath}`);
    }
    await sleepMilliseconds(500);
  }

  child.kill("SIGTERM");
  throw new Error(
    `Chrome did not expose CDP on port ${cdpPort}: ${detail}; see ${logPath}`,
  );
}

export async function startBrowser(
  options: BrowserStartOptions = {},
): Promise<BrowserStartResult> {
  if (options.urls?.some((url) => url.startsWith("-"))) {
    throw new Error("Browser URLs must not be command-line options.");
  }
  const cdp = options.cdp || String(options.cdpPort || defaultCdp());
  const launchCdp = cdpLaunchPort(cdp);
  const profileDir = path.resolve(options.profileDir || defaultChromeProfile());
  const logPath = path.resolve(options.logPath || CHROME_LOG);
  const chromeBin = resolveChromeBin(options.chromeBin);
  const reuseExisting = options.reuseExisting !== false;

  const existing = getBrowserStatus(cdp);
  if (existing.ok && reuseExisting) {
    assertSupportedChromeVersion(existing.browser || "unknown");
    openUrls(cdp, options.urls);
    return {
      ok: true,
      cdp,
      profileDir,
      chromeBin: chromeBin || "",
      logPath,
      launched: false,
      version: existing.browser,
      detail: `Reusing existing CDP endpoint ${cdp}.`,
    };
  }
  if (existing.ok) {
    throw new Error(
      `CDP port ${cdp} is already occupied by ${existing.browser || "a Chrome DevTools Protocol endpoint"}. Set reuse_existing=true to reuse it or choose another cdp_port.`,
    );
  }

  if (!chromeBin) {
    throw new Error(
      "Chrome binary not found. Install Chrome/Chromium or set FEED_TOOLS_CHROME_BIN.",
    );
  }

  if (existing.detail.includes("webSocketDebuggerUrl") || existing.versionUrl) {
    throw new Error(
      `CDP port ${cdp} is occupied by a non-CDP browser endpoint: ${existing.detail}`,
    );
  }

  assertChromeBinaryVersion(chromeBin);
  const child = spawnChrome({
    chromeBin,
    cdpPort: launchCdp,
    profileDir,
    logPath,
    urls: options.urls || [],
    detached: true,
  });
  const status = await waitForChromeCdp(child, launchCdp, logPath);
  child.unref();
  return {
    ok: true,
    cdp: launchCdp,
    profileDir,
    chromeBin,
    logPath,
    launched: true,
    ...(child.pid !== undefined && { pid: child.pid }),
    version: status.browser,
    detail: `Chrome launched on CDP port ${cdp}.`,
  };
}
