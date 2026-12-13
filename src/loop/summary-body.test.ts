/**
 * The whole comment is asserted, and not its parts. The failure worth catching
 * is a comment that is perfectly well formed and reports the episode wrongly,
 * which every assertion on one line of it at a time passes.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { renderComment } from "../findings/comment.ts";
import type { ChangeFinding, FileFinding, Finding, LineFinding } from "../findings/finding.ts";
import type { ThreadStatus } from "../findings/status.ts";
import type { ClassifiedThread } from "./classify.ts";
import type { RoundRecord, RoundWork, Timings } from "./episode-state.ts";
import type { FindingOutcome, PostedFindings } from "./post-findings.ts";
import type { RoundCost } from "../reviewers/adapter.ts";
import { renderSummary, unappliedNotes, unpostedReplyNotes, unthreadedNotes, type ClosedEpisode } from "./summary-body.ts";
import type { ReviewThread } from "../venues/venue.ts";

/** A round of `pi` on one model, which is what most tests here need and none is about. */
function round(dollars: number, tokens: number): RoundCost & Timings & RoundWork {
  return { dollars, tokens, messages: 4, models: ["openai/gpt-5-mini"], ...ran };
}

/** What every round entry carries beside its cost: a `pi` round at one commit that raised and ruled nothing. */
const ran = {
  reviewer: "pi",
  elapsedSeconds: 60,
  head: "3f9c2e07b1d4a8c6e5f0923b7a1d6c4e8b2f5a90",
  raised: 0,
  ruled: { fixed: 0, withdrawn: 0, open: 0 },
} as const satisfies Timings & RoundWork;

function thread(
  status: ThreadStatus,
  location: string,
  headline: string | null = "Something is wrong here",
): ClassifiedThread {
  return { status, headline, location };
}

/** The body fields a summary prints none of, filled so a test names only its subject. */
const body = {
  severity: "high",
  reasoning: ["The defect, in one bullet."],
  suggestedFix: "Do the other thing.",
} as const;

function onTheChange(headline: string): ChangeFinding {
  return { scope: "change", file: "src/ui/card.ts", headline, ...body };
}

function onLine(file: string, line: number, headline: string): LineFinding {
  return { scope: "line", file, line, headline, ...body };
}

function onFile(file: string, headline: string): FileFinding {
  return { scope: "file", file, headline, ...body };
}

/** A finding the summary carries, because no thread on the pull request holds it. */
function noted(finding: Finding, location?: string): FindingOutcome {
  return { outcome: "noted", finding, location };
}

function posted(...outcomes: readonly FindingOutcome[]): PostedFindings {
  return { outcomes };
}

/** An episode that raised nothing and closed with nothing open. */
const quiet: ClosedEpisode = {
  rounds: [round(0.0061, 20_100)],
  threads: [],
  findings: posted(),
  earlier: [],
  earlierPreExisting: [],
  unapplied: [],
  because: "nothing-open",
  leftNotReviewed: null,
};

/**
 * Everything an episode that raised nothing carries above its first note.
 *
 * The Notes heading is in here, so a test built on it fails as loudly for a
 * composer that dropped the block whole as for one that wrote the wrong line
 * under it.
 */
const quietOpens = [
  "**Squiz review — 1 round, 0 findings**",
  "",
  "Fixed 0 · Withdrawn 0 · Open 0 · Disputed 0",
  "20,100 tokens over 1 round: 20,100 · $0.0061",
  "Reviewed by `pi` on `openai/gpt-5-mini`",
  "",
  "**Needs a person**",
  "",
  "Nothing needs a person.",
  "",
  "**Rounds**",
  "",
  "- Round 1 at 3f9c2e0: found nothing new and ruled on nothing",
  "",
  "**Notes**",
  "",
];

/**
 * An episode with a thread in every status.
 *
 * Its Notes carries a finding about the change as a whole, and a round the time
 * bound cut short. Each is one line rather than wrapped, because the comment a
 * person reads is markdown and the wrap is not in it.
 */
test("the episode renders as the specification shows", () => {
  const episode: ClosedEpisode = {
    rounds: [
      { ...round(0.0061, 20_100), head: "3f9c2e0aa11", raised: 6 },
      {
        ...round(0.0044, 16_400),
        cutShortAtSeconds: 900,
        head: "1b86987bb22",
        raised: 0,
        ruled: { fixed: 2, withdrawn: 1, open: 3 },
      },
      { ...round(0.0029, 11_700), head: "8d21a4fcc33", raised: 1, ruled: { fixed: 0, withdrawn: 0, open: 3 } },
    ],
    threads: [
      thread("open", "packages/sync/src/queue.ts:134", "Retry backoff resets on every enqueue"),
      thread("fixed", "packages/sync/src/queue.ts:88"),
      thread("disputed", "packages/sync/src/session.ts:57", "Clock skew is read as token expiry"),
      thread("withdrawn", "packages/sync/src/session.ts:12"),
      thread("open", "packages/sync/src/retry.ts", "Every path here is dead once the queue lands"),
      thread("fixed", "packages/sync/src/retry.ts:4"),
    ],
    findings: posted(
      noted(
        onTheChange(
          "the retry queue duplicates the scheduler already in" +
            " `packages/sync/src/scheduler.ts`, which nothing calls",
        ),
      ),
    ),
    earlier: [],
    earlierPreExisting: [],
    unapplied: [],
    because: "nothing-open",
    leftNotReviewed: null,
  };

  assert.equal(
    renderSummary(episode),
    [
      "**Squiz review — 3 rounds, 7 findings**",
      "",
      "Fixed 2 · Withdrawn 1 · Open 2 · Disputed 1",
      "48,200 tokens over 3 rounds: 20,100, 16,400, 11,700 · $0.0134",
      "Reviewed by `pi` on `openai/gpt-5-mini`",
      "",
      "**Needs a person**",
      "",
      "- `packages/sync/src/queue.ts:134` — Retry backoff resets on every enqueue (open)",
      "- `packages/sync/src/session.ts:57` — Clock skew is read as token expiry (disputed)",
      "- `packages/sync/src/retry.ts` — Every path here is dead once the queue lands (open)",
      "",
      "**Rounds**",
      "",
      "- Round 1 at 3f9c2e0: raised 6 findings",
      "- Round 2 at 1b86987: raised nothing, and ruled 2 fixed, 1 withdrawn and 3 open",
      "- Round 3 at 8d21a4f: raised 1 finding, and ruled 3 open",
      "",
      "**Notes**",
      "",
      "- About the change as a whole: the retry queue duplicates the scheduler already in" +
        " `packages/sync/src/scheduler.ts`, which nothing calls (no thread could be opened for it)",
      "- The review was cut short by the 900-second time bound in round 2, and the round kept only the findings it had reported by then",
    ].join("\n"),
  );
});

/**
 * A heading with nothing under it reads as a report that failed to render, and
 * the comment is never edited, so the word must not be in a quiet episode's
 * comment at all.
 */
test("an episode with nothing to report carries no Notes heading", () => {
  const comment = renderSummary(quiet);
  assert.equal(
    comment,
    [
      "**Squiz review — 1 round, 0 findings**",
      "",
      "Fixed 0 · Withdrawn 0 · Open 0 · Disputed 0",
      "20,100 tokens over 1 round: 20,100 · $0.0061",
      "Reviewed by `pi` on `openai/gpt-5-mini`",
      "",
      "**Needs a person**",
      "",
      "Nothing needs a person.",
      "",
      "**Rounds**",
      "",
      "- Round 1 at 3f9c2e0: found nothing new and ruled on nothing",
    ].join("\n"),
  );
  assert.ok(!comment.includes("Notes"), `a quiet episode carried a Notes heading: ${comment}`);
});

/**
 * The marker is what separates the summary from every comment the reviewer
 * posted, and `**Squiz review` is a prefix of `**Squiz reviewer`, so the
 * character after the name is the whole of the difference.
 */
test("the first line opens with the summary's marker and not the reviewer's", () => {
  const comment = renderSummary(quiet);
  assert.ok(comment.startsWith("**Squiz review — "), `the marker is missing: ${comment}`);
  assert.ok(
    !comment.startsWith("**Squiz reviewer"),
    `the summary opened with the reviewer's marker: ${comment}`,
  );
});

// Raised, in Notes, and carrying none of the four statuses.
test("a finding about the change as a whole that no file could hold counts and carries no status", () => {

  const comment = renderSummary({
    ...quiet,
    findings: posted(noted(onTheChange("the feature is already in `src/scheduler.ts`"))),
  });
  assert.equal(
    comment,
    [
      "**Squiz review — 1 round, 1 finding**",
      "",
      "Fixed 0 · Withdrawn 0 · Open 0 · Disputed 0",
      "20,100 tokens over 1 round: 20,100 · $0.0061",
      "Reviewed by `pi` on `openai/gpt-5-mini`",
      "",
      "**Needs a person**",
      "",
      "Nothing needs a person.",
      "",
      "**Rounds**",
      "",
      "- Round 1 at 3f9c2e0: found nothing new and ruled on nothing",
      "",
      "**Notes**",
      "",
      "- About the change as a whole: the feature is already in `src/scheduler.ts` (no thread could be opened for it)",
    ].join("\n"),
  );
});

/**
 * The location is carried as text precisely so that Notes can print it: no
 * thread was opened, so it is the whole of what a person has to go on.
 */
test("a finding no thread could hold is given the location the reviewer gave it", () => {
  const comment = renderSummary({
    ...quiet,
    findings: posted(
      noted(onLine("src/queue.ts", 134, "Retry backoff resets"), "src/queue.ts:134"),
      noted(onFile("src/retry.ts", "Nothing in this file is reached"), "src/retry.ts"),
    ),
  });
  assert.ok(
    comment.endsWith(
      [
        "**Notes**",
        "",
        "- `src/queue.ts:134` — Retry backoff resets (no thread could be opened for it)",
        "- `src/retry.ts` — Nothing in this file is reached (no thread could be opened for it)",
      ].join("\n"),
    ),
    `the unanchored findings were not given their locations: ${comment}`,
  );
  assert.ok(comment.includes("2 findings"), `the unanchored findings were not counted: ${comment}`);
});

/**
 * An earlier round's findings reach the summary as the lines that round's own
 * Notes would have carried, because nothing else of them was kept.
 */
test("an earlier round's findings no thread holds are counted and named in Notes", () => {
  const comment = renderSummary({
    ...quiet,
    findings: posted(noted(onTheChange("The retry queue duplicates the scheduler"))),
    earlier: ["`src/cache.ts:12` — The cache is never cleared (no thread could be opened for it)"],
  });
  assert.equal(
    comment,
    [
      "**Squiz review — 1 round, 2 findings**",
      "",
      "Fixed 0 · Withdrawn 0 · Open 0 · Disputed 0",
      "20,100 tokens over 1 round: 20,100 · $0.0061",
      "Reviewed by `pi` on `openai/gpt-5-mini`",
      "",
      "**Needs a person**",
      "",
      "Nothing needs a person.",
      "",
      "**Rounds**",
      "",
      "- Round 1 at 3f9c2e0: found nothing new and ruled on nothing",
      "",
      "**Notes**",
      "",
      "- `src/cache.ts:12` — The cache is never cleared (no thread could be opened for it)",
      "- About the change as a whole: The retry queue duplicates the scheduler (no thread could be opened for it)",
    ].join("\n"),
  );
});

/** A finding the reviewer marked as there before the change, as the summary carries it. */
function predating(finding: Finding, location?: string): FindingOutcome {
  return { outcome: "pre-existing", finding: { ...finding, preExisting: true }, location };
}

test("#763: defects older than the change are listed at their severity under their own heading, and neither need a person nor appear in Notes", () => {
  const comment = renderSummary({
    ...quiet,
    threads: [thread("fixed", "src/ui/card.ts:88", "The flag is never read")],
    findings: posted(
      predating({ ...onLine("src/cache.ts", 12, "The cache key ignores the locale"), severity: "high" }, "src/cache.ts:12"),
      predating({ ...onFile("src/retry.ts", "Nothing in this file is reached"), severity: "medium" }, "src/retry.ts"),
      predating({ ...onTheChange("Two schedulers run side by side"), severity: "low" }),
    ),
    earlierPreExisting: ["Raised in round 1 and not raised again: `src/clock.ts:4` — The clock ignores daylight saving (medium)"],
  });
  assert.equal(
    comment,
    [
      "**Squiz review — 1 round, 5 findings**",
      "",
      "Fixed 1 · Withdrawn 0 · Open 0 · Disputed 0",
      "20,100 tokens over 1 round: 20,100 · $0.0061",
      "Reviewed by `pi` on `openai/gpt-5-mini`",
      "",
      "**Needs a person**",
      "",
      "Nothing needs a person.",
      "",
      "**Existed before this change**",
      "",
      "The reviewer found these in code this change did not introduce. No thread was opened for them, and none holds the review open.",
      "",
      "- `src/cache.ts:12` — The cache key ignores the locale (high)",
      "- `src/retry.ts` — Nothing in this file is reached (medium)",
      "- About the code as a whole: Two schedulers run side by side (low)",
      "- Raised in round 1 and not raised again: `src/clock.ts:4` — The clock ignores daylight saving (medium)",
      "",
      "**Rounds**",
      "",
      "- Round 1 at 3f9c2e0: found nothing new and ruled on nothing",
    ].join("\n"),
  );
});

/**
 * `headline` is null where the reviewer left it blank, so a summary that
 * interpolated it would print a line that stops after the location and reads as
 * a rendering that broke.
 */
test("a finding whose headline the reviewer left blank still reads as a sentence", () => {
  const comment = renderSummary({
    ...quiet,
    threads: [thread("open", "src/queue.ts:134", null)],
  });
  assert.ok(
    comment.includes(
      "- `src/queue.ts:134` — The reviewer left this finding's headline blank (open)",
    ),
    `a blank headline rendered as a line with a hole in it: ${comment}`,
  );
  assert.ok(!comment.includes("— null"), `the null headline was interpolated: ${comment}`);
});

// The threads keep the order they were classified in, which is the pull
// request's own order and not a grouping by status.
/**
 * A headline is the reviewer's own text and reaches the summary unchanged.
 * `readFinding` accepts a newline in one, and only the comment renderer collapsed
 * it, so a thread this round opened carries the newline into the summary while a
 * thread handed over does not. One finding then renders as two bullets under a
 * count that says one.
 */
test("a headline carrying newlines is one line of the summary, not two", () => {
  const broken = "Cache key misses the tenant\n\n- Reproduction detail";
  const summary = renderSummary({
    ...quiet,
    rounds: [round(0.0061, 20_100)],
    threads: [thread("open", "src/cache.ts:12", broken)],
    findings: posted(noted(onTheChange(broken)), noted(onLine("src/a.ts", 4, broken), "src/a.ts:4")),
  });

  assert.match(
    summary,
    /^- `src\/cache\.ts:12` — Cache key misses the tenant - Reproduction detail \(open\)$/mu,
    summary,
  );
  assert.equal(
    summary.split("\n").filter((each) => each.startsWith("- ") && !each.startsWith("- Round ")).length,
    3,
    `three findings rendered as more than three bullets:\n${summary}`,
  );
  assert.ok(!summary.includes("\n\n- Reproduction"), `a headline opened a block:\n${summary}`);
});

// Whitespace is all a headline has to be for the collapse to leave nothing, and a
// line naming neither a headline nor its absence reads as a rendering that broke.
test("a headline that is nothing but whitespace is named as missing", () => {
  const summary = renderSummary({
    ...quiet,
    rounds: [round(0.0061, 20_100)],
    threads: [thread("open", "src/cache.ts:12", "  \n ")],
  });

  assert.match(summary, /— The reviewer left this finding's headline blank \(open\)$/mu, summary);
});

test("the unsettled findings keep the order they were classified in", () => {
  const comment = renderSummary({
    ...quiet,
    threads: [
      thread("disputed", "src/a.ts:1", "First"),
      thread("fixed", "src/b.ts:2", "Second"),
      thread("open", "src/c.ts:3", "Third"),
    ],
  });
  assert.ok(
    comment.includes(
      ["- `src/a.ts:1` — First (disputed)", "- `src/c.ts:3` — Third (open)"].join("\n"),
    ),
    `the unsettled findings were reordered: ${comment}`,
  );
});

test("the round cap is a note, because nothing reviewed what is still open again", () => {
  const comment = renderSummary({
    ...quiet,
    threads: [thread("open", "src/queue.ts:134", "Retry backoff resets")],
    because: "round-cap",
  });
  assert.ok(
    comment.endsWith(
      [
        "**Notes**",
        "",
        "- The episode ended at its round cap rather than with nothing left open",
      ].join("\n"),
    ),
    `the round cap was not noted: ${comment}`,
  );
});

/**
 * A killed reviewer and a finished one both leave findings on the pull request,
 * so this line is the whole of what tells a person the review stopped early.
 */
test("a round the time bound cut short is a note naming the round and the bound", () => {
  const comment = renderSummary({
    ...quiet,
    rounds: [
      round(0.0061, 20_100),
      { ...round(0.0042, 9_800), elapsedSeconds: 481.7, cutShortAtSeconds: 480 },
      { ...round(0.0013, 3_100), elapsedSeconds: 40.2 },
    ],
    because: "round-cap",
  });
  assert.ok(
    comment.endsWith(
      [
        "**Notes**",
        "",
        "- The review was cut short by the 480-second time bound in round 2, and the round kept only the findings it had reported by then",
        "- The episode ended at its round cap rather than with nothing left open",
      ].join("\n"),
    ),
    `the cut was not noted: ${comment}`,
  );
});

test("the token bound is a note", () => {
  const comment = renderSummary({ ...quiet, because: "token-bound" });
  assert.ok(
    comment.endsWith("- The episode ended at the token bound rather than with nothing left open"),
    `the token bound was not noted: ${comment}`,
  );
});

/** The state the last round reviewed, and states queued behind it, each a different head commit. */
const reviewed = { head: "3f9c2e07b1d4a8c6e5f0923b7a1d6c4e8b2f5a90", activity: null };
const later = { head: "8d21a4f0c3b2e1d4a5f6b7c8d9e0f1a2b3c4d5e6", activity: null };
const laterStill = { head: "c47e19b2a0d3f5e6c7b8a9d0e1f2a3b4c5d6e7f8", activity: "PRRC_kwDOL7tYbc6OmQx7a" };

/** A state the close recorded not reviewed, with the reason its record carries. */
function stopped(state: { readonly head: string; readonly activity: string | null }, at: string) {
  const reason = `the episode closed at ${at}, after reviewing 3f9c2e0`;
  return { ...state, status: "not reviewed", reason } as const;
}

test("the round cap names each state it left not reviewed, after threads were left open", () => {
  const comment = renderSummary({
    ...quiet,
    threads: [thread("open", "src/queue.ts:134")],
    because: "round-cap",
    leftNotReviewed: {
      bound: "round-cap",
      after: reviewed,
      states: [stopped(later, "the round cap"), stopped(laterStill, "the round cap")],
    },
  });
  assert.ok(
    comment.endsWith(
      "**Notes**\n\n" +
        "- The episode ended at its round cap rather than with nothing left open," +
        " and did not review 8d21a4f or c47e19b",
    ),
    `the states the cap left were not named: ${comment}`,
  );
});

test("the token bound names the state it left not reviewed, after threads were left open", () => {
  const comment = renderSummary({
    ...quiet,
    threads: [thread("open", "src/queue.ts:134")],
    because: "token-bound",
    leftNotReviewed: { bound: "token-bound", after: reviewed, states: [stopped(later, "the token bound")] },
  });
  assert.ok(
    comment.endsWith(
      "**Notes**\n\n" +
        "- The episode ended at the token bound rather than with nothing left open," +
        " and did not review 8d21a4f",
    ),
    `the state the bound left was not named: ${comment}`,
  );
});

test("#915: a failed round that spent the token bound says the budget ran out, names the state it left not reviewed, and asks for a person", () => {
  const comment = renderSummary({
    ...quiet,
    because: "token-bound",
    failed: true,
    leftNotReviewed: { bound: "token-bound", after: reviewed, states: [stopped(later, "the token bound")] },
  });
  assert.ok(
    comment.endsWith(
      "**Notes**\n\n" +
        "- The budget ran out before the review could be completed: the last attempt failed, and spent the last of the token bound." +
        " Squiz did not review 8d21a4f. A person needs to look at this change.",
    ),
    `the summary does not say the budget ran out: ${comment}`,
  );
});

// Attempts that were no round can reach the token bound, and close an episode
// that ran no round at all.
test("#945: an episode that ran no round carries no spend line, and leaves no gap where it was", () => {
  assert.equal(
    renderSummary({ ...quiet, rounds: [], because: "token-bound", failed: true }),
    [
      "**Squiz review — 0 rounds, 0 findings**",
      "",
      "Fixed 0 · Withdrawn 0 · Open 0 · Disputed 0",
      "",
      "**Needs a person**",
      "",
      "Nothing needs a person.",
      "",
      "**Notes**",
      "",
      "- The budget ran out before the review could be completed: the last attempt failed, and spent the last of the token bound. A person needs to look at this change.",
    ].join("\n"),
  );
});

/**
 * The close is `nothing-open`, which alone is no note. The cap still stopped the
 * queued state, and the note is the only place a person learns of it.
 */
test("the round cap names the state it left not reviewed, after nothing was left open", () => {
  const comment = renderSummary({
    ...quiet,
    because: "nothing-open",
    leftNotReviewed: { bound: "round-cap", after: reviewed, states: [stopped(later, "the round cap")] },
  });
  assert.equal(
    comment,
    [
      ...quietOpens,
      "- The episode ended at its round cap with nothing left open, and did not review 8d21a4f",
    ].join("\n"),
  );
});

test("the token bound names each state it left not reviewed, after nothing was left open", () => {
  const comment = renderSummary({
    ...quiet,
    because: "nothing-open",
    leftNotReviewed: {
      bound: "token-bound",
      after: reviewed,
      states: [stopped(later, "the token bound"), stopped(laterStill, "the token bound")],
    },
  });
  assert.equal(
    comment,
    [
      ...quietOpens,
      "- The episode ended at the token bound with nothing left open," +
        " and did not review 8d21a4f or c47e19b",
    ].join("\n"),
  );
});

// A reply with no commit after it is a state of its own with the same head.
test("states that differ only in their replies are each named with different replies, uncounted (#721)", () => {
  const firstReply = { head: reviewed.head, activity: "PRRC_kwDOL7tYbc6OmQx7a" };
  const secondReply = { head: reviewed.head, activity: "PRRC_kwDOL7tYbc6OmQx9z" };
  const comment = renderSummary({
    ...quiet,
    leftNotReviewed: {
      bound: "round-cap",
      after: reviewed,
      states: [stopped(firstReply, "the round cap"), stopped(secondReply, "the round cap")],
    },
  });
  assert.ok(
    comment.endsWith(
      "and did not review 3f9c2e0 with different replies or 3f9c2e0 with different replies",
    ),
    `the states were not each named with different replies: ${comment}`,
  );
});

test("three states left not reviewed are listed with a comma and an or", () => {
  const third = { head: "0a1b2c3d4e5f60718293a4b5c6d7e8f901234567", activity: null };
  const comment = renderSummary({
    ...quiet,
    leftNotReviewed: {
      bound: "round-cap",
      after: reviewed,
      states: [stopped(later, "the round cap"), stopped(laterStill, "the round cap"), stopped(third, "the round cap")],
    },
  });
  assert.ok(
    comment.endsWith("and did not review 8d21a4f, c47e19b or 0a1b2c3"),
    `the three states were not listed: ${comment}`,
  );
});

/**
 * An episode that closed on no bound of its own writes no line about why. It is
 * what a close carrying no reason renders as, and a note reading as a bound
 * would say a cap was reached that was not.
 */
test("an episode closed by no bound at all notes none", () => {
  assert.equal(renderSummary({ ...quiet, because: null }), renderSummary(quiet));
});

/**
 * Nothing on the pull request carries a finding whose comment could not be
 * posted. The reviewer confirmed it and the harness lost it, so a comment that
 * left it out would read as a review that found nothing there. The summary
 * carries the failure because GitHub was reachable: it posted this comment.
 */
test("#913: a finding about the change as a whole whose comment could not be posted is named as about the change, not by its file", () => {
  const notes = unthreadedNotes(posted({ outcome: "failed", finding: onTheChange("The retry queue duplicates the scheduler"), reason: "gh answered HTTP 502" }));
  assert.deepEqual(notes, ["About the change as a whole: The retry queue duplicates the scheduler (raised, and its comment could not be posted)"]);
});

test("a finding whose comment could not be posted is counted and named in Notes", () => {
  const comment = renderSummary({
    ...quiet,
    findings: posted({
      outcome: "failed",
      finding: onLine("src/queue.ts", 134, "Retry backoff resets"),
      reason: "gh answered HTTP 422",
    }),
  });
  assert.equal(
    comment,
    [
      "**Squiz review — 1 round, 1 finding**",
      "",
      "Fixed 0 · Withdrawn 0 · Open 0 · Disputed 0",
      "20,100 tokens over 1 round: 20,100 · $0.0061",
      "Reviewed by `pi` on `openai/gpt-5-mini`",
      "",
      "**Needs a person**",
      "",
      "Nothing needs a person.",
      "",
      "**Rounds**",
      "",
      "- Round 1 at 3f9c2e0: found nothing new and ruled on nothing",
      "",
      "**Notes**",
      "",
      "- `src/queue.ts:134` — Retry backoff resets (raised, and its comment could not be posted)",
    ].join("\n"),
  );
});

/**
 * What GitHub said is the round's to report. It is unbounded text, and a newline
 * in it would put a line in a comment that nothing wrote.
 */
test("a thread kept open whose reason could not be posted is named in Notes (#511)", () => {
  const comment = renderSummary({
    ...quiet,
    threads: [{ ...thread("open", "src/queue.ts:134", "Retry backoff resets"), reasonUnposted: true }],
  });
  assert.ok(
    comment.endsWith(
      "**Notes**\n\n- `src/queue.ts:134` — Retry backoff resets (kept open, and the reviewer's reason could not be posted on its thread)",
    ),
    `the thread was not named in Notes: ${comment}`,
  );
});

/** The thread a finding's comment opened on `file:line`, as the round handed it over. */
function handedOver(id: string, file: string, line: number, headline: string): ReviewThread {
  return {
    id,
    isResolved: false,
    isOutdated: false,
    path: file,
    anchor: { at: "line", line },
    comments: [
      {
        id: `PRRC_of_${id}`,
        databaseId: 1,
        author: "squiz",
        body: renderComment(onLine(file, line, headline)),
        createdAt: "2026-09-06T07:13:05Z",
      },
    ],
  };
}

test("each ruling that could not be applied is a Notes line saying what the reviewer ruled (#605)", () => {
  const notes = unappliedNotes(
    [
      handedOver("PRRT_fixed", "src/queue.ts", 134, "Retry backoff resets"),
      handedOver("PRRT_open", "src/queue.ts", 140, "The cap is never read"),
      handedOver("PRRT_silent", "src/cache.ts", 12, "The cache is never cleared"),
      handedOver("PRRT_twice", "src/cache.ts", 30, "The key ignores the locale"),
    ],
    {
      threads: [
        { thread: "PRRT_fixed", ruled: "fixed", outcome: "failed", reason: "GitHub answered 502" },
        { thread: "PRRT_open", ruled: "open", outcome: "failed", reason: "GitHub answered 403" },
        { thread: "PRRT_silent", ruled: null, outcome: "failed", reason: "GitHub answered 403" },
        { thread: "PRRT_twice", ruled: "fixed", outcome: "closed" },
      ],
      unapplied: [
        {
          thread: "PRRT_twice",
          verdict: "open",
          reason: "the reviewer ruled on that thread more than once, and the first ruling stands",
        },
        { thread: "PRRT_invented", verdict: "withdrawn", reason: "no thread with that id was handed to the reviewer" },
      ],
    },
  );

  assert.deepEqual(notes, [
    "`src/queue.ts:134` — Retry backoff resets (ruled fixed, and the thread could not be resolved)",
    "`src/queue.ts:140` — The cap is never read (ruled open, and the thread could not be re-opened)",
    "`src/cache.ts:12` — The cache is never cleared (given no ruling, which keeps it open, and the thread could not be re-opened)",
    "`src/cache.ts:30` — The key ignores the locale (ruled open a second time, which was not applied: the first ruling stands)",
    "A ruling of withdrawn on thread `PRRT_invented`, which was not handed to the reviewer, was not applied",
  ]);
});

test("the rulings that could not be applied are listed in Notes (#605)", () => {
  const comment = renderSummary({
    ...quiet,
    unapplied: ["`src/queue.ts:134` — Retry backoff resets (ruled fixed, and the thread could not be resolved)"],
  });
  assert.ok(
    comment.endsWith(
      "**Notes**\n\n- `src/queue.ts:134` — Retry backoff resets (ruled fixed, and the thread could not be resolved)",
    ),
    `the ruling was not named in Notes: ${comment}`,
  );
});

test("the reason the comment could not be posted stays out of the summary", () => {
  const comment = renderSummary({
    ...quiet,
    findings: posted({
      outcome: "failed",
      finding: onFile("src/retry.ts", "Nothing in this file is reached"),
      reason: "gh answered HTTP 422\nValidation Failed",
    }),
  });
  assert.ok(
    comment.endsWith(
      "- `src/retry.ts` — Nothing in this file is reached (raised, and its comment could not be posted)",
    ),
    `the file-scoped finding was not named: ${comment}`,
  );
  assert.ok(!comment.includes("422"), `GitHub's own words reached the summary: ${comment}`);
});

/** The line of a summary of `rounds` that names the reviewer, where there is one. */
function reviewerLine(rounds: readonly RoundRecord[]): string | undefined {
  return renderSummary({ ...quiet, rounds })
    .split("\n")
    .find((line) => line.startsWith("Reviewed by"));
}

test("every round on one model names the reviewer and the model once (#271)", () => {
  assert.equal(
    reviewerLine([round(0.0061, 20_100), round(0.0044, 16_400)]),
    "Reviewed by `pi` on `openai/gpt-5-mini`",
  );
});

// The configured model never reaches the composer, so a round whose run reported
// none has nothing to name but that it is unknown.
test("a round whose run reported no model reads as an unknown model (#271)", () => {
  assert.equal(
    reviewerLine([{ dollars: 0.0061, tokens: 20_100, messages: 4, ...ran }]),
    "Reviewed by `pi` on an unknown model",
  );
});

test("rounds that ran different models name each model with its rounds (#271)", () => {
  const on = (model: string): RoundRecord => ({ ...round(0.0061, 20_100), models: [model] });
  assert.equal(
    reviewerLine([on("openai/gpt-5-mini"), on("deepseek/deepseek-v4-pro"), on("openai/gpt-5-mini")]),
    "Reviewed by `pi` on `openai/gpt-5-mini` in rounds 1 and 3, and on `deepseek/deepseek-v4-pro` in round 2",
  );
});

test("a round that reported no model is named among the rounds that did (#271)", () => {
  const unreported: RoundRecord = { dollars: 0, tokens: 0, messages: 0, ...ran };
  assert.equal(
    reviewerLine([round(0.0061, 20_100), unreported, round(0.0044, 16_400), round(0.0044, 16_400)]),
    "Reviewed by `pi` on `openai/gpt-5-mini` in rounds 1, 3 and 4, and on an unknown model in round 2",
  );
});

test("a round that ran two models names both, where every round ran both (#271)", () => {
  const both: RoundRecord = { ...round(0, 18_200), models: ["gpt-5-mini", "claude-haiku-4.5"], reviewer: "copilot" };
  assert.equal(reviewerLine([both, both]), "Reviewed by `copilot` on `gpt-5-mini` and `claude-haiku-4.5`");
});

test("rounds run by different reviewers name each reviewer with its rounds (#271)", () => {
  const copilot: RoundRecord = { ...round(0, 18_200), models: ["gpt-5-mini"], reviewer: "copilot" };
  assert.equal(
    reviewerLine([round(0.0061, 20_100), round(0.0044, 16_400), copilot]),
    "Reviewed by `pi` on `openai/gpt-5-mini` in rounds 1 and 2, and by `copilot` on `gpt-5-mini` in round 3",
  );
});

test("an episode that ran no round names no reviewer (#271)", () => {
  assert.equal(reviewerLine([]), undefined);
});

// A model's name is the CLI's own text, and a newline in it would end the line.
test("a model named with a newline or a backtick stays one line and one code span (#271)", () => {
  const odd: RoundRecord = { ...round(0.0061, 20_100), models: ["gpt-5\n# mini", "a`b"] };
  assert.equal(reviewerLine([odd]), "Reviewed by `pi` on `gpt-5 # mini` and ``a`b``");
});

/** A round entry with the work it recorded. */
function ruledRound(
  head: string,
  raised: number,
  ruled: { fixed: number; withdrawn: number; open: number },
): RoundRecord {
  return { ...round(0.001, 1_000), head, raised, ruled };
}

const nothingRuled = { fixed: 0, withdrawn: 0, open: 0 };

test("the summary lists each round with its commit, what it raised and what it ruled (#586)", () => {
  const comment = renderSummary({
    ...quiet,
    rounds: [
      ruledRound("3f9c2e0aa11", 3, nothingRuled),
      ruledRound("1b86987bb22", 1, { fixed: 2, withdrawn: 1, open: 1 }),
      ruledRound("8d21a4fcc33", 0, { fixed: 1, withdrawn: 0, open: 0 }),
      ruledRound("9a0b1c2dd44", 0, nothingRuled),
    ],
  });
  assert.equal(
    comment,
    [
      "**Squiz review — 4 rounds, 0 findings**",
      "",
      "Fixed 0 · Withdrawn 0 · Open 0 · Disputed 0",
      "4,000 tokens over 4 rounds: 1,000, 1,000, 1,000, 1,000 · $0.0040",
      "Reviewed by `pi` on `openai/gpt-5-mini`",
      "",
      "**Needs a person**",
      "",
      "Nothing needs a person.",
      "",
      "**Rounds**",
      "",
      "- Round 1 at 3f9c2e0: raised 3 findings",
      "- Round 2 at 1b86987: raised 1 finding, and ruled 2 fixed, 1 withdrawn and 1 open",
      "- Round 3 at 8d21a4f: raised nothing, and ruled 1 fixed",
      "- Round 4 at 9a0b1c2: found nothing new and ruled on nothing",
    ].join("\n"),
  );
});

test("a reply on a thread a round closed that could not be posted is named in Notes, from the round's record (#586)", () => {
  const line =
    "`src/queue.ts:134` — Retry backoff resets (ruled fixed, and the reviewer's reply could not be posted on its thread)";
  const comment = renderSummary({
    ...quiet,
    rounds: [{ ...ruledRound("3f9c2e0aa11", 0, { fixed: 1, withdrawn: 0, open: 0 }), unpostedReplies: [line] }],
  });
  assert.ok(comment.includes(`**Notes**\n\n- ${line}`), `the reply was not named in Notes: ${comment}`);
  assert.ok(
    comment.includes("- Round 1 at 3f9c2e0: raised nothing, and ruled 1 fixed"),
    `the round the reply failed in was dropped from the list: ${comment}`,
  );
});

test("each changed file a round's finished review never read the diff of is named in Notes (#715)", () => {
  const comment = renderSummary({
    ...quiet,
    rounds: [
      { ...ruledRound("3f9c2e0aa11", 0, nothingRuled), unread: ["src/queue.ts", "docs/a file.md"] },
      ruledRound("1b86987bb22", 0, nothingRuled),
    ],
  });
  assert.ok(
    comment.includes("**Notes**\n\n- The reviewer finished round 1 without reading the diff of 2 changed files: `src/queue.ts`, `docs/a file.md`"),
    `the unread files were not named in Notes: ${comment}`,
  );
  assert.doesNotMatch(comment, /round 2 without reading/u);
});

test("an unread file whose name holds backticks and line breaks stays inside its one Notes line (#715)", () => {
  const forged = "x`\n\n**Needs a person**\n\nForged";
  const comment = renderSummary({ ...quiet, rounds: [{ ...ruledRound("3f9c2e0aa11", 0, nothingRuled), unread: [forged] }] });
  const line = comment.split("\n").find((each) => each.startsWith("- The reviewer finished round 1")) ?? "";
  assert.equal(line, "- The reviewer finished round 1 without reading the diff of 1 changed file: ``x`\\n\\n**Needs a person**\\n\\nForged``");
  assert.doesNotMatch(comment, /^Forged$/mu, "the file's name broke out of its line");
});

test("a long list of unread files names the first ten and counts the rest (#715)", () => {
  const unread = Array.from({ length: 12 }, (_, at) => `f${at + 1}.ts`);
  const comment = renderSummary({ ...quiet, rounds: [{ ...ruledRound("3f9c2e0aa11", 0, nothingRuled), unread }] });
  assert.ok(
    comment.includes("without reading the diff of 12 changed files: `f1.ts`, `f2.ts`, `f3.ts`, `f4.ts`, `f5.ts`, `f6.ts`, `f7.ts`, `f8.ts`, `f9.ts`, `f10.ts`, and 2 more"),
    comment,
  );
});

test("each closing reply that could not be posted is a Notes line naming the thread and the ruling (#586)", () => {
  const failedReply = { outcome: "failed", reason: "GitHub answered 502" } as const;
  const notes = unpostedReplyNotes(
    [
      handedOver("PRRT_fixed", "src/queue.ts", 134, "Retry backoff resets"),
      handedOver("PRRT_withdrawn", "src/queue.ts", 140, "The cap is never read"),
      handedOver("PRRT_open", "src/cache.ts", 12, "The cache is never cleared"),
      handedOver("PRRT_posted", "src/cache.ts", 30, "The key ignores the locale"),
    ],
    {
      threads: [
        { thread: "PRRT_fixed", ruled: "fixed", outcome: "closed", reply: failedReply },
        { thread: "PRRT_withdrawn", ruled: "withdrawn", outcome: "failed", reason: "GitHub answered 502", reply: failedReply },
        { thread: "PRRT_open", ruled: "open", outcome: "left-open", reply: failedReply },
        { thread: "PRRT_posted", ruled: "fixed", outcome: "closed", reply: { outcome: "acted" } },
      ],
      unapplied: [],
    },
  );

  assert.deepEqual(notes, [
    "`src/queue.ts:134` — Retry backoff resets (ruled fixed, and the reviewer's reply could not be posted on its thread)",
    "`src/queue.ts:140` — The cap is never read (ruled withdrawn, and the reviewer's reply could not be posted on its thread)",
  ]);
});

/** A Copilot round on `model`, reviewing work the coding agent did on `codingAgent`, or on a model the stop did not name. */
function copilotRound(model: string | undefined, codingAgent: string | undefined): RoundRecord {
  return {
    ...round(0, 18_200),
    reviewer: "copilot",
    ...(model === undefined ? { models: undefined } : { models: [model] }),
    ...(codingAgent === undefined ? {} : { codingAgentModel: codingAgent }),
  };
}

test("#922: each round the reviewer ran on the coding agent's own model is named in Notes, and no other", () => {
  const comment = renderSummary({
    ...quiet,
    rounds: [
      copilotRound("claude-sonnet-5.5", "claude-sonnet-5-5"),
      // The stop named no model, as Copilot's never does.
      copilotRound("claude-sonnet-5.5", undefined),
      copilotRound("gpt-6.1-sol", "claude-sonnet-5-5"),
      // The run reported no model.
      copilotRound(undefined, "claude-sonnet-5-5"),
      copilotRound("claude-sonnet-5.5", "claude-sonnet-5-5[1m]"),
      copilotRound("claude-haiku-5.5", "claude-haiku-5-5"),
    ],
  });
  const notes = comment.split("**Notes**\n\n")[1];
  assert.equal(
    notes,
    [
      "- The reviewer ran on the coding agent's own model, `claude-sonnet-5.5`, in rounds 1 and 5",
      "- The reviewer ran on the coding agent's own model, `claude-haiku-5.5`, in round 6",
    ].join("\n"),
    `the comment read:\n${comment}`,
  );
});

test("#922: rounds whose reviewers spelled the coding agent's model differently share one Notes line, in the first round's spelling", () => {
  const comment = renderSummary({
    ...quiet,
    rounds: [
      copilotRound("claude-sonnet-5.5", "claude-sonnet-5-5"),
      { ...round(0.001, 1_000), models: ["anthropic/claude-sonnet-5-5"], codingAgentModel: "claude-sonnet-5-5" },
      { ...round(0.001, 1_000), models: ["anthropic/claude-sonnet-5-5", "openrouter/anthropic/claude-sonnet-5-5"], codingAgentModel: "claude-sonnet-5-5" },
    ],
  });
  assert.equal(
    comment.split("**Notes**\n\n")[1],
    "- The reviewer ran on the coding agent's own model, `claude-sonnet-5.5`, in rounds 1, 2 and 3",
    `the comment read:\n${comment}`,
  );
});
