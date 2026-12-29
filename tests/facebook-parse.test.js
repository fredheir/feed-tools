import { describe, expect, test } from "vitest";
import {
  cleanAuthorHeading,
  extractCardFromLabel,
  extractFacebookSourceItemId,
  extractHrefFromHtml,
  extractImageSrcFromHtml,
  isAgeLabel,
  isFacebookPermalinkUrl,
  isFacebookStopHeading,
  isNoiseStaticText,
  parseSnapshotLine,
} from "../sources/facebook/parse.ts";

describe("facebook parse helpers", () => {
  test("parses snapshot lines with refs and heading metadata", () => {
    expect(parseSnapshotLine('  - heading "Reels" [ref=e42] level=3')).toEqual({
      indent: 2,
      raw: '- heading "Reels" [ref=e42] level=3',
      type: "heading",
      label: "Reels",
      ref: "e42",
      level: 3,
    });
    expect(
      isFacebookStopHeading(parseSnapshotLine('- heading "Reels" level=3')),
    ).toBe(true);
  });

  test("extracts href and image sources from html snippets", () => {
    expect(
      extractHrefFromHtml('<a href="https://example.com?a=1&amp;b=2">x</a>'),
    ).toBe("https://example.com?a=1&b=2");
    expect(
      extractImageSrcFromHtml('<img src="https://example.com/a.jpg" />'),
    ).toBe("https://example.com/a.jpg");
  });

  test("classifies age labels, noise labels, and author headings", () => {
    expect(isAgeLabel("3 hours ago")).toBe(true);
    expect(isNoiseStaticText("Facebook")).toBe(true);
    expect(
      cleanAuthorHeading("Alex Example updated his profile picture."),
    ).toEqual({
      author: "Alex Example",
      impliedText: "updated profile picture.",
    });
  });

  test("extracts external cards from domain-prefixed labels", () => {
    expect(extractCardFromLabel("example.com Launch notes")).toEqual({
      kind: "external_card",
      href: null,
      domain: "example.com",
      title: "Launch notes",
      description: null,
      text: "example.com Launch notes",
      image_url: null,
    });
  });

  test.each([
    [
      "group permalink with trailing subpath",
      "https://www.facebook.com/groups/123/permalink/987654321/comment/1",
      "groups:987654321",
    ],
    [
      "reel with trailing subpath",
      "https://www.facebook.com/reel/987654321/share",
      "reel:987654321",
    ],
    [
      "video with trailing subpath",
      "https://www.facebook.com/page/videos/555666777/extra",
      "video:555666777",
    ],
    [
      "profile post with trailing subpath",
      "https://www.facebook.com/joerg.d.fischer/posts/pfbid02Example123/photos",
      "posts:pfbid02Example123",
    ],
    [
      "l.facebook redirect to reel",
      "https://l.facebook.com/l.php?u=https%3A%2F%2Fwww.facebook.com%2Freel%2F987654321%2F",
      "reel:987654321",
    ],
    [
      "plugin embed post",
      "https://www.facebook.com/plugins/post.php?href=https%3A%2F%2Fwww.facebook.com%2Falexander.etkind%2Fposts%2Fpfbid0TQKi5x",
      "posts:pfbid0TQKi5x",
    ],
    [
      "mixed-case group post path",
      "https://www.facebook.com/Groups/123/Posts/456",
      "groups:456",
    ],
    ["mixed-case watch path", "https://www.facebook.com/Watch/?v=1", "watch:1"],
    [
      "mixed-case photo path",
      "https://www.facebook.com/Photo/?fbid=1",
      "photo:1",
    ],
    [
      "mixed-case permalink.php path",
      "https://www.facebook.com/Permalink.php?story_fbid=1",
      "permalink:1",
    ],
    [
      "mixed-case plugin embed path",
      "https://www.facebook.com/Plugins/Post.php?href=https%3A%2F%2Fwww.facebook.com%2Falexander.etkind%2Fposts%2Fpfbid0TQKi5x",
      "posts:pfbid0TQKi5x",
    ],
    ["group home link", "https://www.facebook.com/groups/123/", null],
    ["watch without video id", "https://www.facebook.com/watch", null],
    ["photo without fbid", "https://www.facebook.com/photo", null],
    [
      "permalink.php without story_fbid",
      "https://www.facebook.com/permalink.php?id=42",
      null,
    ],
    [
      "l.facebook redirect to external host",
      "https://l.facebook.com/l.php?u=https%3A%2F%2Fexample.com%2Fgroups%2F1%2Fposts%2F2",
      null,
    ],
  ])("parses %s consistently", (_label, url, expectedId) => {
    expect(extractFacebookSourceItemId(url)).toBe(expectedId);
    expect(isFacebookPermalinkUrl(url)).toBe(Boolean(expectedId));
  });
});
