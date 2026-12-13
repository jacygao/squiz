import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  closeHerdrCoreTerminal,
  isHerdrCoreTerminal,
  startInHerdrCore,
  type CoreCommand,
  type CoreOptions,
} from "./herdr-core.ts";
import { identityOf } from "./process.ts";
import { closing, coreRefusal, coreResult, startFakeCore, type CoreAnswer, type FakeCore as Core } from "../testing/fake-herdr-core.ts";

const BOUND_MS = 10_000;

const notFound = coreRefusal("not_found", 'no terminal "t9"');
const finished = (address: string): CoreAnswer => coreResult({ address, state: "finished", reason: "killed" });

type FakeCore = Core & {
  readonly directory: string;
  readonly options: CoreOptions;
  /** Where `pi` is, on the first directory of the PATH the start is given. It prints each argument on a line of its own. */
  readonly pi: string;
};

async function withFakeCore<T>(answers: Record<string, readonly CoreAnswer[]>, body: (fake: FakeCore) => T | Promise<T>): Promise<T> {
  const directory = mkdtempSync(join(tmpdir(), "sqc-"));
  let core: Core | undefined;
  try {
    const pi = join(directory, "pi");
    writeFileSync(pi, "#!/bin/sh\nfor a in \"$@\"; do printf '[%s]\\n' \"$a\"; done\n", { mode: 0o755 });
    core = await startFakeCore(directory, answers);
    const environment = { PATH: `${directory}:/usr/bin:/bin` };
    return await body({ ...core, directory, options: { environment, boundMs: BOUND_MS }, pi });
  } finally {
    core?.stop();
    rmSync(directory, { recursive: true, force: true });
  }
}

function commandIn(fake: FakeCore, more: Partial<CoreCommand> = {}): CoreCommand {
  return {
    directory: fake.directory,
    name: "squiz-41-r2",
    program: "pi",
    arguments: ["--first", "two words"],
    parent: { terminal: "t3", socket: fake.socket },
    startsWithinMs: 5_000,
    ...more,
  };
}

/** Resolves once `fake`'s screen holds `lines` lines, or after a while either way. */
async function screenOf(fake: FakeCore, lines: number): Promise<string> {
  for (let tries = 0; tries < 200 && fake.screen().split("\n").length <= lines; tries += 1) {
    await new Promise((settle) => setTimeout(settle, 25));
  }
  return fake.screen();
}

const WORKING = "\u001b]7501;state=working:app=squiz\u001b\\";

test("only a terminal id herdr-core would give is one, such as t3 or t1b", () => {
  for (const id of ["t3", "t1b", "t12345"]) assert.equal(isHerdrCoreTerminal(id), true, id);
  for (const id of ["", "3", "t", "w2", "t3 ", "vps/t3", "--parent", "T3", "t1234567890"]) {
    assert.equal(isHerdrCoreTerminal(id), false, JSON.stringify(id));
  }
});

test("#998: the reviewer starts as a terminal under the coding agent's, kept past its parent and telling it nothing", async () => {
  await withFakeCore({ "terminal.run": [{ runs: "t9" }] }, async (fake) => {
    const variables = { SESSION_MARK: "it's $HOME", GH_TOKEN: "" };
    const started = startInHerdrCore(commandIn(fake, { variables }), fake.options);

    assert.equal(started.outcome, "started", JSON.stringify(started));
    const [run, ...rest] = fake.calls();
    assert.deepEqual(rest, [], "more than one call was made");
    assert.equal(run?.method, "terminal.run");
    const { argv: _argv, ...params } = run?.params ?? {};
    assert.deepEqual(params, {
      name: "squiz-41-r2",
      cwd: fake.directory,
      parent: "t3",
      outlive_parent: true,
      no_notify: true,
      env: { PATH: fake.options.environment["PATH"], ...variables },
    });
  });
});

test("#998: the started terminal's leader is the process herdr-core named, read by ps", async () => {
  await withFakeCore({ "terminal.run": [{ runs: "t9" }] }, async (fake) => {
    const started = startInHerdrCore(
      commandIn(fake, { program: "/bin/sh", arguments: ["-c", "sleep 30"] }),
      fake.options,
    );

    assert.ok(started.outcome === "started", JSON.stringify(started));
    assert.equal(started.terminal, "t9");
    const [pid = 0] = fake.pids();
    const read = identityOf(pid, BOUND_MS);
    assert.deepEqual(started.leader, read.outcome === "read" ? read.identity : read);
  });
});

test("#998: the terminal reports working before the reviewer prints, and every argument reaches it as given", async () => {
  const awkward = ["line one", "a\ttab", "it's $HOME; `id` a\\b \"c\" *", "", "--"];
  await withFakeCore({ "terminal.run": [{ runs: "t9" }] }, async (fake) => {
    const started = startInHerdrCore(commandIn(fake, { arguments: awkward }), fake.options);
    assert.equal(started.outcome, "started", JSON.stringify(started));

    const screen = await screenOf(fake, awkward.length);
    assert.equal(screen, `${WORKING}${awkward.map((argument) => `[${argument}]\n`).join("")}`);
  });
});

test("#998: the program is found on the PATH its variables give, or the caller's, and the reviewer gets that PATH", async () => {
  await withFakeCore({ "terminal.run": [{ runs: "t9" }] }, async (fake) => {
    // The gate runs the system's commands by name, as on any PATH a caller has.
    const given = `/nowhere:${fake.directory}:/usr/bin:/bin`;
    const started = startInHerdrCore(commandIn(fake, { variables: { PATH: given } }), {
      ...fake.options,
      environment: { PATH: "/nowhere" },
    });
    assert.equal(started.outcome, "started", JSON.stringify(started));
    assert.equal((fake.calls()[0]?.params["env"] as Record<string, string>)["PATH"], given);
    assert.equal(await screenOf(fake, 2), `${WORKING}[--first]\n[two words]\n`);
  });
});

test("#998: a program on no directory of the PATH is refused, and herdr-core is never called", async () => {
  await withFakeCore({ "terminal.run": [{ runs: "t9" }] }, (fake) => {
    const started = startInHerdrCore(commandIn(fake, { program: "squiz-no-such-reviewer" }), fake.options);
    assert.deepEqual(started, { outcome: "refused", reason: "there is no squiz-no-such-reviewer on the path" });
    assert.deepEqual(fake.calls(), []);
  });
});

// Each of these was seen to leave no terminal behind, so the reviewer can start somewhere else.
for (const [kind, message] of [
  ["spawn_failed", 'cannot start "pi": No such file or directory (os error 2)'],
  ["not_found", 'no terminal "t3"'],
  ["name_taken", 'a live terminal is already named "squiz-41-r2"'],
] as const) {
  test(`#998: a run herdr-core refuses as ${kind} is refused with what it said, and nothing more is asked`, async () => {
    await withFakeCore({ "terminal.run": [coreRefusal(kind, message)] }, (fake) => {
      const started = startInHerdrCore(commandIn(fake), fake.options);
      assert.deepEqual(started, { outcome: "refused", reason: `terminal.run refused: ${kind}: ${message}` });
      assert.equal(fake.calls().length, 1);
    });
  });
}

test("#998: a socket no herdr-core answers on is refused", () => {
  const empty = mkdtempSync(join(tmpdir(), "sqc-none-"));
  try {
    const started = startInHerdrCore(
      {
        directory: empty,
        name: "squiz-41-r2",
        program: "/bin/sh",
        arguments: [],
        parent: { terminal: "t3", socket: join(empty, "none.sock") },
        startsWithinMs: 5_000,
      },
      { environment: {}, boundMs: BOUND_MS },
    );
    assert.equal(started.outcome, "refused", JSON.stringify(started));
    assert.match("reason" in started ? started.reason : "", /no herdr-core answers at .*none\.sock/u);
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

// Every case below may have started the reviewer, so none is a refusal the
// caller could fall back from by starting it a second time.

test("#998: a run whose answer cannot be read failed, and names a terminal only where the answer did", async () => {
  for (const [answer, leftOpen] of [
    [{ raw: "Started t9" }, undefined],
    [{ raw: "" }, undefined],
    [coreResult({ pid: 4242 }), undefined],
    [coreResult({ address: "t9" }), "t9"],
    [coreResult({ address: "t9", pid: "4242" }), "t9"],
    [coreRefusal("unavailable", "the registry could not be saved"), undefined],
  ] as const) {
    await withFakeCore({ "terminal.run": [answer] }, (fake) => {
      const started = startInHerdrCore(commandIn(fake), fake.options);
      assert.equal(started.outcome, "failed", `${JSON.stringify(answer)} read as ${JSON.stringify(started)}`);
      assert.equal("terminalLeftOpen" in started ? started.terminalLeftOpen : undefined, leftOpen, JSON.stringify(answer));
    });
  }
});

test("#998: a run that does not answer within the bound failed, and is not waited out", async () => {
  await withFakeCore({ "terminal.run": [{ ...coreResult({ address: "t9", pid: process.pid }), sleepMs: 30_000 }] }, (fake) => {
    const begun = Date.now();
    const started = startInHerdrCore(commandIn(fake), { ...fake.options, boundMs: 300 });
    const elapsedMs = Date.now() - begun;

    assert.equal(started.outcome, "failed", JSON.stringify(started));
    assert.match("reason" in started ? started.reason : "", /300ms/u);
    assert.ok(elapsedMs < 5_000, `herdr-core was waited on for ${elapsedMs}ms`);
  });
});

// herdr-core may have started the terminal before the reply was lost, and the
// terminal outlives the coding agent, so nothing else would ever stop it.
test("#998: a run whose answer is lost after herdr-core started it never lets the reviewer run", async () => {
  await withFakeCore({ "terminal.run": [{ runs: "t9", sleepMs: 30_000 }] }, async (fake) => {
    const started = startInHerdrCore(commandIn(fake), { ...fake.options, boundMs: 300 });
    assert.equal(started.outcome, "failed", JSON.stringify(started));

    const [pid = 0] = fake.pids();
    for (let tries = 0; tries < 200 && identityOf(pid, BOUND_MS).outcome !== "gone"; tries += 1) {
      await new Promise((settle) => setTimeout(settle, 25));
    }
    assert.equal(identityOf(pid, BOUND_MS).outcome, "gone", "what herdr-core started was still running");
    assert.equal(fake.screen(), "", "the reviewer ran");
  });
});

test("#998: a terminal whose command never starts failed once its wait ran out, and the terminal is closed", async () => {
  await withFakeCore({ "terminal.run": [coreResult({ address: "t9", pid: process.pid })], ...closing("t9") }, (fake) => {
    const started = startInHerdrCore(commandIn(fake, { startsWithinMs: 300 }), fake.options);

    assert.deepEqual(started, { outcome: "failed", reason: "the command did not start in the terminal within 300ms" });
    assert.deepEqual(
      fake.calls().map(({ method }) => method),
      ["terminal.run", "terminal.kill", "terminal.rm", "terminal.get"],
    );
  });
});

test("#998: closing a terminal ends its program and removes it, confirmed by herdr-core no longer having it", async () => {
  await withFakeCore(
    { "terminal.kill": [finished("t9")], "terminal.rm": [coreResult({ removed: "t9" })], "terminal.get": [notFound] },
    (fake) => {
      const closed = closeHerdrCoreTerminal({ terminal: "t9", socket: fake.socket }, BOUND_MS);
      assert.deepEqual(closed, { outcome: "closed" });
      assert.deepEqual(
        fake.calls().map(({ method, params }) => `${method} ${String(params["terminal"])}`),
        ["terminal.kill t9", "terminal.rm t9", "terminal.get t9"],
      );
    },
  );
});

test("#998: a terminal herdr-core still has after the close is named, with what each call said", async () => {
  await withFakeCore(
    {
      "terminal.kill": [coreRefusal("unavailable", "the holder is gone")],
      "terminal.rm": [coreRefusal("live", "t9 is still running")],
      "terminal.get": [coreResult({ address: "t9", state: "live" })],
    },
    (fake) => {
      const closed = closeHerdrCoreTerminal({ terminal: "t9", socket: fake.socket }, BOUND_MS);
      assert.deepEqual(closed, {
        outcome: "failed",
        reason:
          "terminal.kill: refused: unavailable: the holder is gone; terminal.rm: refused: live: t9 is still running; then terminal.get: herdr-core still has the terminal",
      });
    },
  );
});
