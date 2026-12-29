import { describe, expect, test } from "vitest";

import { getSourceManifest } from "../sources/manifest.ts";

function buildScriptFor(source: string, limit = 2): string {
  const manifest = getSourceManifest(source);
  if (!manifest) {
    throw new Error(`Missing manifest for ${source}`);
  }
  return manifest.cic.buildExtractionScript(limit);
}

describe("generated browser extraction scripts", () => {
  test("youtube script preserves regex escapes used by text fallbacks", () => {
    const script = buildScriptFor("youtube");

    expect(script).toContain(String.raw`/(\d[\d.,KMBmkmb]*\s+views?)/i`);
    expect(script).toContain(String.raw`/\bSponsored\b/i`);
    expect(script).not.toContain("/(d[d.,KMBmkmb]*s+views?)/i");
  });

  test("facebook script does not treat group home links as post permalinks", () => {
    const script = buildScriptFor("facebook");

    expect(script).toContain(
      String.raw`\/groups\/[^/]+\/(?:posts|permalink)\/[^/?#]+$`,
    );
    expect(script).toContain("host !== 'facebook.com'");
    expect(script).not.toContain("photo|groups");
    expect(script).not.toContain("videos|watch|permalink");
    expect(script).toContain("path === '/watch'");
    expect(script).toContain("parsed.searchParams.get('v')");
    expect(script).toContain("path === '/photo'");
    expect(script).toContain("path === '/permalink.php'");
  });

  test("facebook script keeps roots that only expose the plain author-link fallback", () => {
    const script = buildScriptFor("facebook");

    expect(script).toContain("function pickPlainAuthorLink(root)");
    expect(script).toContain("function isPlainProfileHref(href)");
    expect(script).toContain("if (absolute && isPostPermalink(absolute))");
    expect(script).toContain("function hasPlainAuthorFallbackEvidence(root)");
    expect(script).toContain(
      "return Boolean(pickPlainAuthorLink(root) && pickPermalink(root));",
    );
    expect(script).toContain("RESERVED_PLAIN_PROFILE_SLUGS.has(slug)");
    expect(script).toContain("'events'");
    expect(script).toContain("'watch'");
    expect(script).toContain("return pickPlainAuthorLink(root);");
    expect(script).toContain(
      "if (!root.querySelector('h2, h3, h4, strong a[href]') && !hasPlainAuthorFallbackEvidence(root)) return true;",
    );
    expect(script).not.toContain(
      "if (!root.querySelector('h2, h3, h4, strong a[href]')) return true;",
    );
  });
});
