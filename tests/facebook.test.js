import { describe, expect, test } from "vitest";
import { source } from "../sources/facebook/capture.ts";
import { collectPage } from "../lib/feed-item-collection.ts";
import { isFacebookItemWorthKeeping } from "../sources/facebook/parse.ts";
import { parseFacebookLink } from "../lib/item-shape.ts";

describe("Facebook links", () => {
  test.each([
    [
      "/Groups/123/Posts/456/?comment_id=42",
      "/Groups/123/Posts/456",
      "groups:456",
    ],
    [
      "/groups/abc/permalink/987/comment/1",
      "/groups/abc/permalink/987/comment/1",
      "groups:987",
    ],
    ["/page/videos/555/extra", "/page/videos/555/extra", "video:555"],
    [
      "/author/posts/pfbid02/photos",
      "/author/posts/pfbid02/photos",
      "posts:pfbid02",
    ],
    [
      "https://m.facebook.com/Plugins/Post.php/?href=https%3A%2F%2Fwww.facebook.com%2Falex%2Fposts%2Fpfbid1",
      "/alex/posts/pfbid1",
      "posts:pfbid1",
    ],
    [
      "https://l.facebook.com/l.php?u=https%3A%2F%2Fm.facebook.com%2Freel%2F987%2F%3F__tn__%3D-R",
      "/reel/987",
      "reel:987",
    ],
    ["/Photo/?fbid=42&set=pcb.1", "/photo?fbid=42", "photo:42"],
    [
      "/Permalink.php/?story_fbid=12&id=42&extra=1",
      "/permalink.php?story_fbid=12&id=42",
      "permalink:12",
    ],
    ["/Watch/?v=13&ref=share&extra=1", "/watch?v=13", "watch:13"],
    ["/groups/123/", "/groups/123", null],
    ["/watch", "/watch", null],
    ["/photo", "/photo", null],
    ["/permalink.php?id=42", "/permalink.php?id=42", null],
  ])(
    "resolves the canonical link and post identity for %s",
    (input, path, sourceItemId) => {
      expect(parseFacebookLink(input)).toMatchObject({
        href: `https://www.facebook.com${path}`,
        sourceItemId,
      });
    },
  );

  test("redirects retain external destinations and reject non-web schemes", () => {
    const url = "https://example.com/groups/1/posts/2?keep=1";
    for (const prefix of [
      "https://lm.facebook.com/l.php?u=",
      "/plugins/post.php?href=",
    ]) {
      expect(
        parseFacebookLink(prefix + encodeURIComponent(url + "&utm_source=fb")),
      ).toEqual({ href: url, sourceItemId: null, kind: "link" });
      expect(parseFacebookLink(prefix + "javascript%3Aalert(1)")).toBeNull();
    }
    expect(
      parseFacebookLink(
        "https://notfacebook.com/plugins/post.php?href=external",
      ),
    ).toMatchObject({ kind: "link", sourceItemId: null });
    expect(parseFacebookLink("javascript:alert(1)")).toBeNull();
  });
});

describe("facebook item quality", () => {
  test("keeps strong synthetic facebook items with real content", () => {
    const item = {
      author: { handle: "Joerg D Fischer" },
      content: {
        text: "Der syrische Islamist Al-Scharaa praesentiert sich beim Staatsbesuch in Berlin und London mit einer Patek Philippe 5236P Uhr fuer rund 145.000 Euro.",
      },
      stats: { like: "60", reply: "6", share: "1" },
      media: [{ src: "https://example.com/image.jpg" }],
      cards: [],
      source_item_id: null,
    };

    expect(isFacebookItemWorthKeeping(item)).toBe(true);
  });

  test("drops recommendation modules without a real post", () => {
    const item = {
      author: { handle: "People you may know" },
      content: {
        text: "People you may know Sam Hayes 15 mutual friends Add friend Raitis Ralfs Vecmanis Add friend",
      },
      stats: {},
      media: [],
      cards: [],
      source_item_id: null,
    };

    expect(isFacebookItemWorthKeeping(item)).toBe(false);
  });

  test("keeps real social posts with activity-style author headings", () => {
    const item = {
      author: {
        handle: "Sam Nallen Copley",
      },
      content: {
        text: "Training in the mountains - Mawashi geri",
      },
      stats: { like: "4" },
      media: [],
      cards: [],
      source_item_id: null,
    };

    expect(isFacebookItemWorthKeeping(item)).toBe(true);
  });
});

describe("facebook CiC extraction normalisation", () => {
  test("canonicalizes extracted items and derives source ids", () => {
    const document = collectPage(source, {
      captured_at: "2026-04-28T05:00:00Z",
      items: [
        {
          url: "https://www.facebook.com/rolfef/posts/pfbid123/?__tn__=-R",
          content: { text: "Documented post." },
        },
        {
          url: "https://l.facebook.com/l.php?u=https%3A%2F%2Fexample.com%2Fgroups%2F1%2Fposts%2F2%3Futm_source%3Dfb",
          author: { handle: "Rolf" },
          content: {
            text: "An external article can still be part of a longer original Facebook post, even without a Facebook permalink.",
          },
        },
      ],
    });

    expect(document.source).toBe("facebook");
    expect(document.captured_at).toBe("2026-04-28T05:00:00Z");
    expect(document.items).toHaveLength(2);
    expect(document.items[0].source_item_id).toBe("posts:pfbid123");
    expect(document.items[0].url).toBe(
      "https://www.facebook.com/rolfef/posts/pfbid123",
    );
    expect(document.items[1].source_item_id).toBeNull();
    expect(document.items[1].url).toBe("https://example.com/groups/1/posts/2");
  });
});
