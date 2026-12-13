/**
 * A herdr-core for tests, in a process of its own, that answers JSON-RPC on a
 * socket from a table of answers and records every request.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** One answer the fake gives a call. */
export type CoreAnswer = {
  /** What follows the request's `id` in the answer: a `result` or an `error`. */
  readonly answer?: Readonly<Record<string, unknown>>;
  /** A line sent as it is, in place of `answer`. */
  readonly raw?: string;
  readonly sleepMs?: number;
  /**
   * For `terminal.run`: run the argv in the background in a session of its own,
   * as herdr-core would, and answer with this as the terminal's address and the
   * process's pid.
   */
  readonly runs?: string;
};

export type CoreCall = { readonly method: string; readonly params: Record<string, unknown> };

export type FakeCore = {
  readonly socket: string;
  readonly calls: () => readonly CoreCall[];
  /** What the programs it ran have printed, as their terminal would show it. */
  readonly screen: () => string;
  /** The pids of the programs it ran. */
  readonly pids: () => readonly number[];
  /** Stop the fake and every group it started. */
  readonly stop: () => void;
};

export const coreResult = (value: unknown): CoreAnswer => ({ answer: { result: value } });

export const coreRefusal = (kind: string, message = `${kind} said`): CoreAnswer => ({
  answer: { error: { code: -32000, message, data: { kind, hint: "a hint" } } },
});

/** What closing a terminal is answered with, in turn: killed, removed, and then not there. */
export const closing = (address: string): Record<string, readonly CoreAnswer[]> => ({
  "terminal.kill": [coreResult({ address, state: "finished", reason: "killed" })],
  "terminal.rm": [coreResult({ removed: address })],
  "terminal.get": [coreRefusal("not_found", `no terminal "${address}"`)],
});

/**
 * A method's answers are given in turn, and the last one repeats. A method no
 * key names is answered `unknown_method`.
 */
const SERVER = `
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const [dir, socket] = process.argv.slice(1);
const answers = JSON.parse(fs.readFileSync(path.join(dir, "answers.json"), "utf8"));
const counts = {};
require("node:net").createServer((connection) => {
  let buffer = "";
  connection.on("data", (chunk) => {
    buffer += chunk;
    const end = buffer.indexOf("\\n");
    if (end === -1) return;
    const request = JSON.parse(buffer.slice(0, end));
    fs.appendFileSync(path.join(dir, "calls"), JSON.stringify({ method: request.method, params: request.params }) + "\\n");
    const list = answers[request.method];
    if (list === undefined) {
      connection.end(JSON.stringify({ jsonrpc: "2.0", id: request.id, error: { code: -32601, message: "no answer", data: { kind: "unknown_method" } } }) + "\\n");
      return;
    }
    counts[request.method] = (counts[request.method] ?? 0) + 1;
    const answer = list[Math.min(counts[request.method], list.length) - 1];
    let body = answer.answer;
    if (answer.runs !== undefined) {
      const screen = fs.openSync(path.join(dir, "screen"), "a");
      const argv = request.params.argv;
      const child = spawn(argv[0], argv.slice(1), { cwd: request.params.cwd, env: request.params.env, detached: true, stdio: ["ignore", screen, screen] });
      child.unref();
      fs.appendFileSync(path.join(dir, "pids"), child.pid + "\\n");
      body = { result: { address: answer.runs, pid: child.pid, name: request.params.name, parent: request.params.parent, state: "live" } };
    }
    const reply = () => connection.end((answer.raw ?? JSON.stringify({ jsonrpc: "2.0", id: request.id, ...body })) + "\\n");
    if (answer.sleepMs === undefined) reply();
    else setTimeout(reply, answer.sleepMs);
  });
}).listen(socket);
`;

/** Start a fake herdr-core keeping its files in `directory`, which the caller removes. */
export async function startFakeCore(directory: string, answers: Record<string, readonly CoreAnswer[]>): Promise<FakeCore> {
  const socket = join(directory, "core.sock");
  writeFileSync(join(directory, "answers.json"), JSON.stringify(answers), "utf8");
  const server: ChildProcess = spawn(process.execPath, ["-e", SERVER, directory, socket], { stdio: "ignore" });
  for (let tries = 0; tries < 200 && !existsSync(socket); tries += 1) {
    await new Promise((settle) => setTimeout(settle, 25));
  }
  const lines = (name: string): string[] => {
    const path = join(directory, name);
    return existsSync(path) ? readFileSync(path, "utf8").split("\n").filter((line) => line !== "") : [];
  };
  const pids = (): number[] => lines("pids").map(Number);
  return {
    socket,
    calls: () => lines("calls").map((line) => JSON.parse(line) as CoreCall),
    screen: () => (existsSync(join(directory, "screen")) ? readFileSync(join(directory, "screen"), "utf8") : ""),
    pids,
    stop: () => {
      server.kill("SIGKILL");
      for (const pid of pids()) {
        try {
          process.kill(-pid, "SIGKILL");
        } catch {
          // Already gone.
        }
      }
    },
  };
}
