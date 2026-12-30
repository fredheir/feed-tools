import { source as bluesky } from "./bluesky/capture.ts";
import { source as facebook } from "./facebook/capture.ts";
import { source as instagram } from "./instagram/capture.ts";
import { source as linkedin } from "./linkedin/capture.ts";
import { source as tiktok } from "./tiktok/capture.ts";
import { source as youtube } from "./youtube/capture.ts";
import { source as x } from "./x/capture.ts";
import type { FeedSourceName } from "../lib/source-metadata.ts";
import type { SourceManifest } from "../lib/source-manifest.ts";

const sources = {
  bluesky,
  facebook,
  instagram,
  linkedin,
  tiktok,
  youtube,
  x,
} satisfies {
  [Name in FeedSourceName]: SourceManifest & { name: Name };
};

export function getSourceManifest(name: string): SourceManifest | null {
  return Object.hasOwn(sources, name) ? sources[name as FeedSourceName] : null;
}
