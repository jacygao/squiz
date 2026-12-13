import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { renderComment, renderReply } from "../findings/comment.ts";
import type { Episode } from "../loop/episode.ts";
import { archivesIn, githubEpisode } from "../testing/episode.ts";
import { readState, writeState, type EpisodeState, type RoundRecord } from "../loop/episode-state.ts";
import type { StateRecord } from "../loop/state-record.ts";
import { deadlineIn } from "../reviewers/deadline.ts";
import { identityOf, stillRunning, type ProcessIdentity } from "../sessions/process.ts";
import { processesNaming, stopEveryNaming } from "../sessions/leftovers.ts";
import { standIn } from "../testing/stand-in.ts";
import { githubVenue } from "../venues/github/venue.ts";
import type { Venue } from "../venues/venue.ts";
import { takeHostLock } from "./lock.ts";
import { trigger, type TriggerRequest, type Triggered } from "./trigger.ts";

const BOUND_MS = 10_000;
const NUMBER = 41;
const BRANCH = "feature-a";
const HEAD = "3f9c2e0a1b2c3d4e5f60718293a4b5c6d7e8f901";
const standInHost = fileURLToPath(new URL("../testing/host-stand-in.ts", import.meta.url));
const racer = fileURLToPath(new URL("../testing/trigger-racer.ts", import.meta.url));
const originalPath = process.env["PATH"] ?? "";

/** A worktree on a branch, a `gh` on PATH answering for it, and where the stand-in host reports. */
type Fixture = {
  readonly worktree: string;
  readonly bin: string;
  readonly episode: Episode;
  readonly hostLog: string;
  /** PATH with the fake `gh` first. */
  readonly path: string;
};

function git(directory: string, ...args: readonly string[]): string {
  const result = spawnSync("git", args, { cwd: directory, encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

/**
 * The fake `gh`. `gh pr list` prints `list.out`, and `gh pr view` prints
 * `view.out`. The nth GraphQL call prints
 * `graphql.<n>.out` where there is one and `graphql.out` otherwise, with the
 * matching `.err` on stderr and `.status` as its exit status.
 */
function fakeGh(directory: string): string {
  const at = `'${directory.replaceAll("'", `'\\''`)}'`;
  return [
    "#!/bin/sh",
    "cat > /dev/null",
    'for arg in "$@"; do',
    '  if [ "$arg" = graphql ]; then',
    `    n=$(( $(cat ${at}/count 2>/dev/null || echo 0) + 1 ))`,
    `    echo "$n" > ${at}/count`,
    `    f=${at}/graphql; [ -f ${at}/graphql.$n.out ] && f=${at}/graphql.$n`,
    '    cat "$f.out"',
    '    [ -f "$f.err" ] && cat "$f.err" >&2',
    '    exit "$(cat "$f.status" 2>/dev/null || echo 0)"',
    "  fi",
    "done",
    `if [ "$2" = view ]; then cat ${at}/view.out; exit; fi`,
    `cat ${at}/list.out`,
    "",
  ].join("\n");
}

function pullRequestRow(headRefName: string = BRANCH, number: number = NUMBER): string {
  return JSON.stringify([
    { number, id: "PR_kwDOUEd2qM8AAAABDNPXSA", baseRefName: "main", headRefName, headRefOid: HEAD, baseRefOid: "1f2e3d4c5b6a79881f2e3d4c5b6a79881f2e3d4c", body: "", isDraft: false },
  ]);
}

function answered(value: unknown): string {
  return `HTTP/2.0 200 OK\nContent-Type: application/json; charset=utf-8\r\n\r\n${JSON.stringify(value)}`;
}

type CommentNode = { readonly id: string; readonly body: string; readonly createdAt: string };

function threadNode(id: string, comments: readonly CommentNode[]): unknown {
  return {
    id,
    isResolved: false,
    isOutdated: false,
    path: "src/queue.ts",
    line: 134,
    originalLine: 134,
    subjectType: "LINE",
    comments: {
      pageInfo: { hasNextPage: false, endCursor: null },
      nodes: comments.map((comment) => ({ ...comment, databaseId: null, author: { login: "someone" } })),
    },
  };
}

function listing(threads: readonly unknown[], next: string | null = null): string {
  return answered({
    data: { node: { reviewThreads: { pageInfo: { hasNextPage: next !== null, endCursor: next }, nodes: threads } } },
  });
}

const finding = renderComment({
  scope: "change",
  file: "src/ui/card.ts",
  severity: "high",
  headline: "Retry backoff resets on every enqueue",
  reasoning: ["`enqueue()` calls `resetBackoff()` on every call."],
  suggestedFix: "Reset the backoff only when the queue was empty.",
});

function withFixture(body: (fixture: Fixture) => void | Promise<void>): Promise<void> {
  // Real paths, because git answers the toplevel with symlinks resolved.
  const worktree = realpathSync(mkdtempSync(join(tmpdir(), "squiz-trigger-")));
  const bin = mkdtempSync(join(tmpdir(), "squiz-trigger-gh-"));
  git(worktree, "init", "--quiet", "--initial-branch", BRANCH);
  git(worktree, "-c", "user.email=squiz@example.invalid", "-c", "user.name=Squiz", "-c", "commit.gpgsign=false",
    "commit", "--quiet", "--allow-empty", "--message", "a commit to hang a branch off");
  writeFileSync(join(bin, "list.out"), pullRequestRow(), "utf8");
  writeFileSync(join(bin, "graphql.out"), listing([]), "utf8");
  standIn(bin, "gh", fakeGh(bin));
  const path = `${bin}:${originalPath}`;
  const fixture: Fixture = { worktree, bin, episode: githubEpisode(worktree, NUMBER), hostLog: join(bin, "hosts.log"), path };
  process.env["PATH"] = path;
  return (async () => {
    try {
      await body(fixture);
    } finally {
      process.env["PATH"] = originalPath;
      // A host can still be starting, and writes into both once it has.
      await stopEveryNaming(worktree, BOUND_MS);
      await stopEveryNaming(bin, BOUND_MS);
      rmSync(worktree, { recursive: true, force: true });
      rmSync(bin, { recursive: true, force: true });
    }
  })();
}

function request(fixture: Fixture, overrides: Partial<TriggerRequest> = {}): TriggerRequest {
  return {
    directory: fixture.worktree,
    trigger: "hook",
    environment: {},
    until: deadlineIn(60_000),
    host: () => ({ command: process.execPath, args: [standInHost, fixture.episode.directory, fixture.hostLog] }),
    ...overrides,
  };
}

function hostLines(fixture: Fixture): string[] {
  return existsSync(fixture.hostLog) ? readFileSync(fixture.hostLog, "utf8").trim().split("\n").filter(Boolean) : [];
}

function hostsThatTook(fixture: Fixture): number[] {
  return hostLines(fixture).filter((line) => line.startsWith("took ")).map((line) => Number(line.slice(5)));
}

function stop(pid: number): void {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

async function eventually(done: () => boolean, what: string, ms: number = BOUND_MS): Promise<void> {
  const deadline = Date.now() + ms;
  while (!done()) {
    if (Date.now() > deadline) assert.fail(`${what} did not happen within ${ms}ms`);
    await sleep(50);
  }
}

function records(episode: Episode): readonly StateRecord[] {
  const read = readState(episode);
  assert.equal(read.outcome, "read", `state read as ${JSON.stringify(read)}`);
  return read.outcome === "read" ? (read.state.records ?? []) : [];
}

function seed(episode: Episode, state: Partial<EpisodeState>): void {
  const written = writeState(episode, { rounds: [], spentOutsideRounds: { dollars: 0, tokens: 0, messages: 0 }, ...state });
  assert.equal(written.outcome, "written");
}

function decided(triggered: Triggered): Extract<Triggered, { outcome: "decided" }> {
  assert.equal(triggered.outcome, "decided", `triggered as ${JSON.stringify(triggered)}`);
  return triggered as Extract<Triggered, { outcome: "decided" }>;
}

function ownIdentity(): ProcessIdentity {
  const read = identityOf(process.pid, BOUND_MS);
  assert.equal(read.outcome, "read");
  return read.outcome === "read" ? read.identity : { pid: 0, startedAt: 0 };
}

const state = { head: HEAD, activity: null };

/** The round at a cap of one, on `state`. */
const ROUND_AT_CAP: RoundRecord = {
  dollars: 0,
  tokens: 1200,
  messages: 1,
  reviewer: "pi",
  elapsedSeconds: 1,
  head: HEAD,
  raised: 0,
  ruled: { fixed: 0, withdrawn: 0, open: 0 },
};

test("a state with no record is queued with its owner and workspace, and a host is started", async () => {
  await withFixture(async (fixture) => {
    const owner = { sessionId: "6f1c", subagent: "a5336e10", messagingSocket: "/tmp/cc.sock" };
    const result = decided(
      trigger(request(fixture, { owner, environment: { HERDR_WORKSPACE_ID: "w2" } })),
    );

    assert.deepEqual(result.decision, { outcome: "queue", startHost: true });
    assert.equal(result.queued, true);
    assert.equal(result.host.outcome, "started", `host ${JSON.stringify(result.host)}`);
    assert.deepEqual(records(fixture.episode), [
      { head: HEAD, activity: null, owner, herdrWorkspace: "w2", status: "queued" },
    ]);
    await eventually(() => hostsThatTook(fixture).length === 1, "the started host taking the lock");
  });
});

test("a pull request's number keys the episode at .squiz/<number>/, and the host is started with it as before (#792)", async () => {
  await withFixture(async (fixture) => {
    const keys: unknown[] = [];
    const directory = join(fixture.worktree, ".squiz", String(NUMBER));
    const result = decided(
      trigger(request(fixture, {
        host: (key) => {
          keys.push(key);
          return { command: process.execPath, args: [standInHost, directory, fixture.hostLog] };
        },
      })),
    );

    assert.deepEqual(keys, ["41"], "the host was not started with the key, spelled as the number");
    assert.deepEqual(
      { worktree: result.episode.worktree, directory: result.episode.directory, stateFile: result.episode.stateFile },
      { worktree: fixture.worktree, directory, stateFile: join(directory, "state.json") },
    );
    assert.equal(readFileSync(join(directory, "../.gitignore"), "utf8"), "*\n");
    await eventually(() => hostsThatTook(fixture).length === 1, "the started host taking the lock");
    assert.ok(existsSync(join(directory, "host.lock")), "the host's lock is not at .squiz/41/host.lock");
    assert.ok(existsSync(join(directory, "host.log")), "the host's log is not at .squiz/41/host.log");
  });
});

test("the state is keyed by the newest reply on the reviewer's threads", async () => {
  await withFixture((fixture) => {
    writeFileSync(join(fixture.bin, "graphql.out"), listing([
      threadNode("PRRT_a", [
        { id: "PRRC_opened", body: finding, createdAt: "2026-10-05T07:00:00Z" },
        { id: "PRRC_reply", body: renderReply("Reset only when empty now."), createdAt: "2026-10-05T07:05:00Z" },
      ]),
    ]), "utf8");

    const result = decided(trigger(request(fixture)));

    assert.deepEqual(result.state, { head: HEAD, activity: "PRRC_reply" });
    assert.deepEqual(records(fixture.episode).map((record) => record.activity), ["PRRC_reply"]);
  });
});

test("#984: a workspace numbered past w9, such as wD, is recorded", async () => {
  await withFixture((fixture) => {
    decided(trigger(request(fixture, { environment: { HERDR_WORKSPACE_ID: "wD" } })));

    assert.deepEqual(records(fixture.episode), [{ head: HEAD, activity: null, herdrWorkspace: "wD", status: "queued" }]);
  });
});

test("a workspace id Herdr would not give is not recorded, so the record still reads", async () => {
  for (const workspace of ["not a workspace", "w1:p2", "--focus", "", "w1234567890"]) {
    await withFixture((fixture) => {
      decided(trigger(request(fixture, { environment: { HERDR_WORKSPACE_ID: workspace } })));

      assert.deepEqual(
        records(fixture.episode),
        [{ head: HEAD, activity: null, status: "queued" }],
        `${JSON.stringify(workspace)} was recorded`,
      );
    });
  }
});

test("#998: a trigger in a herdr-core terminal records the terminal and its core's socket", async () => {
  await withFixture((fixture) => {
    const socket = "/Users/someone/.local/state/herdr-core/default/default.sock";
    decided(trigger(request(fixture, { environment: { HC_TERMINAL_ID: "t3", HC_TERMINAL_SOCKET: socket, HC_SCOPE: "5023-77b4" } })));

    assert.deepEqual(records(fixture.episode), [{ head: HEAD, activity: null, herdrCore: { terminal: "t3", socket }, status: "queued" }]);
  });
});

test("threads that could not be listed fail the trigger and queue nothing", async () => {
  await withFixture((fixture) => {
    writeFileSync(join(fixture.bin, "graphql.out"), "", "utf8");
    writeFileSync(join(fixture.bin, "graphql.err"), "gh: HTTP 502", "utf8");
    writeFileSync(join(fixture.bin, "graphql.status"), "1", "utf8");

    const result = trigger(request(fixture));

    assert.equal(result.outcome, "failed", `a listing that failed read as ${JSON.stringify(result)}`);
    assert.match(result.outcome === "failed" ? result.reason : "", /threads on PR #41 could not all be listed: .*HTTP 502/u);
    assert.equal(existsSync(join(fixture.worktree, ".squiz")), false, "a state was queued with no activity read");
  });
});

test("threads listed only in part fail the trigger, and are not read as no activity", async () => {
  await withFixture((fixture) => {
    writeFileSync(join(fixture.bin, "graphql.1.out"), listing([threadNode("PRRT_a", [
      { id: "PRRC_opened", body: finding, createdAt: "2026-10-05T07:00:00Z" },
    ])], "cursor-1"), "utf8");
    writeFileSync(join(fixture.bin, "graphql.2.out"), "", "utf8");
    writeFileSync(join(fixture.bin, "graphql.2.status"), "1", "utf8");

    const result = trigger(request(fixture));

    assert.equal(result.outcome, "failed", `a partial listing read as ${JSON.stringify(result)}`);
    assert.match(result.outcome === "failed" ? result.reason : "", /threads on PR #41 could not all be listed: /u);
    assert.equal(existsSync(join(fixture.worktree, ".squiz")), false);
  });
});

test("a branch with no open pull request queues nothing and makes no .squiz", async () => {
  await withFixture((fixture) => {
    writeFileSync(join(fixture.bin, "list.out"), "[]", "utf8");

    const result = trigger(request(fixture));

    assert.equal(result.outcome, "no review", JSON.stringify(result));
    assert.match(result.outcome === "no review" ? result.reason : "", /no open pull request has "feature-a" as its head/u);
    assert.equal(existsSync(join(fixture.worktree, ".squiz")), false);
  });
});

test("a pull request whose head is not the branch checked out queues nothing and makes no .squiz", async () => {
  await withFixture((fixture) => {
    writeFileSync(join(fixture.bin, "list.out"), pullRequestRow(BRANCH, 12), "utf8");
    writeFileSync(join(fixture.bin, "view.out"), JSON.stringify({ state: "OPEN", headRefName: "fix-41" }), "utf8");

    const result = trigger(request(fixture, { trigger: "review", key: String(NUMBER) }));

    assert.equal(result.outcome, "no review", JSON.stringify(result));
    assert.match(result.outcome === "no review" ? result.reason : "", /^PR #41's head is "fix-41", and ".*" has "feature-a" checked out$/u);
    assert.equal(existsSync(join(fixture.worktree, ".squiz")), false);
  });
});

test("a detached HEAD queues nothing and makes no .squiz", async () => {
  await withFixture((fixture) => {
    git(fixture.worktree, "checkout", "--quiet", "--detach");

    const result = trigger(request(fixture));

    assert.equal(result.outcome, "no review", JSON.stringify(result));
    assert.match(result.outcome === "no review" ? result.reason : "", /HEAD is detached/u);
    assert.equal(existsSync(join(fixture.worktree, ".squiz")), false);
  });
});

const DRAFT_LINE = `PR #${NUMBER} is a draft. Squiz reviews it once it is marked ready for review, so there is nothing to wait for.`;

function draftRow(): string {
  return JSON.stringify([{ ...(JSON.parse(pullRequestRow()) as Record<string, unknown>[])[0], isDraft: true }]);
}

test("a draft queues nothing, lists no threads, starts no host and makes no .squiz, for a hook and for squiz review (#720)", async () => {
  await withFixture((fixture) => {
    writeFileSync(join(fixture.bin, "list.out"), draftRow(), "utf8");

    for (const asked of [request(fixture), request(fixture, { trigger: "review", key: String(NUMBER) })]) {
      const result = trigger(asked);

      assert.deepEqual(result, { outcome: "held", line: DRAFT_LINE });
    }
    assert.equal(existsSync(join(fixture.bin, "count")), false, "the trigger listed the threads of a draft");
    assert.equal(existsSync(join(fixture.worktree, ".squiz")), false);
    assert.deepEqual(hostLines(fixture), []);
  });
});

const PUSHED = "8d21a4f6c3b9e0d7a5f2c8b1e4d9a6c3f7b0e258";

/** The GitHub venue, reading every change as one the worktree pushed `PUSHED` to and GitHub does not yet report. */
const pushedAhead: Venue = {
  ...githubVenue,
  readChange(worktree, asked, until) {
    const lookup = githubVenue.readChange(worktree, asked, until);
    return lookup.outcome === "found" ? { ...lookup, change: { ...lookup.change, unreported: PUSHED } } : lookup;
  },
};

test("#852: squiz review's trigger returns a push GitHub does not yet report, lists no threads and makes no .squiz", async () => {
  await withFixture((fixture) => {
    const result = trigger(request(fixture, { trigger: "review", key: String(NUMBER), venue: pushedAhead, holdUnreported: true }));

    assert.equal(result.outcome, "unreported", `triggered as ${JSON.stringify(result)}`);
    assert.equal(result.outcome === "unreported" ? result.change.unreported : undefined, PUSHED);
    assert.equal(existsSync(join(fixture.bin, "count")), false, "the trigger listed the threads of a head it would not decide on");
    assert.equal(existsSync(join(fixture.worktree, ".squiz")), false);
    assert.deepEqual(hostLines(fixture), []);
  });
});

test("#852: the venue looks the change up on the trigger's lookUpBy, where it is given one", async () => {
  await withFixture((fixture) => {
    const lookUpBy = deadlineIn(5_000);
    const seen: unknown[] = [];
    const venue: Venue = {
      ...pushedAhead,
      readChange(worktree, asked, until) {
        seen.push(until);
        return pushedAhead.readChange(worktree, asked, until);
      },
    };

    trigger(request(fixture, { trigger: "review", key: String(NUMBER), venue, holdUnreported: true, lookUpBy }));

    assert.deepEqual(seen, [lookUpBy]);
  });
});

test("#852: a failed lookup of the change is marked as the lookup's, and a failed listing of its threads is not", async () => {
  await withFixture((fixture) => {
    const lookupFails: Venue = { ...githubVenue, readChange: () => ({ outcome: "failed", reason: "gh ran out of the time it was given" }) };
    const listingFails: Venue = { ...githubVenue, listThreads: () => ({ outcome: "failed", reason: "gh ran out of the time it was given" }) };

    const lookup = trigger(request(fixture, { trigger: "review", key: String(NUMBER), venue: lookupFails, holdUnreported: true }));
    const listing = trigger(request(fixture, { trigger: "review", key: String(NUMBER), venue: listingFails, holdUnreported: true }));

    assert.equal(lookup.outcome === "failed" ? lookup.lookup : "not failed", true);
    assert.equal(listing.outcome === "failed" ? listing.lookup : "not failed", undefined);
  });
});

test("#852: a hook's trigger decides on the head GitHub reports, though the worktree pushed a later one", async () => {
  await withFixture(async (fixture) => {
    const result = decided(trigger(request(fixture, { venue: pushedAhead })));

    assert.equal(result.decision.outcome, "queue");
    assert.deepEqual(records(fixture.episode).map((record) => [record.head, record.status]), [[HEAD, "queued"]]);
    await eventually(() => hostsThatTook(fixture).length === 1, "the host taking the state");
  });
});

test("a draft whose episode closed is still a draft, rather than the close (#720)", async () => {
  await withFixture((fixture) => {
    seed(fixture.episode, { closeReported: true });
    writeFileSync(join(fixture.bin, "list.out"), draftRow(), "utf8");

    assert.deepEqual(trigger(request(fixture, { trigger: "review", key: String(NUMBER) })), { outcome: "held", line: DRAFT_LINE });
  });
});

test("a pull request marked ready after a trigger found it a draft is queued by the next trigger (#720)", async () => {
  await withFixture(async (fixture) => {
    writeFileSync(join(fixture.bin, "list.out"), draftRow(), "utf8");
    assert.equal(trigger(request(fixture)).outcome, "held");

    writeFileSync(join(fixture.bin, "list.out"), pullRequestRow(), "utf8");
    const result = decided(trigger(request(fixture)));

    assert.equal(result.decision.outcome, "queue");
    assert.equal(result.queued, true);
    assert.deepEqual(records(fixture.episode), [{ ...state, status: "queued" }]);
    await eventually(() => hostsThatTook(fixture).length === 1, "the started host taking the lock");
  });
});

test("a queued state no live host holds gets a host, and is not queued again", async () => {
  await withFixture(async (fixture) => {
    const queued: StateRecord = { ...state, owner: { sessionId: "first" }, status: "queued" };
    seed(fixture.episode, { records: [queued] });

    const result = decided(trigger(request(fixture, { owner: { sessionId: "second" } })));

    assert.deepEqual(result.decision, { outcome: "start-host" });
    assert.equal(result.queued, false);
    assert.deepEqual(records(fixture.episode), [queued]);
    await eventually(() => hostsThatTook(fixture).length === 1, "the started host taking the lock");
  });
});

test("a queued state a live host holds starts nothing", async () => {
  await withFixture((fixture) => {
    seed(fixture.episode, { records: [{ ...state, status: "queued" }] });
    const held = takeHostLock(fixture.episode.directory, { boundMs: BOUND_MS });
    assert.equal(held.outcome, "taken");
    try {
      const result = decided(trigger(request(fixture)));

      assert.deepEqual(result.decision, { outcome: "in-hand" });
      assert.deepEqual(result.host, { outcome: "not started" });
    } finally {
      if (held.outcome === "taken") held.lock.release();
    }
    assert.deepEqual(hostLines(fixture), []);
  });
});

test("#417: a hook leaves a failed state failed, and squiz review queues it again with no owner, whatever owner it is given", async () => {
  await withFixture(async (fixture) => {
    const owner = { sessionId: "60517e1f-e1dc-49b1-8e39-6fcbe686f3fb" };
    const failed: StateRecord = { ...state, owner, status: "failed", reason: "the round host died", ownerNoted: true };
    seed(fixture.episode, { records: [failed] });

    const byHook = decided(trigger(request(fixture, { owner })));
    assert.deepEqual(byHook.decision, { outcome: "left-failed" });
    assert.deepEqual(records(fixture.episode), [failed]);
    assert.deepEqual(byHook.host, { outcome: "not started" });

    const byReview = decided(trigger(request(fixture, { trigger: "review", key: String(NUMBER), owner })));
    assert.deepEqual(byReview.decision, { outcome: "queue", startHost: true });
    assert.equal(byReview.queued, true);
    assert.deepEqual(records(fixture.episode), [{ ...state, status: "queued" }], "a retry's owner would be noted of a failure it already was");
    await eventually(() => hostsThatTook(fixture).length === 1, "the started host taking the lock");
  });
});

test("#424: a failed state squiz review queues again goes behind every state recorded after it, so the records keep the order rounds ran in", async () => {
  await withFixture(async (fixture) => {
    const failed: StateRecord = { ...state, status: "failed", reason: "the round host died", ownerNoted: true };
    const clean: StateRecord = {
      head: "8d21a4f6c3b9e0d7a5f2c8b1e4d9a6c3f7b0e258",
      activity: null,
      status: "reviewed",
      result: "clean, episode open",
      newFindings: 0,
      round: { number: 1, startedAt: 1, endedAt: 2, reviewer: { backend: "detached" } },
    };
    seed(fixture.episode, { records: [failed, clean] });

    const byReview = decided(trigger(request(fixture, { trigger: "review", key: String(NUMBER) })));

    assert.equal(byReview.queued, true);
    assert.deepEqual(records(fixture.episode), [clean, { ...state, status: "queued" }]);
    await eventually(() => hostsThatTook(fixture).length === 1, "the started host taking the lock");
  });
});

test("a round whose host has gone is handed back for recovery, and nothing is changed", async () => {
  await withFixture((fixture) => {
    const gone = { pid: process.pid, startedAt: ownIdentity().startedAt - 1_000 };
    const reviewing: StateRecord = { ...state, status: "reviewing", host: gone, round: { number: 1 } };
    seed(fixture.episode, { records: [reviewing] });

    const result = decided(trigger(request(fixture)));

    assert.equal(result.decision.outcome, "recover");
    assert.equal(result.queued, false);
    assert.deepEqual(result.host, { outcome: "not started" });
    assert.deepEqual(records(fixture.episode), [reviewing]);
  });
});

test("a closed episode queues nothing, even for a state it never saw", async () => {
  await withFixture((fixture) => {
    seed(fixture.episode, { closeReported: true });

    const result = decided(trigger(request(fixture)));

    assert.deepEqual(result.decision, { outcome: "closed" });
    assert.deepEqual(records(fixture.episode), []);
    assert.deepEqual(hostLines(fixture), []);
  });
});

/** The episode closed clean on `head`: its round left nothing open and nothing unreviewed. */
function closedCleanOn(head: string): Partial<EpisodeState> {
  return {
    closeReported: true,
    cleanClose: { head, activity: null, records: 1 },
    rounds: [{ ...ROUND_AT_CAP, head }],
    records: [{
      head,
      activity: null,
      status: "reviewed",
      result: "exited",
      exitStatus: 0,
      openThreads: [],
      round: { number: 1, startedAt: 1_790_999_000, endedAt: 1_790_999_400, reviewer: { backend: "detached" } },
      newFindings: 0,
    }],
  };
}

const EARLIER_HEAD = "8d21a4f6c3b9e0d7a5f2c8b1e4d9a6c3f7b0e258";

test("#832: a hook after a clean close queues a head the close never reviewed in the state file, and starts a host", async () => {
  await withFixture(async (fixture) => {
    seed(fixture.episode, closedCleanOn(EARLIER_HEAD));

    const result = decided(trigger(request(fixture)));

    assert.deepEqual(result.decision, { outcome: "queue", startHost: true });
    assert.equal(result.queued, true);
    assert.deepEqual(records(fixture.episode).at(-1), { ...state, status: "queued" }, "the hook exited 0 and queued nothing for the new head");
    await eventually(() => hostsThatTook(fixture).length === 1, "the started host taking the lock");
  });
});

test("#832: a state the closed episode recorded before its clean close, on another head, is reported from its record and queues nothing", async () => {
  await withFixture(async (fixture) => {
    const earlier: StateRecord = {
      ...state,
      status: "reviewed",
      result: "exited",
      exitStatus: 2,
      openThreads: ["PRRT_old"],
      round: { number: 1, startedAt: 1_790_998_000, endedAt: 1_790_998_400, reviewer: { backend: "detached" } },
      newFindings: 1,
    };
    const closed = closedCleanOn(EARLIER_HEAD);
    const held = [earlier, ...(closed.records ?? [])];
    seed(fixture.episode, { ...closed, cleanClose: { head: EARLIER_HEAD, activity: null, records: 2 }, records: held });

    const result = decided(trigger(request(fixture)));

    assert.deepEqual(result.decision, { outcome: "result" }, "a force-push back to a head the closed episode reviewed must be reported from that head's record");
    assert.deepEqual(records(fixture.episode), held);
    assert.deepEqual(archivesIn(fixture.episode), []);
  });
});

test("#832: a hook after a blocked new episode leaves the new head failed, and only squiz review queues it again", async () => {
  await withFixture(async (fixture) => {
    const blocked: StateRecord = { ...state, status: "failed", reason: "no review ran: round 1 of the closed episode is still recorded under review by round host 4242", ownerNoted: true };
    const closed = closedCleanOn(EARLIER_HEAD);
    seed(fixture.episode, { ...closed, records: [...(closed.records ?? []), blocked] });

    const hooked = decided(trigger(request(fixture)));

    assert.deepEqual(hooked.decision, { outcome: "left-failed" }, "a hook retried a failure only squiz review may retry");
    assert.equal(records(fixture.episode).at(-1)?.status, "failed");

    const retried = decided(trigger(request(fixture, { trigger: "review", key: String(NUMBER) })));

    assert.equal(retried.queued, true);
    assert.deepEqual(records(fixture.episode).at(-1), { ...state, status: "queued" });
    assert.equal(records(fixture.episode).length, 2, "the retry moved the closed episode's own record");
  });
});

test("#832: a new head after a clean close, with another new head already queued in the closed episode, is queued beside it for the round host", async () => {
  await withFixture(async (fixture) => {
    const waiting: StateRecord = { head: "9e01b2c4d5e6f708192a3b4c5d6e7f8091a2b3c4", activity: null, status: "queued" };
    const closed = closedCleanOn(EARLIER_HEAD);
    seed(fixture.episode, { ...closed, records: [...(closed.records ?? []), waiting] });

    const result = decided(trigger(request(fixture)));

    assert.equal(result.queued, true);
    assert.deepEqual(records(fixture.episode).slice(1), [waiting, { ...state, status: "queued" }], "a state already queued for the new episode was archived where no host takes it");
    assert.deepEqual(archivesIn(fixture.episode), []);
  });
});

test("#832: two triggers racing on a new head after a clean close queue it once", async () => {
  await withFixture(async (fixture) => {
    seed(fixture.episode, closedCleanOn(EARLIER_HEAD));
    const at = Date.now() + 1_500;
    const results = await Promise.all([startRacer(fixture, at, false).printed, startRacer(fixture, at, false).printed]);

    const queued = results.filter((result) => result.outcome === "decided" && result.queued);
    assert.equal(queued.length, 1, `triggers: ${JSON.stringify(results.map((result) => result.outcome === "decided" ? result.decision : result))}`);
    assert.equal(records(fixture.episode).filter((record) => record.head === HEAD).length, 1);
    const started = results.filter((result) => result.outcome === "decided" && result.host.outcome !== "not started");
    await eventually(() => hostLines(fixture).length === started.length, "every started host reporting");
    assert.equal(hostsThatTook(fixture).length, 1, `hosts: ${hostLines(fixture).join(", ")}`);
  });
});

test("a host that took the state between the trigger's read and its queue keeps its reviewing record", async () => {
  await withFixture((fixture) => {
    const self = ownIdentity();
    // A lock naming a host that has gone, so the trigger asks whether it runs.
    // The host's record is written while it asks: after the read, before the queue.
    mkdirSync(fixture.episode.directory, { recursive: true });
    writeFileSync(join(fixture.episode.directory, "host.lock"), `${JSON.stringify({ pid: self.pid, startedAt: self.startedAt - 1_000 })}\n`);
    const reviewing: StateRecord = { ...state, status: "reviewing", host: self, round: { number: 1 } };

    const result = decided(trigger(request(fixture, {
      presence: () => {
        seed(fixture.episode, { records: [reviewing] });
        return { outcome: "gone" };
      },
    })));

    assert.deepEqual(result.decision, { outcome: "queue", startHost: true });
    assert.equal(result.queued, false);
    assert.deepEqual(records(fixture.episode), [reviewing], "the queue overwrote a round under way");
  });
});

test("a host that exits on an empty queue between the trigger's check and its queue is replaced", async () => {
  await withFixture(async (fixture) => {
    const self = ownIdentity();
    const lock = join(fixture.episode.directory, "host.lock");
    mkdirSync(fixture.episode.directory, { recursive: true });
    writeFileSync(lock, `${JSON.stringify(self)}\n`);

    // The host is seen running, then releases its lock and exits before the queue is written.
    const result = decided(trigger(request(fixture, {
      presence: () => {
        rmSync(lock);
        return { outcome: "running" };
      },
    })));

    assert.equal(result.queued, true);
    assert.equal(result.host.outcome, "started", `the queued state was left with no host: ${JSON.stringify(result.host)}`);
    await eventually(() => hostsThatTook(fixture).length === 1, "the started host taking the lock");
  });
});

test("a git that answers slowly is stopped at the trigger's deadline", async () => {
  await withFixture((fixture) => {
    // Every other git call goes to the real git, so only the branch lookup is slow.
    const realGit = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
    standIn(fixture.bin, "git", [
      "#!/bin/sh",
      'if [ "$1" = symbolic-ref ]; then sleep 1.2; fi',
      `exec '${realGit}' "$@"`,
      "",
    ].join("\n"));

    const began = Date.now();
    const result = trigger(request(fixture, { until: deadlineIn(500) }));
    const took = Date.now() - began;

    assert.equal(result.outcome, "failed", JSON.stringify(result));
    assert.match(result.outcome === "failed" ? result.reason : "", /current branch could not be resolved: git ran out of the time it was given/u);
    assert.ok(took < 1_100, `the trigger ran ${took}ms past a 500ms deadline`);
  });
});

/** Run one racer process and read the line it prints. */
function startRacer(fixture: Fixture, at: number, linger: boolean) {
  const child = spawn(
    process.execPath,
    [racer, JSON.stringify({ directory: fixture.worktree, episodeDirectory: fixture.episode.directory, hostLog: fixture.hostLog, at, linger })],
    { env: { ...process.env, PATH: fixture.path }, detached: true, stdio: ["ignore", "pipe", "inherit"] },
  );
  const printed = new Promise<Triggered>((resolve, reject) => {
    const lines = createInterface({ input: child.stdout });
    lines.once("line", (line) => resolve(JSON.parse(line) as Triggered));
    child.once("exit", (code) => reject(new Error(`the racer exited ${code} without printing`)));
  });
  return { child, printed };
}

test("two triggers for one state at once queue it once and leave one host running", async () => {
  await withFixture(async (fixture) => {
    const at = Date.now() + 1_500;
    const results = await Promise.all([startRacer(fixture, at, false).printed, startRacer(fixture, at, false).printed]);

    for (const result of results) assert.equal(result.outcome, "decided", JSON.stringify(result));
    assert.deepEqual(records(fixture.episode), [{ ...state, status: "queued" }]);
    const started = results.filter((result) => result.outcome === "decided" && result.host.outcome !== "not started");
    await eventually(() => hostLines(fixture).length === started.length, "every started host reporting");
    const took = hostsThatTook(fixture);
    assert.equal(took.length, 1, `hosts: ${hostLines(fixture).join(", ")}`);
    const holder = JSON.parse(readFileSync(join(fixture.episode.directory, "host.lock"), "utf8")) as ProcessIdentity;
    assert.equal(holder.pid, took[0]);
    assert.deepEqual(stillRunning(holder, BOUND_MS), { outcome: "running" });
  });
});

test("the host a trigger starts outlives the trigger's process group", async () => {
  await withFixture(async (fixture) => {
    const { child, printed } = startRacer(fixture, 0, true);
    const exited = new Promise((resolve) => child.once("exit", resolve));
    let result: Triggered;
    try {
      result = await printed;
    } finally {
      process.kill(-(child.pid ?? 0), "SIGKILL");
      await exited;
    }
    assert.equal(result.outcome === "decided" ? result.host.outcome : result.outcome, "started");
    const host = result.outcome === "decided" && result.host.outcome === "started" ? result.host.identity : undefined;
    assert.ok(host !== undefined);
    await sleep(200);

    assert.deepEqual(stillRunning(host, BOUND_MS), { outcome: "running" }, "the host died with the trigger");
    stop(host.pid);
  });
});

test("a trigger for a state still under review when the close is written leaves it in hand, rather than reading the close before its record (#718)", async () => {
  await withFixture((fixture) => {
    // The round at the cap has written the close and is still posting its summary.
    seed(fixture.episode, {
      closeReported: true,
      rounds: [ROUND_AT_CAP],
      records: [{ ...state, status: "reviewing", host: ownIdentity(), round: { number: 1 } }],
    });

    const result = decided(trigger(request(fixture, { trigger: "review", key: String(NUMBER) })));

    assert.deepEqual(result.decision, { outcome: "in-hand" }, "a run on the state under review would print the close before its record");
  });
});

test("a trigger for a state queued behind the round at the cap leaves it in hand, so the run gets the line saying why it was not reviewed (#718)", async () => {
  await withFixture((fixture) => {
    const other = { head: "8d21a4f6c3b9e0d7a5f2c8b1e4d9a6c3f7b0e258", activity: null };
    seed(fixture.episode, {
      closeReported: true,
      rounds: [ROUND_AT_CAP],
      records: [
        { ...other, status: "reviewing", host: ownIdentity(), round: { number: 1 } },
        { ...state, status: "queued" },
      ],
    });

    const result = decided(trigger(request(fixture, { trigger: "review", key: String(NUMBER) })));

    assert.notDeepEqual(result.decision, { outcome: "closed" }, "a run on a queued state would print the close without saying why it was not reviewed");
  });
});

test("the fixture's clean-up leaves no host it started running, one that has not yet taken the lock included (#443)", async () => {
  let directories: readonly string[] = [];
  await withFixture((fixture) => {
    directories = [fixture.worktree, fixture.bin];
    assert.equal(decided(trigger(request(fixture))).host.outcome, "started");
  });

  for (const directory of directories) {
    assert.deepEqual(processesNaming(directory), [], `a process naming ${directory} outlived the clean-up that removed it`);
  }
});
