/**
 * Start a command as a terminal of herdr-core, nested under the coding agent's
 * terminal, and close it.
 *
 * Every start ends in one of three outcomes:
 *
 * - **Started**: the command runs in the terminal, and its process group's
 *   leader is known.
 * - **Refused**: herdr-core started nothing, for certain, so the caller can
 *   start the command somewhere else without running it twice.
 * - **Failed**: anything else. A terminal may have started, but the command
 *   never ran. A terminal this module knows of is closed before it says so,
 *   and named where the close could not be confirmed.
 *
 * **The terminal outlives the coding agent's program and types nothing into
 * it.** The caller owns the command's lifetime and stops it itself, and a note
 * herdr-core typed into the coding agent would read as the person's input.
 *
 * **The terminal's program is a gate**, opened only once its pid is the one
 * herdr-core names. The gate then reports working and becomes the command,
 * since herdr-core shows a terminal's state only from what its program writes.
 *
 * Every call goes to the socket the coding agent's terminal was given, because
 * the caller runs outside every terminal of herdr-core and could not find it
 * otherwise. Each answer is read field by field, and one that cannot be read is
 * a failure, never a terminal. Nothing here throws.
 */

import { dropGate, gatedArgv, gatedPid, makeGate, openGate, type Gate } from "./gate.ts";
import { onPath } from "./herdr.ts";
import { identityOf, type ProcessIdentity } from "./process.ts";
import { callSocket } from "./socket-call.ts";

/** A terminal of herdr-core, and the socket of the core that runs it. */
export type HerdrCoreTerminal = { readonly terminal: string; readonly socket: string };

export type CoreOptions = {
  /** Its `PATH` finds the program, where the command's variables give none. */
  readonly environment: Readonly<Record<string, string | undefined>>;
  /** Bounds each call to herdr-core and each `ps`. */
  readonly boundMs: number;
};

export type CoreCommand = {
  readonly directory: string;
  /** The terminal's name, unique among herdr-core's live terminals. */
  readonly name: string;
  /** The executable, found on the path `variables` or the caller's environment gives. */
  readonly program: string;
  readonly arguments: readonly string[];
  /** The coding agent's terminal, which the agents list shows the command under. */
  readonly parent: HerdrCoreTerminal;
  /** How long the gate may take to start running once herdr-core has answered. */
  readonly startsWithinMs: number;
  /** Set in the command's environment, over herdr-core's own and the caller's `PATH`. */
  readonly variables?: Readonly<Record<string, string>>;
};

export type CoreStart =
  | { readonly outcome: "started"; readonly terminal: string; readonly leader: ProcessIdentity }
  | { readonly outcome: "refused"; readonly reason: string }
  | { readonly outcome: "failed"; readonly reason: string; readonly terminalLeftOpen?: string };

export type CoreClose = { readonly outcome: "closed" } | { readonly outcome: "failed"; readonly reason: string };

/** Whether `id` has the shape of a herdr-core terminal id on its own core, such as `t3` or `t1b`. */
export function isHerdrCoreTerminal(id: string): boolean {
  return /^t[0-9a-z]{1,9}$/u.test(id);
}

/** Reports working, as OSC 7501 asks. */
const WORKING = `printf '\\033]7501;state=working:app=squiz\\033\\\\'`;

// Each was seen to leave no terminal behind: a program or directory that is
// not there, a parent herdr-core does not have, and a name a live terminal holds.
const REFUSALS: ReadonlySet<string> = new Set(["spawn_failed", "not_found", "name_taken"]);

export function startInHerdrCore(command: CoreCommand, options: CoreOptions): CoreStart {
  // The terminal's process would have herdr-core's PATH, which may lack a
  // directory the caller's has, so it is given the caller's.
  const path = command.variables?.["PATH"] ?? options.environment["PATH"];
  const program =
    command.program.includes("/") ? command.program : onPath(command.program, path ?? "", command.directory);
  if (program === undefined) return { outcome: "refused", reason: `there is no ${command.program} on the path` };
  const env = { ...(path === undefined ? {} : { PATH: path }), ...command.variables };
  const made = makeGate();
  if (made.outcome === "failed") return { outcome: "refused", reason: made.reason };
  const started = startBehind(made.gate, { ...command, program }, env, options);
  if (started.outcome !== "started") dropGate(made.gate);
  return started;
}

function startBehind(gate: Gate, command: CoreCommand, env: Readonly<Record<string, string>>, options: CoreOptions): CoreStart {
  const { socket } = command.parent;
  const run = call(socket, "terminal.run", {
    argv: gatedArgv(gate, options.boundMs, command.program, command.arguments, WORKING),
    name: command.name,
    cwd: command.directory,
    parent: command.parent.terminal,
    outlive_parent: true,
    no_notify: true,
    env,
  }, options.boundMs);
  if (run.outcome === "absent") return { outcome: "refused", reason: run.reason };
  if (run.outcome === "refused") {
    const reason = `terminal.run refused: ${run.kind}: ${run.message}`;
    if (REFUSALS.has(run.kind)) return { outcome: "refused", reason };
    return { outcome: "failed", reason };
  }
  if (run.outcome === "unknown") return { outcome: "failed", reason: `terminal.run: ${run.reason}` };

  const address = field(run.result, "address");
  if (typeof address !== "string" || address === "") {
    return { outcome: "failed", reason: `terminal.run named no terminal: ${JSON.stringify(run.result)}` };
  }
  const terminal = { terminal: address, socket };
  const named = field(run.result, "pid");
  const pid = gatedPid(gate, command.program, command.startsWithinMs, "terminal");
  if (pid.outcome !== "read") return abandon(terminal, pid.reason, options);
  // herdr-core answers with the pid of the terminal's program, which is the gate
  // only where the terminal is the one this start made.
  if (named !== pid.pid) {
    return abandon(terminal, `herdr-core named ${JSON.stringify(named)} as the terminal's process, not the command's ${pid.pid}`, options);
  }
  const leader = identityOf(pid.pid, options.boundMs);
  if (leader.outcome === "gone") return abandon(terminal, `the command ${pid.pid} had gone before its gate opened`, options);
  if (leader.outcome === "unknown") return abandon(terminal, leader.reason, options);
  const unopened = openGate(gate);
  if (unopened !== undefined) return abandon(terminal, unopened, options);
  return { outcome: "started", terminal: address, leader: leader.identity };
}

/** Close a terminal a start made and could not finish, and say why the start failed. */
function abandon(terminal: HerdrCoreTerminal, reason: string, options: CoreOptions): CoreStart {
  const closed = closeHerdrCoreTerminal(terminal, options.boundMs);
  if (closed.outcome === "closed") return { outcome: "failed", reason };
  return { outcome: "failed", reason: `${reason}; and ${closed.reason}`, terminalLeftOpen: terminal.terminal };
}

/**
 * End the terminal's program, remove the terminal, and confirm with herdr-core
 * that it no longer has it.
 *
 * Ending the program hangs up its terminal and escalates to `SIGKILL`, which
 * reaches the program's foreground group, so the close is also a stop.
 */
export function closeHerdrCoreTerminal(terminal: HerdrCoreTerminal, boundMs: number): CoreClose {
  // What the kill and the removal said is not trusted either way. Only asking for the terminal afterwards confirms it.
  const kill = call(terminal.socket, "terminal.kill", { terminal: terminal.terminal }, boundMs);
  const rm = call(terminal.socket, "terminal.rm", { terminal: terminal.terminal }, boundMs);
  const after = call(terminal.socket, "terminal.get", { terminal: terminal.terminal }, boundMs);
  if (after.outcome === "refused" && after.kind === "not_found") return { outcome: "closed" };
  const afterSaid = after.outcome === "answered" ? "herdr-core still has the terminal" : describe(after);
  return {
    outcome: "failed",
    reason: `terminal.kill: ${saidBy(kill)}; terminal.rm: ${saidBy(rm)}; then terminal.get: ${afterSaid}`,
  };
}

type Answer =
  | { readonly outcome: "answered"; readonly result: unknown }
  | { readonly outcome: "refused"; readonly kind: string; readonly message: string }
  | { readonly outcome: "absent"; readonly reason: string }
  | { readonly outcome: "unknown"; readonly reason: string };

/**
 * Call `method` with `params` on herdr-core, and read its JSON-RPC answer.
 *
 * - **Answered**: a `result` and no `error`.
 * - **Refused**: an `error` whose `data.kind` names why, and no `result`.
 * - **Absent**: nothing answers on the socket, so nothing was sent.
 * - **Unknown**: anything else, which may have done anything.
 */
function call(socket: string, method: string, params: unknown, boundMs: number): Answer {
  const request = JSON.stringify({ jsonrpc: "2.0", id: `squiz:${method}`, method, params });
  const sent = callSocket(socket, request, boundMs);
  if (sent.outcome === "timed out") return { outcome: "unknown", reason: `herdr-core did not answer within ${boundMs}ms` };
  if (sent.outcome === "unconnected") return { outcome: "absent", reason: `no herdr-core answers at ${socket}: ${sent.reason}` };
  if (sent.outcome === "failed") return { outcome: "unknown", reason: `the call to herdr-core ${sent.said}` };
  let parsed: unknown;
  try {
    parsed = JSON.parse(sent.line);
  } catch {
    return { outcome: "unknown", reason: `herdr-core answered with no JSON: ${JSON.stringify(sent.line)}` };
  }
  const result = field(parsed, "result");
  const error = field(parsed, "error");
  if (result !== undefined && error === undefined) return { outcome: "answered", result };
  const kind = field(field(error, "data"), "kind");
  if (result === undefined && typeof kind === "string") {
    const message = field(error, "message");
    return { outcome: "refused", kind, message: typeof message === "string" ? message : "" };
  }
  return { outcome: "unknown", reason: `herdr-core gave an answer it cannot be read by: ${sent.line}` };
}

/** What a call that was not asked for its result said, in a few words. */
function saidBy(answer: Answer): string {
  return answer.outcome === "answered" ? "done" : describe(answer);
}

function describe(answer: Answer): string {
  switch (answer.outcome) {
    case "answered":
      return JSON.stringify(answer.result);
    case "refused":
      return `refused: ${answer.kind}: ${answer.message}`;
    case "absent":
    case "unknown":
      return answer.reason;
  }
}

/** `value[name]` where `value` is a plain object, and nothing otherwise. */
function field(value: unknown, name: string): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return (value as Record<string, unknown>)[name];
}
