import { describe, expect, test } from "vitest";
import { extractBlueskySourceItemId } from "../sources/bluesky/capture.ts";
import { renderItemCard } from "../lib/render/item.ts";

describe("bluesky support", () => {
  test("extracts stable source ids from bluesky post urls", () => {
    expect(
      extractBlueskySourceItemId(
        "https://bsky.app/profile/mrjamesob.bsky.social/post/3miirem2nd22e",
      ),
    ).toBe("mrjamesob.bsky.social/post/3miirem2nd22e");
  });

  test("renders bluesky cards with the platform metadata", () => {
    const html = renderItemCard({
      id: "bluesky:mrjamesob.bsky.social/post/3miirem2nd22e",
      source: "bluesky",
      index: 1,
      url: "https://bsky.app/profile/mrjamesob.bsky.social/post/3miirem2nd22e",
      author: {
        handle: "@mrjamesob.bsky.social",
        display_name: "James O’Brien",
      },
      content: { text: "If the stakes weren’t so high..." },
      stats: { reply: "68", share: "78", like: "518", view: null },
      media: [],
      cards: [],
      thread: {},
    });

    expect(html).toContain('class="feed-card source-bluesky"');
    expect(html).toContain("BlueSky");
    expect(html).toContain("@mrjamesob.bsky.social");
  });
});
