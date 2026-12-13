import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { unspent } from "../reviewers/adapter.ts";
import type { Presence, ProcessIdentity } from "../sessions/process.ts";
import { githubEpisode } from "../testing/episode.ts";
import { underOldGit } from "../testing/old-git.ts";
import { writeState } from "../loop/episode-state.ts";
import type { StateRecord } from "../loop/state-record.ts";
import { githubVenue } from "../venues/github/venue.ts";
import { collectStatus, composeStatus, squizStatus, worktreesIn } from "./status.ts";

// Started is printed in local time, and these tests fix what local time is.
process.env["TZ"] = "UTC";

const scratch = mkdtempSync(join(tmpdir(), "squiz-status-"));
after(() => {
  rmSync(scratch, { recursive: true, force: true });
});

let made = 0;

/** A directory standing in for one worktree, with `.squiz/` written as `episodes` says. */
function worktree(episodes: Record<number, readonly StateRecord[]>): string {
  made += 1;
  const root = join(scratch, `wt-${made}`);
  mkdirSync(root, { recursive: true });
  for (const [number, records] of Object.entries(episodes)) {
    const episode = githubEpisode(root, number);
    const written = writeState(episode, { rounds: [], spentOutsideRounds: unspent, records });
    assert.deepEqual(written, { outcome: "written" });
  }
  return root;
}

function resume(root: string, pullRequest: number, round: number, line: string): void {
  const directory = join(root, ".squiz", String(pullRequest), "rounds", String(round));
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "resume.txt"), `${line}\n`, "utf8");
}

const head = "3f9c2e07b1d4a8c6e5f0923b7a1d6c4e8b2f5a90";
const laterHead = "8d21a4f0c3b2e1d4a5f6b7c8d9e0f1a2b3c4d5e6";
const latestHead = "9e01b2c7d1d4a8c6e5f0923b7a1d6c4e8b2f5a91";
const otherHead = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
const reply = "PRRC_kwDOL7tYbc6OmQx7a";

// 2026-10-05 07:06:02 UTC.
const sevenOhSix = 1_791_183_962;
const now = sevenOhSix + 600;

const running = (): Presence => ({ outcome: "running" });

function presenceBy(table: Record<number, Presence>): (identity: ProcessIdentity) => Presence {
  return (identity) => table[identity.pid] ?? { outcome: "running" };
}

function rowsOf(stdout: string): string[][] {
  return stdout
    .trimEnd()
    .split("\n")
    .map((line) => line.split(/ {2,}/u));
}

test("worktreesIn reads every worktree git lists, and no bare repository", () => {
  // As `--porcelain -z` writes it: every field ends in a NUL, and an empty field
  // ends the stanza.
  const porcelain = [
    "worktree /work/squiz",
    "HEAD 37ef921aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "branch refs/heads/main",
    "",
    "worktree /work/squiz.git",
    "bare",
    "",
    "worktree /work/squiz/.claude/worktrees/agent-a5336e10",
    "HEAD 8d21a4f0c3b2e1d4a5f6b7c8d9e0f1a2b3c4d5e6",
    "detached",
    "prunable gitdir file points to non-existent location",
    "",
  ]
    .map((field) => `${field}\0`)
    .join("");

  assert.deepEqual(worktreesIn(porcelain), ["/work/squiz", "/work/squiz/.claude/worktrees/agent-a5336e10"]);
});

test("a finished round prints every column § 6 shows, its resume line included", () => {
  const root = worktree({
    41: [
      {
        head,
        activity: reply,
        status: "reviewed",
        result: "exited",
        exitStatus: 2,
        openThreads: ["PRRT_kwDOL7tYbc5abcd2"],
        round: { number: 2, startedAt: sevenOhSix, endedAt: sevenOhSix + 160, reviewer: { backend: "tmux", pane: "@14" } },
        newFindings: 0,
      },
    ],
  });
  const line = "pi --session-dir .squiz/41/rounds/2/session --session 0193f2c4-7d1e-7b52-9c1a-5e2f4d8a6b31";
  resume(root, 41, 2, line);

  const collected = collectStatus([root], { main: scratch, presence: running, now, venue: githubVenue });
  const printed = composeStatus(collected);

  assert.equal(printed.stderr, "");
  assert.deepEqual(rowsOf(printed.stdout), [
    ["PR", "Commit", "Replies", "State", "Started", "Elapsed", "Result", "Session", "Worktree", "Resume"],
    ["#41", "3f9c2e0", "OmQx7a", "reviewed", "07:06:02", "2m 40s", "1 thread open", "tmux squiz-41-r2", `wt-${made}`, line],
  ]);
});

test("a reviewing record whose round host has gone is killed, and one nobody can check is not", () => {
  const root = worktree({
    41: [
      { head, activity: null, status: "reviewing", host: { pid: 501, startedAt: sevenOhSix }, round: { number: 1 } },
    ],
    42: [
      { head, activity: null, status: "reviewing", host: { pid: 502, startedAt: sevenOhSix }, round: { number: 1 } },
    ],
    43: [
      { head, activity: null, status: "reviewing", host: { pid: 503, startedAt: sevenOhSix }, round: { number: 1 } },
    ],
  });
  const presence = presenceBy({
    501: { outcome: "gone" },
    502: { outcome: "unknown", reason: "ps did not answer within 2000ms" },
  });

  const rows = rowsOf(composeStatus(collectStatus([root], { main: scratch, presence, now, venue: githubVenue })).stdout);
  const byPr = new Map(rows.slice(1).map((row) => [row[0], row]));

  assert.equal(byPr.get("#41")?.[3], "killed");
  assert.equal(byPr.get("#42")?.[3], "reviewing", "a host that may still be running is not called killed");
  assert.equal(byPr.get("#42")?.[6], "the round host could not be checked: ps did not answer within 2000ms");
  assert.equal(byPr.get("#43")?.[3], "reviewing");
  assert.equal(byPr.get("#43")?.[6], "—");
});

test("a failed state's result is its reason, and a state the episode closed before is not reviewed", () => {
  const root = worktree({
    38: [
      {
        head: otherHead,
        activity: null,
        status: "failed",
        reason: "the reviewer was stopped at the time bound",
        ownerNoted: true,
        round: { number: 1, startedAt: sevenOhSix, endedAt: sevenOhSix + 480, reviewer: { backend: "detached" } },
      },
      {
        head,
        activity: null,
        status: "not reviewed",
        reason: "the episode closed at the round cap, after reviewing a1b2c3d",
      },
    ],
  });

  const rows = rowsOf(composeStatus(collectStatus([root], { main: scratch, presence: running, now, venue: githubVenue })).stdout);

  assert.deepEqual(rows.slice(1).map((row) => row.slice(3, 8)), [
    ["not reviewed", "—", "—", "the episode closed at the round cap, after reviewing a1b2c3d", "—"],
    ["failed", "07:06:02", "8m 00s", "the reviewer was stopped at the time bound", "detached"],
  ]);
});

test("elapsed is the time so far while a review runs, and — where a record keeps no times", () => {
  const root = worktree({
    41: [
      { head, activity: null, status: "failed", reason: "the round host died", ownerNoted: false },
      {
        head: laterHead,
        activity: null,
        status: "reviewing",
        host: { pid: 600, startedAt: sevenOhSix - 30 },
        round: { number: 3 },
        reviewer: {
          backend: "herdr",
          pane: "w2-p3",
          process: { pid: 601, startedAt: sevenOhSix },
          boundEndsAt: sevenOhSix + 480,
          snapshot: "/tmp/squiz-501/5e1f0c2a9b3d7e64-41/rounds/3/tree",
        },
      },
    ],
  });

  const rows = rowsOf(composeStatus(collectStatus([root], { main: scratch, presence: running, now: sevenOhSix + 192, venue: githubVenue })).stdout);

  assert.deepEqual(rows.slice(1).map((row) => row.slice(3, 8)), [
    ["reviewing", "07:06:02", "3m 12s", "—", "herdr squiz-41-r3"],
    ["failed", "—", "—", "the round host died", "—"],
  ]);
});

test("resume is — until the round is over, even where its file is already there", () => {
  const root = worktree({
    41: [
      {
        head,
        activity: null,
        status: "reviewing",
        host: { pid: 700, startedAt: sevenOhSix },
        round: { number: 1 },
        reviewer: {
          backend: "tmux",
          pane: "@3",
          process: { pid: 701, startedAt: sevenOhSix },
          boundEndsAt: sevenOhSix + 480,
          snapshot: "/tmp/squiz-501/5e1f0c2a9b3d7e64-41/rounds/1/tree",
        },
      },
    ],
  });
  resume(root, 41, 1, "pi --session-dir .squiz/41/rounds/1/session --session x");

  const rows = rowsOf(composeStatus(collectStatus([root], { main: scratch, presence: running, now, venue: githubVenue })).stdout);

  assert.equal(rows[1]?.[9], "—");
});

test("newest first: an episode with a review waiting or running, then by the latest time a record carries", () => {
  const older = worktree({
    38: [
      {
        head: otherHead,
        activity: null,
        status: "failed",
        reason: "pi could not be started",
        ownerNoted: false,
        round: { number: 1, startedAt: sevenOhSix - 3_600, endedAt: sevenOhSix - 3_500 },
      },
    ],
  });
  const newer = worktree({
    39: [
      {
        head: otherHead,
        activity: null,
        status: "reviewed",
        result: "exited",
        exitStatus: 0,
        openThreads: [],
        round: { number: 1, startedAt: sevenOhSix, endedAt: sevenOhSix + 60, reviewer: { backend: "detached" } },
        newFindings: 0,
      },
    ],
  });
  // Oldest first in the file, as a trigger appends them. The queued record carries
  // no time at all, and is newest because nothing has started it yet.
  const active = worktree({
    41: [
      {
        head,
        activity: reply,
        status: "reviewed",
        result: "exited",
        exitStatus: 2,
        openThreads: ["a", "b"],
        round: { number: 1, startedAt: sevenOhSix - 7_200, endedAt: sevenOhSix - 7_000, reviewer: { backend: "detached" } },
        newFindings: 0,
      },
      { head: laterHead, activity: reply, status: "reviewing", host: { pid: 800, startedAt: sevenOhSix - 6_000 }, round: { number: 2 } },
      { head: latestHead, activity: reply, status: "queued" },
    ],
  });
  const timeless = worktree({
    12: [{ head, activity: null, status: "not reviewed", reason: "the episode closed at the token bound, after reviewing x" }],
  });

  const collected = collectStatus([timeless, older, active, newer], { main: scratch, presence: running, now, venue: githubVenue });
  const rows = rowsOf(composeStatus(collected).stdout).slice(1);

  assert.deepEqual(
    rows.map((row) => `${row[0]} ${row[1]} ${row[3]}`),
    [
      "#41 9e01b2c queued",
      "#41 8d21a4f reviewing",
      "#41 3f9c2e0 reviewed",
      "#39 a1b2c3d reviewed",
      "#38 a1b2c3d failed",
      "#12 3f9c2e0 not reviewed",
    ],
  );
});

test("a state file that cannot be read is named on stderr, and every other worktree is still listed", () => {
  const good = worktree({ 41: [{ head, activity: null, status: "queued" }] });
  const bad = worktree({});
  mkdirSync(join(bad, ".squiz", "38"), { recursive: true });
  writeFileSync(join(bad, ".squiz", "38", "state.json"), "{ not json", "utf8");
  const alsoGood = worktree({ 39: [{ head: laterHead, activity: null, status: "queued" }] });

  const printed = composeStatus(collectStatus([good, bad, alsoGood], { main: scratch, presence: running, now, venue: githubVenue }));

  assert.deepEqual(rowsOf(printed.stdout).slice(1).map((row) => row[0]).sort(), ["#39", "#41"]);
  assert.match(printed.stderr, /^squiz: the reviews of #38 in .*wt-\d+ could not be read: .*state\.json is not valid JSON/u);
  assert.equal(printed.stderr.split("\n").length, 2, "one line, and nothing else");
});

test("a worktree git lists that is gone from disk is skipped, and the rest are listed", () => {
  const good = worktree({ 41: [{ head, activity: null, status: "queued" }] });
  const gone = join(scratch, "removed-long-ago");

  const printed = composeStatus(collectStatus([gone, good], { main: scratch, presence: running, now, venue: githubVenue }));

  assert.equal(printed.stderr, "");
  assert.deepEqual(rowsOf(printed.stdout).slice(1).map((row) => row[0]), ["#41"]);
});

test("the main worktree is printed as ., and a worktree outside it by its whole path", () => {
  const root = worktree({ 41: [{ head, activity: null, status: "queued" }] });

  const asMain = rowsOf(composeStatus(collectStatus([root], { main: root, presence: running, now, venue: githubVenue })).stdout);
  const outside = rowsOf(composeStatus(collectStatus([root], { main: join(scratch, "elsewhere"), presence: running, now, venue: githubVenue })).stdout);

  assert.equal(asMain[1]?.[8], ".");
  assert.equal(outside[1]?.[8], root);
});

test("no record anywhere says so rather than printing an empty table", () => {
  const empty = worktree({});

  const printed = composeStatus(collectStatus([empty], { main: scratch, presence: running, now, venue: githubVenue }));

  assert.equal(printed.stdout, "No review is recorded in any worktree of this repository.\n");
  assert.equal(printed.stderr, "");
});

test("session is the label squiz-<number>-r<k>, never the backend's own id, and — where no reviewer started", () => {
  const root = worktree({
    41: [
      {
        head,
        activity: null,
        status: "failed",
        reason: "pi could not be started",
        ownerNoted: true,
        round: { number: 1, startedAt: sevenOhSix - 900, endedAt: sevenOhSix - 899 },
      },
      {
        head: laterHead,
        activity: null,
        status: "reviewed",
        result: "exited",
        exitStatus: 2,
        openThreads: ["a"],
        round: { number: 2, startedAt: sevenOhSix - 600, endedAt: sevenOhSix - 400, reviewer: { backend: "tmux", pane: "@14" } },
        newFindings: 0,
      },
      {
        head: latestHead,
        activity: null,
        status: "reviewing",
        host: { pid: 900, startedAt: sevenOhSix - 300 },
        round: { number: 3 },
        reviewer: {
          backend: "tmux",
          pane: "@15",
          process: { pid: 901, startedAt: sevenOhSix },
          boundEndsAt: sevenOhSix + 480,
          snapshot: "/somewhere/else",
        },
      },
    ],
  });

  const rows = rowsOf(composeStatus(collectStatus([root], { main: scratch, presence: running, now, venue: githubVenue })).stdout);

  assert.deepEqual(rows.slice(1).map((row) => row[7]), ["tmux squiz-41-r3", "tmux squiz-41-r2", "—"]);
});

test("#827: a failed attempt whose round number a later round took again shows neither that round's label nor its resume line", () => {
  // A reviewer that could not run spends no round, so the next round takes the
  // same number and writes the same rounds/<k>/.
  const root = worktree({
    41: [
      {
        head,
        activity: null,
        status: "failed",
        reason: "the reviewer could not run: 402: Insufficient Balance",
        ownerNoted: true,
        round: { number: 1, startedAt: sevenOhSix - 900, endedAt: sevenOhSix - 890, reviewer: { backend: "herdr", pane: "w1:p3" } },
      },
      {
        head: laterHead,
        activity: null,
        status: "failed",
        reason: "the reviewer could not run: pi could not be started",
        ownerNoted: true,
        round: { number: 1, startedAt: sevenOhSix - 800, endedAt: sevenOhSix - 799 },
      },
      {
        head: latestHead,
        activity: null,
        status: "reviewed",
        result: "exited",
        exitStatus: 2,
        openThreads: ["a"],
        round: { number: 1, startedAt: sevenOhSix - 600, endedAt: sevenOhSix - 400, reviewer: { backend: "herdr", pane: "w1:p4" } },
        newFindings: 0,
      },
    ],
  });
  const line = "pi --session-dir .squiz/41/rounds/1/session --session 01a1b610-d643-7314-aa44-217b6e1ccd01";
  resume(root, 41, 1, line);

  const rows = rowsOf(composeStatus(collectStatus([root], { main: scratch, presence: running, now, venue: githubVenue })).stdout);

  assert.deepEqual(
    rows.slice(1).map((row) => [row[1], row[6], row[7], row[9]]),
    [
      ["9e01b2c", "1 thread open", "herdr squiz-41-r1", line],
      ["8d21a4f", "the reviewer could not run: pi could not be started", "—", "—"],
      ["3f9c2e0", "the reviewer could not run: 402: Insufficient Balance", "herdr", "—"],
    ],
    "only the round that holds rounds/1/ now is shown with its label and its resume line",
  );
});

test("started is the time of day for a review started today, and the date and time otherwise", () => {
  const root = worktree({
    41: [
      {
        head,
        activity: null,
        status: "failed",
        reason: "the reviewer was stopped at the time bound",
        ownerNoted: true,
        round: { number: 1, startedAt: sevenOhSix - 86_400, endedAt: sevenOhSix - 85_920, reviewer: { backend: "detached" } },
      },
      { head: laterHead, activity: null, status: "reviewing", host: { pid: 1000, startedAt: sevenOhSix }, round: { number: 2 } },
    ],
  });

  const rows = rowsOf(composeStatus(collectStatus([root], { main: scratch, presence: running, now, venue: githubVenue })).stdout);

  assert.deepEqual(rows.slice(1).map((row) => row[4]), ["07:06:02", "2026-10-04 07:06"]);
});

function git(directory: string, args: readonly string[]): void {
  const result = spawnSync("git", args, { cwd: directory, encoding: "utf8", timeout: 30_000 });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
}

test("a worktree whose directory name holds a newline is listed whole", () => {
  made += 1;
  const repository = join(scratch, `repo-${made}`);
  mkdirSync(repository);
  git(repository, ["init", "--quiet", "--initial-branch", "main"]);
  git(repository, ["-c", "user.email=squiz@example.invalid", "-c", "user.name=Squiz", "-c", "commit.gpgsign=false", "commit", "--quiet", "--allow-empty", "-m", "x"]);
  const linked = join(scratch, `linked-${made}\nsecond line`);
  git(repository, ["worktree", "add", "--quiet", "--detach", linked]);
  const written = writeState(githubEpisode(linked, 41), {
    rounds: [],
    spentOutsideRounds: unspent,
    records: [{ head, activity: null, status: "queued" }],
  });
  assert.deepEqual(written, { outcome: "written" });

  const printed = squizStatus(repository, githubVenue);

  assert.equal(printed.stderr, "");
  assert.deepEqual(rowsOf(printed.stdout).slice(1).map((row) => `${row[0]} ${row[3]}`), ["#41 queued"]);
});

test("a state file that cannot be read leaves stdout empty rather than saying no review is recorded", () => {
  const bad = worktree({});
  mkdirSync(join(bad, ".squiz", "50"), { recursive: true });
  writeFileSync(join(bad, ".squiz", "50", "state.json"), "{ not json", "utf8");

  const printed = composeStatus(collectStatus([bad], { main: scratch, presence: running, now, venue: githubVenue }));

  assert.equal(printed.stdout, "", "a coordinator reading no reviews here would stop waiting on one it could not see");
  assert.match(printed.stderr, /^squiz: the reviews of #50 in /u);
});

test("a reason that runs over several lines is printed on the state's one line", () => {
  const root = worktree({
    38: [
      {
        head,
        activity: null,
        status: "failed",
        reason: "the provider refused the request:\n  HTTP 529 overloaded",
        ownerNoted: true,
      },
    ],
  });

  const printed = composeStatus(collectStatus([root], { main: scratch, presence: running, now, venue: githubVenue }));
  const lines = printed.stdout.trimEnd().split("\n");

  assert.equal(lines.length, 2, "the header and one line for the one state");
  assert.equal(rowsOf(printed.stdout)[1]?.[6], "the provider refused the request: HTTP 529 overloaded");
});

test("a last round's result names the bound that closed the review", () => {
  const closing = (closedAt: "round cap" | "token bound"): StateRecord => ({
    head,
    activity: null,
    status: "reviewed",
    result: "exited",
    exitStatus: 3,
    openThreads: ["PRRT_kwDOL7tYbc5abcd2"],
    closedAt,
    round: { number: 3, startedAt: sevenOhSix, endedAt: sevenOhSix + 60, reviewer: { backend: "detached" } },
    newFindings: 0,
  });
  const root = worktree({ 41: [closing("round cap")], 42: [closing("token bound")] });

  const rows = rowsOf(composeStatus(collectStatus([root], { main: scratch, presence: running, now, venue: githubVenue })).stdout);
  const byPr = new Map(rows.slice(1).map((row) => [row[0], row]));

  assert.equal(byPr.get("#41")?.[6], "1 thread open, review closed at the round cap");
  assert.equal(byPr.get("#42")?.[6], "1 thread open, review closed at the token bound");
});

test("a round that could not post some of its findings says how many in its result", () => {
  const root = worktree({
    41: [
      {
        head,
        activity: null,
        status: "reviewed",
        result: "exited",
        exitStatus: 2,
        openThreads: ["PRRT_kwDOL7tYbc5abcd2", "PRRT_kwDOL7tYbc5abcd3"],
        round: { number: 1, startedAt: sevenOhSix, endedAt: sevenOhSix + 60, reviewer: { backend: "detached" } },
        newFindings: 5,
        unposted: { failed: 2, of: 5 },
      },
    ],
    42: [
      {
        head,
        activity: null,
        status: "reviewed",
        result: "clean, episode open",
        round: { number: 1, startedAt: sevenOhSix, endedAt: sevenOhSix + 60, reviewer: { backend: "detached" } },
        newFindings: 1,
        unposted: { failed: 1, of: 1 },
      },
    ],
  });

  const rows = rowsOf(composeStatus(collectStatus([root], { main: scratch, presence: running, now, venue: githubVenue })).stdout);
  const byPr = new Map(rows.slice(1).map((row) => [row[0], row]));

  assert.equal(byPr.get("#41")?.[6], "2 threads open, 2 of 5 findings not posted");
  assert.equal(byPr.get("#42")?.[6], "nothing open, episode open, 1 of 1 finding not posted");
});

test("a round's problems are printed under its line, a line each, indented by two spaces", () => {
  const root = worktree({
    41: [
      {
        head,
        activity: null,
        status: "reviewed",
        result: "exited",
        exitStatus: 0,
        openThreads: [],
        round: { number: 1, startedAt: sevenOhSix, endedAt: sevenOhSix + 60, reviewer: { backend: "detached" } },
        newFindings: 0,
        problems: [
          "the review of PR #41 closed without its summary:\n  gh: HTTP 502",
          "the snapshot could not be removed",
        ],
      },
      { head: laterHead, activity: null, status: "queued" },
    ],
  });

  const printed = composeStatus(collectStatus([root], { main: scratch, presence: running, now, venue: githubVenue }));
  const lines = printed.stdout.trimEnd().split("\n");

  assert.equal(lines.length, 5, "the header, two states, and the reviewed state's two problems");
  assert.match(lines[1] ?? "", /^#41  8d21a4f/u);
  assert.match(lines[2] ?? "", /^#41  3f9c2e0 .* nothing open, review closed/u);
  assert.equal(lines[3], "  the review of PR #41 closed without its summary: gh: HTTP 502");
  assert.equal(lines[4], "  the snapshot could not be removed");
});

test("a reviewed record with no problems, unposted findings or bound prints its outcome alone", () => {
  const reviewed = (at: string, startedAt: number, rest: object): StateRecord =>
    ({
      head: at,
      activity: null,
      status: "reviewed",
      round: { number: 1, startedAt, endedAt: startedAt + 60, reviewer: { backend: "detached" } },
      newFindings: 0,
      ...rest,
    }) as StateRecord;
  const root = worktree({
    41: [reviewed(head, sevenOhSix, { result: "exited", exitStatus: 2, openThreads: ["PRRT_kwDOL7tYbc5abcd2"] })],
    42: [reviewed(laterHead, sevenOhSix + 60, { result: "clean, episode open" })],
    43: [reviewed(latestHead, sevenOhSix + 120, { result: "exited", exitStatus: 0, openThreads: [] })],
  });

  const printed = composeStatus(collectStatus([root], { main: root, presence: running, now, venue: githubVenue }));

  assert.equal(
    printed.stdout,
    [
      "PR   Commit   Replies  State     Started   Elapsed  Result                       Session   Worktree  Resume",
      "#43  9e01b2c  —        reviewed  07:08:02  1m 00s   nothing open, review closed  detached  .         —",
      "#42  8d21a4f  —        reviewed  07:07:02  1m 00s   nothing open, episode open   detached  .         —",
      "#41  3f9c2e0  —        reviewed  07:06:02  1m 00s   1 thread open                detached  .         —",
      "",
    ].join("\n"),
  );
});

test("#969: under a git with no -z for worktree list, as before 2.36, every worktree's reviews are listed", async () => {
  made += 1;
  const repository = join(scratch, `repo-${made}`);
  mkdirSync(repository);
  git(repository, ["init", "--quiet", "--initial-branch", "main"]);
  git(repository, ["-c", "user.email=squiz@example.invalid", "-c", "user.name=Squiz", "-c", "commit.gpgsign=false", "commit", "--quiet", "--allow-empty", "-m", "x"]);
  const linked = join(scratch, `linked-${made}`);
  git(repository, ["worktree", "add", "--quiet", "--detach", linked]);
  for (const [worktree, number] of [[repository, 41], [linked, 42]] as const) {
    const written = writeState(githubEpisode(worktree, number), {
      rounds: [],
      spentOutsideRounds: unspent,
      records: [{ head, activity: null, status: "queued" }],
    });
    assert.deepEqual(written, { outcome: "written" });
  }

  const printed = await underOldGit(() => squizStatus(repository, githubVenue));

  assert.equal(printed.stderr, "");
  assert.deepEqual(rowsOf(printed.stdout).slice(1).map((row) => `${row[0]} ${row[3]}`).sort(), ["#41 queued", "#42 queued"]);
});
