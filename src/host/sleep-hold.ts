/**
 * Holds off idle sleep while a round runs, with the tool the platform has for
 * it: `caffeinate` on macOS, `systemd-inhibit` on Linux.
 *
 * **The tool ends when the host does, however the host ends, SIGKILL
 * included.** A hold that outlived its round would keep the machine awake for
 * good. `caffeinate -w` waits on the host's pid. `systemd-inhibit` holds its
 * lock while the `cat` it runs is running, and that `cat` reads a pipe only the
 * host writes to, so it ends when the host's end of the pipe closes.
 *
 * Nothing here fails the round. A hold that cannot be taken, or that ends
 * before it is released, is a line in the log, and the round runs as it would
 * have without one.
 */

import { spawn } from "node:child_process";

// A tool still running this long after SIGTERM is sent SIGKILL.
const STOP_MS = 2_000;

export type SleepHold = {
  /** End the hold, and resolve once its tool has exited. Does nothing where no hold was taken, or where it ended already. */
  readonly release: () => Promise<void>;
};

export type HoldOptions = {
  readonly platform: NodeJS.Platform;
  /** The process the hold dies with: the round host's. */
  readonly pid: number;
  /** The environment the tool runs in, whose `PATH` finds it. */
  readonly environment: NodeJS.ProcessEnv;
  readonly log: (line: string) => void;
};

const NO_HOLD: SleepHold = { release: async () => {} };

type Tool = { readonly command: string; readonly args: readonly string[] };

function toolFor(platform: NodeJS.Platform, pid: number): Tool | undefined {
  if (platform === "darwin") return { command: "caffeinate", args: ["-i", "-w", String(pid)] };
  if (platform === "linux") {
    return { command: "systemd-inhibit", args: ["--what=idle", "--who=squiz", "--why=a squiz review is running", "--mode=block", "cat"] };
  }
  return undefined;
}

/**
 * Take a hold on idle sleep that lasts until it is released or the process
 * `pid` ends. Resolves once the tool has started, or could not be.
 */
export async function holdOffSleep(options: HoldOptions): Promise<SleepHold> {
  const { log } = options;
  const tool = toolFor(options.platform, options.pid);
  if (tool === undefined) {
    log(`idle sleep is not held off: squiz holds it off only on macOS and Linux, not on ${options.platform}`);
    return NO_HOLD;
  }

  const child = spawn(tool.command, tool.args, { env: options.environment, stdio: ["pipe", "ignore", "pipe"] });
  // A tool that has exited closes the pipe, and a write or an end then fails.
  child.stdin.on("error", () => {});
  const failed = await new Promise<Error | undefined>((settle) => {
    child.once("spawn", () => settle(undefined));
    child.once("error", settle);
  });
  if (failed !== undefined) {
    const reason = "code" in failed && failed.code === "ENOENT" ? `${tool.command} was not found on PATH` : `${tool.command} could not be started: ${failed.message}`;
    log(`idle sleep is not held off: ${reason}`);
    return NO_HOLD;
  }
  log(`holding off idle sleep with ${tool.command} ${tool.args.join(" ")}, process ${child.pid}`);

  let written = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    if (written.length < 4_096) written += chunk;
  });
  let releasing = false;
  let exited = false;
  child.once("exit", () => (exited = true));
  const closed = new Promise<void>((settle) => {
    child.once("close", (code, signal) => {
      if (!releasing) {
        const how = code === null ? `was killed by ${signal}` : `exited with status ${code}`;
        const first = written.split("\n").find((line) => line.trim() !== "")?.trim();
        log(`idle sleep stopped being held off before the round ended: ${tool.command} ${how}${first === undefined ? "" : `: ${first}`}`);
      }
      settle();
    });
  });

  return {
    release: async () => {
      if (exited || releasing) return closed;
      releasing = true;
      child.stdin.end();
      child.kill("SIGTERM");
      const stubborn = setTimeout(() => child.kill("SIGKILL"), STOP_MS);
      await closed;
      clearTimeout(stubborn);
      log("idle sleep is no longer held off");
    },
  };
}
