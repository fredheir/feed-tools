import { describe, expect, test } from "vitest";
import {
  buildExtractionScript,
  normalizeInstagramExtractionDocument,
} from "../sources/instagram/capture.ts";
import {
  extractInstagramSourceItemId,
  isInstagramItemWorthKeeping,
  isInstagramPermalinkUrl,
  isInstagramProfileUrl,
} from "../sources/instagram/parse.ts";

describe("instagram parse helpers", () => {
  test("extracts canonical source ids from post and reel urls", () => {
    expect(
      extractInstagramSourceItemId("https://www.instagram.com/p/DW6Oe10jEFH/"),
    ).toBe("p:DW6Oe10jEFH");
    expect(
      extractInstagramSourceItemId(
        "https://www.instagram.com/reel/DXL2FRrO2RU/",
      ),
    ).toBe("reel:DXL2FRrO2RU");
  });

  test("recognizes permalink and profile urls", () => {
    expect(isInstagramPermalinkUrl("/p/DW6Oe10jEFH/")).toBe(true);
    expect(isInstagramPermalinkUrl("/fixture_user/")).toBe(false);
    expect(isInstagramProfileUrl("/fixture_user/")).toBe(true);
    expect(isInstagramProfileUrl("/explore/")).toBe(false);
  });

  test("rejects instagram items that do not have a usable permalink", () => {
    expect(
      isInstagramItemWorthKeeping({
        source_item_id: null,
        url: null,
        author: { handle: "@brand" },
        content: { text: "Buy now" },
        media: [{ src: "https://example.com/image.jpg" }],
      }),
    ).toBe(false);
  });
});

describe("instagram capture integration", () => {
  test("injects browser-safe permalink and profile helpers", () => {
    const script = buildExtractionScript(1);

    expect(script).toContain("function isInstagramPermalinkUrl");
    expect(script).toContain("function isInstagramProfileUrl");
    expect(script).toContain("isInstagramPermalinkUrl(href)");
    expect(script).not.toContain("RESERVED_PROFILE_SEGMENTS");
  });

  test("normalizes browser extraction output before shared filtering/dedupe", () => {
    const document = normalizeInstagramExtractionDocument({
      captured_at: "2026-04-22T10:00:00Z",
      items: [
        {
          url: "https://www.instagram.com/p/DW6Oe10jEFH/",
          author: { handle: "@example" },
          content: { text: "caption" },
          stats: { like: "12" },
          media: [{ src: "https://cdn.example.com/image.jpg" }],
        },
      ],
    });

    expect(document).toMatchObject({
      source: "instagram",
      captured_at: "2026-04-22T10:00:00Z",
      items: [
        {
          source: "instagram",
          source_item_id: "p:DW6Oe10jEFH",
          index: 1,
          url: "https://www.instagram.com/p/DW6Oe10jEFH",
          author: { handle: "@example" },
          content: { text: "caption" },
          stats: { like: "12" },
          media: [{ src: "https://cdn.example.com/image.jpg" }],
        },
      ],
    });
    expect(document.items[0].id).toBe("instagram:p:DW6Oe10jEFH");
  });

  test("rejects malformed browser extraction payloads", () => {
    expect(() =>
      normalizeInstagramExtractionDocument({ items: "bad" }),
    ).toThrow(/Invalid instagram extraction payload/);
  });
});
