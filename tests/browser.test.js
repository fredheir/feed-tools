import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import net from "node:net";
import childProcess, { spawn, spawnSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { describe, expect, test, vi } from "vitest";
import {
  buildAgentBrowserArgs,
  createBrowserSession,
  getCdpVersionUrls,
  probeCdpEndpoint,
  readCdpVersionPayload,
} from "../lib/browser.ts";
import { getBrowserStatus } from "../lib/browser-status.ts";
import { startBrowser } from "../lib/browser-launch-service.ts";
import {
  resolveChromeBin,
  assertSupportedChromeVersion,
} from "../lib/chrome-runtime.ts";

const repoRoot = path.resolve(import.meta.dirname, "..");

describe("buildAgentBrowserArgs", () => {
  test("rejects browser arguments that disable Chrome sandboxing", () => {
    for (const flag of [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--single-process",
      "--disable-gpu,--no-sandbox",
      "--disable-gpu, \t--disable-setuid-sandbox",
      "--disable-gpu\n--disable-seccomp-filter-sandbox",
      "--disable-gpu\r--single-process",
    ]) {
      for (const args of [flag, [flag]]) {
        expect(() => buildAgentBrowserArgs({ args })).toThrow(
          /requires Chrome sandboxing/,
        );
      }
    }
  });

  test("rejects vulnerable and unknown browsers while accepting patched Chrome", () => {
    expect(() => assertSupportedChromeVersion("Chrome/156.0.8078.4")).toThrow(
      /Update Chrome/,
    );
    expect(() => assertSupportedChromeVersion("unknown")).toThrow(
      /Update Chrome/,
    );
    assertSupportedChromeVersion("Google Chrome 156.0.8078.73");
    assertSupportedChromeVersion("Google Chrome for Testing 156.0.8078.80");
    assertSupportedChromeVersion("Chrome/157.0.0.1");
  });
  test("builds session-oriented browser args from config-style options", () => {
    const args = buildAgentBrowserArgs(
      {
        autoConnect: false,
        session: "feed-x",
        sessionName: "feed",
        statePath: "./.auth/x.json",
        profile: "./.profiles/x",
        args: ["--disable-dev-shm-usage"],
        headed: true,
      },
      ["snapshot", "-i"],
    );

    expect(args).toEqual([
      "--session",
      "feed-x",
      "--session-name",
      "feed",
      "--profile",
      path.join(repoRoot, ".profiles/x"),
      "--state",
      path.join(repoRoot, ".auth/x.json"),
      "--headed",
      "--args",
      "--disable-dev-shm-usage",
      "snapshot",
      "-i",
    ]);
  });

  test("keeps auto-connect enabled by default for ad hoc browsing", () => {
    const args = buildAgentBrowserArgs({}, ["get", "url"]);
    expect(args).toEqual(["--auto-connect", "get", "url"]);
  });

  test("preserves comma-valued flags while normalizing launch argument separators", () => {
    expect(
      buildAgentBrowserArgs({
        args: "--disable-features=A,B, --disable-gpu\n--window-position=-32000,-32000",
      }),
    ).toEqual([
      "--auto-connect",
      "--args",
      "--disable-features=A,B,--disable-gpu,--window-position=-32000,-32000",
    ]);
  });

  test.each(["Chrome/156.0.8078.4", "unknown", "Chrome/156.0.8078.73"])(
    "checks and pins the auto-connected browser for the session (%s)",
    (version) => {
      const endpoint = "ws://127.0.0.1:49222/devtools/browser/fixture";
      const calls = [];
      const exec = vi
        .spyOn(childProcess, "execFileSync")
        .mockImplementation((command, args) => {
          if (command === process.execPath) {
            calls.push("version");
            return JSON.stringify({
              Browser: version,
              webSocketDebuggerUrl: endpoint,
            });
          }
          calls.push(args);
          if (args.includes("cdp-url")) return endpoint;
          return "https://existing.example.test/";
        });
      syncBuiltinESMExports();
      try {
        const session = createBrowserSession();
        if (version === "Chrome/156.0.8078.73") {
          session.openNewTab("https://new.example.test/");
          session.snapshotText();
          session.getHtml("@e1");
          expect(calls).toEqual([
            ["--auto-connect", "get", "url"],
            ["--auto-connect", "get", "cdp-url"],
            "version",
            ["--cdp", endpoint, "tab", "new", "https://new.example.test/"],
            "version",
            ["--cdp", endpoint, "snapshot", "-c"],
            "version",
            ["--cdp", endpoint, "get", "html", "@e1"],
          ]);
        } else {
          expect(() => session.openNewTab("https://new.example.test/")).toThrow(
            /Update Chrome/,
          );
          expect(
            calls.filter((args) => Array.isArray(args) && args.includes("new")),
          ).toEqual([]);
        }
        expect(calls).toContain("version");
      } finally {
        exec.mockRestore();
        syncBuiltinESMExports();
      }
    },
  );

  test.each(["Chrome/156.0.8078.4", "unknown", "Chrome/156.0.8078.73"])(
    "probes explicit CDP version once per command and enforces Chrome version (%s)",
    (version) => {
      const calls = [];
      const exec = vi
        .spyOn(childProcess, "execFileSync")
        .mockImplementation((command, args) => {
          if (command === process.execPath) {
            calls.push("version");
            return JSON.stringify({
              Browser: version,
              webSocketDebuggerUrl:
                "ws://127.0.0.1:9222/devtools/browser/fixture",
            });
          }
          calls.push(args);
          return "ok";
        });
      syncBuiltinESMExports();
      try {
        const session = createBrowserSession({ cdp: "9222" });
        if (version === "Chrome/156.0.8078.73") {
          session.snapshotText();
          session.getHtml("@e1");
          expect(calls).toEqual([
            "version",
            ["--cdp", "9222", "snapshot", "-c"],
            "version",
            ["--cdp", "9222", "get", "html", "@e1"],
          ]);
        } else {
          expect(() => session.snapshotText()).toThrow(/Update Chrome/);
          expect(calls).toEqual(["version"]);
        }
      } finally {
        exec.mockRestore();
        syncBuiltinESMExports();
      }
    },
  );

  test("treats cdp as mutually exclusive with headed and auto-connect", () => {
    const args = buildAgentBrowserArgs(
      {
        cdp: "9222",
        headed: true,
        autoConnect: true,
      },
      ["snapshot", "-i"],
    );

    expect(args).toEqual(["--cdp", "9222", "snapshot", "-i"]);
  });

  test("builds optional browser args from canonical config options", () => {
    const args = buildAgentBrowserArgs(
      {
        sessionName: "feed",
        statePath: "./.auth/x.json",
        allowFileAccess: true,
        colorScheme: "dark",
        executablePath: "/bin/chrome",
        args: ["--disable-gpu"],
      },
      ["snapshot"],
    );

    expect(args).toEqual([
      "--session-name",
      "feed",
      "--state",
      path.join(repoRoot, ".auth/x.json"),
      "--allow-file-access",
      "--color-scheme",
      "dark",
      "--executable-path",
      "/bin/chrome",
      "--auto-connect",
      "--args",
      "--disable-gpu",
      "snapshot",
    ]);
  });

  test("resolves explicitly configured workspace Chrome", () => {
    const workdir = fs.mkdtempSync(
      path.join(os.tmpdir(), "feed-browser-workdir-"),
    );
    const chromeBin = path.join(
      workdir,
      "chrome-install",
      "opt",
      "google",
      "chrome",
      "google-chrome",
    );
    fs.mkdirSync(path.dirname(chromeBin), { recursive: true });
    fs.writeFileSync(chromeBin, "#!/bin/sh\nexit 0\n", { mode: 0o755 });

    const result = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        "import { resolveChromeBin } from './lib/chrome-runtime.ts'; process.stdout.write(resolveChromeBin() || '');",
      ],
      {
        cwd: repoRoot,
        encoding: "utf8",
        env: {
          ...process.env,
          FEED_TOOLS_WORKDIR: workdir,
          FEED_TOOLS_CHROME_BIN: chromeBin,
        },
      },
    );

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe(chromeBin);
  });

  test("treats missing explicit Chrome binary paths as unavailable", async () => {
    const missingChromeBin = path.join(
      os.tmpdir(),
      "feed-missing-chrome",
      "chrome",
    );

    await expect(
      startBrowser({
        chromeBin: missingChromeBin,
      }),
    ).rejects.toThrow(/Chrome binary not found/);
  });

  test("treats explicit Chrome directories as unavailable", async () => {
    const chromeDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "feed-chrome-dir-"),
    );

    expect(resolveChromeBin(chromeDir)).toBeNull();
    await expect(
      startBrowser({
        chromeBin: chromeDir,
      }),
    ).rejects.toThrow(/Chrome binary not found/);
  });

  test("treats explicit non-executable Chrome files as unavailable", async () => {
    const chromeBin = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), "feed-chrome-file-")),
      "chrome",
    );
    fs.writeFileSync(chromeBin, "#!/bin/sh\nexit 0\n", { mode: 0o644 });

    expect(resolveChromeBin(chromeBin)).toBeNull();
    await expect(
      startBrowser({
        chromeBin,
      }),
    ).rejects.toThrow(/Chrome binary not found/);
  });

  test("builds CDP probe URLs from port and host forms", () => {
    expect(getCdpVersionUrls("9222")).toEqual([
      "http://127.0.0.1:9222/json/version",
      "http://localhost:9222/json/version",
      "http://[::1]:9222/json/version",
    ]);
    expect(getCdpVersionUrls("127.0.0.1:9223")).toEqual([
      "http://127.0.0.1:9223/json/version",
    ]);
    expect(getCdpVersionUrls("http://localhost:9224")).toEqual([
      "http://localhost:9224/json/version",
    ]);
  });

  test.each(["http", "ws"])(
    "reads CDP browser version through %s",
    async (protocol) => {
      const server = spawn(process.execPath, [
        "--input-type=module",
        "-e",
        `
import http from "node:http";
import { createHash } from "node:crypto";
const server = http.createServer((_request, response) => {
  response.setHeader("content-type", "application/json");
  response.end('{"webSocketDebuggerUrl":"ws://127.0.0.1/devtools/browser"}');
});
server.on("upgrade", (request, socket) => {
  const accept = createHash("sha1").update(request.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
  socket.write("HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: " + accept + "\\r\\n\\r\\n");
  socket.once("data", (frame) => {
    const mask = frame.subarray(2, 6);
    const decoded = frame.subarray(6).map((byte, index) => byte ^ mask[index % 4]);
    const command = JSON.parse(decoded.toString());
    if (command.method !== "Browser.getVersion") process.exit(2);
    const send = (payload) => {
      const body = Buffer.from(JSON.stringify(payload));
      socket.write(Buffer.concat([Buffer.from([0x81, body.length]), body]));
    };
    send({ method: "fixture.event" });
    setTimeout(() => send({ id: command.id, result: { product: "Chrome/156.0.8078.73" } }), 20);
  });
  socket.on("data", (frame) => { if ((frame[0] & 15) === 8) socket.end(); });
});
server.listen(0, "127.0.0.1", () => {
  process.stdout.write(String(server.address().port) + "\\n");
});
process.on("SIGTERM", () => server.close(() => process.exit(0)));
`,
      ]);
      const port = await new Promise((resolve, reject) => {
        let payload = "";
        let stderr = "";
        server.stdout.on("data", (chunk) => {
          payload += String(chunk);
          const line = payload.split("\n")[0]?.trim();
          if (line) resolve(line);
        });
        server.stderr.on("data", (chunk) => {
          stderr += String(chunk);
        });
        server.once("error", reject);
        server.once("exit", (code) => {
          if (code)
            reject(new Error(`probe server exited with ${code}: ${stderr}`));
        });
      });
      try {
        const endpoint = `${protocol}://127.0.0.1:${port}/${protocol === "http" ? "json/version" : "devtools/browser"}`;
        const payload = readCdpVersionPayload(endpoint);
        expect(JSON.parse(payload)).toMatchObject({
          webSocketDebuggerUrl:
            protocol === "http" ? "ws://127.0.0.1/devtools/browser" : endpoint,
        });
        if (protocol === "ws")
          expect(JSON.parse(payload).Browser).toBe("Chrome/156.0.8078.73");
      } finally {
        server.kill("SIGTERM");
      }
    },
  );

  test("keeps probing when one loopback host returns non-CDP content", async () => {
    const server = spawn(process.execPath, [
      "-e",
      `
import http from "node:http";
const nonCdpServer = http.createServer((_request, response) => {
  response.writeHead(200, { "content-type": "text/plain" });
  response.end("not cdp");
});
nonCdpServer.listen(0, "127.0.0.1", () => {
  const port = nonCdpServer.address().port;
  const cdpServer = http.createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ webSocketDebuggerUrl: "ws://[::1]/devtools/browser" }));
  });
  cdpServer.on("error", () => process.exit(2));
  cdpServer.listen(port, "::1", () => process.stdout.write(String(port) + "\\n"));
  process.on("SIGTERM", () => {
    cdpServer.close(() => nonCdpServer.close(() => process.exit(0)));
  });
});
`,
    ]);
    const port = await new Promise((resolve, reject) => {
      let payload = "";
      let stderr = "";
      server.stdout.on("data", (chunk) => {
        payload += String(chunk);
        const line = payload.split("\n")[0]?.trim();
        if (line) resolve(line);
      });
      server.stderr.on("data", (chunk) => {
        stderr += String(chunk);
      });
      server.once("error", reject);
      server.once("exit", (code) => {
        if (code)
          reject(new Error(`probe server exited with ${code}: ${stderr}`));
      });
    });

    try {
      const probe = probeCdpEndpoint(String(port));
      expect(probe.ok).toBe(true);
      if (probe.ok) {
        expect(probe.cdp).toMatch(
          new RegExp(`^http://(localhost|\\[::1\\]):${port}$`),
        );
      }
      expect(getBrowserStatus(String(port)).cdp).toMatch(
        new RegExp(`^http://(localhost|\\[::1\\]):${port}$`),
      );
    } finally {
      server.kill("SIGTERM");
    }
  });

  test("rejects an occupied CDP port when reuse is disabled", async () => {
    const server = spawn(process.execPath, [
      "-e",
      `
import http from "node:http";
const server = http.createServer((_request, response) => {
  response.setHeader("content-type", "application/json");
  response.end('{"Browser":"Chrome/156.0.8078.73","webSocketDebuggerUrl":"ws://127.0.0.1/devtools/browser"}');
});
server.listen(0, "127.0.0.1", () => {
  process.stdout.write(String(server.address().port) + "\\n");
});
process.on("SIGTERM", () => server.close(() => process.exit(0)));
`,
    ]);
    const port = await new Promise((resolve, reject) => {
      let payload = "";
      server.stdout.on("data", (chunk) => {
        payload += String(chunk);
        const line = payload.split("\n")[0]?.trim();
        if (line) resolve(Number(line));
      });
      server.once("error", reject);
      server.once("exit", (code) => {
        if (code) reject(new Error(`probe server exited with ${code}`));
      });
    });

    try {
      await expect(
        startBrowser({
          cdpPort: port,
          chromeBin: process.execPath,
          reuseExisting: false,
        }),
      ).rejects.toThrow(/already occupied/);
    } finally {
      server.kill("SIGTERM");
    }
  });

  test("reuses FEED_TOOLS_CDP endpoint values without changing ports", async () => {
    const server = spawn(process.execPath, [
      "-e",
      `
import http from "node:http";
const server = http.createServer((_request, response) => {
  response.setHeader("content-type", "application/json");
  response.end('{"Browser":"Chrome/156.0.8078.73","webSocketDebuggerUrl":"ws://[::1]/devtools/browser"}');
});
server.listen(0, "::1", () => {
  process.stdout.write(String(server.address().port) + "\\n");
});
process.on("SIGTERM", () => server.close(() => process.exit(0)));
`,
    ]);
    const port = await new Promise((resolve, reject) => {
      let payload = "";
      server.stdout.on("data", (chunk) => {
        payload += String(chunk);
        const line = payload.split("\n")[0]?.trim();
        if (line) resolve(String(line));
      });
      server.once("error", reject);
      server.once("exit", (code) => {
        if (code) reject(new Error(`probe server exited with ${code}`));
      });
    });
    const previousCdp = process.env.FEED_TOOLS_CDP;
    process.env.FEED_TOOLS_CDP = `http://[::1]:${port}`;

    try {
      const result = await startBrowser();
      expect(result.launched).toBe(false);
      expect(result.cdp).toBe(`http://[::1]:${port}`);
    } finally {
      if (previousCdp === undefined) {
        delete process.env.FEED_TOOLS_CDP;
      } else {
        process.env.FEED_TOOLS_CDP = previousCdp;
      }
      server.kill("SIGTERM");
    }
  });

  test.each(["true", "false"])(
    "refuses unowned Chrome startup before invoking a binary (CI=%s)",
    (ci) => {
      const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "feed-sandbox-"));
      const chromeBin = path.join(workdir, "chrome");
      const argsPath = path.join(workdir, "args");
      fs.writeFileSync(
        chromeBin,
        `#!/bin/sh
if [ "$1" = "--version" ]; then echo "Google Chrome 156.0.8078.73"; exit 0; fi
printf '%s\\n' "$@" > '${argsPath}'
exit 42
`,
        { mode: 0o755 },
      );
      try {
        const result = spawnSync(
          process.execPath,
          [
            "--input-type=module",
            "-e",
            `
import { createBrowserSession } from "./lib/browser.ts";
createBrowserSession({ autoConnect: false, executablePath: ${JSON.stringify(chromeBin)}, session: ${JSON.stringify(`sandbox-proof-${process.pid}-${ci}`)} }).openNewTab("https://example.test/");
`,
          ],
          {
            cwd: repoRoot,
            encoding: "utf8",
            timeout: 10000,
            env: { ...process.env, CI: ci },
          },
        );
        expect(result.status, result.stderr).toBe(1);
        expect(result.stderr).toContain("Start Chrome with feed_browser_start");
        expect(fs.existsSync(argsPath)).toBe(false);
      } finally {
        fs.rmSync(workdir, { recursive: true, force: true });
      }
    },
  );

  test.each(["--no-sandbox", "--disable-setuid-sandbox", "--single-process"])(
    "rejects a flag-like startup URL before probing or launching (%s)",
    async (url) => {
      await expect(
        startBrowser({ chromeBin: process.execPath, urls: [url] }),
      ).rejects.toThrow(/Browser URLs must not be command-line options/);
    },
  );

  test("fails fast when Chrome exits before CDP is ready", async () => {
    const chromeBin = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), "feed-chrome-exits-")),
      "chrome",
    );
    fs.writeFileSync(
      chromeBin,
      '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "Google Chrome 156.0.8078.73"; exit 0; fi\nexit 42\n',
      { mode: 0o755 },
    );

    await expect(
      startBrowser({
        cdpPort: 1,
        chromeBin,
        reuseExisting: false,
      }),
    ).rejects.toThrow(/Chrome exited before CDP was ready/);
  });

  test("launches endpoint-form CDP values with the extracted port", async () => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "feed-cdp-url-"));
    const chromeBin = path.join(workdir, "chrome");
    const argsPath = path.join(workdir, "args.json");
    const port = await new Promise((resolve, reject) => {
      const server = net.createServer();
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        server.close(() => {
          if (address && typeof address === "object") {
            resolve(address.port);
          } else {
            reject(new Error("Could not allocate a test port"));
          }
        });
      });
    });
    fs.writeFileSync(
      chromeBin,
      `#!/bin/sh
if [ "$1" = "--version" ]; then echo "Google Chrome 156.0.8078.73"; exit 0; fi
printf '%s\\n' "$@" > '${argsPath}'
port=""
for arg in "$@"; do
  case "$arg" in
    --remote-debugging-port=*) port="\${arg#--remote-debugging-port=}" ;;
  esac
done
exec '${process.execPath}' -e '
  const http = require("node:http");
  const port = Number(process.argv[1]);
  http.createServer((_request, response) => {
    response.setHeader("content-type", "application/json");
    response.end("{\\"Browser\\":\\"Chrome/156.0.8078.73\\",\\"webSocketDebuggerUrl\\":\\"ws://127.0.0.1/devtools/browser\\"}");
  }).listen(port, "127.0.0.1");
' "$port"
`,
      { mode: 0o755 },
    );

    const result = await startBrowser({
      cdp: `http://127.0.0.1:${port}`,
      chromeBin,
      profileDir: path.join(workdir, "profile"),
      logPath: path.join(workdir, "chrome.log"),
      reuseExisting: false,
      urls: ["https://example.test/", "about:blank"],
    });

    try {
      expect(result.launched).toBe(true);
      expect(fs.readFileSync(argsPath, "utf8")).not.toContain("--no-sandbox");
      expect(
        fs.readFileSync(argsPath, "utf8").trim().split("\n").slice(-3),
      ).toEqual(["--", "https://example.test/", "about:blank"]);
      expect(result.cdp).toBe(String(port));
      expect(fs.readFileSync(argsPath, "utf8")).toContain(
        `--remote-debugging-port=${port}`,
      );
    } finally {
      if (result.pid) process.kill(result.pid, "SIGTERM");
    }
  });

  test("rejects a non-JSON endpoint on the requested CDP port", async () => {
    const server = spawn(process.execPath, [
      "-e",
      `
import http from "node:http";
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
    const port = await new Promise((resolve, reject) => {
      let payload = "";
      server.stdout.on("data", (chunk) => {
        payload += String(chunk);
        const line = payload.split("\n")[0]?.trim();
        if (line) resolve(Number(line));
      });
      server.once("error", reject);
      server.once("exit", (code) => {
        if (code) reject(new Error(`probe server exited with ${code}`));
      });
    });

    try {
      await expect(
        startBrowser({
          cdpPort: port,
          chromeBin: process.execPath,
          reuseExisting: false,
        }),
      ).rejects.toThrow(/occupied by a non-CDP browser endpoint/);
    } finally {
      server.kill("SIGTERM");
    }
  });
});
