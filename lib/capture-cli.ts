#!/usr/bin/env node
import {
  loadConfig,
  getCaptureDefaults,
  getCaptureBrowserOptions,
  getAssetsDir,
  resolveCanonicalSaveDir,
} from "./config.ts";
import { requireArgValue } from "./cli-args.ts";
import { combineDocuments } from "./document-ops.ts";
import { DEFAULT_CAPTURE_LIMIT, parseCaptureLimit } from "./capture-limit.ts";
import { getSourceManifest } from "../sources/manifest.ts";
import { runSourceCapture } from "./source-capture.ts";
import { SOURCE_NAME_SET } from "./source-metadata.ts";
import type {
  FeedBrowserConfig,
  FeedConfig,
  FeedDocument,
  FeedSourceName,
} from "./types.ts";

function parseSourceNames(argv: string[]): {
  sourceNames: FeedSourceName[];
  remainingArgs: string[];
} {
  const args = argv.slice(2);
  const sourceNames: FeedSourceName[] = [];
  while (args[0] && !args[0].startsWith("--")) {
    const candidate = args[0];
    if (SOURCE_NAME_SET.has(candidate)) {
      args.shift();
      sourceNames.push(candidate as FeedSourceName);
      continue;
    }
    if (
      !Number.isNaN(Number(candidate)) ||
      /^[+-]?(?:\d|\.\d)/.test(candidate)
    ) {
      break;
    }
    throw new Error(`Unsupported source: ${candidate}`);
  }
  return { sourceNames, remainingArgs: args };
}

interface ResolvedCaptureOptions {
  sourceName: FeedSourceName;
  limit: number;
  assetsDir: string;
  saveDir: string;
  browserOptions: FeedBrowserConfig;
}

function parseSourceOptions(
  remainingArgs: string[],
  config: FeedConfig,
  sourceName: FeedSourceName,
): ResolvedCaptureOptions {
  const defaults = getCaptureDefaults(config, sourceName);
  let limit = defaults.default_limit ?? DEFAULT_CAPTURE_LIMIT;
  let assetsDir = getAssetsDir(config, sourceName);
  let saveDir = defaults.save_dir;
  let browserOptions = getCaptureBrowserOptions(config, sourceName);
  let args = remainingArgs;

  if (args[0] && !args[0].startsWith("--")) {
    limit = parseCaptureLimit(args[0]);
    args = args.slice(1);
  }

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--assets-dir") {
      assetsDir = requireArgValue(args, index, arg);
      index += 1;
      continue;
    }
    if (arg === "--save-dir") {
      saveDir = requireArgValue(args, index, arg);
      index += 1;
      continue;
    }
    if (arg === "--session") {
      browserOptions = {
        ...browserOptions,
        session: requireArgValue(args, index, arg),
      };
      index += 1;
      continue;
    }
    if (arg === "--state") {
      browserOptions = {
        ...browserOptions,
        statePath: requireArgValue(args, index, arg),
      };
      index += 1;
      continue;
    }
    if (arg === "--profile") {
      browserOptions = {
        ...browserOptions,
        profile: requireArgValue(args, index, arg),
      };
      index += 1;
      continue;
    }
    if (arg === "--browser-arg") {
      browserOptions = {
        ...browserOptions,
        args: [
          ...(browserOptions.args || []),
          requireArgValue(args, index, arg),
        ],
      };
      index += 1;
      continue;
    }
    if (arg === "--headed") {
      browserOptions = { ...browserOptions, headed: true };
      continue;
    }
    if (arg === "--auto-connect") {
      browserOptions = { ...browserOptions, autoConnect: true };
      continue;
    }
    if (arg === "--no-auto-connect") {
      browserOptions = { ...browserOptions, autoConnect: false };
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }

  return {
    sourceName,
    limit,
    assetsDir,
    saveDir: resolveCanonicalSaveDir(config, saveDir, sourceName),
    browserOptions,
  };
}

export function parseCaptureCliArgs(
  argv: string[],
  config: FeedConfig,
): ResolvedCaptureOptions[] {
  const { sourceNames, remainingArgs } = parseSourceNames(argv);
  if (sourceNames.length === 0) {
    throw new Error("Provide at least one source");
  }
  return sourceNames.map((sourceName) =>
    parseSourceOptions(remainingArgs, config, sourceName),
  );
}

function printCategorizationHint(sourceName: string): void {
  process.stderr.write("added 1 source requiring categorisation.\n");
  process.stderr.write(
    "assign this to a sub-agent (if available, this protects your context window)\n",
  );
  process.stderr.write(`./bin/feed-curate --sources ${sourceName}\n`);
}

export async function main(argv: string[] = process.argv): Promise<void> {
  if (argv[2] === "-h" || argv[2] === "--help" || argv.length < 3) {
    console.log(
      "Usage: feed-capture <source>... [limit] [--assets-dir DIR] [--save-dir DIR] [--session NAME] [--state FILE] [--profile DIR] [--browser-arg ARG] [--headed] [--auto-connect|--no-auto-connect]",
    );
    return;
  }

  const config = loadConfig();
  const captures = parseCaptureCliArgs(argv, config);

  const documents: FeedDocument[] = [];
  for (const { sourceName, ...options } of captures) {
    const adapter = getSourceManifest(sourceName);
    if (!adapter) {
      throw new Error(`Unsupported source: ${sourceName}`);
    }
    const { document, needsClassification } = await runSourceCapture(
      adapter,
      options,
    );
    if (needsClassification) {
      printCategorizationHint(sourceName);
    }
    documents.push(document);
  }
  const document =
    documents.length === 1 ? documents[0] : combineDocuments(documents);
  process.stdout.write(`${JSON.stringify(document, null, 2)}\n`);
}
