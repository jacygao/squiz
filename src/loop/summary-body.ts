/**
 * The body of the one comment an episode posts when it closes: what the review
 * counted and spent, what still needs a person, the rounds, and the notes.
 *
 * The comment is posted once and never edited, so anything wrong here is
 * permanent for that episode. Two things go wrong quietly. A heading with
 * nothing under it reads as a report that failed to render, so Notes is left out
 * whole where there is nothing to report. And the marker opening the first line
 * is the only thing separating this comment from the ones the reviewer posted,
 * so it is written in one place.
 *
 * Nothing is composed for a source the harness has none of. What the episode
 * holds is the whole of the input, and a note nothing supplies is a note this
 * does not write.
 */

import type { Finding } from "../findings/finding.ts";
import type { ThreadStatus } from "../findings/status.ts";
import { readThread } from "../findings/thread.ts";
import { locationOf, type ClassifiedThread } from "./classify.ts";
import { costOf, type RoundRecord, type RulingCounts } from "./episode-state.ts";
import type { Failed, Noted, PostedFindings, PreExisting } from "./post-findings.ts";
import type { ClosingReason } from "./round-decision.ts";
import { namedStates, type LeftNotReviewed, type StoppingBound } from "./round-end.ts";
import { mutated, type AppliedVerdicts } from "./verdicts.ts";
import { modelSpan, renderReviewerLine, roundsNamed } from "./reviewer-line.ts";
import { sameModel } from "./same-model.ts";
import { renderSpendLine } from "./spend-line.ts";
import type { ReviewThread } from "../venues/venue.ts";
import type { StateRecord } from "./state-record.ts";

/** What the episode came to, which is everything the comment is written from. */
export type ClosedEpisode = {
  /**
   * Each round as the episode's state recorded it, in the order the rounds ran.
   * Its length is the rounds run.
   */
  readonly rounds: readonly RoundRecord[];
  /** Every thread of this review on the pull request, as the status it ended in. */
  readonly threads: readonly ClassifiedThread[];
  /**
   * What became of the last round's own findings, which is where the ones no
   * thread holds are.
   */
  readonly findings: PostedFindings;
  /** The Notes lines of the earlier rounds' findings that no thread holds. */
  readonly earlier: readonly string[];
  /**
   * The lines of the defects older than the change that earlier rounds marked
   * and the last round did not, each saying which round raised it.
   */
  readonly earlierPreExisting: readonly string[];
  /** The Notes lines of the last round's rulings that could not be applied. */
  readonly unapplied: readonly string[];
  /**
   * Which bound closed the episode. `null` where none of them did, which is a
   * close Notes says nothing about.
   */
  readonly because: ClosingReason | null;
  /**
   * True where the round that closed the episode failed, which leaves the review
   * unfinished. Absent where it reviewed, or where no round closed it.
   */
  readonly failed?: boolean;
  /**
   * The queued states the close recorded not reviewed, and the bound that
   * stopped them. `null` where nothing was queued.
   */
  readonly leftNotReviewed: LeftNotReviewed | null;
};

/**
 * The marker the comment opens with, which is what a reader of the pull request
 * matches the summary by.
 *
 * The dash and the spaces around it are part of it. `**Squiz review` is also a
 * prefix of the reviewer's own marker, so the character after the name is the
 * whole of the difference between the summary and a finding.
 */
const marker = "**Squiz review — ";

/**
 * What the counts line names each thread as, in the order it names them, each
 * under the word it is printed with. Every status is printed, even at zero.
 *
 * A record of every status, so that one added to the union has to be given a
 * place here for this to compile. The record's order is the line's order.
 */
const countedAs: Readonly<Record<ThreadStatus, string>> = {
  fixed: "Fixed",
  withdrawn: "Withdrawn",
  open: "Open",
  disputed: "Disputed",
};

/**
 * The comment's body for `episode`, with no trailing newline.
 *
 * Five blocks: what was counted and spent, what needs a person, the defects
 * older than the change, the rounds, and Notes. The first two are always
 * written, a review that found nothing included. Each of the others is absent
 * where it would be empty.
 *
 * Nothing here throws and nothing is refused. Every episode composes.
 */
export function renderSummary(episode: ClosedEpisode): string {
  return [
    tally(episode),
    needsAPerson(episode.threads),
    ...beforeTheChange(episode),
    ...roundsList(episode.rounds),
    ...notes(episode),
  ].join("\n\n");
}

/**
 * Each round as its record has it: the commit it reviewed, how many findings it
 * raised, and the rulings it replied with.
 *
 * Read from the state file and never from the pull request, so a round whose
 * replies GitHub refused is listed all the same.
 */
function roundsList(rounds: readonly RoundRecord[]): readonly string[] {
  if (rounds.length === 0) return [];
  return [`**Rounds**\n\n${rounds.map(roundLine).join("\n")}`];
}

/** One round of the list, numbered from 1. */
function roundLine(round: RoundRecord, index: number): string {
  const named = `- Round ${index + 1} at ${round.head.slice(0, 7)}`;
  const rulings = rulingsGiven(round.ruled);
  if (round.raised === 0 && rulings === null) return `${named}: found nothing new and ruled on nothing`;
  const raised = round.raised === 0 ? "raised nothing" : `raised ${counted(round.raised, "finding")}`;
  return rulings === null ? `${named}: ${raised}` : `${named}: ${raised}, and ruled ${rulings}`;
}

/** The rulings a round gave, as `2 fixed, 1 withdrawn and 1 open`, or `null` for none. */
function rulingsGiven(ruled: RulingCounts): string | null {
  const given = (["fixed", "withdrawn", "open"] as const)
    .filter((verdict) => ruled[verdict] > 0)
    .map((verdict) => `${ruled[verdict]} ${verdict}`);
  if (given.length === 0) return null;
  return given.length === 1 ? (given[0] ?? null) : `${given.slice(0, -1).join(", ")} and ${given.at(-1)}`;
}

/** What the review counted, what it spent, and who reviewed it, under the marker. */
function tally(episode: ClosedEpisode): string {
  const rounds = counted(episode.rounds.length, "round");
  const findings = counted(countRaised(episode), "finding");
  const statuses = (Object.entries(countedAs) as [ThreadStatus, string][])
    .map(([status, word]) => `${word} ${howMany(episode.threads, status)}`)
    .join(" · ");
  const spend = renderSpendLine(episode.rounds.map(costOf));
  const reviewedBy = renderReviewerLine(episode.rounds);
  const below = [statuses, spend, reviewedBy].filter((line) => line !== null).join("\n");
  return `${marker}${rounds}, ${findings}**\n\n${below}`;
}

/**
 * How many findings the review raised: every thread of the episode, every
 * finding no thread holds that Notes names, and every defect older than the
 * change that the comment lists.
 *
 * Larger than the status counts add to, because a finding no thread holds
 * is raised and carries no status. Every one of them is a line of the comment,
 * so nothing in the count is a finding the reader cannot see.
 */
function countRaised(episode: ClosedEpisode): number {
  return (
    episode.threads.length +
    episode.earlier.length +
    unthreaded(episode.findings).length +
    preExistingLines(episode.findings).length +
    episode.earlierPreExisting.length
  );
}

/**
 * The defects the reviewer found in code the change did not introduce, or
 * nothing where there are none.
 *
 * Listed apart from Needs a person and from Notes: none of them is the change's
 * to settle, and a reader of either block would take it for one that is.
 */
function beforeTheChange(episode: ClosedEpisode): readonly string[] {
  const lines = [...preExistingLines(episode.findings), ...episode.earlierPreExisting];
  if (lines.length === 0) return [];
  return [
    [
      "**Existed before this change**",
      "The reviewer found these in code this change did not introduce. No thread was opened for them, and none holds the review open.",
      lines.map((each) => `- ${each}`).join("\n"),
    ].join("\n\n"),
  ];
}

/**
 * Each of `findings` the reviewer marked as there before the change, one line
 * each and with no bullet: where it is, what it is, and its severity, in the
 * order the findings were posted, which runs `high` first.
 */
export function preExistingLines(findings: PostedFindings): readonly string[] {
  return findings.outcomes
    .filter((outcome): outcome is PreExisting => outcome.outcome === "pre-existing")
    .map((outcome) => {
      const said = named(outcome.finding.headline);
      const severity = ` (${outcome.finding.severity})`;
      if (outcome.location === undefined) return `About the code as a whole: ${said}${severity}`;
      return `\`${outcome.location}\` — ${said}${severity}`;
    });
}

function howMany(threads: readonly ClassifiedThread[], status: string): number {
  return threads.filter((thread) => thread.status === status).length;
}

/**
 * Every finding a person has to settle, or the one line saying there are none.
 *
 * The threads keep the order they were classified in. Grouping them by status
 * would take that order away and say nothing the word ending each line does not.
 */
function needsAPerson(threads: readonly ClassifiedThread[]): string {
  const unsettled = threads.filter(
    (thread) => thread.status === "open" || thread.status === "disputed",
  );
  const block = ["**Needs a person**"];
  if (unsettled.length === 0) {
    // Said in a line rather than left out. A heading over nothing reads as a
    // block that failed to render, and this one is written either way.
    block.push("Nothing needs a person.");
  } else {
    block.push(unsettled.map(unsettledLine).join("\n"));
  }
  return block.join("\n\n");
}

/** One unsettled finding: where it sits, what it is, and which of the two it is. */
function unsettledLine(thread: ClassifiedThread): string {
  return `- \`${thread.location}\` — ${named(thread.headline)} (${thread.status})`;
}

/**
 * What to call the finding, as one line.
 *
 * The reviewer's own text reaches this unchanged, so any run of whitespace in it
 * is collapsed here. A newline left in a headline makes a second bullet out of
 * one finding, or a heading out of the line after it, while the count above still
 * says one.
 *
 * A headline the reviewer left blank, or one that is nothing but whitespace, is
 * named as missing. A line that stopped after the location would read as a
 * rendering that broke; the reader is told the headline is missing instead, and
 * the location names the thread the finding itself is on.
 */
function named(headline: string | null): string {
  const said = oneLine(headline ?? "");
  return said === "" ? "The reviewer left this finding's headline blank" : said;
}

/**
 * `text` as one line of the comment.
 *
 * Every run of whitespace collapses. A newline reaching the comment makes a
 * second bullet out of one note, or a heading out of the line after it.
 */
function oneLine(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

/**
 * Notes, or nothing at all.
 *
 * An earlier round's findings come first, then the last round's in the order
 * they were posted, which runs `high` severity first, then the threads kept open
 * with no reason on them, then the threads closed with no reply on them, round
 * by round, then the rulings that could not be applied. The rounds
 * the time bound cut short follow them, then the rounds the reviewer ran on the
 * coding agent's own model, and the bound that closed the episode comes last:
 * the findings and the threads are each about one defect, the cuts and the
 * models are about the rounds, and the bound is about the episode.
 */
function notes(episode: ClosedEpisode): readonly string[] {
  const lines = [
    ...[
      ...episode.earlier,
      ...unthreadedNotes(episode.findings),
      ...unpostedReasonNotes(episode.threads),
      ...episode.rounds.flatMap((round) => round.unpostedReplies ?? []),
      ...episode.unapplied,
    ].map((note) => `- ${note}`),
    ...unreadNotes(episode.rounds),
    ...cutShort(episode.rounds),
    ...ownModel(episode.rounds),
    ...closedEarly(episode.because, episode.leftNotReviewed, episode.failed === true),
  ];
  if (lines.length === 0) return [];
  return [`**Notes**\n\n${lines.join("\n")}`];
}

/**
 * A path as one inline code span on one line, whatever it holds.
 *
 * A path is the change's own to name, and git lets it carry backticks and line
 * breaks, either of which would otherwise end the span or the line and let the
 * name write its own section into the summary. A line break is shown as `\n`,
 * and the span's fence is longer than any backtick run inside it.
 */
function codeSpan(path: string): string {
  const shown = path.replace(/[\u0000-\u001f\u007f]/gu, (character) =>
    character === "\n" ? "\\n" : character === "\r" ? "\\r" : character === "\t" ? "\\t" : `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
  let longest = 0;
  for (const run of shown.matchAll(/`+/gu)) longest = Math.max(longest, run[0].length);
  const fence = "`".repeat(longest + 1);
  // A span whose content starts or ends with a backtick needs a space to tell it from the fence.
  const padded = shown.startsWith("`") || shown.endsWith("`") ? ` ${shown} ` : shown;
  return `${fence}${padded}${fence}`;
}

/** As many unread files as a Notes line names before it counts the rest. */
const UNREAD_NAMED = 10;

/**
 * One line per round whose finished review never read the diff of some changed
 * file, naming them.
 *
 * The prompt lists the changed files and carries no diff, so a review that
 * skipped one reports nothing about it, and nothing else says it went unread.
 */
function unreadNotes(rounds: readonly RoundRecord[]): readonly string[] {
  return rounds.flatMap((round, index) => {
    const unread = round.unread ?? [];
    if (unread.length === 0) return [];
    const named = unread.slice(0, UNREAD_NAMED).map(codeSpan);
    const rest = unread.length - named.length;
    const files = unread.length === 1 ? "1 changed file" : `${unread.length} changed files`;
    return [
      `- The reviewer finished round ${index + 1} without reading the diff of ${files}: ${named.join(", ")}${rest > 0 ? `, and ${rest} more` : ""}`,
    ];
  });
}

/**
 * One line per round whose review the time bound ended before the reviewer
 * finished it.
 *
 * A killed reviewer's findings are posted like a finished one's, so nothing else
 * on the pull request tells a person that part of the change was never read.
 */
function cutShort(rounds: readonly RoundRecord[]): readonly string[] {
  return rounds.flatMap((round, index) =>
    round.cutShortAtSeconds === undefined
      ? []
      : [
          `- The review was cut short by the ${round.cutShortAtSeconds}-second time bound` +
            ` in round ${index + 1}, and the round kept only the findings it had reported by then`,
        ],
  );
}

/**
 * One line for each model the reviewer ran on that was the coding agent's own,
 * naming the rounds, in the order the rounds first named each.
 *
 * Names `sameModel` reads as one model share a line, under the spelling the
 * first round reported. A round whose stop named no model, or whose run
 * reported none, is never named: nothing says the two were the same.
 */
function ownModel(rounds: readonly RoundRecord[]): readonly string[] {
  const lines: { readonly model: string; readonly rounds: number[] }[] = [];
  rounds.forEach((round, index) => {
    const { codingAgentModel } = round;
    if (codingAgentModel === undefined) return;
    for (const model of round.models ?? []) {
      if (!sameModel(codingAgentModel, model)) continue;
      const line = lines.find((held) => sameModel(held.model, model));
      if (line === undefined) lines.push({ model, rounds: [index + 1] });
      else if (!line.rounds.includes(index + 1)) line.rounds.push(index + 1);
    }
  });
  return lines.map(
    (line) => `- The reviewer ran on the coding agent's own model, ${modelSpan(line.model)}, in ${roundsNamed(line.rounds)}`,
  );
}

/**
 * The findings of the last round that no thread on the pull request holds and
 * that are the change's own.
 */
function unthreaded(findings: PostedFindings): readonly (Noted | Failed)[] {
  return findings.outcomes.filter(
    (outcome): outcome is Noted | Failed => outcome.outcome === "noted" || outcome.outcome === "failed",
  );
}

/**
 * The lines of the findings a round of `records` kept that none after it raised
 * again, each from the latest round that raised it, in the order those rounds
 * ran. `again` is what a later round raised itself, which the comment lists as
 * that round's. `kept` names which of a record's lines to read: the findings no
 * thread holds, or the defects older than the change.
 *
 * A round not raising a finding again does not say it was fixed, so each line
 * says only that.
 */
export function notRaisedAgain(
  records: readonly StateRecord[],
  again: readonly string[],
  kept: "unthreaded" | "preExisting" = "unthreaded",
): readonly string[] {
  const latest = new Map<string, number>();
  const reviewed = records
    .filter((record) => record.status === "reviewed")
    .toSorted((one, other) => one.round.number - other.round.number);
  for (const record of reviewed) {
    for (const note of record[kept] ?? []) {
      // Set again after a delete, so that the order is that of the latest round to raise it.
      latest.delete(note);
      latest.set(note, record.round.number);
    }
  }
  const raised = new Set(again);
  return [...latest]
    .filter(([note]) => !raised.has(note))
    .map(([note, round]) => `Raised in round ${round} and not raised again: ${note}`);
}

/**
 * Each of `findings` that no thread holds, one line each and with no bullet, in
 * the order Notes lists them.
 *
 * A failed round posts no summary, so its failure comment lists the same lines.
 */
export function unthreadedNotes(findings: PostedFindings): readonly string[] {
  return unthreaded(findings).map(noteLine);
}

/**
 * One finding that no thread holds.
 *
 * A finding about the change as a whole has nowhere to point at and is named by
 * its subject. One that named a location is given that location, because the
 * location is the whole of what a person has to go on: no thread was opened, so
 * there is nothing on the pull request to follow.
 *
 * A finding whose comment could not be posted at all says so. The reviewer
 * confirmed it and the harness lost it, and a line that read like the others
 * would send a person looking for a thread that is not there.
 */
function noteLine(note: Noted | Failed): string {
  if (note.outcome === "failed") {
    // Not the reason GitHub gave, which the round reports: it is unbounded text,
    // and a newline in it would put a line in this comment that nothing wrote.
    const lost = "raised, and its comment could not be posted";
    return line(where(note.finding), note.finding.headline, lost);
  }
  return line(note.location, note.finding.headline, "no thread could be opened for it");

}

/**
 * Each thread the reviewer kept open whose reply giving the reason could not be
 * posted, one line each and with no bullet.
 *
 * What GitHub said is left out, as it is for a finding: it is unbounded text,
 * and the round reports it.
 */
function unpostedReasonNotes(threads: readonly ClassifiedThread[]): readonly string[] {
  return threads
    .filter((thread) => thread.reasonUnposted === true)
    .map((thread) =>
      line(thread.location, thread.headline, "kept open, and the reviewer's reason could not be posted on its thread"),
    );
}

/**
 * Each ruling the round could not apply, one line each and with no bullet: the
 * thread where it sits, and what the reviewer ruled on it.
 *
 * A failed round posts no summary, so its failure comment lists the same lines.
 * What GitHub said is left out, as it is for a finding. A ruling naming a thread
 * that was not handed over has nowhere to point at, and is named by the id the
 * reviewer gave.
 */
export function unappliedNotes(handedOver: readonly ReviewThread[], verdicts: AppliedVerdicts): readonly string[] {
  const byId = new Map(handedOver.map((thread) => [thread.id, thread]));
  const at = (thread: ReviewThread, what: string): string => {
    const reading = readThread(thread);
    return line(locationOf(thread), reading.raised === "finding" ? reading.headline : null, what);
  };
  const refused = verdicts.threads.flatMap((applied) => {
    const thread = byId.get(applied.thread);
    if (applied.outcome !== "failed" || thread === undefined) return [];
    const ruled = applied.ruled === null ? "given no ruling, which keeps it open" : `ruled ${applied.ruled}`;
    return [at(thread, `${ruled}, and the thread could not be ${mutated(applied.ruled)}`)];
  });
  const unsent = verdicts.unapplied.map((ruling) => {
    const thread = byId.get(ruling.thread);
    if (thread === undefined) {
      return `A ruling of ${ruling.verdict} on thread \`${oneLine(ruling.thread)}\`, which was not handed to the reviewer, was not applied`;
    }
    return at(thread, `ruled ${ruling.verdict} a second time, which was not applied: the first ruling stands`);
  });
  return [...refused, ...unsent];
}

/**
 * Each reply on a thread the round closed that could not be posted, one line
 * each and with no bullet: the thread where it sits, and what the reviewer
 * ruled on it.
 */
export function unpostedReplyNotes(handedOver: readonly ReviewThread[], verdicts: AppliedVerdicts): readonly string[] {
  const byId = new Map(handedOver.map((thread) => [thread.id, thread]));
  return verdicts.threads.flatMap((applied) => {
    const thread = byId.get(applied.thread);
    const closing = applied.ruled === "fixed" || applied.ruled === "withdrawn";
    if (!closing || applied.reply?.outcome !== "failed" || thread === undefined) return [];
    const reading = readThread(thread);
    return [
      line(
        locationOf(thread),
        reading.raised === "finding" ? reading.headline : null,
        `ruled ${applied.ruled}, and the reviewer's reply could not be posted on its thread`,
      ),
    ];
  });
}

/** One Notes line: where the defect is, what it is, and what became of the finding. */
function line(location: string | undefined, headline: string | null, what?: string): string {
  const disposition = what === undefined ? "" : ` (${what})`;
  const said = named(headline);
  if (location === undefined) return `About the change as a whole: ${said}${disposition}`;
  return `\`${location}\` — ${said}${disposition}`;
}

/**
 * Where the finding said the defect is, as the summary writes it, or `undefined`
 * for one about the change as a whole.
 *
 * Read off the finding itself, which is all there is for a finding no comment
 * was posted for: nothing placed it anywhere.
 */
function where(finding: Finding): string | undefined {
  if (finding.scope === "change") return undefined;
  if (finding.line === undefined) return finding.file;
  return `${finding.file}:${finding.line}`;
}

/**
 * The bound that ended the episode, where one did, and each queued state it left
 * not reviewed.
 *
 * An episode that closed with nothing left open closed because the review was
 * finished, which is not a note. A bound is, because it says the findings above
 * it were never reviewed again.
 *
 * A bound that stopped a queued state is a note even where nothing was left
 * open, because no other line of the comment says that state was never read.
 * The line then names the bound from `left`, since `because` names none.
 *
 * A bound a failed round spent is a note whatever is open, because the round
 * that would have finished the review never ran. That line says a person needs
 * to look.
 */
function closedEarly(
  because: ClosingReason | null,
  left: LeftNotReviewed | null,
  failed: boolean,
): readonly string[] {
  const closedAtBound = because === "round-cap" || because === "token-bound";
  if (failed && closedAtBound) {
    const unreviewed = left === null ? "" : ` Squiz did not review ${eitherOf(namedStates(left.after, left.states))}.`;
    const bound = because === "round-cap" ? "the round cap" : "the token bound";
    return [
      `- The budget ran out before the review could be completed: the last attempt failed, and spent the last of ${bound}.${unreviewed} A person needs to look at this change.`,
    ];
  }
  if (left === null) {
    if (!closedAtBound) return [];
    return [`- The episode ended at ${boundName(because)} rather than with nothing left open`];
  }
  const how = closedAtBound
    ? `${boundName(because)} rather than with nothing left open`
    : `${boundName(left.bound)} with nothing left open`;
  const named = namedStates(left.after, left.states);
  return [`- The episode ended at ${how}, and did not review ${eitherOf(named)}`];
}

function boundName(bound: StoppingBound): string {
  return bound === "round-cap" ? "its round cap" : "the token bound";
}

/** `a`, `a or b`, or `a, b or c`. */
function eitherOf(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} or ${items.at(-1)}`;
}

/** How many of `thing` there are, the plural agreeing with the number. */
function counted(howMuch: number, thing: string): string {
  return `${howMuch} ${thing}${howMuch === 1 ? "" : "s"}`;
}
