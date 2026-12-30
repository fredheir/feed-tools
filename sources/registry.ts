import { runSourceCapture, type CaptureResult } from "../lib/source-capture.ts";
import type { FeedBrowserConfig, FeedSourceName } from "../lib/types.ts";
import { getSourceManifest } from "./manifest.ts";

type CaptureOptions = {
  limit?: number;
  assetsDir?: string;
  saveDir?: string;
  browserOptions?: FeedBrowserConfig;
};

export function getCaptureHandler(
  sourceName: FeedSourceName,
): ((options: CaptureOptions) => Promise<CaptureResult>) | null {
  const manifest = getSourceManifest(sourceName);
  if (!manifest) return null;
  return function capture(options: CaptureOptions): Promise<CaptureResult> {
    return runSourceCapture(manifest.capture, options);
  };
}
