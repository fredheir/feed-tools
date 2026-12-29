import { describe, expect, test } from "vitest";

import { source } from "../sources/youtube/capture.ts";
import { collectPage } from "../lib/feed-item-collection.ts";

describe("youtube support", () => {
  test("deduplicates the short domain and watch URLs, preserving external links", () => {
    const urls = [
      "https://youtu.be/123?t=2",
      "https://www.youtube.com/watch?v=123&list=abc",
      "https://example.com/watch?v=123&keep=1",
    ];
    const { items } = collectPage(source, {
      cards: urls.map((url) => ({ url, title: "Clip" })),
    });
    expect(items.map((item) => [item.source_item_id, item.url])).toEqual([
      ["123", "https://www.youtube.com/watch?v=123"],
      [null, urls[2]],
    ]);
  });
  test("maps homepage cards into normalized youtube feed items", () => {
    const { items } = collectPage(source, {
      cards: [
        {
          kind: "video",
          url: "https://www.youtube.com/watch?v=ZN4njIQcSR4",
          title: "Prediction Markets: Last Week Tonight with John Oliver (HBO)",
          authorName: "LastWeekTonight",
          authorUrl: "https://www.youtube.com/@LastWeekTonight",
          viewText: "2.3m views",
          publishedText: "2 days ago",
          durationText: "32:59",
          thumbnailUrl: "https://i.ytimg.com/vi/ZN4njIQcSR4/hq720.jpg",
          profileImageUrl: "https://yt3.googleusercontent.com/channel-avatar",
        },
        {
          kind: "short",
          url: "https://www.youtube.com/shorts/aIvHf8vsWBM",
          title: "Why Vibe Coding Fails - Ilya Sutskever",
          authorName: null,
          authorUrl: null,
          viewText: "1.7m views",
          thumbnailUrl: "https://i.ytimg.com/vi/aIvHf8vsWBM/oar2.jpg",
        },
      ],
    });

    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      source: "youtube",
      source_item_id: "ZN4njIQcSR4",
      url: "https://www.youtube.com/watch?v=ZN4njIQcSR4",
      author: {
        handle: "LastWeekTonight",
        display_name: "LastWeekTonight",
      },
      stats: {
        view: "2.3m views",
      },
    });
    expect(items[0].media[0]).toMatchObject({
      media_kind: "video",
      src: "https://i.ytimg.com/vi/ZN4njIQcSR4/hq720.jpg",
      duration: 1979,
    });
    expect(items[1]).toMatchObject({
      source: "youtube",
      source_item_id: "aIvHf8vsWBM",
      url: "https://www.youtube.com/shorts/aIvHf8vsWBM",
      content: {
        text: "Why Vibe Coding Fails - Ilya Sutskever",
      },
    });
  });

  test("parses word-based aria-label durations when badge text is missing", () => {
    const { items } = collectPage(source, {
      cards: [
        {
          kind: "video",
          url: "https://www.youtube.com/watch?v=ZN4njIQcSR4",
          title: "Longform talk",
          authorName: "TED",
          durationText: "1 hour, 2 minutes",
          thumbnailUrl: "https://i.ytimg.com/vi/ZN4njIQcSR4/hq720.jpg",
        },
      ],
    });

    expect(items[0].media[0]).toMatchObject({
      duration: 3720,
    });
  });
});
