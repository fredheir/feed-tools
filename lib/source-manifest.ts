import type { FeedSourceName } from "./source-metadata.ts";
import type { BrowserSession, FeedItem } from "./types.ts";

export interface SourceManifest {
  name: FeedSourceName;
  buildExtractionScript: (limit: number) => string;
  readPage?: (browser: BrowserSession, limit: number) => unknown;
  readItems?: (raw: Record<string, unknown>) => unknown[];
  shouldInclude?: (item: FeedItem) => boolean;
}
