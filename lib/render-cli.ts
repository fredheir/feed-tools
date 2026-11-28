#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { requireArgValue } from "./cli-args.ts";
import {
  getDefaultDocumentPath,
  getDefaultHtmlPath,
} from "./document-paths.ts";
import {
  groupPickedRowsByCategory,
  loadAllocationFromDocument,
} from "./allocation.ts";
import { loadConfig, getCurationPreferences } from "./config.ts";
import { applyMask } from "./mask.ts";
import { renderDocument } from "./render/html.ts";
import { resolveSelectionList } from "./selection.ts";
import { createBrowserSession } from "./browser.ts";
import { assertFeedDocument } from "./item-shape.ts";
import type { FeedDocument } from "./types.ts";
const REPO_ROOT = path.resolve(import.meta.dirname, "..");

function relativizeAssetPaths(
  document: FeedDocument,
  outputPath: string,
  inputPath: string,
): void {
  const resolveLocalAsset = (
    value: string | null | undefined,
  ): string | null => {
    if (!value || /^(https?:|data:|file:)/i.test(value)) return value ?? null;

    const candidates = [
      path.resolve(path.dirname(inputPath), value),
      path.isAbsolute(value) ? value : path.resolve(REPO_ROOT, value),
    ];
    const absolutePath = candidates.find((candidate) =>
      fs.existsSync(candidate),
    );
    if (!absolutePath) return null;

    return path
      .relative(path.dirname(outputPath), absolutePath)
      .split(path.sep)
      .join("/");
  };

  for (const item of document.items) {
    if (item.author)
      item.author.profile_image_local =
        resolveLocalAsset(item.author.profile_image_local) ?? null;
    for (const media of item.media || []) {
      media.local_src = resolveLocalAsset(media.local_src) ?? null;
      media.local_video_src = resolveLocalAsset(media.local_video_src) ?? null;
    }
    for (const card of item.cards || [])
      card.image_local = resolveLocalAsset(card.image_local) ?? null;
  }
}

if (
  process.argv[2] === "-h" ||
  process.argv[2] === "--help" ||
  process.argv.length < 2
) {
  console.log(
    "Usage: feed-render [input-json] [output-html] [--pick rows|all|rows,all] [--tab] [--summary-file FILE] [--summary TEXT] [--no-open]",
  );
  console.log(
    "  --pick order controls render order. Append ',all' to pin specific rows first and keep the remaining rows in natural row order.",
  );
  process.exit(0);
}

let inputPath = getDefaultDocumentPath();
let outputPath: string | null = null;
let pickSpec: string | null = null;
let summary: string | null = null;
let noOpen = false;
let tabbed = false;

for (let index = 2; index < process.argv.length; index += 1) {
  const arg = process.argv[index];
  if (arg === undefined) break;
  if (!arg.startsWith("--") && inputPath === getDefaultDocumentPath()) {
    inputPath = arg;
    continue;
  }
  if (arg === "--pick") {
    pickSpec = requireArgValue(process.argv, index, arg);
    index += 1;
    continue;
  }
  if (arg === "--tab") {
    tabbed = true;
    continue;
  }
  if (arg === "--summary-file") {
    const summaryPath = requireArgValue(process.argv, index, arg);
    index += 1;
    summary = fs.readFileSync(summaryPath, "utf8").trim();
    continue;
  }
  if (arg === "--summary") {
    summary = requireArgValue(process.argv, index, arg);
    index += 1;
    continue;
  }
  if (arg === "--no-open") {
    noOpen = true;
    continue;
  }
  if (outputPath === null) {
    outputPath = arg;
    continue;
  }
  throw new Error(`Unknown argument: ${arg}`);
}

if (!outputPath)
  outputPath =
    inputPath === getDefaultDocumentPath()
      ? getDefaultHtmlPath()
      : path.resolve(inputPath).replace(/\.json$/i, ".html");
if (!outputPath) {
  throw new Error("Unable to resolve output path");
}

if (!fs.existsSync(inputPath)) {
  throw new Error(
    `Input document not found: ${inputPath}. Run ./bin/feed-curate first or pass an input JSON path.`,
  );
}

const rawDocument = JSON.parse(fs.readFileSync(inputPath, "utf8")) as unknown;
assertFeedDocument(rawDocument, "feed-render");
let document: FeedDocument = rawDocument;
const config = loadConfig();
const curation = getCurationPreferences(config);
const allocation = loadAllocationFromDocument(document);
const selection = pickSpec ? resolveSelectionList(document, pickSpec) : "all";
document = applyMask(document, {
  ...(summary ? { summary } : {}),
  tabs: groupPickedRowsByCategory(document, allocation, selection, {
    fallbackCategory: curation.fallback_category || "Other",
    preferredCategories: curation.preferred_categories || [],
  }),
  tabbed,
});
relativizeAssetPaths(document, outputPath, inputPath);
const html = renderDocument(document);
fs.writeFileSync(outputPath, html, "utf8");
if (!noOpen) {
  try {
    const browser = createBrowserSession();
    browser.openPathOrUrl(outputPath);
  } catch (error) {
    if (!(error instanceof Error)) {
      throw error;
    }
    process.stderr.write(
      `Render succeeded but could not auto-open ${path.resolve(outputPath)}: ${error.message}\n`,
    );
  }
}
console.log(path.resolve(outputPath));
