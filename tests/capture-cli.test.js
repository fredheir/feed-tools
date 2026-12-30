import { describe, expect, test } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import {
  repoRoot,
  withConfigEnv,
  writeTestConfig,
} from "./helpers/cli-config.mts";
import { parseConfigPayload } from "../lib/config.ts";
import { parseCaptureCliArgs } from "../lib/capture-cli.ts";

describe("feed-capture", () => {
  test("prints usage for help", () => {
    const configPath = writeTestConfig(repoRoot);
    const output = execFileSync(
      process.execPath,
      ["./bin/feed-capture", "--help"],
      {
        cwd: repoRoot,
        encoding: "utf8",
        env: withConfigEnv(configPath),
      },
    );

    expect(output).toContain("Usage: feed-capture");
  });

  test("fails fast for unsupported sources", () => {
    const configPath = writeTestConfig(repoRoot);
    const result = spawnSync(
      process.execPath,
      ["./bin/feed-capture", "mastodon"],
      {
        cwd: repoRoot,
        encoding: "utf8",
        env: withConfigEnv(configPath),
      },
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Unsupported source: mastodon");
  });

  test.each(["0", "-1", "1.5", "12foo"])(
    "rejects invalid positional capture limit %s",
    (limit) => {
      const config = parseConfigPayload(
        JSON.stringify({
          user_preferences: {
            sources: [{ name: "x", capture: { browser: {} } }],
          },
        }),
        "/tmp/config.json",
      );

      expect(() =>
        parseCaptureCliArgs(["node", "feed-capture", "x", limit], config),
      ).toThrow(`Invalid limit: ${limit}`);
    },
  );

  test("uses the default capture limit when config omits it", () => {
    const config = parseConfigPayload(
      JSON.stringify({
        user_preferences: {
          sources: [{ name: "x", capture: { browser: {} } }],
        },
      }),
      "/tmp/config.json",
    );

    expect(
      parseCaptureCliArgs(["node", "feed-capture", "x"], config)[0]?.limit,
    ).toBe(12);
  });

  test("resolves per-source capture settings and applies explicit overrides to all sources", () => {
    const config = parseConfigPayload(
      JSON.stringify({
        user_preferences: {
          sources: [
            {
              name: "x",
              enabled: true,
              default: true,
              capture: {
                default_limit: 30,
                assets_dir: "./var/x-assets",
                save_dir: "./var/x-archive",
                browser: { cdp: "9222" },
              },
            },
            {
              name: "bluesky",
              enabled: true,
              capture: {
                default_limit: 5,
                assets_dir: "./var/bluesky-assets",
                save_dir: "./var/bluesky-archive",
                browser: { cdp: "9223" },
              },
            },
          ],
        },
      }),
      "/tmp/config.json",
    );

    const parsed = parseCaptureCliArgs(
      ["node", "feed-capture", "x", "bluesky"],
      config,
    );
    expect(parsed).toEqual([
      {
        sourceName: "x",
        limit: 30,
        assetsDir: "/tmp/var/x-assets",
        saveDir: "/tmp/var/x-archive",
        browserOptions: expect.objectContaining({ cdp: "9222" }),
      },
      {
        sourceName: "bluesky",
        limit: 5,
        assetsDir: "/tmp/var/bluesky-assets",
        saveDir: "/tmp/var/bluesky-archive",
        browserOptions: expect.objectContaining({ cdp: "9223" }),
      },
    ]);

    const overridden = parseCaptureCliArgs(
      [
        "node",
        "feed-capture",
        "x",
        "bluesky",
        "7",
        "--assets-dir",
        "/tmp/shared-assets",
      ],
      config,
    );
    expect(overridden).toMatchObject([
      { sourceName: "x", limit: 7, assetsDir: "/tmp/shared-assets" },
      { sourceName: "bluesky", limit: 7, assetsDir: "/tmp/shared-assets" },
    ]);
  });
});
