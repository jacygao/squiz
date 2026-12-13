/**
 * The local venue: the change is the working tree against the commit its work
 * started from, and the record is files in the worktree's `.squiz/local/`.
 *
 * It runs no `gh` and needs no remote. A worktree has one episode here, keyed
 * `local`. A change it reads carries the worktree's root beside the contract's
 * fields. A thread action, which is handed no change, works on the worktree
 * this process runs in.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { Deadline } from "../../reviewers/deadline.ts";
import { worktreeToplevel } from "../../worktree/toplevel.ts";
import type { Change, ChangeLookup, ChangeName, Failed, ThreadPosting, Venue } from "../venue.ts";
import { localDirectory, readBase, recordBase } from "./base.ts";
import { buildHead, provideCommits } from "./head.ts";
import { readPrompt, recordPrompt } from "./prompt.ts";
import { addReply, listThreads, openThread, setResolved, summaryPath, writeFailure, writeSummary, type Opened } from "./record.ts";

/** The one key the local venue names an episode by. */
export const LOCAL_KEY = "local";

const REFUSAL = "the local venue reviews the working tree, and takes no pull request number";

const DESCRIPTION_FILE = "description.md";

/** A change this venue read, with the root of the worktree it was read in. */
type WorkingTreeChange = Change & { readonly worktree: string };

export const localVenue: Venue = {
  recordStart(worktree, until) {
    if (until.passed()) return failed("the deadline had passed");
    const root = rootOf(worktree, until);
    if (typeof root !== "string") return root;
    return recordBase(root, until);
  },
  recordPrompt(worktree, prompt, until) {
    if (until.passed()) return failed("the deadline had passed");
    const root = rootOf(worktree, until);
    if (typeof root !== "string") return root;
    return recordPrompt(root, prompt);
  },
  readChange,
  episodeDirectory(worktree, key) {
    if (key !== LOCAL_KEY) return failed(REFUSAL);
    return { outcome: "found", directory: localDirectory(worktree), named: namedIn(worktree) };
  },
  // The working tree is never merged or closed.
  changeEnded: (_worktree, key) => (key === LOCAL_KEY ? { outcome: "open" } : failed(REFUSAL)),
  provideCommits(change, until) {
    const root = worktreeOf(change, until);
    if (typeof root !== "string") return root;
    return provideCommits(root, change, until);
  },
  listThreads(change, until) {
    if (until.passed()) return failed("the threads were not listed: the deadline had passed");
    const root = worktreeOf(change, until);
    if (typeof root !== "string") return root;
    return listThreads(localDirectory(root));
  },
  // A working tree closes no issue, whatever its description says.
  closingIssues: () => ({ outcome: "read", issues: [] }),
  openThread(change, anchor, body, until) {
    const root = worktreeOf(change, until);
    if (typeof root !== "string") return root;
    return posting(openThread(localDirectory(root), { path: anchor.path, anchor: { at: "line", line: anchor.line } }, body, { until }));
  },
  openFileThread(change, path, body, until) {
    const root = worktreeOf(change, until);
    if (typeof root !== "string") return root;
    return posting(openThread(localDirectory(root), { path, anchor: { at: "file" } }, body, { until }));
  },
  // Ids count up from T1 in every worktree, so an id names a thread only in
  // the worktree it is used in.
  reply(threadId, body, until) {
    const here = hereDirectory(until);
    if (typeof here !== "string") return here;
    return addReply(here, threadId, body, { until });
  },
  resolve(threadId, until) {
    const here = hereDirectory(until);
    if (typeof here !== "string") return here;
    return setResolved(here, threadId, true, { until });
  },
  reopen(threadId, until) {
    const here = hereDirectory(until);
    if (typeof here !== "string") return here;
    return setResolved(here, threadId, false, { until });
  },
  postSummary(change, body, until) {
    const root = worktreeOf(change, until);
    if (typeof root !== "string") return root;
    return writeSummary(localDirectory(root), body, until);
  },
  postFailure(change, body, until) {
    const root = worktreeOf(change, until);
    if (typeof root !== "string") return root;
    return writeFailure(localDirectory(root), body, until);
  },
};

/** The working tree of the worktree holding `directory`, built on its base. */
function readChange(directory: string, asked: string | null, until: Deadline): ChangeLookup {
  if (asked !== null && asked !== LOCAL_KEY) return { outcome: "none", reason: REFUSAL };
  const root = rootOf(directory, until);
  if (typeof root !== "string") return root;
  const base = readBase(root, until);
  if (base.outcome !== "found") return base;
  const built = buildHead(root, base.base, until);
  if (built.outcome === "failed") return built;
  const description = descriptionIn(root);
  if ("outcome" in description) return description;

  const named = namedIn(root);
  const change: WorkingTreeChange = {
    key: LOCAL_KEY,
    ...named,
    followUp: [
      `Fix what applies in ${root}, and reply on each thread with`,
      `\`${inWorktree(root, "squiz reply <id> <text>")}\` to say what you changed or why`,
      `you disagree. Then run \`${named.rerun}\` again.`,
    ].join("\n"),
    base: base.base,
    head: built.head,
    ...description,
    worktree: root,
  };
  return { outcome: "found", change };
}

function namedIn(worktree: string): ChangeName {
  return { name: "the working tree", rerun: inWorktree(worktree, "squiz review"), summaryAt: `in ${summaryPath(localDirectory(worktree))}` };
}

/**
 * `description.md`, written by whoever started the run, else the run's prompt,
 * else none. A `description.md` that exists wins, even an empty one.
 */
function descriptionIn(worktree: string): Pick<Change, "description"> | Failed {
  const path = join(localDirectory(worktree), DESCRIPTION_FILE);
  try {
    return { description: readFileSync(path, "utf8") };
  } catch (cause) {
    if (!(typeof cause === "object" && cause !== null && "code" in cause && cause.code === "ENOENT")) {
      return failed(`${path} could not be read: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }
  const prompt = readPrompt(worktree);
  if (prompt === null) return { description: "" };
  if (typeof prompt !== "string") return prompt;
  return { description: prompt };
}

function rootOf(directory: string, until: Deadline): string | Failed {
  const root = worktreeToplevel(directory, until);
  if (root.outcome === "failed") return failed(`the worktree could not be resolved: ${root.reason}`);
  return root.path;
}

function hereDirectory(until: Deadline): string | Failed {
  const root = rootOf(process.cwd(), until);
  return typeof root === "string" ? localDirectory(root) : root;
}

/**
 * The root a change this venue read carries, else the root of the worktree this
 * process runs in. A lookup that fails is the call's failure: the directory the
 * process runs in may be no worktree at all, so nothing is written there.
 */
function worktreeOf(change: Change, until: Deadline): string | Failed {
  if ("worktree" in change && typeof change.worktree === "string") return change.worktree;
  return rootOf(process.cwd(), until);
}

/** The local record's outcome as the contract's. The local venue holds every anchor it is handed. */
function posting(opened: Opened): ThreadPosting {
  if (opened.outcome === "failed") return opened;
  return { outcome: "posted", threadId: opened.threadId, commentId: opened.commentId, url: opened.url };
}

/**
 * `command`, run in `worktree` inside a subshell. A shell that keeps its
 * directory between calls stays where it was, so its own stops review its own tree.
 */
function inWorktree(worktree: string, command: string): string {
  return `(cd ${shellQuoted(worktree)} && ${command})`;
}

/** `text` as one word in `sh`, inside single quotes. */
function shellQuoted(text: string): string {
  return `'${text.replaceAll("'", `'\\''`)}'`;
}

function failed(reason: string): Failed {
  return { outcome: "failed", reason };
}
