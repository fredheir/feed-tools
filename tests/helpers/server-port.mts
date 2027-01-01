import type { ChildProcessWithoutNullStreams } from "node:child_process";

export function readServerPort(
  server: ChildProcessWithoutNullStreams,
): Promise<number> {
  return new Promise((resolve, reject) => {
    let payload = "";
    let stderr = "";
    server.stdout.on("data", (chunk) => {
      payload += String(chunk);
      const line = payload.split("\n")[0]?.trim();
      if (line) resolve(Number(line));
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
}
