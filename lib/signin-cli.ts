#!/usr/bin/env node
import { waitForChromeCdp } from "./browser-launch-service.ts";
import { parseCaptureLimit } from "./capture-limit.ts";
import { requireArgValue } from "./cli-args.ts";
import {
  closeChrome,
  DEFAULT_CDP_PORT,
  DEFAULT_INTERVAL_MS,
  DEFAULT_TIMEOUT_MS,
  launchChrome,
  runSigninWait,
} from "./signin-service.ts";
import { SOURCE_NAMES, SOURCE_NAME_SET } from "./source-metadata.ts";
import type { FeedSourceName } from "./types.ts";

interface ParsedArgs {
  sources: FeedSourceName[];
  cdpPort: string;
  intervalMs: number;
  timeoutMs: number;
}

function usage(): never {
  console.log(
    [
      "Usage: feed-signin <source>... [--cdp PORT] [--interval SECONDS] [--timeout MINUTES]",
      "",
      "Launches workspace Chrome, opens source login/feed pages, and waits until",
      "the persistent chrome-profile cookie DB contains auth cookies for each source.",
    ].join("\n"),
  );
  process.exit(0);
}

function parseArgs(argv: string[]): ParsedArgs {
  const sources: FeedSourceName[] = [];
  let cdpPort = DEFAULT_CDP_PORT;
  let intervalMs = DEFAULT_INTERVAL_MS;
  let timeoutMs = DEFAULT_TIMEOUT_MS;

  for (let index = 2; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg) continue;
    if (arg === "-h" || arg === "--help") usage();
    if (arg === "--cdp") {
      const value = requireArgValue(argv, index, arg);
      if (!/^\d+$/.test(value)) throw new Error(`Invalid --cdp port: ${value}`);
      cdpPort = value;
      index += 1;
      continue;
    }
    if (arg === "--interval") {
      const value = requireArgValue(argv, index, arg);
      intervalMs = parseCaptureLimit(value, "--interval") * 1000;
      index += 1;
      continue;
    }
    if (arg === "--timeout") {
      const value = requireArgValue(argv, index, arg);
      timeoutMs = parseCaptureLimit(value, "--timeout") * 60_000;
      index += 1;
      continue;
    }
    if (arg.startsWith("--")) throw new Error(`Unknown argument: ${arg}`);
    if (!SOURCE_NAME_SET.has(arg))
      throw new Error(`Unsupported source: ${arg}`);
    sources.push(arg as FeedSourceName);
  }

  if (sources.length === 0) {
    throw new Error(`Provide at least one source: ${SOURCE_NAMES.join(", ")}`);
  }
  return { sources, cdpPort, intervalMs, timeoutMs };
}

export async function main(): Promise<void> {
  const args = parseArgs(process.argv);
  const child = launchChrome({ sources: args.sources, cdpPort: args.cdpPort });
  let interrupted = false;
  process.on("SIGINT", () => {
    interrupted = true;
    closeChrome(child);
  });
  process.on("SIGTERM", () => {
    interrupted = true;
    closeChrome(child);
  });

  console.log(
    `Chrome launched on CDP port ${args.cdpPort}; log: ${child.logPath}`,
  );
  console.log(`Profile: ${child.profileDir}`);
  try {
    await waitForChromeCdp(child, args.cdpPort, child.logPath);
    console.log(
      "Sign in in the opened browser window. Waiting for auth cookies...",
    );
    await runSigninWait({
      sources: args.sources,
      intervalMs: args.intervalMs,
      timeoutMs: args.timeoutMs,
      child,
      isInterrupted: () => interrupted,
      onStatus: (status) => {
        console.log(`${new Date().toISOString()} ${status.text}`);
      },
    });
    console.log(
      "Sign-in auth cookies detected. Closing Chrome to flush profile state.",
    );
  } finally {
    closeChrome(child);
  }
}
