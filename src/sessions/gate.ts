/**
 * A gate that holds a command back until its starter has confirmed the start.
 *
 * A terminal server execs the gate as the command's place, with no shell above
 * it. The gate is a `/bin/sh` that writes its pid, waits for the starter to open
 * it, and then becomes the command, keeping the pid. The starter opens it only
 * once it has read the pid and confirmed the start, so a start that fails never
 * runs the command, and a command that would exit at once is still running
 * when it is read.
 *
 * Nothing here throws.
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The directory a gate waits on. */
export type Gate = { readonly directory: string };

export type GateMade = { readonly outcome: "made"; readonly gate: Gate } | { readonly outcome: "failed"; readonly reason: string };

export type PidRead = { readonly outcome: "read"; readonly pid: number } | { readonly outcome: "unknown"; readonly reason: string };

const GATE_POLL_MS = 50;

// Longer than every step between the pid appearing and the gate opening, each
// of which is bounded once.
const GATE_HOLDS_BOUNDS = 4;

export function makeGate(): GateMade {
  try {
    return { outcome: "made", gate: { directory: mkdtempSync(join(tmpdir(), "squiz-gate-")) } };
  } catch (cause) {
    return { outcome: "failed", reason: `no gate could be made to hold the command back: ${String(cause)}` };
  }
}

/**
 * The argv that runs `program` behind `gate`:
 * `/bin/sh -c <script> <gate> <polls> <program> <arguments…>`.
 *
 * It writes its pid to `<gate>/pid`, or `<gate>/absent` where the program is not
 * on its path. It then waits for `<gate>/go`, removes the gate, runs `prelude`,
 * and becomes the program. It gives up after its polls, which outlast
 * `boundMs` several times over, without ever running the program, so a start
 * that failed and could not close the command's place still runs nothing.
 */
export function gatedArgv(gate: Gate, boundMs: number, program: string, args: readonly string[], prelude = ""): string[] {
  const polls = Math.ceil((GATE_HOLDS_BOUNDS * boundMs) / GATE_POLL_MS);
  const script = [
    'd=$0; n=$1; shift',
    'command -v "$1" >/dev/null 2>&1 || { : > "$d/absent"; exit 127; }',
    'echo $$ > "$d/pid.part" && mv "$d/pid.part" "$d/pid" || exit 125',
    'while [ ! -e "$d/go" ]; do n=$((n - 1)); [ "$n" -gt 0 ] || exit 125; sleep 0.05; done',
    'rm -f "$d/go" "$d/pid"; rmdir "$d" 2>/dev/null',
    ...(prelude === "" ? [] : [prelude]),
    'exec "$@"',
  ].join("; ");
  return ["/bin/sh", "-c", script, gate.directory, String(polls), program, ...args];
}

/** The pid the gate wrote, once it has, within `startsWithinMs`. `place` names where it runs, as "pane". */
export function gatedPid(gate: Gate, program: string, startsWithinMs: number, place: string): PidRead {
  const until = Date.now() + startsWithinMs;
  for (;;) {
    if (existsSync(join(gate.directory, "absent"))) {
      return { outcome: "unknown", reason: `the ${place} found no ${program} on its path` };
    }
    let written: string | undefined;
    try {
      written = readFileSync(join(gate.directory, "pid"), "utf8").trim();
    } catch {
      written = undefined;
    }
    if (written !== undefined) {
      const pid = Number(written);
      if (Number.isInteger(pid) && pid > 0) return { outcome: "read", pid };
      return { outcome: "unknown", reason: `the gate wrote ${JSON.stringify(written)}, which is no pid` };
    }
    if (Date.now() >= until) {
      return { outcome: "unknown", reason: `the command did not start in the ${place} within ${startsWithinMs}ms` };
    }
    pause(GATE_POLL_MS);
  }
}

/** Let the command run. Resolves the reason where the gate could not be opened. */
export function openGate(gate: Gate): string | undefined {
  try {
    writeFileSync(join(gate.directory, "go"), "");
    return undefined;
  } catch (cause) {
    return `the gate could not be opened: ${String(cause)}`;
  }
}

/** Remove a gate that was never opened. An opened gate is the command's to remove, on its way to running. */
export function dropGate(gate: Gate): void {
  rmSync(gate.directory, { recursive: true, force: true });
}

/** Block this thread for `ms`. A start is synchronous throughout, so there is nothing to yield to. */
function pause(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
