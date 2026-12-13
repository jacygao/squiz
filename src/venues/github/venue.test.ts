import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { deadlineIn } from "../../reviewers/deadline.ts";
import { underOldGit } from "../../testing/old-git.ts";
import { standIn } from "../../testing/stand-in.ts";
import type { Change } from "../venue.ts";
import { githubVenue } from "./venue.ts";

/** One answer of the fake `gh`: what it prints, and how it exits. */
type Answer = { readonly stdout?: string; readonly stderr?: string; readonly status?: number };

type Fake = {
  /** How many times `gh` ran. */
  readonly calls: () => number;
  /** The arguments the nth call was given, counting from one. */
  readonly argumentsAt: (nth: number) => readonly string[];
  /** What the nth call read on stdin. */
  readonly stdinAt: (nth: number) => string;
  /** Where the nth call ran. */
  readonly directoryAt: (nth: number) => string;
};

/**
 * Run `body` with a `gh` on `PATH` that gives `answers` in order, one a call.
 *
 * A call past the last answer fails loudly, so a member that makes one call too
 * many is seen doing it.
 */
async function withFakeGh<T>(answers: readonly Answer[], body: (gh: Fake) => Promise<T> | T): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), "squiz-venue-gh-"));
  const previous = process.env["PATH"];
  try {
    for (const [index, answer] of answers.entries()) {
      const nth = index + 1;
      await writeFile(join(directory, `stdout.${nth}`), answer.stdout ?? "", "utf8");
      await writeFile(join(directory, `stderr.${nth}`), answer.stderr ?? "", "utf8");
      await writeFile(join(directory, `status.${nth}`), String(answer.status ?? 0), "utf8");
    }
    const at = quote(directory);
    standIn(
      directory,
      "gh",
      [
        "#!/bin/sh",
        `count=$(cat ${at}/count 2>/dev/null || echo 0)`,
        "count=$((count + 1))",
        `printf '%s' "$count" > ${at}/count`,
        `for argument in "$@"; do printf '%s\\n' "$argument" >> ${at}/arguments.$count; done`,
        `pwd -P > ${at}/cwd.$count`,
        `cat > ${at}/stdin.$count`,
        `if [ ! -f ${at}/stdout.$count ]; then echo "gh ran $count times, which the fixture has no answer for" >&2; exit 9; fi`,
        `cat ${at}/stdout.$count`,
        `cat ${at}/stderr.$count >&2`,
        `exit "$(cat ${at}/status.$count)"`,
        "",
      ].join("\n"),
    );
    process.env["PATH"] = `${directory}:${previous ?? ""}`;
    return await body({
      calls: () => Number.parseInt(read(join(directory, "count")) || "0", 10),
      argumentsAt: (nth) => read(join(directory, `arguments.${nth}`)).split("\n").filter((line) => line !== ""),
      stdinAt: (nth) => read(join(directory, `stdin.${nth}`)),
      directoryAt: (nth) => read(join(directory, `cwd.${nth}`)).trim(),
    });
  } finally {
    if (previous === undefined) delete process.env["PATH"];
    else process.env["PATH"] = previous;
    await rm(directory, { recursive: true, force: true });
  }
}

function read(path: string): string {
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

function quote(text: string): string {
  return `'${text.replaceAll("'", `'\\''`)}'`;
}

function git(directory: string, ...args: readonly string[]): string {
  const result = spawnSync("git", args, { cwd: directory, encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

/** A repository with one commit, on branch `feature`, and that commit's sha. */
async function withRepository<T>(body: (worktree: string, commit: string) => Promise<T> | T): Promise<T> {
  const worktree = await realpath(await mkdtemp(join(tmpdir(), "squiz-venue-repo-")));
  try {
    git(worktree, "init", "--quiet", "--initial-branch=feature");
    git(worktree, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "--allow-empty", "-m", "one");
    return await body(worktree, git(worktree, "rev-parse", "HEAD"));
  } finally {
    await rm(worktree, { recursive: true, force: true });
  }
}

const HEAD = "3a1937e729dbab0f618ef761c833a7e2d3675b80";
const BASE = "dd5609879f5cdef406c312f7398d387a85459139";
const NODE_ID = "PR_kwDOUEd2qM8AAAABDNPXSA";

/** A row of `gh pr list --json`, as the lookup asks for one. */
function pullRequestRow(fields: Readonly<Record<string, unknown>> = {}): Answer {
  const row = {
    number: 142,
    id: NODE_ID,
    baseRefName: "main",
    headRefName: "feature",
    headRefOid: HEAD,
    baseRefOid: BASE,
    body: "## Intent\n\nWhat this is for.",
    isDraft: false,
    ...fields,
  };
  return { stdout: `${JSON.stringify([row])}\n` };
}

/** A response as `gh api --include` writes one. */
function api(status: number, value: unknown): Answer {
  return { stdout: `HTTP/2.0 ${status} OK\nContent-Type: application/json\r\n\r\n${JSON.stringify(value)}` };
}

/** A `gh api` that exited on an HTTP error. */
function apiError(status: number, value: unknown, said: string): Answer {
  return { ...api(status, value), stderr: `gh: ${said} (HTTP ${status})\n`, status: 1 };
}

const followUp = [
  "Fix what applies, and reply on each thread with `squiz reply <id> <text>` to say",
  "what you changed or why you disagree. Commit and push what you changed, then run",
  "`squiz review 142` again.",
].join("\n");

/** The change `readChange` finds for the fixture's pull request, failing the test where it finds none. */
function readFound(worktree: string, asked: string | null = null): Change {
  const lookup = githubVenue.readChange(worktree, asked, deadlineIn(10_000));
  if (lookup.outcome !== "found") assert.fail(`no change was found: ${JSON.stringify(lookup)}`);
  return lookup.change;
}

/** A change this venue did not read, as a test or a caller might build one. */
const foreign: Change = {
  key: "142",
  name: "PR #142",
  rerun: "squiz review 142",
  summaryAt: "on the pull request",
  followUp,
  base: BASE,
  head: HEAD,
  description: "",
};

test("readChange finds the open pull request whose head the worktree has checked out", async () => {
  await withRepository(async (worktree) => {
    await withFakeGh([pullRequestRow()], (gh) => {
      const change = readFound(worktree);

      assert.equal(change.key, "142");
      assert.equal(change.name, "PR #142");
      assert.equal(change.rerun, "squiz review 142");
      // A note can reach a session in another worktree, and squiz reply reads the pull request of the directory it runs in.
      assert.equal(
        change.followUp,
        [
          `Fix what applies in ${worktree}, and reply on each thread with`,
          `\`(cd '${worktree}' && squiz reply <id> <text>)\` to say what you changed or why`,
          "you disagree. Commit and push what you changed, then run `squiz review 142` again.",
        ].join("\n"),
      );
      assert.equal(change.base, BASE);
      assert.equal(change.head, HEAD);
      assert.equal(change.description, "## Intent\n\nWhat this is for.");
      assert.ok(gh.argumentsAt(1).includes("--head"), "the lookup names the branch as the head");
      assert.ok(gh.argumentsAt(1).includes("feature"));
      assert.equal(gh.directoryAt(1), worktree);
    });
  });
});

/** `body` with the fixture's repository given a remote it has pushed `feature` to, so that `@{push}` names its commit. */
async function withPushedRepository<T>(body: (worktree: string, pushed: string) => Promise<T> | T): Promise<T> {
  return withRepository(async (worktree, commit) => {
    const remote = `${worktree}.remote.git`;
    try {
      git(worktree, "init", "--quiet", "--bare", remote);
      git(worktree, "remote", "add", "origin", remote);
      git(worktree, "push", "--quiet", "--set-upstream", "origin", "feature");
      return await body(worktree, commit);
    } finally {
      await rm(remote, { recursive: true, force: true });
    }
  });
}

function commitIn(worktree: string, message: string): string {
  git(worktree, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "--allow-empty", "-m", message);
  return git(worktree, "rev-parse", "HEAD");
}

test("#852: readChange names the commit the worktree pushed where the pull request's head is still the one before it", async () => {
  await withPushedRepository(async (worktree, reported) => {
    const pushed = commitIn(worktree, "two");
    git(worktree, "push", "--quiet");
    await withFakeGh([pullRequestRow({ headRefOid: reported })], () => {
      const change = readFound(worktree);

      assert.equal(change.head, reported);
      assert.equal(change.unreported, pushed);
    });
  });
});

test("#852: readChange names the commit a force-push left where the pull request's head is still the commit it replaced", async () => {
  await withPushedRepository(async (worktree, reported) => {
    git(worktree, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "--amend", "--allow-empty", "-m", "one, again");
    const pushed = git(worktree, "rev-parse", "HEAD");
    git(worktree, "push", "--quiet", "--force");
    await withFakeGh([pullRequestRow({ headRefOid: reported })], () => {
      assert.equal(readFound(worktree).unreported, pushed);
    });
  });
});

const reportedAsItIs: readonly [string, (worktree: string, pushed: string) => string][] = [
  [
    "the worktree has commits it has not pushed",
    (worktree, pushed) => {
      commitIn(worktree, "not pushed");
      return pushed;
    },
  ],
  ["someone else pushed a commit this repository does not have", () => HEAD],
  [
    "the pull request's head is past the commit the worktree last pushed or fetched",
    (worktree) => {
      const later = commitIn(worktree, "pushed from elsewhere");
      git(worktree, "reset", "--quiet", "--hard", "HEAD~1");
      return later;
    },
  ],
];

for (const [when, arrange] of reportedAsItIs) {
  test(`#852: readChange names no unreported commit where ${when}`, async () => {
    await withPushedRepository(async (worktree, pushed) => {
      const reported = arrange(worktree, pushed);
      await withFakeGh([pullRequestRow({ headRefOid: reported })], () => {
        const change = readFound(worktree);

        assert.equal(change.head, reported);
        assert.equal("unreported" in change, false, `an unreported commit was named: ${JSON.stringify(change)}`);
      });
    });
  });
}

test("#852: readChange fails, rather than finding the head GitHub reports, where its deadline passes before the push is compared with it", async () => {
  await withPushedRepository(async (worktree, reported) => {
    commitIn(worktree, "two");
    git(worktree, "push", "--quiet");
    await withFakeGh([pullRequestRow({ headRefOid: reported })], (gh) => {
      const spent = (): boolean => gh.calls() > 0;
      const until = { ...deadlineIn(10_000), passed: spent, remaining: () => (spent() ? 0 : 10_000) };

      const lookup = githubVenue.readChange(worktree, null, until);

      assert.deepEqual(lookup, {
        outcome: "failed",
        reason: "whether PR #142's head has this worktree's push could not be told: git ran out of the time it was given",
      });
    });
  });
});

test("#852: readChange names no unreported commit for a branch that has no push destination", async () => {
  await withRepository(async (worktree) => {
    const reported = commitIn(worktree, "two");
    commitIn(worktree, "three");
    await withFakeGh([pullRequestRow({ headRefOid: reported })], () => {
      assert.equal("unreported" in readFound(worktree), false);
    });
  });
});

test("#969: under a git whose @{push} dies where there is none, as git 2.25 does, a branch with no push destination still reads its change", async () => {
  await withRepository(async (worktree) => {
    const reported = commitIn(worktree, "two");
    await underOldGit(() =>
      withFakeGh([pullRequestRow({ headRefOid: reported })], () => {
        assert.equal("unreported" in readFound(worktree), false);
      }),
    );
  });
});

test("#969: under a git whose @{push} dies where there is none, the commit the worktree pushed is still named", async () => {
  await withPushedRepository(async (worktree, reported) => {
    const pushed = commitIn(worktree, "two");
    git(worktree, "push", "--quiet");
    await underOldGit(() =>
      withFakeGh([pullRequestRow({ headRefOid: reported })], () => {
        assert.equal(readFound(worktree).unreported, pushed);
      }),
    );
  });
});

test("readChange finds the pull request asked for by its number", async () => {
  await withRepository(async (worktree) => {
    await withFakeGh([pullRequestRow()], () => {
      assert.equal(readFound(worktree, "142").key, "142");
    });
  });
});

test("readChange holds a draft, with the line squiz review prints for one", async () => {
  await withRepository(async (worktree) => {
    await withFakeGh([pullRequestRow({ isDraft: true })], () => {
      assert.deepEqual(githubVenue.readChange(worktree, null, deadlineIn(10_000)), {
        outcome: "held",
        line: "PR #142 is a draft. Squiz reviews it once it is marked ready for review, so there is nothing to wait for.",
      });
    });
  });
});

test("readChange is none where no open pull request has the branch as its head", async () => {
  await withRepository(async (worktree) => {
    await withFakeGh([{ stdout: "[]\n" }], () => {
      assert.deepEqual(githubVenue.readChange(worktree, null, deadlineIn(10_000)), {
        outcome: "none",
        reason: `no open pull request has "feature" as its head, in ${JSON.stringify(worktree)}`,
      });
    });
  });
});

/** What `gh pr view --json state,headRefName` prints for a pull request. */
function viewed(state: string, headRefName = "fix-41"): Answer {
  return { stdout: `${JSON.stringify({ headRefName, state })}\n` };
}

/** Whether the nth call asked `gh` for pull request 41's state and head branch. */
function askedForPullRequest41(gh: Fake, nth: number): void {
  const args = gh.argumentsAt(nth);
  assert.deepEqual(args.slice(0, 3), ["pr", "view", "41"], `call ${nth} was ${JSON.stringify(args)}`);
  const fields = args[args.indexOf("--json") + 1]?.split(",") ?? [];
  assert.ok(fields.includes("state") && fields.includes("headRefName"), `call ${nth} asked for ${JSON.stringify(fields)}`);
}

test("#966: readChange names the asked pull request's head branch where the branch checked out has another pull request", async () => {
  await withRepository(async (worktree) => {
    await withFakeGh([pullRequestRow(), viewed("OPEN")], (gh) => {
      assert.deepEqual(githubVenue.readChange(worktree, "41", deadlineIn(10_000)), {
        outcome: "none",
        reason: `PR #41's head is "fix-41", and ${JSON.stringify(worktree)} has "feature" checked out`,
      });
      askedForPullRequest41(gh, 2);
    });
  });
});

test("#966: readChange names the asked pull request's head branch where the branch checked out has no pull request", async () => {
  await withRepository(async (worktree) => {
    await withFakeGh([{ stdout: "[]\n" }, viewed("OPEN")], (gh) => {
      assert.deepEqual(githubVenue.readChange(worktree, "41", deadlineIn(10_000)), {
        outcome: "none",
        reason: `PR #41's head is "fix-41", and ${JSON.stringify(worktree)} has "feature" checked out`,
      });
      askedForPullRequest41(gh, 2);
    });
  });
});

test("#966: readChange names the asked pull request's head branch on a detached HEAD", async () => {
  await withRepository(async (worktree, commit) => {
    git(worktree, "checkout", "--quiet", "--detach", commit);
    await withFakeGh([viewed("OPEN")], (gh) => {
      assert.deepEqual(githubVenue.readChange(worktree, "41", deadlineIn(10_000)), {
        outcome: "none",
        reason: `PR #41's head is "fix-41", and HEAD is detached in ${JSON.stringify(worktree)}`,
      });
      askedForPullRequest41(gh, 1);
    });
  });
});

test("#966: readChange says the asked pull request is merged or closed, where the branch checked out is not its head", async () => {
  for (const [state, said] of [["MERGED", "merged"], ["CLOSED", "closed"]] as const) {
    await withRepository(async (worktree) => {
      await withFakeGh([{ stdout: "[]\n" }, viewed(state)], () => {
        assert.deepEqual(githubVenue.readChange(worktree, "41", deadlineIn(10_000)), {
          outcome: "none",
          reason: `PR #41 is ${said}, and only an open pull request is reviewed`,
        });
      });
    });
  }
});

test("#966: readChange fails, with gh's reason, where the asked pull request could not be looked up", async () => {
  await withRepository(async (worktree) => {
    await withFakeGh([{ stdout: "[]\n" }, { stderr: "error connecting to api.github.com\n", status: 1 }], () => {
      assert.deepEqual(githubVenue.readChange(worktree, "41", deadlineIn(10_000)), {
        outcome: "failed",
        reason: "PR #41 could not be looked up: gh exited 1: error connecting to api.github.com",
      });
    });
  });
});

test("readChange is none where the key asked for is no pull request number, and asks nothing of GitHub", async () => {
  await withRepository(async (worktree) => {
    await withFakeGh([], (gh) => {
      assert.deepEqual(githubVenue.readChange(worktree, "/work/squiz", deadlineIn(10_000)), {
        outcome: "none",
        reason: `"/work/squiz" is not a pull request number`,
      });
      assert.equal(gh.calls(), 0);
    });
  });
});

test("readChange is none on a detached HEAD", async () => {
  await withRepository(async (worktree, commit) => {
    git(worktree, "checkout", "--quiet", "--detach", commit);
    await withFakeGh([], (gh) => {
      assert.deepEqual(githubVenue.readChange(worktree, null, deadlineIn(10_000)), {
        outcome: "none",
        reason: `HEAD is detached in ${JSON.stringify(worktree)}, so no pull request has it as its head`,
      });
      assert.equal(gh.calls(), 0, "nothing is asked of GitHub for a detached HEAD");
    });
  });
});

test("#781: readChange gives up on a git that hangs on the branch lookup at its deadline, and kills that git", async () => {
  await withRepository(async (worktree) => {
    await withFakeGh([], async (gh) => {
      const binaries = await mkdtemp(join(tmpdir(), "squiz-venue-git-"));
      const previous = process.env["PATH"];
      try {
        // The script execs into the sleep, so the pid it records is the one
        // the lookup started, and the one that must be gone afterwards.
        const recorded = join(binaries, "pid");
        standIn(binaries, "git", ["#!/bin/sh", `echo $$ > ${quote(recorded)}`, "exec sleep 10", ""].join("\n"));
        process.env["PATH"] = `${binaries}:${previous ?? ""}`;

        const began = Date.now();
        const lookup = githubVenue.readChange(worktree, null, deadlineIn(500));
        const took = Date.now() - began;

        assert.deepEqual(lookup, {
          outcome: "failed",
          reason: "the current branch could not be resolved: git ran out of the time it was given",
        });
        assert.ok(took < 3_000, `the lookup ran ${took}ms past a 500ms deadline`);
        assert.equal(gh.calls(), 0, "nothing is asked of GitHub for a branch that was never named");
        const pid = Number.parseInt(read(recorded), 10);
        assert.ok(pid > 0, "the hanging git never ran");
        assert.throws(() => process.kill(pid, 0), { code: "ESRCH" }, `the hung git ${pid} was left running`);
      } finally {
        process.env["PATH"] = previous;
        await rm(binaries, { recursive: true, force: true });
      }
    });
  });
});

test("readChange fails, with gh's reason, where the lookup could not be made", async () => {
  await withRepository(async (worktree) => {
    await withFakeGh([{ stderr: "HTTP 401: Bad credentials\n", status: 1 }], () => {
      assert.deepEqual(githubVenue.readChange(worktree, null, deadlineIn(10_000)), {
        outcome: "failed",
        reason: `the pull request for "feature" could not be looked up: gh exited 1: HTTP 401: Bad credentials`,
      });
    });
  });
});

test("readChange fails, with git's reason, where the branch could not be resolved", async () => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "squiz-venue-norepo-")));
  try {
    await withFakeGh([], () => {
      const lookup = githubVenue.readChange(directory, null, deadlineIn(10_000));
      assert.equal(lookup.outcome, "failed");
      assert.match(
        lookup.outcome === "failed" ? lookup.reason : "",
        /^the current branch could not be resolved: git exited 128: fatal: not a git repository/u,
      );
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("episodeDirectory is .squiz/<key>/ in the worktree for a pull request's number, names the pull request, is found before any change is read, and runs no gh", async () => {
  await withFakeGh([], (gh) => {
    assert.deepEqual(githubVenue.episodeDirectory("/work/squiz", "142"), {
      outcome: "found",
      directory: "/work/squiz/.squiz/142",
      named: { name: "PR #142", rerun: "squiz review 142", summaryAt: "on the pull request" },
    });
    assert.equal(gh.calls(), 0, "naming the directory asked GitHub something");
  });
});

test("episodeDirectory fails for every key that is no pull request's number, makes nothing, and runs no gh", async () => {
  await withRepository(async (worktree) => {
    await withFakeGh([], (gh) => {
      for (const key of ["abc", "../x", "../..", "0", "041", "-1", "1e3", "4.2", "", " 41", "41/", "/work/squiz", "9007199254740993"]) {
        assert.deepEqual(
          githubVenue.episodeDirectory(worktree, key),
          { outcome: "failed", reason: `${JSON.stringify(key)} is not a pull request number` },
          `the key ${JSON.stringify(key)} was given a directory`,
        );
      }
      assert.equal(gh.calls(), 0);
      assert.equal(existsSync(join(worktree, ".squiz")), false, "a key that names no episode made .squiz/");
    });
  });
});

test("provideCommits is ready with no alternates where the repository has both commits", async () => {
  await withRepository(async (worktree, commit) => {
    await withFakeGh([pullRequestRow({ headRefOid: commit, baseRefOid: commit })], (gh) => {
      const change = readFound(worktree);
      assert.deepEqual(githubVenue.provideCommits(change, deadlineIn(10_000)), { outcome: "ready", alternates: [] });
      assert.equal(gh.calls(), 1, "providing commits the repository has asks nothing of GitHub");
    });
  });
});

test("provideCommits fails, saying why, where a missing commit could not be fetched", async () => {
  await withRepository(async (worktree, commit) => {
    await withFakeGh([pullRequestRow({ headRefOid: HEAD, baseRefOid: commit })], () => {
      const provided = githubVenue.provideCommits(readFound(worktree), deadlineIn(10_000));
      assert.equal(provided.outcome, "failed");
      assert.match(
        provided.outcome === "failed" ? provided.reason : "",
        new RegExp(`^${HEAD} could not be fetched: git exited 128: fatal: 'origin' does not appear to be a git repository`, "u"),
      );
    });
  });
});

test("provideCommits fails on a commit that is not a full sha", () => {
  const provided = githubVenue.provideCommits({ ...foreign, head: "main" }, deadlineIn(10_000));
  assert.deepEqual(provided, { outcome: "failed", reason: `"main" is not a full commit name` });
});

test("listThreads lists the pull request's threads by the node id it was read with", async () => {
  await withRepository(async (worktree) => {
    const page = api(200, { data: { node: { reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } } });
    await withFakeGh([pullRequestRow(), page], (gh) => {
      const listed = githubVenue.listThreads(readFound(worktree), deadlineIn(10_000));
      assert.deepEqual(listed, { outcome: "listed", threads: [] });
      assert.equal(JSON.parse(gh.stdinAt(2)).variables.pullRequest, NODE_ID);
      assert.equal(gh.calls(), 2, "a change read here carries its node id, so none is looked up");
    });
  });
});

test("listThreads looks the node id up for a change it did not read", async () => {
  const page = api(200, { data: { node: { reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } } });
  await withFakeGh([api(200, { node_id: NODE_ID }), page], (gh) => {
    assert.deepEqual(githubVenue.listThreads(foreign, deadlineIn(10_000)), { outcome: "listed", threads: [] });
    assert.ok(gh.argumentsAt(1).includes("repos/{owner}/{repo}/pulls/142"));
    assert.equal(JSON.parse(gh.stdinAt(2)).variables.pullRequest, NODE_ID);
  });
});

test("listThreads fails, with gh's reason, where the threads could not be listed", async () => {
  await withRepository(async (worktree) => {
    await withFakeGh([pullRequestRow(), { stderr: "connection reset\n", status: 1 }], () => {
      assert.deepEqual(githubVenue.listThreads(readFound(worktree), deadlineIn(10_000)), {
        outcome: "failed",
        reason: "gh exited 1: connection reset",
      });
    });
  });
});

test("listThreads fails where GitHub's answer is not a list of threads", async () => {
  await withRepository(async (worktree) => {
    await withFakeGh([pullRequestRow(), api(200, { data: { node: null } })], () => {
      const listed = githubVenue.listThreads(readFound(worktree), deadlineIn(10_000));
      assert.equal(listed.outcome, "failed");
      assert.notEqual(listed.outcome === "failed" ? listed.reason : "", "");
    });
  });
});

test("listThreads fails, with the reason, where the node id of a change it did not read could not be found", async () => {
  await withFakeGh([apiError(404, { message: "Not Found" }, "Not Found")], () => {
    assert.deepEqual(githubVenue.listThreads(foreign, deadlineIn(10_000)), {
      outcome: "failed",
      reason: "gh exited 1 on HTTP 404: gh: Not Found (HTTP 404)",
    });
  });
});

/** GraphQL's answer for the issues pull request 142 closes, in the repository `jacygao/squiz`. */
function closing(nodes: readonly unknown[]): Answer {
  return api(200, { data: { node: { repository: { nameWithOwner: "jacygao/squiz" }, closingIssuesReferences: { nodes } } } });
}

function issue(number: number, body: string, repository = "jacygao/squiz"): unknown {
  return { number, title: `Issue ${number}`, body, repository: { nameWithOwner: repository } };
}

test("closingIssues hands each issue the pull request closes with its acceptance criteria, naming one in another repository by that repository", async () => {
  await withRepository(async (worktree) => {
    const answer = closing([
      issue(980, "## Purpose\n\nWhy.\n\n## Acceptance criteria\n\n- [ ] One.\n- [ ] Two.\n\n## Reference\n\nWhere."),
      issue(7, "## Acceptance criteria\n\n- [ ] Elsewhere.", "acme/design"),
    ]);
    await withFakeGh([pullRequestRow(), answer], (gh) => {
      assert.deepEqual(githubVenue.closingIssues(readFound(worktree), deadlineIn(10_000)), {
        outcome: "read",
        issues: [
          { reference: "#980", title: "Issue 980", criteria: "- [ ] One.\n- [ ] Two." },
          { reference: "acme/design#7", title: "Issue 7", criteria: "- [ ] Elsewhere." },
        ],
      });
      const sent = JSON.parse(gh.stdinAt(2));
      assert.match(sent.query, /closingIssuesReferences/u);
      assert.equal(sent.variables.pullRequest, NODE_ID);
      assert.equal(gh.calls(), 2);
    });
  });
});

test("closingIssues leaves out an issue with no acceptance criteria, an empty section, and one GitHub would not show", async () => {
  await withRepository(async (worktree) => {
    const answer = closing([
      issue(1, "## What should happen\n\nIt works."),
      issue(2, "## Acceptance criteria\n\n## Reference\n\nNothing above."),
      null,
      issue(3, ""),
    ]);
    await withFakeGh([pullRequestRow(), answer], () => {
      assert.deepEqual(githubVenue.closingIssues(readFound(worktree), deadlineIn(10_000)), { outcome: "read", issues: [] });
    });
  });
});

test("closingIssues reads the section to the next heading of its level or above, past a deeper one and past a heading inside a fence", async () => {
  await withRepository(async (worktree) => {
    const body = [
      "## Purpose",
      "",
      "## acceptance criteria:",
      "",
      "- [ ] The output reads:",
      "",
      "```",
      "## Not a heading",
      "```",
      "",
      "### Edge cases",
      "",
      "- [ ] Empty input.",
      "",
      "# Reference",
      "",
      "Where.",
    ].join("\r\n");
    await withFakeGh([pullRequestRow(), closing([issue(5, body)])], () => {
      const read = githubVenue.closingIssues(readFound(worktree), deadlineIn(10_000));
      assert.deepEqual(read, {
        outcome: "read",
        issues: [
          {
            reference: "#5",
            title: "Issue 5",
            criteria: "- [ ] The output reads:\n\n```\n## Not a heading\n```\n\n### Edge cases\n\n- [ ] Empty input.",
          },
        ],
      });
    });
  });
});

test("closingIssues reads a section under an underlined heading, and ends one at an underlined heading of its level", async () => {
  await withRepository(async (worktree) => {
    const opened = "Purpose\n=======\n\nWhy.\n\nAcceptance criteria\n-------------------\n\n- [ ] It works.\n\nReference\n---\n\nWhere.";
    const closed = "## Acceptance criteria\n\n- [ ] It works.\n\nBackground\n---\n\nUnrelated text.";
    await withFakeGh([pullRequestRow(), closing([issue(1, opened), issue(2, closed)])], () => {
      const read = githubVenue.closingIssues(readFound(worktree), deadlineIn(10_000));
      assert.deepEqual(read, {
        outcome: "read",
        issues: [
          { reference: "#1", title: "Issue 1", criteria: "- [ ] It works." },
          { reference: "#2", title: "Issue 2", criteria: "- [ ] It works." },
        ],
      });
    });
  });
});

test("closingIssues names an underlined heading by every line it underlines, and ends a section at all of them", async () => {
  await withRepository(async (worktree) => {
    const example = "## Purpose\n\nExample of\nAcceptance criteria\n---\n\n- [ ] Example only.\n\n## Acceptance criteria\n\n- [ ] The real one.";
    const ended = "## Acceptance criteria\n\n- [ ] It works.\n\nThe background\nof this\n---\n\nUnrelated text.";
    await withFakeGh([pullRequestRow(), closing([issue(1, example), issue(2, ended)])], () => {
      const read = githubVenue.closingIssues(readFound(worktree), deadlineIn(10_000));
      assert.deepEqual(read, {
        outcome: "read",
        issues: [
          { reference: "#1", title: "Issue 1", criteria: "- [ ] The real one." },
          { reference: "#2", title: "Issue 2", criteria: "- [ ] It works." },
        ],
      });
    });
  });
});

test("closingIssues reads a line of backticks with a backtick after them as text, not as a fence", async () => {
  await withRepository(async (worktree) => {
    const body = "```example```\n\n## Acceptance criteria\n\n- [ ] It works.";
    await withFakeGh([pullRequestRow(), closing([issue(1, body)])], () => {
      const read = githubVenue.closingIssues(readFound(worktree), deadlineIn(10_000));
      assert.deepEqual(read, { outcome: "read", issues: [{ reference: "#1", title: "Issue 1", criteria: "- [ ] It works." }] });
    });
  });
});

test("closingIssues reads nothing inside an HTML comment, as a heading or as a criterion", async () => {
  await withRepository(async (worktree) => {
    const body = "<!--\n## Acceptance criteria\n- [ ] Template example only.\n-->\n\n## Acceptance criteria\n\n- [ ] The real one. <!-- a note -->\n<!-- One check a line. -->\n- [ ] Another.";
    await withFakeGh([pullRequestRow(), closing([issue(1, body)])], () => {
      const read = githubVenue.closingIssues(readFound(worktree), deadlineIn(10_000));
      assert.deepEqual(read, { outcome: "read", issues: [{ reference: "#1", title: "Issue 1", criteria: "- [ ] The real one.\n- [ ] Another." }] });
    });
  });
});

test("closingIssues keeps a comment opener that is code, or that nothing closes", async () => {
  await withRepository(async (worktree) => {
    const body = "The parser recognizes `<!--` as an opener.\n\n## Acceptance criteria\n\n- [ ] Keep `<!-- x -->` as written.\n- [ ] A bare <!-- stays too.\n- [ ] Preserve all input.";
    await withFakeGh([pullRequestRow(), closing([issue(1, body)])], () => {
      const read = githubVenue.closingIssues(readFound(worktree), deadlineIn(10_000));
      assert.deepEqual(read, {
        outcome: "read",
        issues: [{ reference: "#1", title: "Issue 1", criteria: "- [ ] Keep `<!-- x -->` as written.\n- [ ] A bare <!-- stays too.\n- [ ] Preserve all input." }],
      });
    });
  });
});

test("closingIssues keeps a comment inside a code span that a run of backticks delimits", async () => {
  await withRepository(async (worktree) => {
    const body = "## Acceptance criteria\n\n- [ ] Preserve ``<!-- keep --> ` `` verbatim.";
    await withFakeGh([pullRequestRow(), closing([issue(1, body)])], () => {
      const read = githubVenue.closingIssues(readFound(worktree), deadlineIn(10_000));
      assert.deepEqual(read, { outcome: "read", issues: [{ reference: "#1", title: "Issue 1", criteria: "- [ ] Preserve ``<!-- keep --> ` `` verbatim." }] });
    });
  });
});

test("closingIssues keeps a comment inside a code span that crosses a line", async () => {
  await withRepository(async (worktree) => {
    const body = "## Acceptance criteria\n\n- [ ] Preserve `<!-- keep -->\nmarker` verbatim.";
    await withFakeGh([pullRequestRow(), closing([issue(1, body)])], () => {
      const read = githubVenue.closingIssues(readFound(worktree), deadlineIn(10_000));
      assert.deepEqual(read, { outcome: "read", issues: [{ reference: "#1", title: "Issue 1", criteria: "- [ ] Preserve `<!-- keep -->\nmarker` verbatim." }] });
    });
  });
});

test("closingIssues reads nothing inside a comment opened mid-line and closed on a later line", async () => {
  await withRepository(async (worktree) => {
    const body = "## Acceptance criteria\n\nVisible requirement. <!--\nHidden template guidance.\n-->";
    await withFakeGh([pullRequestRow(), closing([issue(1, body)])], () => {
      const read = githubVenue.closingIssues(readFound(worktree), deadlineIn(10_000));
      assert.deepEqual(read, { outcome: "read", issues: [{ reference: "#1", title: "Issue 1", criteria: "Visible requirement." }] });
    });
  });
});

test("closingIssues ends a paragraph at a comment block, so an underlined heading after one is named by its own lines", async () => {
  await withRepository(async (worktree) => {
    const opened = "Example prose\n<!-- template guidance -->\nAcceptance criteria\n---\n\n- [ ] It works.";
    const ended = "## Acceptance criteria\n\nIt works.\n<!-- template guidance -->\nBackground\n---\n\nUnrelated text.";
    await withFakeGh([pullRequestRow(), closing([issue(1, opened), issue(2, ended)])], () => {
      const read = githubVenue.closingIssues(readFound(worktree), deadlineIn(10_000));
      assert.deepEqual(read, {
        outcome: "read",
        issues: [
          { reference: "#1", title: "Issue 1", criteria: "- [ ] It works." },
          { reference: "#2", title: "Issue 2", criteria: "It works." },
        ],
      });
    });
  });
});

test("closingIssues keeps a comment in an indented code block, and strips one from lines indented under a paragraph or a list item", async () => {
  await withRepository(async (worktree) => {
    const code = "## Acceptance criteria\n\nThe generated HTML must be exactly:\n\n    <!-- keep -->\n\n- [ ] Preserve all input.";
    const continued = "## Acceptance criteria\n\nIt works\n    everywhere. <!-- note -->\n\n- [ ] One.\n\n    Still one. <!-- note -->\n- [ ] Two.";
    await withFakeGh([pullRequestRow(), closing([issue(1, code), issue(2, continued)])], () => {
      const read = githubVenue.closingIssues(readFound(worktree), deadlineIn(10_000));
      assert.deepEqual(read, {
        outcome: "read",
        issues: [
          { reference: "#1", title: "Issue 1", criteria: "The generated HTML must be exactly:\n\n    <!-- keep -->\n\n- [ ] Preserve all input." },
          { reference: "#2", title: "Issue 2", criteria: "It works\n    everywhere.\n\n- [ ] One.\n\n    Still one.\n- [ ] Two." },
        ],
      });
    });
  });
});

test("closingIssues reads an indented code line as code, so a rule under it underlines no heading", async () => {
  await withRepository(async (worktree) => {
    const body = "## Example\n\n    Acceptance criteria\n---\n\nExample only.\n\n## Acceptance criteria\n\nThe real requirement.";
    await withFakeGh([pullRequestRow(), closing([issue(1, body)])], () => {
      const read = githubVenue.closingIssues(readFound(worktree), deadlineIn(10_000));
      assert.deepEqual(read, { outcome: "read", issues: [{ reference: "#1", title: "Issue 1", criteria: "The real requirement." }] });
    });
  });
});

test("closingIssues measures indentation in columns, so a heading after a tab is code", async () => {
  await withRepository(async (worktree) => {
    const body = "\t## Acceptance criteria\n\nExample only.\n\n## Acceptance criteria\n\nThe real requirement.";
    await withFakeGh([pullRequestRow(), closing([issue(1, body)])], () => {
      const read = githubVenue.closingIssues(readFound(worktree), deadlineIn(10_000));
      assert.deepEqual(read, { outcome: "read", issues: [{ reference: "#1", title: "Issue 1", criteria: "The real requirement." }] });
    });
  });
});

test("closingIssues does not close a fence on a line that opens one with an info string", async () => {
  await withRepository(async (worktree) => {
    const body = "## Example\n\n~~~\n~~~markdown\n## Acceptance criteria\n- [ ] Example only.\n~~~\n\n## Acceptance criteria\n\n- [ ] The real one.";
    await withFakeGh([pullRequestRow(), closing([issue(1, body)])], () => {
      const read = githubVenue.closingIssues(readFound(worktree), deadlineIn(10_000));
      assert.deepEqual(read, { outcome: "read", issues: [{ reference: "#1", title: "Issue 1", criteria: "- [ ] The real one." }] });
    });
  });
});

test("closingIssues fails, with the reason, where GitHub could not be asked or refused part of the answer", async () => {
  await withRepository(async (worktree) => {
    await withFakeGh([pullRequestRow(), { stderr: "connection reset\n", status: 1 }], () => {
      assert.deepEqual(githubVenue.closingIssues(readFound(worktree), deadlineIn(10_000)), {
        outcome: "failed",
        reason: "gh exited 1: connection reset",
      });
    });
    const refused = api(200, {
      data: { node: { repository: { nameWithOwner: "jacygao/squiz" }, closingIssuesReferences: { nodes: [null] } } },
      errors: [{ type: "FORBIDDEN", message: "Resource not accessible by integration" }],
    });
    await withFakeGh([pullRequestRow(), refused], () => {
      const read = githubVenue.closingIssues(readFound(worktree), deadlineIn(10_000));
      assert.deepEqual(read, {
        outcome: "failed",
        reason: "GitHub reported a GraphQL error: Resource not accessible by integration",
      });
    });
    await withFakeGh([pullRequestRow(), api(200, { data: { node: null } })], () => {
      const read = githubVenue.closingIssues(readFound(worktree), deadlineIn(10_000));
      assert.equal(read.outcome, "failed");
    });
  });
});

const created = {
  id: 3993908108,
  node_id: "PRRC_kwDOUEd2qM7uDjOM",
  html_url: "https://github.com/jacygao/squiz/pull/142#discussion_r3993908108",
};
const threadFound = api(200, {
  data: {
    node: {
      pullRequest: {
        reviewThreads: {
          pageInfo: { hasNextPage: false, endCursor: "x" },
          nodes: [{ id: "PRRT_kwDOUEd2qM6hqHeq", comments: { nodes: [{ databaseId: 3993908108 }] } }],
        },
      },
    },
  },
});

test("openThread posts on the pull request's head, on the line asked for", async () => {
  await withFakeGh([api(201, created), threadFound], (gh) => {
    const posted = githubVenue.openThread(foreign, { path: "a.ts", line: 7, side: "RIGHT" }, "the finding", deadlineIn(10_000));
    assert.deepEqual(posted, {
      outcome: "posted",
      threadId: "PRRT_kwDOUEd2qM6hqHeq",
      commentId: "3993908108",
      url: created.html_url,
    });
    assert.ok(gh.argumentsAt(1).includes("repos/{owner}/{repo}/pulls/142/comments"));
    assert.deepEqual(JSON.parse(gh.stdinAt(1)), { body: "the finding", commit_id: HEAD, path: "a.ts", line: 7, side: "RIGHT" });
  });
});

test("openThread returns a comment whose thread could not be read back as posted-without-thread-id, with a string comment id", async () => {
  const noThread = api(200, {
    data: { node: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false, endCursor: "x" }, nodes: [] } } } },
  });
  await withFakeGh([api(201, created), noThread], () => {
    assert.deepEqual(githubVenue.openThread(foreign, { path: "a.ts", line: 7, side: "RIGHT" }, "the finding", deadlineIn(10_000)), {
      outcome: "posted-without-thread-id",
      reason: "GitHub listed no thread that this comment opened",
      commentId: "3993908108",
      url: created.html_url,
    });
  });
});

test("openThread returns a refused anchor as anchor-refused, with GitHub's reason", async () => {
  const refused = apiError(
    422,
    { message: "Validation Failed", errors: [{ field: "pull_request_review_thread.line", message: "could not be resolved" }] },
    "Validation Failed",
  );
  await withFakeGh([refused], () => {
    assert.deepEqual(githubVenue.openThread(foreign, { path: "a.ts", line: 7, side: "RIGHT" }, "the finding", deadlineIn(10_000)), {
      outcome: "anchor-refused",
      reason: "GitHub would not anchor a comment to a.ts:7: line could not be resolved",
    });
  });
});

test("openFileThread posts on the file as a whole", async () => {
  await withFakeGh([api(201, created), threadFound], (gh) => {
    const posted = githubVenue.openFileThread(foreign, "a.ts", "the finding", deadlineIn(10_000));
    assert.equal(posted.outcome, "posted");
    assert.deepEqual(JSON.parse(gh.stdinAt(1)), { body: "the finding", commit_id: HEAD, path: "a.ts", subject_type: "file" });
  });
});

test("openFileThread fails, with gh's reason, where GitHub could not be reached", async () => {
  await withFakeGh([{ stderr: "connection reset\n", status: 1 }], () => {
    assert.deepEqual(githubVenue.openFileThread(foreign, "a.ts", "the finding", deadlineIn(10_000)), {
      outcome: "failed",
      reason: "gh exited 1: connection reset",
    });
  });
});

const resolvedAs = (field: string, isResolved: boolean): Answer => api(200, { data: { [field]: { thread: { isResolved } } } });

test("reply, resolve and reopen act on the thread their id names", async () => {
  await withFakeGh(
    [api(200, { data: { addPullRequestReviewThreadReply: { comment: { databaseId: 1 } } } }), resolvedAs("resolveReviewThread", true), resolvedAs("unresolveReviewThread", false)],
    (gh) => {
      const until = deadlineIn(10_000);
      assert.deepEqual(githubVenue.reply("PRRT_a", "fixed", until), { outcome: "acted" });
      assert.deepEqual(githubVenue.resolve("PRRT_a", until), { outcome: "acted" });
      assert.deepEqual(githubVenue.reopen("PRRT_a", until), { outcome: "acted" });
      for (const nth of [1, 2, 3]) assert.equal(JSON.parse(gh.stdinAt(nth)).variables.threadId, "PRRT_a");
      assert.equal(JSON.parse(gh.stdinAt(1)).variables.body, "fixed");
    },
  );
});

test("#913: a reply to a G id goes to GitHub as a review thread's id, and GitHub's refusal is the reason", async () => {
  const unknown = api(200, {
    data: { addPullRequestReviewThreadReply: null },
    errors: [{ type: "NOT_FOUND", path: ["addPullRequestReviewThreadReply"], message: "Could not resolve to a node with the global id of 'G1'" }],
  });
  await withFakeGh([unknown], (gh) => {
    const replied = githubVenue.reply("G1", "fixed", deadlineIn(10_000));
    assert.deepEqual(replied, { outcome: "failed", reason: "GitHub reported a GraphQL error: Could not resolve to a node with the global id of 'G1'" });
    assert.equal(gh.calls(), 1, "a G id was looked up as a thread of conversation comments");
    assert.match(JSON.parse(gh.stdinAt(1)).query, /addPullRequestReviewThreadReply/u);
  });
});

test("reply, resolve and reopen fail, each with its reason", async () => {
  await withFakeGh(
    [{ stderr: "connection reset\n", status: 1 }, resolvedAs("resolveReviewThread", false), resolvedAs("unresolveReviewThread", true)],
    () => {
      const until = deadlineIn(10_000);
      assert.deepEqual(githubVenue.reply("PRRT_a", "fixed", until), { outcome: "failed", reason: "gh exited 1: connection reset" });
      const resolved = githubVenue.resolve("PRRT_a", until);
      assert.equal(resolved.outcome, "failed");
      assert.match(resolved.outcome === "failed" ? resolved.reason : "", /^GitHub did not report the thread resolved: /u);
      const reopened = githubVenue.reopen("PRRT_a", until);
      assert.match(reopened.outcome === "failed" ? reopened.reason : "", /^GitHub did not report the thread open: /u);
    },
  );
});

test("postSummary and postFailure post an issue-level comment on the pull request", async () => {
  await withFakeGh([api(201, { id: 1 }), api(201, { id: 2 })], (gh) => {
    const until = deadlineIn(10_000);
    assert.deepEqual(githubVenue.postSummary(foreign, "the summary", until), { outcome: "posted" });
    assert.deepEqual(githubVenue.postFailure(foreign, "the failure", until), { outcome: "posted" });
    for (const nth of [1, 2]) assert.ok(gh.argumentsAt(nth).includes("repos/{owner}/{repo}/issues/142/comments"));
    assert.deepEqual(JSON.parse(gh.stdinAt(1)), { body: "the summary" });
    assert.deepEqual(JSON.parse(gh.stdinAt(2)), { body: "the failure" });
  });
});

test("postSummary and postFailure fail, each naming what was not posted", async () => {
  await withFakeGh([api(302, {}), api(302, {})], () => {
    const until = deadlineIn(10_000);
    assert.deepEqual(githubVenue.postSummary(foreign, "the summary", until), {
      outcome: "failed",
      reason: "gh answered HTTP 302 without posting the summary",
    });
    assert.deepEqual(githubVenue.postFailure(foreign, "the failure", until), {
      outcome: "failed",
      reason: "gh answered HTTP 302 without posting the failure",
    });
  });
});

test("a member whose key is no pull request number fails, and asks nothing of GitHub", async () => {
  const unnumbered: Change = { ...foreign, key: "/work/squiz" };
  await withFakeGh([], (gh) => {
    const until = deadlineIn(10_000);
    const reason = `"/work/squiz" is not a pull request number`;
    assert.deepEqual(githubVenue.listThreads(unnumbered, until), { outcome: "failed", reason });
    assert.deepEqual(githubVenue.closingIssues(unnumbered, until), { outcome: "failed", reason });
    assert.deepEqual(githubVenue.openThread(unnumbered, { path: "a.ts", line: 1, side: "RIGHT" }, "x", until), { outcome: "failed", reason });
    assert.deepEqual(githubVenue.openFileThread(unnumbered, "a.ts", "x", until), { outcome: "failed", reason });
    assert.deepEqual(githubVenue.postSummary(unnumbered, "x", until), { outcome: "failed", reason });
    assert.deepEqual(githubVenue.postFailure(unnumbered, "x", until), { outcome: "failed", reason });
    assert.equal(gh.calls(), 0);
  });
});

test("no member makes a call once its deadline has nothing left, and each fails saying so", async () => {
  await withRepository(async (worktree) => {
    await withFakeGh([], (gh) => {
      const spent = deadlineIn(0);
      const anchor = { path: "a.ts", line: 1, side: "RIGHT" } as const;
      const outcomes = {
        readChange: githubVenue.readChange(worktree, null, spent),
        provideCommits: githubVenue.provideCommits(foreign, spent),
        listThreads: githubVenue.listThreads(foreign, spent),
        closingIssues: githubVenue.closingIssues(foreign, spent),
        openThread: githubVenue.openThread(foreign, anchor, "x", spent),
        openFileThread: githubVenue.openFileThread(foreign, "a.ts", "x", spent),
        reply: githubVenue.reply("PRRT_a", "x", spent),
        resolve: githubVenue.resolve("PRRT_a", spent),
        reopen: githubVenue.reopen("PRRT_a", spent),
        postSummary: githubVenue.postSummary(foreign, "x", spent),
        postFailure: githubVenue.postFailure(foreign, "x", spent),
      };
      for (const [member, outcome] of Object.entries(outcomes)) {
        assert.equal(outcome.outcome, "failed", `${member} answered ${JSON.stringify(outcome)}`);
        const reason = "reason" in outcome ? outcome.reason : "";
        assert.match(reason, /ran out/u, `${member} gave ${JSON.stringify(reason)}`);
      }
      assert.equal(gh.calls(), 0);
    });
  });
});
