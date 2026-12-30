import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, describe, expect, test } from "vitest";

import { getSigninStatus, launchChrome } from "../lib/signin-service.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeCookieStore(
  store: string,
  cookies: Array<{ host: string; name: string }>,
): void {
  fs.mkdirSync(path.dirname(store), { recursive: true });
  const db = new DatabaseSync(store);
  try {
    db.exec("CREATE TABLE cookies (host_key TEXT, name TEXT)");
    const insert = db.prepare(
      "INSERT INTO cookies (host_key, name) VALUES (?, ?)",
    );
    for (const cookie of cookies) {
      insert.run(cookie.host, cookie.name);
    }
  } finally {
    db.close();
  }
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("feed-signin helpers", () => {
  test("requires an authenticated cookie name on an expected domain", () => {
    const profile = makeTempDir("feed-signin-");
    writeCookieStore(path.join(profile, "Default", "Cookies"), [
      { host: ".x.com", name: "guest_id" },
      { host: "notx.com", name: "auth_token" },
      { host: "accounts.GOOGLE.com", name: "SID" },
    ]);

    expect(getSigninStatus(["x", "youtube", "bluesky"], profile)).toEqual({
      profileDir: profile,
      cookieStoresFound: 1,
      status: {
        x: false,
        youtube: true,
        bluesky: false,
      },
      missing: ["x", "bluesky"],
    });
  });

  test("evaluates multiple sources in one pass and skips corrupt or empty stores", () => {
    const profile = makeTempDir("feed-profile-");
    const corruptStore = path.join(profile, "Profile 1", "Cookies");
    fs.mkdirSync(path.dirname(corruptStore), { recursive: true });
    fs.writeFileSync(corruptStore, "not a sqlite database");
    const emptyStore = path.join(profile, "Profile 2", "Cookies");
    fs.mkdirSync(path.dirname(emptyStore), { recursive: true });
    fs.writeFileSync(emptyStore, "");
    writeCookieStore(path.join(profile, "Default", "Network", "Cookies"), [
      { host: "..x.com", name: "auth_token" },
      { host: "www.linkedin.com", name: "li_at" },
      { host: ".facebook.com", name: "sb" },
    ]);

    expect(
      getSigninStatus(["x", "linkedin", "facebook", "youtube"], profile),
    ).toEqual({
      profileDir: profile,
      cookieStoresFound: 3,
      status: {
        x: true,
        linkedin: true,
        facebook: false,
        youtube: false,
      },
      missing: ["facebook", "youtube"],
    });
  });

  test("follows FEED_TOOLS_CHROME_PROFILE by default", () => {
    const profile = makeTempDir("feed-signin-env-");
    const previous = process.env.FEED_TOOLS_CHROME_PROFILE;
    process.env.FEED_TOOLS_CHROME_PROFILE = profile;
    try {
      expect(getSigninStatus(["x"]).profileDir).toBe(profile);
    } finally {
      if (previous === undefined) {
        delete process.env.FEED_TOOLS_CHROME_PROFILE;
      } else {
        process.env.FEED_TOOLS_CHROME_PROFILE = previous;
      }
    }
  });

  test("rejects occupied non-CDP endpoints before launching Chrome", async () => {
    const child = spawn(process.execPath, [
      "-e",
      `
const http = require("node:http");
const server = http.createServer((_request, response) => {
  response.setHeader("content-type", "text/html");
  response.end("<!doctype html><title>Not CDP</title>");
});
server.listen(0, "127.0.0.1", () => {
  process.stdout.write(String(server.address().port) + "\\n");
});
process.on("SIGTERM", () => server.close(() => process.exit(0)));
`,
    ]);
    const port = await new Promise<number>((resolve, reject) => {
      let payload = "";
      child.stdout.on("data", (chunk) => {
        payload += String(chunk);
        const line = payload.split("\n")[0]?.trim();
        if (line) resolve(Number(line));
      });
      child.once("error", reject);
      child.once("exit", (code) => {
        if (code) reject(new Error(`probe server exited with ${code}`));
      });
    });

    try {
      expect(() =>
        launchChrome({
          sources: [],
          cdpPort: String(port),
          chromeBin: process.execPath,
          profileDir: makeTempDir("feed-profile-"),
          logPath: path.join(os.tmpdir(), "feed-chrome.log"),
        }),
      ).toThrow(/occupied by a non-CDP browser endpoint/);
    } finally {
      child.kill("SIGTERM");
    }
  });
});
