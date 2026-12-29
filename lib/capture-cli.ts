#!/usr/bin/env node
import {
  loadConfig,
  getCaptureDefaults,
  getCaptureBrowserOptions,
  getAssetsDir,
  resolveCanonicalSaveDir,
} from "./config.ts";
import { hasNewUnclassifiedItems } from "./allocation.ts";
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

export function parseCaptureCliArgs(
  argv: string[],
  config: FeedConfig,
): {
  sourceNames: FeedSourceName[];
  limit: number;
  assetsDir: string;
  saveDir?: string;
  browserOptions: FeedBrowserConfig;
} {
  const { sourceNames, remainingArgs } = parseSourceNames(argv);
  if (sourceNames.length === 0) {
    throw new Error("Provide at least one source");
  }
  const [primarySource] = sourceNames;
  if (!primarySource) {
    throw new Error("Provide at least one source");
  }

  const defaults = getCaptureDefaults(config, primarySource);
  let limit =
    defaults.default_limit === undefined
      ? DEFAULT_CAPTURE_LIMIT
      : parseCaptureLimit(defaults.default_limit, "default_limit");
  let assetsDir = getAssetsDir(config, primarySource);
  let saveDir: string | undefined;
  let browserOptions = getCaptureBrowserOptions(config, primarySource);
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
      saveDir = resolveCanonicalSaveDir(
        config,
        requireArgValue(args, index, arg),
        primarySource,
      );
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
    sourceNames,
    limit,
    assetsDir,
    ...(saveDir !== undefined && { saveDir }),
    browserOptions,
  };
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
  const { sourceNames, limit, assetsDir, saveDir, browserOptions } =
    parseCaptureCliArgs(argv, config);

  const documents: FeedDocument[] = [];
  for (const sourceName of sourceNames) {
    const sourceDefaults = getCaptureDefaults(config, sourceName);
    const sourceSaveDir = resolveCanonicalSaveDir(
      config,
      saveDir || sourceDefaults.save_dir,
      sourceName,
    );
    const sourceBrowserOptions = {
      ...getCaptureBrowserOptions(config, sourceName),
      ...browserOptions,
    };
    const adapter = getSourceManifest(sourceName);
    if (!adapter) {
      throw new Error(`Unsupported source: ${sourceName}`);
    }
    const document = await runSourceCapture(adapter, {
      limit,
      assetsDir: assetsDir || getAssetsDir(config, sourceName),
      saveDir: sourceSaveDir,
      browserOptions: sourceBrowserOptions,
    });
    if (hasNewUnclassifiedItems(document, sourceSaveDir)) {
      printCategorizationHint(sourceName);
    }
    documents.push(document);
  }
  const document =
    documents.length === 1 ? documents[0] : combineDocuments(documents);
  process.stdout.write(`${JSON.stringify(document, null, 2)}\n`);
}
