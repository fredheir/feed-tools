import { describe, expect, test } from "vitest";
import { mergeDocuments } from "../lib/merge.ts";
import { resolveSelectionList } from "../lib/selection.ts";

describe("mergeDocuments", () => {
  test("deduplicates by stable id and increments capture metadata", () => {
    const oldDoc = {
      schema_version: 1,
      source: "x",
      captured_at: "2026-04-01T00:00:00Z",
      items: [
        {
          id: "x:1",
          source_item_id: "1",
          index: 1,
          url: "a",
          content: { text: "old" },
          first_seen_at: "2026-04-01T00:00:00Z",
          last_seen_at: "2026-04-01T00:00:00Z",
          capture_count: 1,
        },
      ],
    };
    const newDoc = {
      schema_version: 1,
      source: "x",
      captured_at: "2026-04-02T00:00:00Z",
      items: [
        {
          id: "x:1",
          source_item_id: "1",
          index: 1,
          url: "a",
          content: { text: "new" },
        },
      ],
    };

    const { document: merged } = mergeDocuments(oldDoc, newDoc);
    expect(merged.items).toHaveLength(1);
    expect(merged.items[0].content.text).toBe("new");
    expect(merged.items[0].capture_count).toBe(2);
    expect(merged.items[0].first_seen_at).toBe("2026-04-01T00:00:00Z");
    expect(merged.items[0].last_seen_at).toBe("2026-04-02T00:00:00Z");
  });

  test("drops legacy compatibility fields from merged output", () => {
    const oldDoc = {
      schema_version: 1,
      source: "x",
      captured_at: "2026-04-01T00:00:00Z",
      items: [
        {
          id: "x:1",
          source: "x",
          source_item_id: "1",
          index: 1,
          url: "a",
          reply_count: "5",
          embedded_media: [{ src: "old.jpg" }],
          preview_cards: [{ kind: "external_card", title: "old" }],
          profile_image_url: "https://example.com/old.jpg",
          thread_line_height: 88,
          first_seen_at: "2026-04-01T00:00:00Z",
          last_seen_at: "2026-04-01T00:00:00Z",
          capture_count: 1,
        },
      ],
    };
    const newDoc = {
      schema_version: 1,
      source: "x",
      captured_at: "2026-04-02T00:00:00Z",
      items: [
        {
          id: "x:1",
          source: "x",
          source_item_id: "1",
          index: 1,
          url: "a",
          author: {
            handle: "@x",
            profile_image_url: "https://example.com/new.jpg",
          },
          content: { text: "new" },
          stats: { reply: "7" },
          media: [{ src: "new.jpg" }],
          cards: [],
          thread: { has_thread_line: false },
          embedded_links: [],
        },
      ],
    };

    const { document: merged } = mergeDocuments(oldDoc, newDoc);
    expect(merged.items[0]).toMatchObject({
      id: "x:1",
      author: {
        handle: "@x",
        profile_image_url: "https://example.com/new.jpg",
      },
      content: { text: "new" },
      stats: { reply: "7" },
      media: [{ src: "new.jpg" }],
    });
    expect(merged.items[0]).not.toHaveProperty("reply_count");
    expect(merged.items[0]).not.toHaveProperty("embedded_media");
    expect(merged.items[0]).not.toHaveProperty("preview_cards");
    expect(merged.items[0]).not.toHaveProperty("profile_image_url");
    expect(merged.items[0]).not.toHaveProperty("thread_line_height");
  });

  test("does not overwrite distinct synthetic items that previously shared a row id", () => {
    const oldDoc = {
      schema_version: 1,
      source: "x",
      captured_at: "2026-04-01T00:00:00Z",
      items: [
        {
          id: "x:row:2",
          source: "x",
          source_item_id: null,
          index: 2,
          author: { handle: "@shopatvalcero" },
          content: { text: "Don't throw your children's drawings away!" },
          embedded_links: [{ href: "https://shopvalcero.com/frame" }],
          first_seen_at: "2026-04-01T00:00:00Z",
          last_seen_at: "2026-04-01T00:00:00Z",
          capture_count: 1,
        },
      ],
    };
    const newDoc = {
      schema_version: 1,
      source: "x",
      captured_at: "2026-04-02T00:00:00Z",
      items: [
        {
          source: "x",
          source_item_id: null,
          index: 2,
          author: { handle: "@typhooncon" },
          content: {
            text: "Don’t miss Connor Du Plooy at TyphoonCon 2026!",
          },
          embedded_links: [{ href: "https://typhooncon.com/2026-agenda/" }],
        },
      ],
    };

    const { document: merged } = mergeDocuments(oldDoc, newDoc);
    expect(merged.items).toHaveLength(2);
    expect(merged.items.map((item) => item.author.handle)).toContain(
      "@shopatvalcero",
    );
    expect(merged.items.map((item) => item.author.handle)).toContain(
      "@typhooncon",
    );
  });

  test("resolves row selections to stable item ids", () => {
    const document = {
      schema_version: 1,
      source: "x",
      captured_at: "2026-04-01T00:00:00Z",
      items: [
        {
          id: "x:a",
          author: { handle: "@a" },
          content: { text: "A" },
          stats: {},
        },
        {
          id: "x:b",
          author: { handle: "@b" },
          content: { text: "B" },
          stats: {},
        },
      ],
    };

    expect(resolveSelectionList(document, "2,x:a")).toEqual(["x:b", "x:a"]);
  });

  test("supports explicit-first ordering with all appended in row order", () => {
    const document = {
      schema_version: 1,
      source: "x",
      captured_at: "2026-04-01T00:00:00Z",
      items: [
        { id: "x:a", author: { handle: "@a" }, content: { text: "A" } },
        { id: "x:b", author: { handle: "@b" }, content: { text: "B" } },
        { id: "x:c", author: { handle: "@c" }, content: { text: "C" } },
      ],
    };

    expect(resolveSelectionList(document, "3,1,all")).toEqual([
      "x:c",
      "x:a",
      "x:b",
    ]);
  });

  test("handles row boundaries, duplicate tokens, and case-insensitive all", () => {
    const document = {
      schema_version: 1,
      source: "x",
      captured_at: "2026-04-01T00:00:00Z",
      items: [
        { id: "x:a", author: { handle: "@a" }, content: { text: "A" } },
        { id: "x:b", author: { handle: "@b" }, content: { text: "B" } },
        { id: "x:c", author: { handle: "@c" }, content: { text: "C" } },
      ],
    };

    expect(resolveSelectionList(document, "0,4,99,missing,2")).toEqual(["x:b"]);
    expect(resolveSelectionList(document, "2,x:b,1")).toEqual([
      "x:b",
      "x:b",
      "x:a",
    ]);
    expect(resolveSelectionList(document, "2,2,ALL")).toEqual([
      "x:b",
      "x:b",
      "x:a",
      "x:c",
    ]);
    expect(resolveSelectionList(document, "all")).toEqual([
      "x:a",
      "x:b",
      "x:c",
    ]);
    expect(resolveSelectionList(document, "ALL")).toEqual([
      "x:a",
      "x:b",
      "x:c",
    ]);
  });

  test("prefers synthetic keys over generic linkedin company post urls", () => {
    const oldDoc = {
      schema_version: 1,
      source: "linkedin",
      captured_at: "2026-04-01T00:00:00Z",
      items: [
        {
          id: "linkedin:synthetic:aaa",
          source: "linkedin",
          url: "https://www.linkedin.com/company/linkedin/posts/",
          author: { handle: "LinkedIn" },
          content: { text: "first ad" },
          first_seen_at: "2026-04-01T00:00:00Z",
          last_seen_at: "2026-04-01T00:00:00Z",
          capture_count: 1,
        },
      ],
    };
    const newDoc = {
      schema_version: 1,
      source: "linkedin",
      captured_at: "2026-04-02T00:00:00Z",
      items: [
        {
          id: "linkedin:synthetic:bbb",
          source: "linkedin",
          url: "https://www.linkedin.com/company/linkedin/posts/",
          author: { handle: "LinkedIn" },
          content: { text: "second ad" },
        },
      ],
    };

    const { document: merged } = mergeDocuments(oldDoc, newDoc);
    expect(merged.items).toHaveLength(2);
  });

  test("synthetic ids stay stable when a fallback item moves rows", () => {
    const capture = (index, day) => ({
      schema_version: 1,
      source: "facebook",
      captured_at: `2026-04-0${day}T00:00:00Z`,
      items: [
        {
          index,
          author: { handle: "Alice" },
          content: { text: "Same post body" },
        },
      ],
    });
    const { document: merged } = mergeDocuments(capture(1, 1), capture(9, 2));

    expect(merged.items).toHaveLength(1);
    expect(merged.items[0].capture_count).toBe(2);
  });

  test("prefers canonical urls over synthetic ids when aligning fallback items", () => {
    const oldDoc = {
      schema_version: 1,
      source: "facebook",
      captured_at: "2026-04-01T00:00:00Z",
      items: [
        {
          id: "facebook:synthetic:aaa",
          source: "facebook",
          url: "https://www.facebook.com/alex/posts/pfbid123/?__tn__=-R",
          author: { handle: "Alex" },
          content: { text: "hello" },
          first_seen_at: "2026-04-01T00:00:00Z",
          last_seen_at: "2026-04-01T00:00:00Z",
          capture_count: 1,
        },
      ],
    };
    const newDoc = {
      schema_version: 1,
      source: "facebook",
      captured_at: "2026-04-02T00:00:00Z",
      items: [
        {
          id: "facebook:synthetic:bbb",
          source: "facebook",
          url: "https://www.facebook.com/plugins/post.php?href=https%3A%2F%2Fwww.facebook.com%2Falex%2Fposts%2Fpfbid123&show_text=true",
          author: { handle: "Alex" },
          content: { text: "updated" },
        },
      ],
    };

    const { document: merged } = mergeDocuments(oldDoc, newDoc);
    expect(merged.items).toHaveLength(1);
    expect(merged.items[0].content.text).toBe("updated");
    expect(merged.items[0].url).toBe(
      "https://www.facebook.com/alex/posts/pfbid123",
    );
    expect(merged.items[0].source_item_id).toBe("posts:pfbid123");
    expect(merged.items[0].capture_count).toBe(2);
  });

  test("preserves stored fields when a recapture is empty, while letting 0 and false replace them", () => {
    const oldDoc = {
      schema_version: 1,
      source: "x",
      captured_at: "2026-04-01T00:00:00Z",
      items: [
        {
          id: "x:1",
          source: "x",
          source_item_id: "1",
          index: 1,
          url: "https://x.com/alice/status/1",
          author: {
            handle: "@alice",
            display_name: "Alice",
            profile_image_url: "https://example.com/alice.jpg",
          },
          content: { text: "Stored text" },
          stats: { reply: "3", like: "12" },
          media: [{ src: "https://example.com/photo.jpg" }],
          thread: { has_thread_line: true, thread_line_height: 80 },
          first_seen_at: "2026-04-01T00:00:00Z",
          last_seen_at: "2026-04-01T00:00:00Z",
          capture_count: 1,
        },
      ],
    };
    const newDoc = {
      schema_version: 1,
      source: "x",
      captured_at: "2026-04-02T00:00:00Z",
      items: [
        {
          id: "x:1",
          source: "x",
          source_item_id: "1",
          index: 1,
          url: "",
          author: {
            handle: null,
            display_name: "",
            profile_image_url: null,
          },
          content: { text: "" },
          stats: { reply: null, like: "" },
          media: [],
          thread: { has_thread_line: false, thread_line_height: 0 },
        },
      ],
    };

    const { document: merged } = mergeDocuments(oldDoc, newDoc);
    expect(merged.items[0]).toMatchObject({
      url: "https://x.com/alice/status/1",
      author: {
        handle: "@alice",
        display_name: "Alice",
        profile_image_url: "https://example.com/alice.jpg",
      },
      content: { text: "Stored text" },
      stats: { reply: "3", like: "12" },
      media: [{ src: "https://example.com/photo.jpg" }],
      thread: { has_thread_line: false, thread_line_height: 0 },
    });
  });
});
