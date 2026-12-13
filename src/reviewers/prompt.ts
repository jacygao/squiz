/**
 * The task prompt the reviewer is handed each round: the change under review,
 * what the history tools are for, the acceptance criteria of the issues it
 * closes, and the threads already on it.
 *
 * It sits above the adapters rather than inside one. Every adapter hands its
 * CLI the same prompt, so a second reviewer is a second command line and not a
 * second prompt.
 *
 * Three things are deliberately absent. The charter reaches the reviewer
 * separately and is the same every round, so nothing here restates it.
 * `AGENTS.md` and `CLAUDE.md` are not carried, because they reach the reviewer
 * after the charter, and a second copy here would hand them twice. Nothing names
 * the round or what happened in an earlier one: each round is a fresh process,
 * and the threads are the whole of what it knows about the rounds before it.
 */

import type { ReviewThread, ThreadComment } from "../venues/github/threads.ts";
import type { Change, ClosingIssue } from "../venues/venue.ts";

// At most 20,000 characters of criteria, so no closing issue grows the prompt without bound.
const MOST_ISSUES = 5;
const MOST_CHARACTERS = 4_000;

/** What the reviewer is told about the change it is reading. */
export type UnderReview = {
  /**
   * No branch name is carried. `git_diff` reads the base from the snapshot, and
   * a branch named here is a second base the reviewer could diff against.
   */
  readonly change: Pick<Change, "name" | "base" | "description">;
  /**
   * The files the change touches, as `git_diff` lists them. The diff
   * itself is not carried: a large change would make a prompt the reviewer's
   * CLI cannot take, so the reviewer reads each file's change through the tool.
   */
  readonly changes: string;
  /**
   * Every thread of this review already on the change.
   *
   * Empty where the reviewer has opened none yet. It is the only thing deciding
   * whether a verdict is asked for, so a round number beside it is a second
   * answer that can disagree.
   */
  readonly threads: readonly ReviewThread[];
  /** The issues the change closes that state acceptance criteria. Empty where it closes none. */
  readonly criteria: readonly ClosingIssue[];
};

/**
 * The prompt for one round.
 *
 * Each thread is written under its own identifier, which is what a verdict
 * names. Numbering the threads, or shortening an identifier, would take the
 * verdict back against a position in a list instead: the harness would then
 * apply it to whatever thread now holds that position, and nothing downstream
 * would notice.
 *
 * Never throws, and refuses nothing. A field that arrived empty is carried as
 * it is, because a round with a thin description is still a round to review.
 */
export function composePrompt(underReview: UnderReview): string {
  const { change, changes, threads, criteria } = underReview;
  return [
    `# Review ${change.name}`,
    `It is diffed against the base commit \`${change.base.slice(0, 7)}\`.`,
    "## Description",
    described(change.description),
    "## History",
    "Call `git_log_search`, `git_blame` and `git_show` to find out whether a line was meant: which commit wrote it, and what that commit said it was for.",
    "## Changes",
    "The diff is not in this prompt. Call `git_diff` with a file's path to read that file's change. The change touches these files, each with its status and the lines it adds and removes:",
    block(changes, ""),
    ...criteriaSections(criteria),
    ...threadSections(threads),
  ].join("\n\n");
}

/**
 * Each closing issue's criteria, said by the issue, or nothing at all.
 *
 * What the reviewer does with them is the charter's to say. Only the first
 * issues are carried, and a long section is cut after its last whole line
 * inside the bound, with the cut said, so the reviewer never takes the part it
 * has for the whole.
 */
function criteriaSections(issues: readonly ClosingIssue[]): readonly string[] {
  if (issues.length === 0) return [];
  return [
    "## Acceptance criteria",
    "The issues this change closes state these acceptance criteria.",
    ...issues.slice(0, MOST_ISSUES).flatMap(criteriaSection),
  ];
}

function criteriaSection(issue: ClosingIssue): readonly string[] {
  const said = `${issue.reference}, ${issue.title}:`;
  if (issue.criteria.length <= MOST_CHARACTERS) return [said, block(issue.criteria, "")];
  const most = MOST_CHARACTERS.toLocaleString("en-US");
  // The newline just past the bound ends a line that fits.
  const lastLine = issue.criteria.slice(0, MOST_CHARACTERS + 1).lastIndexOf("\n");
  // Part of a line can drop the qualification that ends it, so a line is carried whole or not at all.
  if (lastLine <= 0) return [said, `The section's first line runs past ${most} characters, so none of the section is in this prompt.`];
  return [
    said,
    block(issue.criteria.slice(0, lastLine), ""),
    `The section is cut here, at ${most} characters, and the rest of it is not in this prompt.`,
  ];
}

/**
 * The threads and the one instruction that goes with them, or nothing at all.
 *
 * A prompt that carried the heading with no threads under it would ask the
 * reviewer to rule on an empty list.
 */
function threadSections(threads: readonly ReviewThread[]): readonly string[] {
  if (threads.length === 0) return [];
  return [
    "## Threads already on this change",
    "Return a verdict on every thread below, naming each one by the identifier in its heading.",
    ...threads.map(threadSection),
  ];
}

function threadSection(thread: ReviewThread): string {
  return [`### ${thread.id}`, where(thread), ...thread.comments.map(commentBlock)].join("\n\n");
}

/** Whether the thread is resolved, and the code it was opened against. */
function where(thread: ReviewThread): string {
  const state = thread.isResolved ? "Resolved" : "Not resolved";
  return `${state}. On ${locationOf(thread)}.`;
}

/**
 * The code a thread was opened against.
 *
 * A thread about a line GitHub named no line for is still about that line, and
 * telling the reviewer it is about the file asks for a verdict on the wrong
 * thing.
 *
 * The reviewer reads this and the coding agent reads the thread listing, about
 * the same thread, so the two keep these three cases apart the same way.
 */
function locationOf(thread: ReviewThread): string {
  const { anchor } = thread;
  switch (anchor.at) {
    case "line":
      return `\`${thread.path}\` line ${anchor.line}`;
    case "file":
      return `\`${thread.path}\` as a whole`;
    case "unnamed-line":
      return `\`${thread.path}\`, line unknown`;
    default: {
      // An anchor case none of the above names. `anchor` is `never` only
      // while those three are all there is, so a fourth stops this compiling.

      const unhandled: never = anchor;
      return unhandled;
    }
  }
}

/** One comment, said by whoever wrote it. The first opened the thread. */
function commentBlock(comment: ThreadComment, index: number): string {
  // Null is an account that is gone, never an anonymous comment.
  const who = comment.author ?? "a deleted account";
  const said = index === 0 ? `${who} opened the thread:` : `${who} replied:`;
  return `${said}\n\n${block(comment.body, "")}`;
}

/** An empty description is a change nobody described, and is said so. */
function described(description: string): string {
  if (description.trim() === "") return "The change has no description.";
  return block(description, "");
}

/**
 * Text fenced so that it cannot be read as part of the prompt around it.
 *
 * A changed file's path can hold a fence, and a comment body is
 * markdown a person or an agent wrote. Either could otherwise close its block
 * early and leave the rest reading as a heading of the prompt's own — as a
 * thread, say, that no verdict can be applied to.
 */
function block(content: string, info: string): string {
  const fence = "`".repeat(Math.max(3, longestBacktickRun(content) + 1));
  return `${fence}${info}\n${content.replace(/\n+$/u, "")}\n${fence}`;
}

/** The length of the longest run of backticks in `content`, which a fence around it must outrun. */
export function longestBacktickRun(content: string): number {
  let longest = 0;
  for (const run of content.matchAll(/`+/gu)) longest = Math.max(longest, run[0].length);
  return longest;
}
