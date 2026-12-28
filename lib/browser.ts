import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createBrowserSession as createSession } from "./browser/session.ts";
import {
  assertSandboxArgs,
  assertSupportedChromeVersion,
} from "./chrome-runtime.ts";
import type {
  BrowserSession,
  FeedBrowserConfig,
  NormalizedBrowserOptions,
} from "./types.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const DEFAULT_COMMAND_TIMEOUT_MS = 45000;
const AGENT_BROWSER_IGNORED_WARNING_PATTERN =
  /^⚠ --args ignored: daemon already running\..*$/gm;
const CDP_PROBE_TIMEOUT_MS = 2000;

function agentBrowserCommand(): string {
  const localBinary = path.resolve(
    import.meta.dirname,
    "..",
    "node_modules",
    ".bin",
    process.platform === "win32" ? "agent-browser.cmd" : "agent-browser",
  );
  return fs.existsSync(localBinary) ? localBinary : "agent-browser";
}

function toStringList(value: string | string[] | null | undefined): string[] {
  const entries = Array.isArray(value) ? value : [value];
  // Match agent-browser's separators without splitting comma-valued flags.
  return entries.flatMap((entry) =>
    String(entry || "")
      .split(/[\r\n]|,(?=[ \t]*--)/)
      .map((arg) => arg.replace(/^[,\s]+|[,\s]+$/g, ""))
      .filter(Boolean),
  );
}

function pickStringOption(
  ...values: Array<string | null | undefined>
): string | null {
  for (const value of values) {
    if (value == null || value === "") continue;
    return String(value);
  }
  return null;
}

function resolveConfigPath(value: string | null | undefined): string | null {
  if (!value) return null;
  const resolved = path.isAbsolute(value)
    ? value
    : path.resolve(REPO_ROOT, value);
  return resolved;
}

export function normalizeBrowserOptions(
  options: FeedBrowserConfig = {},
): NormalizedBrowserOptions {
  const cdp = pickStringOption(options.cdp ?? null);
  const args = toStringList(options.args ?? null);
  assertSandboxArgs(args);
  return {
    autoConnect: options.autoConnect !== false && !cdp,
    session: pickStringOption(options.session ?? null),
    sessionName: pickStringOption(options.sessionName ?? null),
    profile: resolveConfigPath(options.profile ?? null),
    statePath: resolveConfigPath(options.statePath ?? null),
    headed: options.headed === true && !cdp,
    allowFileAccess: options.allowFileAccess === true,
    colorScheme: pickStringOption(options.colorScheme ?? null),
    executablePath: resolveConfigPath(options.executablePath ?? null),
    cdp,
    args,
  };
}

export function buildAgentBrowserArgs(
  options: FeedBrowserConfig = {},
  commandArgs: string[] = [],
): string[] {
  const normalized = normalizeBrowserOptions(options);
  const args: string[] = [];

  if (normalized.session) args.push("--session", normalized.session);
  if (normalized.sessionName)
    args.push("--session-name", normalized.sessionName);
  if (normalized.profile) args.push("--profile", normalized.profile);
  if (normalized.statePath) args.push("--state", normalized.statePath);
  if (normalized.headed) args.push("--headed");
  if (normalized.allowFileAccess) args.push("--allow-file-access");
  if (normalized.colorScheme)
    args.push("--color-scheme", normalized.colorScheme);
  if (normalized.executablePath)
    args.push("--executable-path", normalized.executablePath);
  if (normalized.cdp) args.push("--cdp", normalized.cdp);
  if (normalized.autoConnect) args.push("--auto-connect");
  if (normalized.args.length > 0)
    args.push("--args", normalized.args.join(","));

  return args.concat(commandArgs);
}

export function getCdpVersionUrls(cdp: string): string[] {
  const value = String(cdp || "").trim();
  if (/^\d+$/.test(value)) {
    return [
      `http://127.0.0.1:${value}/json/version`,
      `http://localhost:${value}/json/version`,
      `http://[::1]:${value}/json/version`,
    ];
  }
  if (/^https?:\/\//i.test(value)) {
    return [new URL("/json/version", value).toString()];
  }
  if (/^[^/]+:\d+$/.test(value)) {
    return [`http://${value}/json/version`];
  }
  return [value];
}

export function readCdpVersionPayload(url: string): string {
  const script = `
const url = process.argv[1];
const timeoutMs = Number(process.argv[2]);
const controller = new AbortController();
const timeout = setTimeout(() => controller.abort(), timeoutMs);
async function readVersion() {
  if (!/^wss?:/.test(url)) {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error(String(response.status));
    return response.text();
  }
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    controller.signal.addEventListener("abort", () => {
      socket.close();
      reject(new Error("CDP version probe timed out"));
    }, { once: true });
    socket.addEventListener("open", () => socket.send(JSON.stringify({ id: 1, method: "Browser.getVersion" })));
    socket.addEventListener("error", () => reject(new Error("CDP WebSocket probe failed")));
    socket.addEventListener("close", () => reject(new Error("CDP WebSocket closed before reporting its version")));
    socket.addEventListener("message", ({ data }) => {
      try {
        const response = JSON.parse(String(data));
        if (response.id !== 1) return;
        if (typeof response.result?.product !== "string") throw new Error("CDP browser version unavailable");
        resolve(JSON.stringify({ Browser: response.result.product, webSocketDebuggerUrl: url }));
      } catch (error) {
        reject(error);
      }
      socket.close();
    });
  });
}
readVersion()
      .then((payload) => process.stdout.write(payload))
	  .catch((error) => {
	    process.stderr.write(error instanceof Error ? error.message : "CDP probe failed");
	    process.exit(1);
	  })
	  .finally(() => clearTimeout(timeout));
`;
  return execFileSync(process.execPath, ["-e", script, url, "2000"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: CDP_PROBE_TIMEOUT_MS + 1000,
  });
}

type CdpProbeResult =
  | { ok: true; cdp: string; versionUrl: string; browser: string | null }
  | {
      ok: false;
      urls: string[];
      failures: string[];
      invalids: Array<{ url: string; detail: string }>;
    };

function cdpValueForVersionUrl(input: string, url: string): string {
  if (!/^\d+$/.test(String(input || "").trim())) return input;
  const parsed = new URL(url);
  return parsed.hostname === "127.0.0.1" ? input : parsed.origin;
}

export function probeCdpEndpoint(cdp: string): CdpProbeResult {
  const urls = getCdpVersionUrls(cdp);
  const failures: string[] = [];
  const invalids: Array<{ url: string; detail: string }> = [];

  for (const url of urls) {
    let output = "";
    try {
      output = readCdpVersionPayload(url);
    } catch {
      failures.push(url);
      continue;
    }

    try {
      const parsed = JSON.parse(output) as {
        Browser?: unknown;
        webSocketDebuggerUrl?: unknown;
      };
      if (typeof parsed.webSocketDebuggerUrl === "string") {
        return {
          ok: true,
          cdp: cdpValueForVersionUrl(cdp, url),
          versionUrl: url,
          browser: typeof parsed.Browser === "string" ? parsed.Browser : null,
        };
      }
      invalids.push({
        url,
        detail: `${url} did not include webSocketDebuggerUrl`,
      });
    } catch {
      invalids.push({ url, detail: `${url} did not return JSON` });
    }
  }

  return { ok: false, urls, failures, invalids };
}

function assertCdpProbe(cdp: string): Extract<CdpProbeResult, { ok: true }> {
  const probe = probeCdpEndpoint(cdp);
  if (probe.ok) return probe;
  if (probe.invalids.length > 0) {
    throw new Error(
      `CDP endpoint ${cdp} responded at ${probe.invalids.map((item) => item.url).join(", ")}, but it did not look like Chrome DevTools Protocol JSON. Use a dedicated Chrome debugging port for feed capture.`,
    );
  }
  throw new Error(
    `CDP endpoint ${cdp} did not respond at ${probe.failures.join(", ")}. If port ${cdp} is owned by Codex Desktop or another embedded browser, launch a dedicated Chrome profile on another port such as 9223 and set capture.browser.cdp to that port.`,
  );
}

function runAgentBrowser(
  commandArgs: string[],
  options: FeedBrowserConfig & { commandTimeoutMs?: number } = {},
  autoConnectedEndpoints?: Map<string | null, string>,
): string {
  const { commandTimeoutMs = DEFAULT_COMMAND_TIMEOUT_MS, ...browserOptions } =
    options;
  const normalized = normalizeBrowserOptions(browserOptions);
  let endpoint = normalized.cdp;
  if (normalized.autoConnect) {
    endpoint = autoConnectedEndpoints?.get(normalized.session) ?? null;
    if (!endpoint) {
      // Alternating auto-connect and explicit CDP relaunches the agent-browser
      // connection, discarding its element references.
      executeAgentBrowser(normalized, ["get", "url"], commandTimeoutMs);
      endpoint = executeAgentBrowser(
        normalized,
        ["get", "cdp-url"],
        commandTimeoutMs,
      );
      if (!endpoint)
        throw new Error(
          "Auto-connected browser did not report its CDP endpoint",
        );
      autoConnectedEndpoints?.set(normalized.session, endpoint);
    }
  }
  if (!endpoint) {
    // agent-browser can inject sandbox-disabling flags after our option checks.
    // Only the owned launcher may start Chrome; capture attaches over CDP.
    throw new Error(
      "Start Chrome with feed_browser_start and set capture.browser.cdp, or use auto-connect with an existing browser. Feed tools refuses agent-browser-managed Chrome startup because it cannot guarantee sandboxing.",
    );
  }
  const probe = assertCdpProbe(endpoint);
  assertSupportedChromeVersion(probe.browser || "unknown");
  return executeAgentBrowser(
    { ...normalized, autoConnect: false, cdp: probe.cdp },
    commandArgs,
    commandTimeoutMs,
  );
}

function executeAgentBrowser(
  options: FeedBrowserConfig,
  commandArgs: string[],
  timeout: number,
): string {
  const output = execFileSync(
    agentBrowserCommand(),
    buildAgentBrowserArgs(options, commandArgs),
    {
      encoding: "utf8",
      timeout,
      maxBuffer: 20 * 1024 * 1024,
    },
  );
  return output
    .replace(AGENT_BROWSER_IGNORED_WARNING_PATTERN, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function jitterTimeout(baseMs: number, spreadMs = 750): number {
  const base = Math.max(0, Number(baseMs) || 0);
  const spread = Math.max(0, Number(spreadMs) || 0);
  if (spread === 0) return base;
  return base + Math.floor(Math.random() * (spread + 1));
}

export function closeBrowserSession(options: FeedBrowserConfig = {}): boolean {
  const normalized = normalizeBrowserOptions(options);
  if (!normalized.session) return false;
  runAgentBrowser(["close"], {
    session: normalized.session,
    cdp: normalized.cdp,
    executablePath: normalized.executablePath,
    autoConnect: false,
  });
  return true;
}

export function createBrowserSession(
  options: FeedBrowserConfig = {},
): BrowserSession {
  const autoConnectedEndpoints = new Map<string | null, string>();
  return createSession(
    {
      normalizeBrowserOptions,
      runAgentBrowser: (args, config) =>
        runAgentBrowser(args, config, autoConnectedEndpoints),
    },
    options,
  );
}
