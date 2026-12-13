import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { test, type TestContext } from "node:test";

import type { Finding } from "../../findings/finding.ts";
import { ownerNote } from "../../host/owner-note.ts";
import { postFindings } from "../../loop/post-findings.ts";
import type { Owner, StateRecord } from "../../loop/state-record.ts";
import { composeReview, type ReviewResult } from "../../review/output.ts";
import { deadlineIn, type Deadline } from "../../reviewers/deadline.ts";
import { standIn } from "../../testing/stand-in.ts";
import type { Change } from "../venue.ts";
import { localVenue } from "./venue.ts";

const REFUSAL = "the local venue reviews the working tree, and takes no pull request number";

function git(directory: string, args: readonly string[]): string {
  const result = spawnSync("git", args, { cwd: directory, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

/** A repository with one commit and no remote, at `name`, removed when the test ends. */
function worktreeIn(t: TestContext, name = "squiz's work"): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "squiz-local-venue-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const worktree = join(root, name);
  mkdirSync(worktree);
  git(worktree, ["init", "--quiet", "--initial-branch", "main"]);
  writeFileSync(join(worktree, "kept.txt"), "kept\n");
  git(worktree, ["add", "--all"]);
  git(worktree, ["-c", "user.email=squiz@example.invalid", "-c", "user.name=Squiz", "-c", "commit.gpgsign=false", "commit", "--quiet", "-m", "start"]);
  mkdirSync(join(worktree, "sub"));
  return worktree;
}

function changeIn(worktree: string): Change {
  const read = localVenue.readChange(join(worktree, "sub"), null, deadlineIn(30_000));
  assert.equal(read.outcome, "found", "reason" in read ? read.reason : "");
  if (read.outcome !== "found") throw new Error("unreachable");
  return read.change;
}

test("a start from a subdirectory records the base at the worktree's root", (t) => {
  const worktree = worktreeIn(t);
  const start = git(worktree, ["rev-parse", "HEAD"]);

  assert.deepEqual(localVenue.recordStart(join(worktree, "sub"), deadlineIn(30_000)), { outcome: "done" });

  const recorded = JSON.parse(readFileSync(join(worktree, ".squiz", "local", "base.json"), "utf8")) as { commit: string };
  assert.equal(recorded.commit, start);
});

test("a start outside any git worktree records nothing, and says why", (t) => {
  const outside = realpathSync(mkdtempSync(join(tmpdir(), "squiz-local-outside-")));
  t.after(() => rmSync(outside, { recursive: true, force: true }));

  const started = localVenue.recordStart(outside, deadlineIn(30_000));

  assert.equal(started.outcome, "failed");
  assert.equal(existsSync(join(outside, ".squiz")), false);
});

test("the episode is .squiz/local/ for the key local, and none for a pull request's number", () => {
  const found = localVenue.episodeDirectory("/work/squiz-a", "local");
  assert.ok(found.outcome === "found", JSON.stringify(found));
  assert.equal(found.directory, "/work/squiz-a/.squiz/local");
  assert.deepEqual(localVenue.episodeDirectory("/work/squiz-a", "41"), { outcome: "failed", reason: REFUSAL });
});

test("#829: the episode for the key local names its change as reading the change does, before any change is read", (t) => {
  const worktree = worktreeIn(t);
  const found = localVenue.episodeDirectory(worktree, "local");
  assert.ok(found.outcome === "found", JSON.stringify(found));
  localVenue.recordStart(worktree, deadlineIn(30_000));
  const { name, rerun, summaryAt } = changeIn(worktree);

  assert.deepEqual(found.named, { name, rerun, summaryAt });
});

test("a pull request's number reads no change, with the line squiz review refuses one with", (t) => {
  const worktree = worktreeIn(t);
  localVenue.recordStart(worktree, deadlineIn(30_000));

  assert.deepEqual(localVenue.readChange(worktree, "41", deadlineIn(30_000)), { outcome: "none", reason: REFUSAL });
});

test("a worktree no start was recorded in reads no change, naming its root", (t) => {
  const worktree = worktreeIn(t);

  assert.deepEqual(localVenue.readChange(join(worktree, "sub"), null, deadlineIn(30_000)), {
    outcome: "none",
    reason: `${worktree} has no recorded base, which squiz records when a session or subagent starts there`,
  });
});

test("the change is the working tree against its base, named for the worktree, and asks for no commit or push", (t) => {
  const worktree = worktreeIn(t);
  const start = git(worktree, ["rev-parse", "HEAD"]);
  localVenue.recordStart(worktree, deadlineIn(30_000));
  writeFileSync(join(worktree, "kept.txt"), "changed\n");
  writeFileSync(join(worktree, ".squiz", "local", "description.md"), "Make the queue retry.\n");

  const change = changeIn(worktree);

  const quoted = `'${worktree.replaceAll("'", `'\\''`)}'`;
  assert.equal(change.key, "local");
  assert.equal(change.name, "the working tree");
  assert.equal(change.rerun, `(cd ${quoted} && squiz review)`);
  assert.equal(change.summaryAt, `in ${join(worktree, ".squiz", "local", "summary.md")}`);
  assert.equal(
    change.followUp,
    [
      `Fix what applies in ${worktree}, and reply on each thread with`,
      `\`(cd ${quoted} && squiz reply <id> <text>)\` to say what you changed or why`,
      `you disagree. Then run \`(cd ${quoted} && squiz review)\` again.`,
    ].join("\n"),
  );
  assert.doesNotMatch(change.followUp, /commit|push/iu);
  assert.equal(change.base, start);
  assert.notEqual(change.head, start);
  assert.equal(change.description, "Make the queue retry.\n");
});

/** Every command in `text`, as the backquoted spans it gives them in. */
function commandsIn(text: string): readonly string[] {
  return [...text.matchAll(/`([^`]+)`/gu)].map((match) => match[1] ?? "");
}

test("#826: every command the change gives runs squiz in the worktree, and leaves the caller's shell where it was, under sh and bash", (t) => {
  const worktree = worktreeIn(t, "squiz's $HOME work");
  localVenue.recordStart(worktree, deadlineIn(30_000));
  const change = changeIn(worktree);
  const caller = realpathSync(mkdtempSync(join(tmpdir(), "squiz-local-caller-")));
  t.after(() => rmSync(caller, { recursive: true, force: true }));
  const bin = join(caller, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "squiz"), `#!/bin/sh\necho "squiz ran in $(pwd -P)"\n`, { mode: 0o755 });

  const commands = [change.rerun, ...commandsIn(change.followUp)];
  assert.equal(commands.length, 3, `the follow-up does not give its two commands:\n${change.followUp}`);
  for (const shell of ["/bin/sh", "bash"]) {
    for (const command of commands) {
      const runnable = command.replace("<id> <text>", "T1 fixed");
      const ran = spawnSync(shell, ["-c", `${runnable}\necho "caller is in $(pwd -P)"`], {
        cwd: caller,
        encoding: "utf8",
        env: { ...process.env, PATH: `${bin}:${process.env["PATH"] ?? ""}` },
      });
      assert.equal(ran.status, 0, `${shell} could not run ${command}: ${ran.stderr}`);
      assert.equal(
        ran.stdout,
        `squiz ran in ${worktree}\ncaller is in ${caller}\n`,
        `under ${shell}, ${command} did not run squiz in the worktree and leave the caller where it was`,
      );
    }
  }
});

test("#826: no note or review output for a local change gives a cd outside a subshell", (t) => {
  const worktree = worktreeIn(t);
  localVenue.recordStart(worktree, deadlineIn(30_000));
  const change = changeIn(worktree);
  const until = deadlineIn(30_000);
  localVenue.openThread(change, { path: "kept.txt", line: 1, side: "RIGHT" }, "**Squiz reviewer · high — A**", until);
  const listed = localVenue.listThreads(change, until);
  const threads = listed.outcome === "listed" ? listed.threads : [];
  assert.equal(threads.length, 1);

  const owner: Owner = { sessionId: "60517e1f-e1dc-49b1-8e39-6fcbe686f3fb" };
  const round = { number: 1, startedAt: 1, endedAt: 2, reviewer: { backend: "detached" } } as const;
  const reviewed = (exitStatus: 2 | 3, openThreads: readonly string[]): StateRecord => ({
    head: change.head, activity: null, owner, status: "reviewed", result: "exited", exitStatus, openThreads, round, newFindings: openThreads.length,
  });
  const records: readonly StateRecord[] = [
    reviewed(2, ["T1"]),
    reviewed(3, ["T1"]),
    reviewed(3, []),
    { head: change.head, activity: null, owner, status: "failed", reason: "the reviewer stopped", ownerNoted: false },
  ];
  const notes = records.map((record) => ownerNote(change, record, "3f9c2e0", change.followUp, undefined, threads)?.fields["text"] ?? "");

  const named = { key: change.key, name: change.name, rerun: change.rerun, summaryAt: change.summaryAt } as const;
  const results: readonly ReviewResult[] = [
    { ...named, outcome: "reviewed", exit: 2, commit: "8d21a4f", round: 1, cap: 3, newFindings: 1, threads, recorded: false, followUp: change.followUp },
    { ...named, outcome: "reviewed", exit: 3, closedAt: "round cap", commit: "8d21a4f", round: 3, cap: 3, newFindings: 0, threads, recorded: false },
    { ...named, outcome: "reviewing", wait: "under review", commit: "3f9c2e0" },
    { ...named, outcome: "closed unreviewed", exit: 3, state: "3f9c2e0", reason: "the episode closed at the round cap before a round took this state", closedAt: "round cap", threads, summarised: false },
  ];
  const outputs = results.map((result) => {
    const printed = composeReview(result, join(worktree, ".squiz", "local", "review.txt"));
    return printed.stdout + printed.stderr;
  });

  const all = [...notes, ...outputs];
  assert.ok(all.join("\n").includes(`${change.rerun}\``), "no output gives the change's rerun, so none was checked");
  assert.ok(all.join("\n").includes("&& squiz reply <id> <text>)`"), "no output gives the reply command, so none was checked");
  for (const text of all) {
    assert.doesNotMatch(text, /(?<!\()cd '/u, `this output gives a cd that would move the caller's shell:\n${text}`);
  }
});

test("two reads of an unchanged working tree are one head, and an edit is another", (t) => {
  const worktree = worktreeIn(t);
  localVenue.recordStart(worktree, deadlineIn(30_000));
  writeFileSync(join(worktree, "kept.txt"), "changed\n");

  const first = changeIn(worktree);
  const second = changeIn(worktree);
  writeFileSync(join(worktree, "kept.txt"), "changed again\n");
  const third = changeIn(worktree);

  assert.equal(second.head, first.head, "an unchanged tree was a new state, and would be reviewed again");
  assert.notEqual(third.head, first.head);
  assert.equal(first.description, "");
});

test("provideCommits hands the snapshot the venue's objects, by an absolute path", (t) => {
  const worktree = worktreeIn(t);
  localVenue.recordStart(worktree, deadlineIn(30_000));
  const change = changeIn(worktree);

  const provided = localVenue.provideCommits(change, deadlineIn(30_000));

  assert.deepEqual(provided, { outcome: "ready", alternates: [join(worktree, ".squiz", "local", "objects")] });
  assert.ok(isAbsolute(provided.outcome === "ready" ? (provided.alternates[0] ?? "") : ""));
});

test("a change that says it closes an issue reads no closing issue, and asks nothing of GitHub", (t) => {
  const worktree = worktreeIn(t);
  localVenue.recordStart(worktree, deadlineIn(30_000));
  mkdirSync(join(worktree, ".squiz", "local"), { recursive: true });
  writeFileSync(join(worktree, ".squiz", "local", "description.md"), "Closes #12.\n");
  const bin = join(worktree, "..", "bin");
  mkdirSync(bin);
  standIn(bin, "gh", `#!/bin/sh\n: > '${join(bin, "ran")}'\nexit 1\n`);
  const previous = process.env["PATH"];
  process.env["PATH"] = `${bin}:${previous ?? ""}`;
  t.after(() => {
    if (previous === undefined) delete process.env["PATH"];
    else process.env["PATH"] = previous;
  });

  const read = localVenue.closingIssues(changeIn(worktree), deadlineIn(30_000));

  assert.deepEqual(read, { outcome: "read", issues: [] });
  assert.equal(existsSync(join(bin, "ran")), false, "gh ran");
});

test("threads opened on the change are listed from threads.json, replied to, resolved and re-opened", (t) => {
  const worktree = worktreeIn(t);
  localVenue.recordStart(worktree, deadlineIn(30_000));
  const change = changeIn(worktree);
  const until = deadlineIn(30_000);

  const line = localVenue.openThread(change, { path: "kept.txt", line: 1, side: "RIGHT" }, "**Squiz reviewer · high — A**", until);
  const file = localVenue.openFileThread(change, "kept.txt", "**Squiz reviewer · low — B**", until);
  assert.equal(line.outcome, "posted");
  assert.equal(file.outcome, "posted");
  assert.deepEqual(
    [line, file].map((posted) => (posted.outcome === "posted" ? [posted.threadId, posted.commentId] : [])),
    [
      ["T1", "C1"],
      ["T2", "C2"],
    ],
  );

  const previous = process.cwd();
  process.chdir(join(worktree, "sub"));
  try {
    assert.deepEqual(localVenue.reply("T1", "**Squiz coding agent**\n\nFixed.", until), { outcome: "acted" });
    assert.deepEqual(localVenue.resolve("T2", until), { outcome: "acted" });
    assert.deepEqual(localVenue.reopen("T2", until), { outcome: "acted" });
    assert.equal(localVenue.reply("T9", "**Squiz coding agent**\n\nNo.", until).outcome, "failed");
  } finally {
    process.chdir(previous);
  }

  const listed = localVenue.listThreads(change, until);
  assert.equal(listed.outcome, "listed");
  const threads = listed.outcome === "listed" ? listed.threads : [];
  assert.deepEqual(
    threads.map((thread) => [thread.id, thread.path, thread.isResolved, thread.comments.map((comment) => comment.id)]),
    [
      ["T1", "kept.txt", false, ["C1", "C3"]],
      ["T2", "kept.txt", false, ["C2"]],
    ],
  );
});

test("#913: a finding about the change as a whole is a thread on the file it names in threads.json, replied to and resolved by its id", (t) => {
  const worktree = worktreeIn(t);
  localVenue.recordStart(worktree, deadlineIn(30_000));
  const change = changeIn(worktree);
  const until = deadlineIn(30_000);
  const finding: Finding = {
    scope: "change",
    file: "kept.txt",
    severity: "high",
    headline: "The change duplicates the scheduler",
    reasoning: ["Two schedulers drift apart."],
    suggestedFix: "Use the one there is.",
  };
  const diff = "diff --git a/kept.txt b/kept.txt\nindex 0000001..0000002 100644\n--- a/kept.txt\n+++ b/kept.txt\n@@ -1 +1 @@\n-old\n+new\n";

  const posted = postFindings({ findings: [finding], diff, change }, { venue: localVenue, until: () => until });
  assert.deepEqual(posted.outcomes.map((outcome) => (outcome.outcome === "threaded" ? [outcome.placement, outcome.threadId] : outcome)), [["file", "T1"]]);
  const stored = JSON.parse(readFileSync(join(worktree, ".squiz", "local", "threads.json"), "utf8")).threads[0];
  assert.deepEqual([stored.path, stored.anchor], ["kept.txt", { at: "file" }], "the finding is not on a thread of the file it names");

  const previous = process.cwd();
  process.chdir(worktree);
  try {
    assert.deepEqual(localVenue.reply("T1", "**Squiz coding agent**\n\nIt runs on the scheduler now.", until), { outcome: "acted" });
    assert.deepEqual(localVenue.resolve("T1", until), { outcome: "acted" });
  } finally {
    process.chdir(previous);
  }
  const listed = localVenue.listThreads(change, until);
  const thread = listed.outcome === "listed" ? listed.threads[0] : undefined;
  assert.deepEqual(
    thread === undefined ? listed : [thread.id, thread.path, thread.anchor, thread.isResolved, thread.comments.map((comment) => comment.id)],
    ["T1", "kept.txt", { at: "file" }, true, ["C1", "C2"]],
  );
});

test("the summary and each failure are files in .squiz/local/", (t) => {
  const worktree = worktreeIn(t);
  localVenue.recordStart(worktree, deadlineIn(30_000));
  const change = changeIn(worktree);
  const local = join(worktree, ".squiz", "local");

  assert.deepEqual(localVenue.postSummary(change, "the summary", deadlineIn(30_000)), { outcome: "posted" });
  assert.deepEqual(localVenue.postFailure(change, "one failure", deadlineIn(30_000)), { outcome: "posted" });
  assert.deepEqual(localVenue.postFailure(change, "another", deadlineIn(30_000)), { outcome: "posted" });

  assert.equal(readFileSync(join(local, "summary.md"), "utf8"), "the summary");
  assert.equal(readFileSync(join(local, "failure-1.md"), "utf8"), "one failure");
  assert.equal(readFileSync(join(local, "failure-2.md"), "utf8"), "another");
  assert.equal(git(worktree, ["status", "--porcelain", "--untracked-files=all"]), "");
});

test("a call whose deadline has passed is not made, and fails", (t) => {
  const worktree = worktreeIn(t);
  localVenue.recordStart(worktree, deadlineIn(30_000));
  const change = changeIn(worktree);
  const gone = deadlineIn(0);

  assert.equal(localVenue.listThreads(change, gone).outcome, "failed");
  assert.equal(localVenue.provideCommits(change, gone).outcome, "failed");
  assert.equal(localVenue.readChange(worktree, null, gone).outcome, "failed");
  assert.equal(localVenue.recordStart(worktree, gone).outcome, "failed");
  assert.equal(localVenue.recordPrompt(worktree, "Keys are lowercased.", gone).outcome, "failed");
});

test("#960: a change this venue did not read is posted nowhere once git runs out of time naming the worktree", (t) => {
  const here = realpathSync(mkdtempSync(join(tmpdir(), "squiz-local-here-")));
  const binaries = realpathSync(mkdtempSync(join(tmpdir(), "squiz-local-git-")));
  const previousPath = process.env["PATH"];
  const previousDirectory = process.cwd();
  t.after(() => {
    process.chdir(previousDirectory);
    process.env["PATH"] = previousPath;
    rmSync(here, { recursive: true, force: true });
    rmSync(binaries, { recursive: true, force: true });
  });
  // A git that hangs and then answers nothing, so a lookup that waited it out
  // reads as one that named no worktree rather than as one that ran out.
  standIn(binaries, "git", "#!/bin/sh\nexec sleep 5\n");
  process.env["PATH"] = `${binaries}:${previousPath ?? ""}`;
  process.chdir(here);
  // Every field the contract names, and no worktree, as a change another venue read carries.
  const change: Change = { key: "local", name: "the working tree", rerun: "squiz review", summaryAt: "", followUp: "", base: "0".repeat(40), head: "1".repeat(40), description: "" };
  const ranOut = { outcome: "failed", reason: "the worktree could not be resolved: git ran out of the time it was given" };

  const members: readonly (readonly [string, (until: Deadline) => unknown])[] = [
    ["provideCommits", (until) => localVenue.provideCommits(change, until)],
    ["listThreads", (until) => localVenue.listThreads(change, until)],
    ["openThread", (until) => localVenue.openThread(change, { path: "kept.txt", line: 1, side: "RIGHT" }, "a finding", until)],
    ["openFileThread", (until) => localVenue.openFileThread(change, "kept.txt", "a finding", until)],
    ["postSummary", (until) => localVenue.postSummary(change, "the summary", until)],
    ["postFailure", (until) => localVenue.postFailure(change, "a failure", until)],
  ];
  for (const [member, call] of members) {
    const began = Date.now();
    const outcome = call(deadlineIn(500));
    const took = Date.now() - began;

    assert.deepEqual(outcome, ranOut, `${member} did not fail on the git that ran out`);
    assert.ok(took < 3_000, `${member} ran ${took}ms past a 500ms deadline`);
  }
  assert.equal(existsSync(join(here, ".squiz")), false, "a post landed in the directory the process runs in");
});

const PROMPT = "Extend the parser. Requirement: keys are lowercased, and the last one wins.";

test("#870: a worktree with no description.md is described by the first prompt recorded in it", (t) => {
  const worktree = worktreeIn(t);
  localVenue.recordStart(worktree, deadlineIn(30_000));

  assert.deepEqual(localVenue.recordPrompt(join(worktree, "sub"), PROMPT, deadlineIn(30_000)), { outcome: "done" });
  assert.deepEqual(localVenue.recordPrompt(worktree, "Now rename the function.", deadlineIn(30_000)), { outcome: "done" });

  const change = changeIn(worktree);
  assert.equal(change.description, PROMPT, "a later prompt replaced the first");
  assert.equal(readFileSync(join(worktree, ".squiz", "local", "prompt.md"), "utf8"), PROMPT);
  assert.equal(git(worktree, ["status", "--porcelain", "--untracked-files=all"]), "", "the prompt became part of the change");
});

test("#870: a description.md the caller wrote is the description, whether it came before the prompt or after it, and squiz leaves it as it is", (t) => {
  const worktree = worktreeIn(t);
  localVenue.recordStart(worktree, deadlineIn(30_000));
  const written = join(worktree, ".squiz", "local", "description.md");
  writeFileSync(written, "Make the queue retry.\n");

  localVenue.recordPrompt(worktree, PROMPT, deadlineIn(30_000));
  const before = changeIn(worktree);
  assert.equal(before.description, "Make the queue retry.\n");
  assert.equal(readFileSync(written, "utf8"), "Make the queue retry.\n");

  writeFileSync(written, "");
  const emptied = changeIn(worktree);
  assert.equal(emptied.description, "", "an empty description.md lost to the prompt");
});

// A guard for existing behaviour: with neither file, the change has no description.
test("a worktree with no description.md and no prompt has no description", (t) => {
  const worktree = worktreeIn(t);
  localVenue.recordStart(worktree, deadlineIn(30_000));

  const change = changeIn(worktree);
  assert.equal(change.description, "");
});

test("#870: a prompt in no git worktree records nothing, and says why", (t) => {
  const outside = realpathSync(mkdtempSync(join(tmpdir(), "squiz-local-outside-")));
  t.after(() => rmSync(outside, { recursive: true, force: true }));

  const recorded = localVenue.recordPrompt(outside, PROMPT, deadlineIn(30_000));

  assert.equal(recorded.outcome, "failed");
  assert.equal(existsSync(join(outside, ".squiz")), false);
});
