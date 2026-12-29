import vm from "node:vm";
import { describe, expect, test } from "vitest";

import { buildExtractionScript as buildBlueskyScript } from "../sources/bluesky/capture.ts";
import { buildExtractionScript as buildFacebookScript } from "../sources/facebook/capture.ts";
import { isFacebookPermalinkUrl } from "../sources/facebook/parse.ts";
import { buildExtractionScript as buildInstagramScript } from "../sources/instagram/capture.ts";
import { buildExtractionScript as buildLinkedInScript } from "../sources/linkedin/capture.ts";
import { buildExtractionScript as buildTikTokScript } from "../sources/tiktok/capture.ts";
import { buildExtractionScript as buildXScript } from "../sources/x/capture.ts";
import { buildExtractionScript as buildYouTubeScript } from "../sources/youtube/capture.ts";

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

function runFacebookExtractionScript(
  articles: FacebookStubArticle[],
  limit = 10,
): {
  items: Array<{
    url: string | null;
    author: { handle: string | null; profile_url: string | null };
    content: { text: string };
  }>;
} {
  const script = buildFacebookScript(limit);
  const raw = vm.runInNewContext(script, {
    document: createFacebookDocumentStub(articles),
    URL,
  }) as string;
  return JSON.parse(raw);
}

const scripts = {
  bluesky: buildBlueskyScript,
  facebook: buildFacebookScript,
  instagram: buildInstagramScript,
  linkedin: buildLinkedInScript,
  tiktok: buildTikTokScript,
  x: buildXScript,
  youtube: buildYouTubeScript,
};

describe("generated browser extraction scripts", () => {
  test.each(Object.entries(scripts))(
    "%s script is a self-invoking browser expression",
    (_source, buildScript) => {
      const script = buildScript(2);

      expect(script).toContain("(() => {");
      expect(script).toContain("const limit = 2;");
      expect(script).toContain("return JSON.stringify");
      expect(script).not.toContain("[native code]");
      expect(script).not.toContain("undefined(");
      expect(script).not.toContain("__name(");
      expect(script).not.toContain("\b");
    },
  );

  test("tiktok script reads universal data and visible feed articles", () => {
    const script = buildTikTokScript(2);

    expect(script).toContain("webapp.updated-items");
    expect(script).toContain("buildTikTokItemsFromUniversalData");
    expect(script).toContain("buildTikTokItemsFromDom");
    expect(script).not.toContain("Array.from                (");
    expect(script).toContain(
      'article[data-e2e="recommend-list-item-container"]',
    );
  });

  test("youtube script preserves regex escapes used by text fallbacks", () => {
    const script = buildYouTubeScript(2);

    expect(script).toContain(String.raw`/(\d[\d.,KMBmkmb]*\s+views?)/i`);
    expect(script).toContain(String.raw`/\bSponsored\b/i`);
    expect(script).not.toContain("/(d[d.,KMBmkmb]*s+views?)/i");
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
    expect(buildFacebookScript(5)).toContain(String.raw`/^Reels\b/i`);
  });

  test("facebook script reuses parse.ts permalink rules across all url shapes", () => {
    const script = buildFacebookScript(20);
    expect(script).toContain("function extractFacebookSourceItemId");
    expect(script).toContain("function isFacebookPermalinkUrl");
    expect(script).not.toContain("function isPostPermalink");

    const cases: Array<[string, boolean]> = [
      ["https://www.facebook.com/groups/123/", false],
      ["https://www.facebook.com/groups/123/posts/456/", true],
      [
        "https://www.facebook.com/groups/123/permalink/987654321/comment/1",
        true,
      ],
      ["https://www.facebook.com/reel/987654321", true],
      ["https://www.facebook.com/reel/987654321/share", true],
      ["https://www.facebook.com/page/videos/555666777/extra", true],
      [
        "https://www.facebook.com/joerg.d.fischer/posts/pfbid02Example123/photos",
        true,
      ],
      ["https://www.facebook.com/watch/?v=13579", true],
      ["https://www.facebook.com/watch", false],
      ["https://www.facebook.com/photo/?fbid=10237530311591191", true],
      ["https://www.facebook.com/photo", false],
      [
        "https://www.facebook.com/permalink.php?story_fbid=123456789&id=42",
        true,
      ],
      ["https://www.facebook.com/permalink.php?id=42", false],
      [
        "https://l.facebook.com/l.php?u=https%3A%2F%2Fwww.facebook.com%2Freel%2F987654321%2F",
        true,
      ],
      [
        "https://l.facebook.com/l.php?u=https%3A%2F%2Fexample.com%2Fgroups%2F1%2Fposts%2F2",
        false,
      ],
      [
        "https://www.facebook.com/plugins/post.php?href=https%3A%2F%2Fwww.facebook.com%2Falexander.etkind%2Fposts%2Fpfbid0TQKi5x",
        true,
      ],
      ["https://www.facebook.com/Groups/123/Posts/456", true],
      ["https://example.com/groups/123/posts/456", false],
    ];

    const articles: FacebookStubArticle[] = cases.map(([url], idx) => ({
      innerText: `Author ${idx}\nSubstantive Facebook post body number ${idx} for permalink parity.`,
      links: [
        { href: `/author.${idx}`, text: `Author ${idx}`, inHeading: true },
        { href: url, text: "Link" },
      ],
      messageBlocks: [
        `Substantive Facebook post body number ${idx} for permalink parity.`,
      ],
    }));

    const result = runFacebookExtractionScript(articles, cases.length);
    expect(result.items).toHaveLength(cases.length);

    for (const [idx, [url, expected]] of cases.entries()) {
      expect(isFacebookPermalinkUrl(url), url).toBe(expected);
      expect(result.items[idx]?.url, url).toBe(expected ? url : null);
    }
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
        profile_url: "https://www.facebook.com/rolfef",
      },
    });
  });

  test("x script can recover avatars from React fiber props", () => {
    const script = buildXScript(2);

    expect(script).toContain("__reactFiber$");
    expect(script).toContain("__reactProps$");
    expect(script).toContain("pbs.twimg.com/profile_images/");
    expect(script).toContain("memoizedProps");
  });
});
