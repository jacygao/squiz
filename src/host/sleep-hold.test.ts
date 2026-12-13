/**
 * The sleep hold is driven against fakes of `caffeinate` and `systemd-inhibit`
 * on `PATH`, so no test holds off the machine's own sleep.
 *
 * Each fake writes its pid and arguments to `started` beside itself. The
 * `caffeinate` fake keeps the documented promise of `-w`: it ends once the
 * process it waits on has. The `systemd-inhibit` fake runs the command after
 * its options with its own stdin, as the real one does.
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import { standIn } from "../testing/stand-in.ts";
import { holdOffSleep } from "./sleep-hold.ts";

const FAKE_CAFFEINATE = `
echo "$$ $*" > "$(dirname "$0")/started"
pid=""
while [ $# -gt 0 ]; do
  [ "$1" = "-w" ] && pid="$2"
  shift
done
# A fake left behind by a hold that never ends still ends within a minute.
i=0
while [ $i -lt 600 ]; do
  if [ -n "$pid" ] && ! kill -0 "$pid" 2>/dev/null; then exit 0; fi
  sleep 0.1
  i=$((i + 1))
done
`;

const FAKE_INHIBIT = `
echo "$$ $*" > "$(dirname "$0")/started"
while [ $# -gt 0 ] && [ "\${1#--}" != "$1" ]; do shift; done
exec "$@"
`;

const sleepHoldHost = fileURLToPath(new URL("../testing/sleep-hold-host.ts", import.meta.url));

/** A directory of fakes, removed with any fake still running once the test ends. */
function fakes(t: TestContext, scripts: Readonly<Record<string, string>>): { readonly path: string; readonly started: () => { pid: number; args: string } | undefined } {
  const directory = mkdtempSync(join(tmpdir(), "squiz-sleep-hold-"));
  for (const [name, script] of Object.entries(scripts)) standIn(directory, name, script);
  const file = join(directory, "started");
  const started = (): { pid: number; args: string } | undefined => {
    if (!existsSync(file)) return undefined;
    const [pid = "", ...args] = readFileSync(file, "utf8").trim().split(" ");
    return { pid: Number(pid), args: args.join(" ") };
  };
  t.after(() => {
    const left = started();
    if (left !== undefined && running(left.pid)) process.kill(left.pid, "SIGKILL");
    rmSync(directory, { recursive: true, force: true });
  });
  return { path: `${directory}:${process.env["PATH"] ?? ""}`, started };
}

function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function until<T>(read: () => T | undefined, what: string, ms = 5_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (Date.now() > end) assert.fail(`${what} did not happen within ${ms} ms`);
    await new Promise((settle) => setTimeout(settle, 25));
  }
}

const tools = [
  { platform: "darwin", tool: "caffeinate", args: (pid: number) => `-i -w ${pid}` },
  { platform: "linux", tool: "systemd-inhibit", args: () => "--what=idle --who=squiz --why=a squiz review is running --mode=block cat" },
] as const;

for (const { platform, tool, args } of tools) {
  test(`#744: on ${platform}, ${tool} holds off idle sleep until the hold is released`, async (t) => {
    const bin = fakes(t, { caffeinate: FAKE_CAFFEINATE, "systemd-inhibit": FAKE_INHIBIT });
    const lines: string[] = [];
    const hold = await holdOffSleep({ platform, pid: process.pid, environment: { PATH: bin.path }, log: (line) => lines.push(line) });

    const started = await until(bin.started, `${tool} starting`);
    assert.equal(started.args, args(process.pid));
    assert.ok(running(started.pid), `${tool} ended before the hold was released; the log says:\n${lines.join("\n")}`);
    assert.deepEqual(lines, [`holding off idle sleep with ${tool} ${args(process.pid)}, process ${started.pid}`]);

    await hold.release();
    assert.ok(!running(started.pid), `${tool} was still running once the hold was released`);
    assert.equal(lines.at(-1), "idle sleep is no longer held off");
  });

  test(`#744: on ${platform}, ${tool} ends when the host holding it is killed with SIGKILL`, async (t) => {
    const bin = fakes(t, { caffeinate: FAKE_CAFFEINATE, "systemd-inhibit": FAKE_INHIBIT });
    const host = spawn(process.execPath, [sleepHoldHost, platform, bin.path], { stdio: ["ignore", "pipe", "inherit"] });
    t.after(() => host.kill("SIGKILL"));
    let printed = "";
    host.stdout.on("data", (chunk: Buffer) => (printed += chunk.toString("utf8")));
    await until(() => (printed.includes("held") ? true : undefined), "the host taking its hold", 10_000);
    const started = await until(bin.started, `${tool} starting`);
    assert.ok(running(started.pid), `${tool} was not running while the host held it`);

    host.kill("SIGKILL");
    await until(() => (running(started.pid) ? undefined : true), `${tool} ending after its host was killed`);
  });
}

test("#744: where the tool is not on PATH, the hold is not taken and the log says so", async (t) => {
  const empty = mkdtempSync(join(tmpdir(), "squiz-sleep-hold-empty-"));
  t.after(() => rmSync(empty, { recursive: true, force: true }));
  for (const { platform, tool } of tools) {
    const lines: string[] = [];
    const hold = await holdOffSleep({ platform, pid: process.pid, environment: { PATH: empty }, log: (line) => lines.push(line) });
    await hold.release();
    assert.deepEqual(lines, [`idle sleep is not held off: ${tool} was not found on PATH`]);
  }
});

test("#744: on a platform with neither tool, the hold is not taken and the log says so", async (t) => {
  const bin = fakes(t, { caffeinate: FAKE_CAFFEINATE, "systemd-inhibit": FAKE_INHIBIT });
  const lines: string[] = [];
  const hold = await holdOffSleep({ platform: "freebsd", pid: process.pid, environment: { PATH: bin.path }, log: (line) => lines.push(line) });
  await hold.release();
  assert.deepEqual(lines, ["idle sleep is not held off: squiz holds it off only on macOS and Linux, not on freebsd"]);
  assert.equal(bin.started(), undefined, "a tool was started all the same");
});

test("#744: a tool that ends while the hold is taken is logged with its status and the first line it wrote", async (t) => {
  const bin = fakes(t, { "systemd-inhibit": `echo "$$ $*" > "$(dirname "$0")/started"\necho "Failed to inhibit: Access denied" >&2\necho "a second line" >&2\nexit 1\n` });
  const lines: string[] = [];
  const hold = await holdOffSleep({ platform: "linux", pid: process.pid, environment: { PATH: bin.path }, log: (line) => lines.push(line) });
  const ended = "idle sleep stopped being held off before the round ended: systemd-inhibit exited with status 1: Failed to inhibit: Access denied";
  await until(() => (lines.includes(ended) ? true : undefined), `the line "${ended}"; the log says:\n${lines.join("\n")}`);
  await hold.release();
  assert.ok(!lines.includes("idle sleep is no longer held off"), `a hold that had ended was released again; the log says:\n${lines.join("\n")}`);
});
