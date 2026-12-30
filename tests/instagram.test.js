import { describe, expect, test } from "vitest";
import { source } from "../sources/instagram/capture.ts";
import { collectPage } from "../lib/feed-item-collection.ts";
import { isInstagramProfileUrl } from "../sources/instagram/parse.ts";

describe("Instagram feed selection", () => {
  test("keeps a reel and ignores profile links, lookalike hosts and recommendations", () => {
    const { items } = collectPage(source, {
      items: [
        { url: "https://example.org/p/fake" },
        { url: "https://notinstagram.com/reel/fake" },
        { url: "/fixture_user/" },
        { content: { text: "Buy now" } },
        { url: "/reel/real/" },
      ],
    });
    expect(items.map((item) => item.id)).toEqual(["instagram:reel:real"]);
    expect(isInstagramProfileUrl("/fixture_user/")).toBe(true);
    for (const url of [
      "/explore/",
      "https://notinstagram.com/fixture_user/",
      "/p/real",
    ])
      expect(isInstagramProfileUrl(url)).toBe(false);
  });

  test("normalizes browser extraction output before shared filtering/dedupe", () => {
    const document = collectPage(source, {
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
    expect(() => collectPage(source, { items: "bad" })).toThrow(
      /Invalid instagram capture document/,
    );
  });
});
