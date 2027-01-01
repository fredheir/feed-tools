import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { captureBrowserFeed } from "../lib/browser-feed-capture.ts";
import { ingestDocument, runSourceCapture } from "../lib/source-capture.ts";
import { exportDocumentsFromDb } from "../lib/sqlite-store.ts";
import { getSourceManifest } from "../sources/manifest.ts";
import { readFixture } from "./helpers/cli-config.mts";

const tempDirs = [];
function directory() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "capture-test-"));
  tempDirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of tempDirs.splice(0))
    fs.rmSync(dir, { recursive: true, force: true });
});

let browser;
vi.mock("../lib/browser.ts", async (load) => ({
  ...(await load()),
  createBrowserSession: () => browser,
  jitterTimeout: () => 0,
}));

function capture(
  name,
  { url = "https://example.org", text = "", ...overrides } = {},
  limit = 1,
) {
  browser = {
    getCurrentUrl: () => url,
    snapshotText: () => text,
    ensureUrl() {},
    ensureTab() {},
    reloadCurrentTab() {},
    listTabs: () => [],
    tryWaitForFunction: () => true,
    evalText() {},
    waitMilliseconds() {},
    evalJson: () => {
      throw new Error("Unexpected extraction");
    },
    ...overrides,
  };
  return captureBrowserFeed(getSourceManifest(name), limit, {});
}

describe("feed access", () => {
  test.each([
    ["x", "https://x.com/i/flow/login"],
    ["facebook", "https://www.facebook.com/checkpoint/123/"],
    ["instagram", "https://www.instagram.com/accounts/login/"],
    ["linkedin", "https://www.linkedin.com/authwall"],
    ["tiktok", "https://www.tiktok.com/captcha"],
    ["youtube", "https://consent.youtube.com/"],
    ["bluesky", "https://bsky.app/login"],
  ])("%s refuses a login redirect before extracting posts", (name, url) => {
    expect(() => capture(name, { url, evalJson: () => 4 })).toThrow(
      /before extraction/,
    );
  });
  test.each([
    ["x", readFixture("access", "x-login.txt")],
    ["linkedin", readFixture("access", "linkedin-authwall.txt")],
    ["facebook", '- heading "Log in to Facebook" [level=1]'],
    ["bluesky", '- button "Create account" [ref=e1]'],
  ])("%s rejects visible public content behind a login wall", (name, text) => {
    expect(() => capture(name, { text, evalJson: () => 3 })).toThrow(
      /before extraction/,
    );
  });
  test("a Bluesky post discussing sign-in is not an access wall", () => {
    const text = "Sign in with Apple is broken again";
    const result = capture("bluesky", {
      text: `- StaticText "${text}"\n- link "Sign in with Apple"`,
      evalJson: (script) =>
        script.includes("JSON.stringify")
          ? { items: [{ source_item_id: "1", content: { text } }] }
          : 1,
    });
    expect(result.items[0].content.text).toBe(text);
  });

  test("YouTube skips watch tabs during home feed recovery", () => {
    const home = "https://www.youtube.com/";
    const tabs = [
      { index: 1, url: home + "watch?v=wrong" },
      { index: 2, url: home + "?app=desktop" },
    ];
    let active = 0;
    const result = capture("youtube", {
      listTabs: () => tabs,
      switchToTab: (index) => {
        active = index;
      },
      snapshotText: () => (active ? "All" : '- button "Turn on history"'),
      evalJson: () => ({
        cards: [
          {
            kind: "video",
            title: "Example",
            url: home + "watch?v=clip" + active,
          },
        ],
      }),
    });
    expect(result.items[0].source_item_id).toBe("clip2");
  });
  test("a TikTok login invitation may coexist with usable public posts", () => {
    const post = { source_item_id: "clip", content: { text: "hello" } };
    expect(
      capture("tiktok", {
        text: '- button "Log in"',
        evalJson: () => ({ items: [post] }),
      }).items[0].id,
    ).toBe("tiktok:clip");
    expect(() =>
      capture("tiktok", {
        text: '- button "Log in"',
        evalJson: (script) =>
          script.includes("JSON.stringify") ? { items: [] } : 0,
      }),
    ).toThrow(/access was not confirmed/);
  });
});

describe("feed capture", () => {
  test("the Facebook snapshot uses the post link and preserves the shared article", () => {
    const result = capture("facebook", {
      text: `- heading "Feed posts" [level=3]
- heading "Ada Jones" [level=4]
  - link "Read more" [ref=e1]
  - link "1h" [ref=e2]
  - StaticText "A neighbourhood story from the city centre."`,
      getHtml: (ref) =>
        ref === "@e1"
          ? '<a href="https://l.facebook.com/l.php?u=https%3A%2F%2Fexample.org%2Fgroups%2F1%2Fposts%2F2">'
          : '<a href="/ada/posts/123?fbclid=foo">',
      evalJson: () => true,
    });
    expect(result.items).toMatchObject([
      {
        id: "facebook:posts:123",
        url: "https://www.facebook.com/ada/posts/123",
        embedded_links: [
          { kind: "link", href: "https://example.org/groups/1/posts/2" },
        ],
      },
    ]);
  });

  test("retries an empty feed, deduplicates scrolling pages and stops at the limit", () => {
    const pages = [[], [], [], [], ["one"], ["one", "two", "three"]];
    const result = capture(
      "tiktok",
      {
        evalJson: (script) =>
          script.includes("JSON.stringify")
            ? {
                items: pages
                  .shift()
                  .map((source_item_id) => ({ source_item_id })),
              }
            : 1,
      },
      2,
    );
    expect(result.items.map((item) => item.id)).toEqual([
      "tiktok:one",
      "tiktok:two",
    ]);
  });
  test("X waits for a better batch without relying on optional diagnostics", () => {
    const batches = [[1], [1, 2]];
    const result = capture(
      "x",
      {
        evalJson: () => ({
          items: batches.shift().map((id) => ({ source_item_id: String(id) })),
        }),
      },
      2,
    );
    expect(result.items.map((item) => item.id)).toEqual(["x:1", "x:2"]);
  });
  test("converting YouTube cards cannot hide an unsupported schema", async () => {
    const saveDir = directory();
    await expect(
      ingestDocument(
        getSourceManifest("youtube"),
        { cards: [{ title: "Clip", url: "/watch?v=id" }], schema_version: 2 },
        { assetsDir: "", saveDir },
      ),
    ).rejects.toThrow(/schema_version must be 1/);
    expect(fs.readdirSync(saveDir)).toEqual([]);
  });
  test("a source mismatch or empty extraction cannot replace saved data", async () => {
    const saveDir = directory();
    const source = getSourceManifest("x");
    const options = { saveDir, assetsDir: "" };
    const item = { source_item_id: "42", content: { text: "hello world" } };
    const saved = await ingestDocument(
      source,
      { items: [item, item] },
      options,
    );
    expect(saved.document.items).toMatchObject([
      { id: "x:42", capture_count: 1 },
    ]);
    await expect(
      ingestDocument(source, { source: "linkedin", items: [item] }, options),
    ).rejects.toThrow(/must match source/);
    await expect(
      ingestDocument(
        source,
        { items: [{ ...item, source: "linkedin" }] },
        options,
      ),
    ).rejects.toThrow(/must match source/);
    browser = {
      ensureTab() {},
      getCurrentUrl: () => "https://x.com/home",
      snapshotText: () => "",
      tryWaitForFunction() {},
      evalText() {},
      waitMilliseconds() {},
      evalJson: (script) =>
        script.includes("JSON.stringify") ? { items: [] } : 0,
    };
    await expect(runSourceCapture(source, options)).rejects.toThrow(
      /no items were extracted/,
    );
    expect(exportDocumentsFromDb(saveDir, { sources: ["x"] })).toEqual(
      saved.document,
    );
    expect(
      JSON.parse(
        fs.readFileSync(path.join(saveDir, "x", "current.json"), "utf8"),
      ).items,
    ).toMatchObject([{ id: "x:42" }]);
    const next = await ingestDocument(
      source,
      { items: [{ source_item_id: "43", content: { text: "follow up" } }] },
      options,
    );
    expect(next.document.items.map((entry) => entry.id)).toEqual([
      "x:43",
      "x:42",
    ]);
  });
});
