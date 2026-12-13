/**
 * Send one line on a Unix socket and read the first line that comes back,
 * synchronously, through a Node process of its own.
 *
 * Nothing here throws, and nothing here reads the answer: the caller knows
 * what the server speaks.
 */

import { spawnSync } from "node:child_process";

export type SocketCall =
  | { readonly outcome: "answered"; readonly line: string }
  /** Nothing could connect, so nothing was sent. */
  | { readonly outcome: "unconnected"; readonly reason: string }
  /** No answer within the bound. The request may have arrived. */
  | { readonly outcome: "timed out" }
  /**
   * Anything else, which may have come after the request arrived. `said` reads
   * after "the call to <server>", as in "failed: EPIPE".
   */
  | { readonly outcome: "failed"; readonly said: string };

/** Exits 3 where it could not connect, so nothing was sent. */
const CLIENT = `
const [socket, request] = process.argv.slice(1);
const connection = require("node:net").createConnection(socket);
let connected = false;
let answer = "";
connection.on("connect", () => { connected = true; connection.write(request + "\\n"); });
connection.on("data", (chunk) => {
  answer += chunk;
  const end = answer.indexOf("\\n");
  if (end === -1) return;
  process.stdout.write(answer.slice(0, end));
  connection.destroy();
});
connection.on("error", (error) => { process.stderr.write(String(error.code ?? error.message)); process.exitCode = connected ? 2 : 3; });
connection.on("close", () => { if (process.exitCode === undefined && answer.indexOf("\\n") === -1) process.exitCode = 2; });
`;

export function callSocket(socket: string, request: string, boundMs: number): SocketCall {
  const run = spawnSync(process.execPath, ["-e", CLIENT, socket, request], {
    encoding: "utf8",
    env: {},
    // Never zero, which `spawnSync` reads as no bound at all.
    timeout: Math.max(1, boundMs),
  });
  if (run.error !== undefined) {
    const code = "code" in run.error ? run.error.code : undefined;
    if (code === "ETIMEDOUT") return { outcome: "timed out" };
    return { outcome: "failed", said: `could not be run: ${run.error.message}` };
  }
  if (run.status === 3) return { outcome: "unconnected", reason: run.stderr.trim() };
  if (run.status !== 0) {
    const said = run.status === null ? `was killed by ${run.signal ?? "a signal"}` : `failed: ${run.stderr.trim()}`;
    return { outcome: "failed", said };
  }
  return { outcome: "answered", line: run.stdout };
}
