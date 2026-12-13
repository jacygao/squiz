/**
 * The GitHub venue: the change is an open pull request at its head commit, and
 * the record is the review threads and comments on it.
 *
 * It is the only venue that runs `gh`. A change it reads carries the worktree
 * it was read in and the pull request's node id beside the contract's fields.
 * A change it did not read is taken to be the pull request its key numbers, in
 * the worktree this process runs in.
 */

import { join } from "node:path";

import { currentBranch } from "../../hook/branch.ts";
import type { Deadline } from "../../reviewers/deadline.ts";
import { fetchCommits, runGit } from "../../worktree/git.ts";
import { readClosingIssues } from "./closing-issues.ts";
import type { Change, ChangeLookup, ChangeName, Failed, ThreadPosting, Venue } from "../venue.ts";
import type { GhCall } from "./gh.ts";
import { postFileThread, postThread, type ThreadPosting as GitHubThreadPosting } from "./post-thread.ts";
import { findPullRequestForBranch, findPullRequestNodeId, pullRequestEnd, pullRequestHead, type PullRequest } from "./pull-request.ts";
import { postIssueComment, postSummary } from "./summary.ts";
import { reopenThread, replyInThread, resolveThread } from "./thread-actions.ts";
import { listReviewThreads } from "./threads.ts";

/** A change this venue read, with what it read it from. */
type PullRequestChange = Change & {
  readonly worktree: string;
  /** The `PR_` node id the threads are listed by. */
  readonly nodeId: string;
};

// How a pull request number is spelled as a key, and the only spelling read as one.
const NUMBER_KEY = /^[1-9][0-9]*$/u;

// Every process that names an episode keeps it here, so all of them find it.
const EPISODES = ".squiz";

// A full object name, SHA-1 or SHA-256. Anything else may name a branch that
// moves, or reach git as an option.
const FULL_COMMIT_NAME = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;

/**
 * The paragraph after the open threads, for pull request `number` checked out
 * in `worktree`.
 *
 * The reply runs in `worktree` because a note can reach a session working in
 * another one, and `squiz reply` reads the pull request of the directory it
 * runs in before it replies.
 */
export function followUpFor(number: number, worktree: string): string {
  const quoted = `'${worktree.replaceAll("'", `'\\''`)}'`;
  return [
    `Fix what applies in ${worktree}, and reply on each thread with`,
    `\`(cd ${quoted} && squiz reply <id> <text>)\` to say what you changed or why`,
    `you disagree. Commit and push what you changed, then run \`squiz review ${number}\` again.`,
  ].join("\n");
}

/** The one line `squiz review` prints for a draft. */
export function draftLine(number: number): string {
  return `PR #${number} is a draft. Squiz reviews it once it is marked ready for review, so there is nothing to wait for.`;
}

export const githubVenue: Venue = {
  // The pull request names its own base.
  recordStart: () => ({ outcome: "done" }),
  // The pull request carries its own description.
  recordPrompt: () => ({ outcome: "done" }),
  readChange,
  episodeDirectory(worktree, key) {
    const number = numberIn(key);
    if (typeof number !== "number") return number;
    return { outcome: "found", directory: join(worktree, EPISODES, key), named: namedFor(number) };
  },
  changeEnded(worktree, key, until) {
    const number = numberIn(key);
    if (typeof number !== "number") return number;
    return pullRequestEnd(number, { directory: worktree, until });
  },
  provideCommits,
  listThreads(change, until) {
    const number = numberIn(change.key);
    if (typeof number !== "number") return number;
    const call = { directory: worktreeOf(change), until };
    const nodeId = nodeIdOf(change, number, call);
    if (typeof nodeId !== "string") return nodeId;
    const listed = listReviewThreads(nodeId, call);
    if (listed.outcome !== "listed") return failed(listed.reason);
    return { outcome: "listed", threads: listed.threads };
  },
  closingIssues(change, until) {
    const number = numberIn(change.key);
    if (typeof number !== "number") return number;
    const call = { directory: worktreeOf(change), until };
    const nodeId = nodeIdOf(change, number, call);
    if (typeof nodeId !== "string") return nodeId;
    return readClosingIssues(nodeId, call);
  },
  openThread(change, anchor, body, until) {
    const number = numberIn(change.key);
    if (typeof number !== "number") return number;
    return posting(
      postThread({ pullRequest: number, headSha: change.head, body, anchor }, { directory: worktreeOf(change), until }),
    );
  },
  openFileThread(change, path, body, until) {
    const number = numberIn(change.key);
    if (typeof number !== "number") return number;
    return posting(
      postFileThread({ pullRequest: number, headSha: change.head, body, path }, { directory: worktreeOf(change), until }),
    );
  },
  // A review thread's node id names its repository, so these run wherever
  // squiz does.
  reply: (threadId, body, until) => replyInThread(threadId, body, { directory: process.cwd(), until }),
  resolve: (threadId, until) => resolveThread(threadId, { directory: process.cwd(), until }),
  reopen: (threadId, until) => reopenThread(threadId, { directory: process.cwd(), until }),
  postSummary(change, body, until) {
    const number = numberIn(change.key);
    if (typeof number !== "number") return number;
    return postSummary(number, body, { directory: worktreeOf(change), until });
  },
  postFailure(change, body, until) {
    const number = numberIn(change.key);
    if (typeof number !== "number") return number;
    return postIssueComment(number, body, { directory: worktreeOf(change), until }, "the failure");
  },
};

/** The `PR_` node id of the change's pull request: the one it was read with, or one looked up by its number. */
function nodeIdOf(change: Change, number: number, call: GhCall): string | Failed {
  if ("nodeId" in change && typeof change.nodeId === "string") return change.nodeId;
  const found = findPullRequestNodeId(number, call);
  return found.outcome === "found" ? found.nodeId : found;
}


/**
 * The open pull request whose head is the branch `worktree` has checked out,
 * and the one `asked` names where a key was given.
 *
 * Where it is not, the asked pull request is looked up by its number, so the
 * reason names the branch it would be reviewed on.
 */
function readChange(worktree: string, asked: string | null, until: Deadline): ChangeLookup {
  let number: number | null = null;
  if (asked !== null) {
    const parsed = numberIn(asked);
    if (typeof parsed !== "number") return none(parsed.reason);
    number = parsed;
  }
  const where = JSON.stringify(worktree);
  const branch = currentBranch(worktree, until);
  if (branch.outcome === "failed") return failed(`the current branch could not be resolved: ${branch.reason}`);
  if (branch.outcome === "detached") {
    if (number !== null) return notCheckedOut(number, `HEAD is detached in ${where}`, worktree, until);
    return none(`HEAD is detached in ${where}, so no pull request has it as its head`);
  }

  const named = JSON.stringify(branch.name);
  const found = findPullRequestForBranch(branch.name, { directory: worktree, until });
  if (found.outcome === "failed") return failed(`the pull request for ${named} could not be looked up: ${found.reason}`);
  if (number !== null && (found.outcome === "none" || found.number !== number)) {
    return notCheckedOut(number, `${where} has ${named} checked out`, worktree, until);
  }
  if (found.outcome === "none") return none(`no open pull request has ${named} as its head, in ${where}`);
  if (found.draft) return { outcome: "held", line: draftLine(found.number) };
  const change = changeOf(found, worktree);
  const unreported = unreportedPush(worktree, change.head, until);
  if (typeof unreported === "object") return failed(`whether ${change.name}'s head has this worktree's push could not be told: ${unreported.reason}`);
  return { outcome: "found", change: unreported === undefined ? change : { ...change, unreported } };
}

/** Why pull request `number` cannot be reviewed in `worktree`, whose checkout `checkedOut` describes. */
function notCheckedOut(number: number, checkedOut: string, worktree: string, until: Deadline): ChangeLookup {
  const head = pullRequestHead(number, { directory: worktree, until });
  if (head.outcome === "failed") return failed(`PR #${number} could not be looked up: ${head.reason}`);
  if (head.outcome === "ended") return none(`PR #${number} is ${head.how}, and only an open pull request is reviewed`);
  return none(`PR #${number}'s head is ${JSON.stringify(head.headRef)}, and ${checkedOut}`);
}

/**
 * The commit `@{push}` names, where the head GitHub `reported` does not contain
 * it. The remote-tracking ref moves when a push lands, before GitHub reports it.
 *
 * Commits not yet pushed leave `@{push}` where it was, so they are not
 * unreported. Neither is a push the reported head contains, nor a reported head
 * this repository lacks, which someone else pushed, nor any head of a branch
 * with no push destination. A git that does not answer fails, because reading
 * it as no push would let the head from before one through.
 */
function unreportedPush(worktree: string, reported: string, until: Deadline): string | undefined | Failed {
  if (!FULL_COMMIT_NAME.test(reported)) return undefined;
  const commit = pushedCommit(worktree, until);
  if (typeof commit === "object") return commit;
  if (commit === undefined) return undefined;
  if (commit === reported) return undefined;
  const present = hasCommit(worktree, reported, until);
  if (!present.known) return failed(present.reason);
  if (!present.has) return undefined;
  const contained = runGit(worktree, ["merge-base", "--is-ancestor", commit, reported], { until, answers: [0, 1] });
  if (!contained.ran) return failed(contained.reason);
  return contained.status === 0 ? undefined : commit;
}

/**
 * The commit `@{push}` names, or `undefined` where HEAD is on no branch, the
 * branch has no push destination, or the destination has no remote-tracking
 * ref here.
 *
 * `@{push}` itself is not asked for: git 2.25 dies where there is none, as it
 * does where it cannot read the repository, and says which in words a locale
 * translates. The push ref `for-each-ref` names is empty in exactly those cases.
 */
function pushedCommit(worktree: string, until: Deadline): string | undefined | Failed {
  const branch = runGit(worktree, ["symbolic-ref", "--quiet", "HEAD"], { until, answers: [0, 1] });
  if (!branch.ran) return failed(branch.reason);
  if (branch.status !== 0) return undefined;
  const destination = runGit(worktree, ["for-each-ref", "--format=%(push)", "--", branch.stdout.trim()], { until });
  if (!destination.ran) return failed(destination.reason);
  const ref = destination.stdout.trim();
  if (ref === "") return undefined;
  const pushed = runGit(worktree, ["rev-parse", "--quiet", "--verify", `${ref}^{commit}`], { until, answers: [0, 1] });
  if (!pushed.ran) return failed(pushed.reason);
  return pushed.status === 0 ? pushed.stdout.trim() : undefined;
}

function namedFor(number: number): ChangeName {
  return { name: `PR #${number}`, rerun: `squiz review ${number}`, summaryAt: "on the pull request" };
}

function changeOf(pullRequest: PullRequest, worktree: string): PullRequestChange {
  const { number } = pullRequest;
  return {
    key: String(number),
    ...namedFor(number),
    followUp: followUpFor(number, worktree),
    base: pullRequest.baseSha,
    head: pullRequest.headSha,
    description: pullRequest.description,
    worktree,
    nodeId: pullRequest.nodeId,
  };
}

/**
 * Fetch from `origin` whichever of the base and the head the repository lacks,
 * in one fetch that writes no ref and leaves `FETCH_HEAD` as it was, and check
 * that each arrived.
 */
function provideCommits(
  change: Change,
  until: Deadline,
): { readonly outcome: "ready"; readonly alternates: readonly string[] } | Failed {
  for (const name of [change.head, change.base]) {
    if (!FULL_COMMIT_NAME.test(name)) return failed(`${JSON.stringify(name)} is not a full commit name`);
  }
  const worktree = worktreeOf(change);
  const missing: string[] = [];
  for (const name of new Set([change.head, change.base])) {
    const present = hasCommit(worktree, name, until);
    if (!present.known) return failed(`whether ${name} is here could not be told: ${present.reason}`);
    if (!present.has) missing.push(name);
  }
  if (missing.length === 0) return { outcome: "ready", alternates: [] };

  const fetched = fetchCommits(worktree, missing, until);
  if (!fetched.ran) return failed(`${missing.join(" and ")} could not be fetched: ${fetched.reason}`);
  for (const name of missing) {
    const arrived = hasCommit(worktree, name, until);
    if (!arrived.known) return failed(`whether ${name} arrived could not be told: ${arrived.reason}`);
    if (!arrived.has) return failed(`the fetch finished without bringing ${name}`);
  }
  return { outcome: "ready", alternates: [] };
}

type Presence = { readonly known: true; readonly has: boolean } | { readonly known: false; readonly reason: string };

function hasCommit(worktree: string, commit: string, until: Deadline): Presence {
  // Exit 1 with nothing said is a commit the repository does not have. A
  // `cat-file -e` of the same name exits 128 for that, as it does for a
  // repository it cannot read.
  const checked = runGit(worktree, ["rev-parse", "--quiet", "--verify", `${commit}^{commit}`], {
    until,
    answers: [0, 1],
  });
  if (!checked.ran) return { known: false, reason: checked.reason };
  return { known: true, has: checked.status === 0 };
}

/** GitHub's posting outcome, with its REST comment id spelled as the venue's opaque string. */
function posting(posted: GitHubThreadPosting): ThreadPosting {
  if (posted.outcome === "posted" || posted.outcome === "posted-without-thread-id") {
    return { ...posted, commentId: String(posted.commentId) };
  }
  return posted;
}

function worktreeOf(change: Change): string {
  return "worktree" in change && typeof change.worktree === "string" ? change.worktree : process.cwd();
}

/**
 * The pull request number `key` spells, or the failure of a key that spells
 * none. A number too large for a JavaScript number to hold exactly would be
 * read back as another, so it spells none.
 */
function numberIn(key: string): number | Failed {
  const number = Number(key);
  if (!NUMBER_KEY.test(key) || !Number.isSafeInteger(number)) return failed(`${JSON.stringify(key)} is not a pull request number`);
  return number;
}

function none(reason: string): ChangeLookup {
  return { outcome: "none", reason };
}

function failed(reason: string): Failed {
  return { outcome: "failed", reason };
}

