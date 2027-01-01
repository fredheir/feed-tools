import vm from "node:vm";
import { describe, expect, test } from "vitest";

import { execFileSync } from "node:child_process";
import { SOURCE_NAMES } from "../lib/source-metadata.ts";
import { readFixture } from "./helpers/cli-config.mts";
// Exercise the published CLI. A test bundler rewrites imports in serialized helpers.
function getExtractionScript(
  source: string,
  limit: number,
  extraArgs: string[] = [],
) {
  return execFileSync(
    process.execPath,
    ["bin/feed-capture-cic", "extract", source, String(limit), ...extraArgs],
    { encoding: "utf8" },
  );
}

function runDownloadScript(
  script: string,
  querySelectorAll: (selector: string) => unknown[],
) {
  const link = {
    download: "",
    style: {},
    clicked: 0,
    click() {
      this.clicked += 1;
    },
    remove() {},
  };
  const timers: Array<() => void> = [];
  let now = 0;
  class FakeDate extends Date {
    static override now = () => now;
  }
  class FakeURL extends URL {
    static override createObjectURL = () => "blob:test";
    static override revokeObjectURL = () => {};
  }
  const promise = vm.runInNewContext(script, {
    document: {
      querySelectorAll,
      createElement: () => link,
      body: { appendChild() {} },
    },
    window: {},
    URL: FakeURL,
    Blob,
    Date: FakeDate,
    setTimeout: (fn: () => void) => timers.push(fn),
  }) as Promise<string>;
  return {
    promise,
    link,
    tick(advanceMs = 0) {
      now += advanceMs;
      timers.shift()?.();
    },
  };
}

interface FacebookStubLink {
  href: string;
  text: string;
  inHeading?: boolean;
}

interface FacebookStubArticle {
  innerText: string;
  hasHeading?: boolean;
  links: FacebookStubLink[];
  messageBlocks?: string[];
}

function createFacebookDocumentStub(articles: FacebookStubArticle[]) {
  const roots = articles.map((article) => {
    const linkNodes = article.links.map((link) => ({
      href: link.href,
      innerText: link.text,
      textContent: link.text,
      getAttribute(name: string) {
        return name === "href" ? link.href : null;
      },
      inHeading: Boolean(link.inHeading),
    }));
    const messageNodes = (article.messageBlocks ?? []).map((text) => ({
      innerText: text,
      textContent: text,
    }));
    const hasHeading =
      article.hasHeading ?? linkNodes.some((link) => link.inHeading);

    return {
      parentElement: null,
      innerText: article.innerText,
      textContent: article.innerText,
      querySelector(selector: string) {
        if (selector === "h2, h3, h4, strong a[href]") {
          return hasHeading ? {} : null;
        }
        return null;
      },
      querySelectorAll(selector: string) {
        if (selector === "a[href]") return linkNodes;
        if (selector === "h2 a[href], h3 a[href], h4 a[href], strong a[href]") {
          return linkNodes.filter((link) => link.inHeading);
        }
        if (
          selector ===
          '[data-ad-preview="message"], [data-ad-comet-preview="message"], div[dir="auto"]'
        ) {
          return messageNodes;
        }
        return [];
      },
    };
  });

  return {
    querySelectorAll(selector: string) {
      return selector === '[role="article"]' ? roots : [];
    },
  };
}

function runFacebookExtractionScript(articles: FacebookStubArticle[]): {
  items: Array<{
    url: string | null;
    author: { handle: string | null };
    content: { text: string };
    embedded_links: Array<{ href: string; text: string | null; kind: string }>;
  }>;
} {
  const script = getExtractionScript("facebook", 10);
  const raw = vm.runInNewContext(script, {
    document: createFacebookDocumentStub(articles),
    URL,
  }) as string;
  return JSON.parse(raw);
}

describe("generated browser extraction scripts", () => {
  test.each(SOURCE_NAMES)(
    "runs the CLI script on an empty %s feed",
    (source) => {
      const result = JSON.parse(
        vm.runInNewContext(getExtractionScript(source, 4), {
          document: {
            querySelectorAll: () => [],
            querySelector: () => null,
            body: { innerText: "" },
          },
          window: {},
          URL,
        }) as string,
      );
      expect(result.source).toBe(source);
      expect(result.items ?? result.cards).toEqual([]);
    },
  );

  test("download script polls for minItems and stable ticks, sanitizes filename, and clicks", async () => {
    const script = getExtractionScript("x", 1, [
      "--download",
      "../nested/capture.json",
      "--min-items",
      "2",
      "--stable-ticks",
      "2",
    ]);
    const counts = [1, 1, 1, 2, 2, 2];
    const empty = {
      querySelector: () => null,
      querySelectorAll: () => [],
      innerText: "",
    };
    const ctx = runDownloadScript(script, (selector) =>
      selector === "article"
        ? Array.from({ length: counts.shift() ?? 2 }, () => empty)
        : [],
    );

    for (let i = 0; i < 5; i += 1) {
      expect(ctx.link.clicked).toBe(0);
      ctx.tick();
    }
    expect(JSON.parse(await ctx.promise)).toMatchObject({
      ok: true,
      filename: "..-nested-capture.json",
    });
    expect(ctx.link).toMatchObject({
      download: "..-nested-capture.json",
      clicked: 1,
    });
  });

  test("download script fires on timeout with default filename and rejects on errors", async () => {
    const script = getExtractionScript("x", 7, [
      "--download",
      "--timeout-ms",
      "500",
    ]);
    const timedOut = runDownloadScript(script, () => []);
    timedOut.tick(600);
    expect(timedOut.link).toMatchObject({
      download: "cic-capture-x.json",
      clicked: 1,
    });
    await timedOut.promise;

    let calls = 0;
    const failed = runDownloadScript(script, () => {
      if (++calls > 2) throw new Error("dom unavailable");
      return [];
    });
    failed.tick(600);
    await expect(failed.promise).rejects.toThrow("dom unavailable");
  });

  test("TikTok reads hydrated data into normalized items and respects the requested limit", () => {
    const entries = JSON.parse(readFixture("tiktok", "universal-items.json"));
    const runTikTok = (limit: number) =>
      JSON.parse(
        vm.runInNewContext(getExtractionScript("tiktok", limit), {
          window: {
            __$UNIVERSAL_DATA$__: {
              __DEFAULT_SCOPE__: { "webapp.updated-items": entries },
            },
          },
          document: { querySelectorAll: () => [] },
          URL,
        }),
      );

    const limited = runTikTok(1);
    expect(
      limited.items.map(
        (item: { source_item_id: string }) => item.source_item_id,
      ),
    ).toEqual([entries[0].id]);

    const mapped = runTikTok(2);
    expect(mapped.items).toHaveLength(2);
    expect(mapped.items[0]).toMatchObject({
      source: "tiktok",
      source_item_id: "7619758421079936278",
      url: "https://www.tiktok.com/@fixture_user_one/video/7619758421079936278",
      author: {
        handle: "@fixture_user_one",
        display_name: "Fixture User One",
      },
      stats: {
        reply: "745",
        share: "7302",
        like: "81500",
        view: "1500000",
      },
    });
    expect(mapped.items[0].media[0]).toMatchObject({
      media_kind: "video",
      download_video: false,
      src: "https://example.invalid/video-one-origin.jpg",
    });
    expect(mapped.items[1].embedded_links).toEqual([
      {
        href: "https://www.tiktok.com/tag/RedCarpetBoy",
        text: "#RedCarpetBoy",
        kind: "entity",
      },
      {
        href: "https://www.tiktok.com/tag/WGS2026",
        text: "#WGS2026",
        kind: "entity",
      },
      {
        href: "https://www.tiktok.com/tag/WorldGovSummit",
        text: "#WorldGovSummit",
        kind: "entity",
      },
      {
        href: "https://www.tiktok.com/music/original-sound-7607527104662899478",
        text: "original sound",
        kind: "entity",
      },
    ]);
  });

  test("YouTube filters ads and recovers views when metadata nodes are absent", () => {
    const video = (id: string, innerText: string) => ({
      innerText,
      matches: () => true,
      querySelectorAll: () => [],
      querySelector: (selector: string) =>
        selector.includes("#video-title-link")
          ? {
              textContent: "Video " + id,
              getAttribute: (key: string) =>
                key === "href" ? "/watch?v=" + id : null,
            }
          : null,
    });
    const cards = [
      video("ad", "Sponsored 9 views"),
      video("clip", "Video clip 14.1K views 3 days ago"),
    ];
    const result = JSON.parse(
      vm.runInNewContext(getExtractionScript("youtube", 2), {
        document: { querySelectorAll: () => cards },
        URL,
      }),
    );
    expect(result.cards).toMatchObject([
      {
        url: "https://www.youtube.com/watch?v=clip",
        viewText: "14.1K views",
      },
    ]);
  });

  test("facebook script filters Reels noise blocks while keeping normal posts", () => {
    const result = runFacebookExtractionScript([
      {
        innerText: "Reels\nWatch short videos from creators you follow today",
        links: [
          { href: "/reels/", text: "Reels", inHeading: true },
          { href: "/reel/999888777", text: "Watch reel" },
        ],
        messageBlocks: ["Watch short videos from creators you follow today"],
      },
      {
        innerText:
          "Reelsmith\nA post from an author whose name starts with Reels stays.",
        links: [
          { href: "/reelsmith", text: "Reelsmith", inHeading: true },
          { href: "/reelsmith/posts/pfbid02keep", text: "2h" },
        ],
        messageBlocks: [
          "A post from an author whose name starts with Reels stays.",
        ],
      },
      {
        innerText:
          "Ada Lovelace\nAnalytical engine notes published for everyone to read.",
        links: [
          { href: "/ada.lovelace", text: "Ada Lovelace", inHeading: true },
          { href: "/ada.lovelace/posts/pfbid02ada", text: "1h" },
        ],
        messageBlocks: [
          "Analytical engine notes published for everyone to read.",
        ],
      },
    ]);

    expect(result.items).toHaveLength(2);
    expect(result.items.map((item) => item.author.handle)).toEqual([
      "Reelsmith",
      "Ada Lovelace",
    ]);
    expect(result.items.map((item) => item.url)).toEqual([
      "https://www.facebook.com/reelsmith/posts/pfbid02keep",
      "https://www.facebook.com/ada.lovelace/posts/pfbid02ada",
    ]);
  });

  test("facebook script keeps an external post lookalike out of the permalink", () => {
    const externalRedirect = runFacebookExtractionScript([
      {
        innerText:
          "Author\nPost linking to an external article through l.facebook.com.",
        links: [
          { href: "/author", text: "Author", inHeading: true },
          {
            href: "https://l.facebook.com/l.php?u=https%3A%2F%2Fexample.com%2Fgroups%2F1%2Fposts%2F2%3Fvia%3Dfacebook.com",
            text: "External article",
          },
          {
            href: "https://l.facebook.com/l.php?u=javascript%3Aalert(1)",
            text: "Unsafe link",
          },
          { href: "/author/posts/pfbid02ext", text: "1h" },
        ],
        messageBlocks: [
          "Post linking to an external article through l.facebook.com.",
        ],
      },
    ]);

    expect(externalRedirect.items[0]?.url).toBe(
      "https://www.facebook.com/author/posts/pfbid02ext",
    );
    expect(externalRedirect.items[0]?.embedded_links).toEqual([
      {
        href: "https://example.com/groups/1/posts/2?via=facebook.com",
        text: "External article",
        kind: "link",
      },
    ]);
  });

  test("facebook script keeps roots with plain author-link fallback and drops noise roots", () => {
    const result = runFacebookExtractionScript([
      {
        innerText:
          "Rolf\nPlain author fallback post with enough text to be extracted.",
        hasHeading: false,
        links: [
          { href: "/rolfef", text: "Rolf" },
          { href: "/rolfef/posts/pfbid02plain", text: "3h" },
        ],
        messageBlocks: [
          "Plain author fallback post with enough text to be extracted.",
        ],
      },
      {
        innerText:
          "Events\nReserved slug without heading should not count as an author.",
        hasHeading: false,
        links: [
          { href: "/events", text: "Events" },
          { href: "/rolfef/posts/pfbid02skip", text: "3h" },
        ],
        messageBlocks: [
          "Reserved slug without heading should not count as an author.",
        ],
      },
      {
        innerText:
          "Rolf\nPlain author without a real post permalink should be dropped.",
        hasHeading: false,
        links: [
          { href: "/rolfef", text: "Rolf" },
          { href: "/groups/123/", text: "Group Home" },
        ],
        messageBlocks: [
          "Plain author without a real post permalink should be dropped.",
        ],
      },
    ]);

    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      url: "https://www.facebook.com/rolfef/posts/pfbid02plain",
      author: {
        handle: "Rolf",
      },
    });
  });

  test("X keeps hydrated posts and recovers an avatar before the image loads", () => {
    const avatar = "https://pbs.twimg.com/profile_images/123/avatar.jpg";
    function article(handle: string) {
      return {
        __reactFiber$test: {
          memoizedProps: { user: { profile_image_url_https: avatar } },
        },
        querySelector: (selector: string) =>
          selector === "time"
            ? { closest: () => ({ href: "https://x.com/author/status/91" }) }
            : null,
        querySelectorAll: (selector: string) =>
          selector === 'a[href^="/"]' ? [{ textContent: handle }] : [],
        innerText: "A useful post",
      };
    }
    const result = JSON.parse(
      vm.runInNewContext(getExtractionScript("x", 2), {
        document: { querySelectorAll: () => [article(""), article("@author")] },
        URL,
      }),
    );
    expect(result.items).toMatchObject([
      {
        source_item_id: "91",
        author: { handle: "@author", profile_image_url: avatar },
      },
    ]);
  });

  test("X splits multi-line external link cards and keeps full multi-paragraph quotes", () => {
    const externalLink = {
      href: "https://t.co/abc123",
      innerText: "nytimes.com\nHeadline\nSummary",
      querySelector: () => null,
      querySelectorAll: () => [],
    };
    const quotedLink = {
      href: "https://x.com/other/status/123",
      innerText: [
        "First paragraph of the quoted post.",
        "Second paragraph of the quoted post.",
        "Third paragraph of the quoted post.",
        "Fourth paragraph of the quoted post.",
      ].join("\n"),
      querySelector: () => null,
      querySelectorAll: () => [{ textContent: "@other" }],
    };
    const article = {
      querySelector: (selector: string) =>
        selector === "time"
          ? { closest: () => ({ href: "https://x.com/author/status/92" }) }
          : null,
      querySelectorAll: (selector: string) => {
        if (selector === 'a[href^="/"]') return [{ textContent: "@author" }];
        if (selector === "a[href]") return [externalLink, quotedLink];
        return [];
      },
      innerText: "Post with external card and long quote",
    };

    const result = JSON.parse(
      vm.runInNewContext(getExtractionScript("x", 2), {
        document: { querySelectorAll: () => [article] },
        URL,
      }),
    );

    expect(result.items[0]?.cards).toEqual([
      {
        kind: "external_card",
        href: "https://t.co/abc123",
        domain: "nytimes.com",
        title: "Headline",
        description: "Summary",
        text: "nytimes.com Headline Summary",
        image_url: null,
      },
      {
        kind: "quoted_post",
        href: "https://x.com/other/status/123",
        handle: "@other",
        text: [
          "First paragraph of the quoted post.",
          "Second paragraph of the quoted post.",
          "Third paragraph of the quoted post.",
          "Fourth paragraph of the quoted post.",
        ].join(" "),
        image_url: null,
      },
    ]);
  });
});
