/**
 * `squiz review <key>`: trigger a review of the change's state, then
 * wait for that state's round and print what it reached.
 *
 * Five things here fail silently when wrong:
 *
 * - The result of another state. The run waits on the record for the state its
 *   trigger read, its head and its activity, and never on the newest record. The
 *   one exception is a state reviewed clean with a later one queued behind it,
 *   which waits for the state the queue ends on.
 * - A deadline read as a failure. A run whose deadline arrives while its state
 *   is queued or under review exits 4, and the round goes on in its host.
 * - A wait that spins. The state file is read without the lock, because every
 *   write replaces it whole, and read again only after a pause.
 * - A newer state nobody queued. The round host can be the first to read one,
 *   when GitHub answered the trigger with the head from before a push, and a
 *   run waiting on the state it superseded would wait out its deadline with no
 *   round running. The run triggers again, which queues it.
 * - A host whose start was unknown. It may never have started, and then nothing
 *   takes the state, so the run waits on it only once a live host holds the lock.
 * - A push GitHub does not report yet. Its pull request still has the head from
 *   before the push, whose result is not the pushed commit's. The run asks again
 *   until GitHub reports the push, and never decides on the older head.
 *
 * Stopping the command ends only the wait: the round host was started in a
 * session of its own, and nothing here signals it.
 */

import { join, relative } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { defaultsLine, findProjectConfig, type Config, type ProjectConfig } from "../config/config.ts";
import { readComment } from "../findings/comment.ts";
import { failureLine } from "../hook/report.ts";
import { trigger as triggerReview, type HostCommand, type Triggered, type TriggerRequest } from "../host/trigger.ts";
import { episodeOver, readState, type EpisodeState } from "../loop/episode-state.ts";
import { archivedEpisodes } from "../loop/archive.ts";
import { episodeAt, type Episode } from "../loop/episode.ts";
import { lastReviewed, namedStates } from "../loop/round-end.ts";
import { recordFor, sameState, type ClosedOnFailure, type ClosingBound, type StateKey, type StateRecord } from "../loop/state-record.ts";
import { deadlineIn, type Deadline } from "../reviewers/deadline.ts";
import { lockHolder } from "../sessions/lock-file.ts";
import { stillRunning, type Presence, type ProcessIdentity } from "../sessions/process.ts";
import { venueFor, type Change, type ReviewThread, type Venue } from "../venues/venue.ts";
import { worktreeToplevel } from "../worktree/toplevel.ts";
import { printReview, unprinted, type Printed, type ReviewResult } from "./output.ts";

// Claude Code gives a shell command at most 600 seconds, and the minute left
// covers the process starting and stopping.
export const REVIEW_BUDGET_MS = 540_000;

const POLL_MS = 1_000;

// A result reached just before the deadline still has its threads read back,
// rather than becoming exit 4 for want of a listing.
const READ_BACK_FLOOR_MS = 10_000;

// A host that started takes its lock within a second or two of starting.
const HOST_START_MS = 10_000;

// Each `ps` run that tells whether the round host still holds its lock.
const HOST_CHECK_MS = 5_000;

// GitHub reports a push within seconds. One it has not reported in a minute is
// not one waiting longer will bring.
const PUSH_REPORTED_MS = 60_000;

export type ReviewRequest = {
  /** Where the command ran. */
  readonly directory: string;
  readonly key: string;
  /** Read for `HERDR_WORKSPACE_ID`, `HC_TERMINAL_ID` and `HC_TERMINAL_SOCKET`. */
  readonly environment: Readonly<Record<string, string | undefined>>;
  /** The run's one deadline, counted from its start. 540 seconds from now where not given. */
  readonly until?: Deadline;
  /** The pause between readings of the state file. */
  readonly pollMs?: number;
  /** How long a host whose start was unknown has to take its lock. 10 seconds where not given. */
  readonly hostStartMs?: number;
  /** `trigger` where not given. */
  readonly trigger?: (request: TriggerRequest) => Triggered;
  /** The venue the main worktree's `.squiz.json` names where not given. */
  readonly venue?: Venue;
  readonly presence?: (identity: ProcessIdentity, boundMs: number) => Presence;
  readonly host?: (key: string) => HostCommand;
  /** The clock the wait for GitHub to report a push is read on. `Date.now` where not given. */
  readonly now?: () => number;
};

/** Trigger, wait and compose the run's output. Never throws for anything git, `gh` or the filesystem does. */
export async function runReview(request: ReviewRequest): Promise<Printed> {
  const until = request.until ?? deadlineIn(REVIEW_BUDGET_MS);
  const { directory } = request;
  // Nothing is written for a run that exits 1, so no episode is needed to print one.
  const notRun = (reason: string): Printed => unprinted(`no review ran: ${reason}`);

  const toplevel = worktreeToplevel(directory, until);
  if (toplevel.outcome === "failed") return notRun(`the worktree could not be resolved: ${toplevel.reason}`);
  let project: ProjectConfig;
  try {
    project = findProjectConfig(toplevel.path, until);
  } catch (cause) {
    // The settings refuse a value they cannot use by throwing.
    return notRun(cause instanceof Error ? cause.message : String(cause));
  }

  const printed = await reviewUnder(request, toplevel.path, until, project.config);
  // Running on the defaults changes neither the outcome nor the status, and is
  // otherwise told from running on a file only by the summary's reviewer line.
  const note = defaultsLine(project);
  return note === undefined ? printed : { ...printed, stderr: failureLine(note) + printed.stderr };
}

/** The run once `config` is read for `worktree`. */
async function reviewUnder(request: ReviewRequest, worktree: string, until: Deadline, config: Config): Promise<Printed> {
  const { directory, key } = request;
  const cap = config.rounds;
  const venue = request.venue ?? venueFor(config);
  // Named before the change is read, so a key that names no episode reads
  // nothing and makes nothing.
  const named = episodeAt(venue, worktree, key);
  if (named.outcome === "failed") return unprinted(`no review ran: ${named.reason}`);
  const { episode } = named;
  const print = (result: ReviewResult): Printed => printReview(result, episode);
  const notRun = (reason: string): Printed => print({ outcome: "not run", key, reason });

  const pollMs = request.pollMs ?? POLL_MS;
  const askOnce = (lookUpBy?: Deadline): Triggered =>
    (request.trigger ?? triggerReview)({
      directory,
      trigger: "review",
      key,
      venue,
      environment: request.environment,
      until,
      holdUnreported: true,
      ...(lookUpBy === undefined ? {} : { lookUpBy }),
      ...(request.presence === undefined ? {} : { presence: request.presence }),
      ...(request.host === undefined ? {} : { host: request.host }),
    });
  /**
   * A trigger asked again until GitHub reports the worktree's push. Where it has
   * not by the bound or the run's deadline, the run is `not reported`, which no
   * deadline turns into exit 4, because nothing was queued for either head.
   */
  const triggerNow = async (): Promise<Exclude<Triggered, { readonly outcome: "unreported" }> | NotReported> => {
    const now = request.now ?? Date.now;
    const started = now();
    const reportedBy = deadlineIn(PUSH_REPORTED_MS, now);
    const spent = (): boolean => reportedBy.passed() || until.passed();
    const notReported = ({ change }: Unreported): NotReported => ({
      outcome: "not reported",
      reason: `${change.name} still has ${change.head.slice(0, 7)} as its head after ${Math.round((now() - started) / 1_000)} seconds, though this worktree pushed ${change.unreported.slice(0, 7)} to it`,
    });
    let last: Unreported | undefined;
    for (;;) {
      // A lookup after the first is still the wait for GitHub, so the bound cuts it off too.
      const triggered = askOnce(last === undefined ? undefined : deadlineIn(Math.min(reportedBy.remaining(), until.remaining()), now));
      if (triggered.outcome !== "unreported") {
        // Only the lookup runs on the bound. What fails after it found the push is its own failure.
        const cutOff = triggered.outcome === "failed" && triggered.lookup === true;
        return last !== undefined && cutOff && spent() ? notReported(last) : triggered;
      }
      last = triggered;
      // Checked again after the pause, because a lookup on a spent deadline fails before GitHub is asked.
      if (!spent()) await sleep(Math.max(1, Math.min(pollMs, reportedBy.remaining(), until.remaining())));
      if (spent()) return notReported(triggered);
    }
  };
  const first = await triggerNow();
  if (first.outcome === "held") return print({ outcome: "held", key, line: first.line });
  if (first.outcome !== "decided") return notRun(first.reason);

  let triggered = first;
  let context: Context = { key, name: first.change.name, rerun: first.change.rerun, summaryAt: first.change.summaryAt, cap, own: first.state, followUp: first.change.followUp };
  const read = (): EpisodeState | string => {
    const found = readState(episode);
    if (found.outcome === "unreadable") return found.reason;
    return found.outcome === "read" ? found.state : { rounds: [], spentOutsideRounds: { dollars: 0, tokens: 0, messages: 0 } };
  };
  /**
   * `state`, or the state read again where it held a failed close its round
   * host stopped before recording. Nothing ever replaces such a close.
   *
   * The host can record the close and exit between the read and the check, so
   * a host found gone is followed by a second read, which is the one printed.
   */
  const observe = (state: EpisodeState, reread: () => EpisodeState | string): EpisodeState | string => {
    if (!provisionalClose(state.records ?? [])) return state;
    const gone = hostGone(episode.directory, request.presence ?? stillRunning);
    context = { ...context, hostGone: gone };
    return gone ? reread() : state;
  };
  const readHolding = (): EpisodeState | string => {
    const live = read();
    return typeof live === "string" ? live : holding(episode, live, context.own);
  };
  const finish = (settled: Settled, threads: readonly ReviewThread[]): Printed =>
    print(settled.kind === "result" ? settled.result : settled.compose(threads));
  const hostNamed = (): string => {
    const state = read();
    const record = typeof state === "string" ? undefined : recordFor(state.records ?? [], context.own);
    return record?.status === "reviewing" ? `round host ${record.host.pid}` : "the round host";
  };

  /** What the run prints from the latest trigger's decision alone, or `undefined` where it waits. */
  const decided = (): Printed | undefined => {
    const { decision, threads, host } = triggered;
    switch (decision.outcome) {
      case "closed": {
        // The close the trigger decided from, which a new head may have archived
        // and a later episode replaced since.
        const decidedFrom = triggered.read ?? read();
        if (typeof decidedFrom === "string") return notRun(decidedFrom);
        const state = observe(decidedFrom, read);
        if (typeof state === "string") return notRun(state);
        // A failed close still posting its summary is waited on, so its problems reach this run.
        if (closePosting(state.records ?? [], context)) return undefined;
        return print(closedResult(context, state, threads));
      }
      case "host-unknown":
        return notRun(`whether ${hostNamed()} for ${context.name} is still running could not be told: ${decision.reason}`);
      case "recover":
        // Nothing here recovers the round, so the run reports it killed, which is
        // what its record reads as. A new commit or reply is a state it never held.
        return print({
          outcome: "failed",
          key,
          name: context.name, rerun: context.rerun, summaryAt: context.summaryAt,
          reason: `${hostNamed()} for ${context.name} stopped before its round ended`,
          items: [],
        });
      case "result": {
        const held = readHolding();
        if (typeof held === "string") return notRun(held);
        const state = observe(held, readHolding);
        if (typeof state === "string") return notRun(state);
        const settled = settle({ ...context, recorded: true }, state);
        return settled === undefined ? undefined : finish(settled, threads);
      }
      case "queue":
      case "start-host":
      case "in-hand":
      case "left-failed":
        if (host.outcome === "failed") return notRun(`the round host could not be started: ${host.reason}`);
        // A queue another writer's close stopped leaves the state's old record.
        if (decision.outcome === "queue" && !triggered.queued) {
          const live = read();
          if (typeof live === "string") return notRun(live);
          const state = observe(live, read);
          if (typeof state === "string") return notRun(state);
          if (episodeOver(state, context.own) && !closePosting(state.records ?? [], context)) return print(closedResult(context, state, threads));
        }
        return undefined;
    }
  };

  const now = decided();
  if (now !== undefined) return now;

  let startUnknown = triggered.host.outcome === "unknown" ? triggered.host.reason : undefined;
  let startBy = deadlineIn(request.hostStartMs ?? HOST_START_MS);
  for (;;) {
    const held = readHolding();
    if (typeof held === "string") return notRun(held);
    const state = observe(held, readHolding);
    if (typeof state === "string") return notRun(state);
    const settled = settle({ ...context, recorded: false }, state);
    if (settled !== undefined) {
      if (settled.kind === "result") return print(settled.result);
      const listed = venue.listThreads(triggered.change, until.remaining() < READ_BACK_FLOOR_MS ? deadlineIn(READ_BACK_FLOOR_MS) : until);
      if (listed.outcome !== "listed") {
        const reason = `the threads on ${context.name} could not all be listed to print the review of ${context.own.head.slice(0, 7)}: ${listed.reason}`;
        return unprinted(reason);
      }
      return finish(settled, listed.threads);
    }
    const unqueued = unqueuedSuccessor(state, context.own);
    if (unqueued !== undefined && !until.passed()) {
      const again = await triggerNow();
      if (again.outcome === "held") return print({ outcome: "held", key, line: again.line });
      if (again.outcome === "not reported") return notRun(again.reason);
      if (again.outcome !== "decided") {
        // A trigger the run's own deadline cut off is the deadline arriving, not a review that could not run.
        return until.passed() ? print(stillReviewing(context, state)) : notRun(again.reason);
      }
      triggered = again;
      context = { ...context, name: again.change.name, rerun: again.change.rerun, summaryAt: again.change.summaryAt, followUp: again.change.followUp };
      // A trigger that read a state other than the one the record names waits on what it read.
      if (!sameState(again.state, unqueued)) context = { ...context, own: again.state };
      const acted = decided();
      if (acted !== undefined) return acted;
      if (again.host.outcome === "unknown") {
        startUnknown = again.host.reason;
        startBy = deadlineIn(request.hostStartMs ?? HOST_START_MS);
      }
    }
    // A host that may not have started is waited on once a live one holds the
    // lock, and reported once its time to take the lock has passed. A `ps` that
    // hangs is cut off with that time, so it cannot spend the run's deadline.
    const window = Math.min(startBy.remaining(), until.remaining());
    if (startUnknown !== undefined && hostRunning(episode.directory, request.presence ?? stillRunning, window)) {
      startUnknown = undefined;
    }
    if (startUnknown !== undefined && (startBy.passed() || until.passed())) {
      return print({
        outcome: "not run",
        key,
        reason: `whether the round host for ${context.name} started could not be told, and none has taken the review since: ${startUnknown}`,
        problems: [`\`squiz status\` shows whether one takes it later, and ${relative(episode.worktree, join(episode.directory, "host.log"))} holds what the host wrote`],
      });
    }
    if (until.passed()) return print(stillReviewing(context, state));
    const pause = Math.min(pollMs, startUnknown === undefined ? until.remaining() : Math.min(startBy.remaining(), until.remaining()));
    await sleep(Math.max(1, pause));
  }
}

/**
 * The state file holding `own`'s record: `live` where it does, and otherwise
 * the newest closed episode archived beside it that does. A round can close the
 * episode clean, and a new head start the next one, between two readings.
 */
function holding(episode: Episode, live: EpisodeState, own: StateKey): EpisodeState | string {
  if (recordFor(live.records ?? [], own) !== undefined) return live;
  const archives = archivedEpisodes(episode);
  if (archives.outcome === "failed") return archives.reason;
  for (const archive of [...archives.episodes].reverse()) {
    const read = readState(archive);
    // An archive that does not read may be the one holding the record.
    if (read.outcome === "unreadable") return read.reason;
    if (read.outcome === "read" && recordFor(read.state.records ?? [], own) !== undefined) return read.state;
  }
  return live;
}

/**
 * The state `own` was superseded by, followed to the last one, where no record
 * for it has been written. `undefined` once the episode has closed.
 */
function unqueuedSuccessor(state: EpisodeState, own: StateKey): StateKey | undefined {
  if (state.closeReported === true) return undefined;
  const records = state.records ?? [];
  let record = recordFor(records, own);
  // The count of records ends a loop of states superseding each other.
  for (let hops = 0; hops <= records.length && record?.status === "not reviewed" && record.supersededBy !== undefined; hops += 1) {
    const newer = recordFor(records, record.supersededBy);
    if (newer === undefined) return record.supersededBy;
    record = newer;
  }
  return undefined;
}

/** Whether a live process holds the episode's host lock, asked within `boundMs`. One nobody can tell running is not. */
function hostRunning(
  directory: string,
  presence: (identity: ProcessIdentity, boundMs: number) => Presence,
  boundMs: number,
): boolean {
  const holder = lockHolder(directory, "host.lock");
  return holder.outcome === "named" && presence(holder.holder, Math.max(1, boundMs)).outcome === "running";
}

/**
 * Whether the episode's round host is known to have stopped: no host lock, or a
 * lock whose holder is gone. A lock that cannot be read, and a holder `ps`
 * cannot tell running or gone, are not.
 */
function hostGone(
  directory: string,
  presence: (identity: ProcessIdentity, boundMs: number) => Presence,
): boolean {
  const holder = lockHolder(directory, "host.lock");
  if (holder.outcome === "absent") return true;
  return holder.outcome === "named" && presence(holder.holder, HOST_CHECK_MS).outcome === "gone";
}

/** GitHub did not report the worktree's push in time. */
type NotReported = { readonly outcome: "not reported"; readonly reason: string };

type Unreported = Extract<Triggered, { readonly outcome: "unreported" }>;

type Context = {
  readonly key: string;
  readonly name: Change["name"];
  readonly rerun: Change["rerun"];
  readonly summaryAt: Change["summaryAt"];
  readonly cap: number;
  readonly own: StateKey;
  readonly followUp: Change["followUp"];
  /**
   * True where the episode's round host was known to have stopped when the run
   * last read a failed close that host had not yet recorded.
   */
  readonly hostGone?: boolean;
};

/** Whether the run was handed a result already recorded, rather than one it waited for. */
type Waiting = Context & { readonly recorded: boolean };

/** What the run ends on. A result that prints threads is composed once they are read as they stand now. */
type Settled =
  | { readonly kind: "compose"; readonly compose: (threads: readonly ReviewThread[]) => ReviewResult }
  | { readonly kind: "result"; readonly result: ReviewResult };

type Reviewed = Extract<StateRecord, { readonly status: "reviewed"; readonly result: "exited" }>;

/** What the run's state has reached, or `undefined` while it is queued or under review. */
function settle(waiting: Waiting, state: EpisodeState): Settled | undefined {
  const records = state.records ?? [];
  // Every run on the episode waits while a failed close posts its summary,
  // whatever its own record says, so what the posting came to reaches it.
  if (closePosting(records, waiting)) return undefined;
  const record = recordFor(records, waiting.own);
  if (record === undefined) return state.closeReported === true ? closed(waiting, state) : undefined;
  return settleRecord(waiting, state, record);
}

/**
 * Whether a failed round's close is the one the round wrote before posting its
 * summary: it has no round until the round host records what the posting came to.
 */
function provisionalClose(records: readonly StateRecord[]): boolean {
  const failed = failedClose(records);
  return failed !== undefined && failed.round === undefined;
}

/** Whether a failed round's close is still posting its summary, under a round host that is running. */
function closePosting(records: readonly StateRecord[], context: Pick<Context, "hostGone">): boolean {
  return provisionalClose(records) && context.hostGone !== true;
}

/** The line for a failed close whose round host stopped before recording what its summary's posting came to. */
function unrecordedSummary(context: Pick<Context, "name">): string {
  return `the review of ${context.name} closed, and whether its summary was posted is not known: the round host stopped before recording it`;
}

/**
 * `hops` counts the states followed so far, from a clean state to the last
 * record and from a superseded state to its successor. A walk that visits each
 * record once takes fewer hops than there are records, so one that reaches that
 * many has come round to a state it already read, and waits.
 */
function settleRecord(waiting: Waiting, state: EpisodeState, record: StateRecord, hops = 0): Settled | undefined {
  if (hops >= (state.records ?? []).length) return undefined;
  switch (record.status) {
    case "queued":
    case "reviewing":
      return undefined;
    case "failed": {
      // A failed round that spent the last of the bounds closed the episode, which
      // a person takes from here, so its state is answered with the close.
      if (record.closed !== undefined) {
        // A close with no round is the one the round wrote before posting its
        // summary. The round host's record, with what the posting came to, follows.
        if (closePosting(state.records ?? [], waiting)) return undefined;
        const closing: ClosedFirst = { ...record, closed: record.closed };
        return compose((threads) => closedUnreviewed(waiting, state.records ?? [], closing, threads));
      }
      const later = closedLater(waiting, state, record);
      if (later !== "open") return later;
      return {
        kind: "result",
        result: { outcome: "failed", key: waiting.key, name: waiting.name, rerun: waiting.rerun, summaryAt: waiting.summaryAt, reason: record.reason, items: record.lines ?? [] },
      };
    }
    case "reviewed": {
      const later = record.result === "exited" && record.exitStatus === 2 ? closedLater(waiting, state, record) : "open";
      if (later !== "open") return later;
      if (record.result === "exited") return compose((threads) => roundResult(waiting, state, record, threads));
      return afterClean(waiting, state, record, hops);
    }
    case "not reviewed":
      return notReviewed(waiting, state, record, hops);
  }
}

/**
 * The close a later round reached, for a state whose round left threads open or
 * failed with rounds left. Nothing reviews a push after a close at a bound, so
 * the state is answered with that close rather than its own result.
 *
 * `"open"` where the episode is open, or closed clean, which a new head
 * reopens. `undefined` while the closing round's record is still to be
 * written, so what its summary's posting came to reaches the run.
 */
function closedLater(waiting: Waiting, state: EpisodeState, own: StateRecord): Settled | "open" | undefined {
  if (state.closeReported !== true || state.cleanClose !== undefined) return "open";
  const records = state.records ?? [];
  const failed = failedClose(records);
  if (failed !== undefined) return compose((threads) => closedUnreviewed(waiting, records, failed, threads));
  const closing = closingRecord(records);
  // A close with no closing record and no round under review has nothing more to wait for.
  if (closing === undefined) return closeUnrecorded(state) ? undefined : closed(waiting, state);
  // A state whose round failed was reviewed by no round, and is named as one the close left.
  const name = namedStates(null, records.slice(0, records.findIndex((held) => sameState(held, own)) + 1)).at(-1) ?? own.head.slice(0, 7);
  const handed = { state: own.status === "reviewed" ? undefined : name, closedAt: closedAtBound(waiting, state, closing.closedAt) };
  // The closing round's result is not one the run's own state produced.
  return compose((threads) => roundResult({ ...waiting, recorded: true }, state, closing, threads, handed));
}

/** Whether a close at a bound is written and the closing round's record is not yet: it is still posting its summary. */
function closeUnrecorded(state: EpisodeState): boolean {
  const records = state.records ?? [];
  return (
    state.closeReported === true &&
    state.cleanClose === undefined &&
    closingRecord(records) === undefined &&
    failedClose(records) === undefined &&
    records.some((record) => record.status === "reviewing")
  );
}

/**
 * The bound a close was reached at, where the close did not record it: a
 * closing round that left nothing open keeps none, and the states it left name it.
 */
function closedAtBound(context: Context, state: EpisodeState, recorded: ClosingBound | undefined): ClosingBound {
  const stopped = (state.records ?? [])
    .map((held) => (held.status === "not reviewed" ? STOPPED_BY_THE_CLOSE.exec(held.reason)?.[1] : undefined))
    .find((found) => found !== undefined) as ClosingBound | undefined;
  return recorded ?? stopped ?? (state.rounds.length >= context.cap ? "round cap" : "token bound");
}

/**
 * The result the queue ends on, for a state reviewed clean with a later state
 * queued behind it, or `undefined` while a state is still queued or under review.
 */
function afterClean(waiting: Waiting, state: EpisodeState, clean: StateRecord, hops: number): Settled | undefined {
  const records = state.records ?? [];
  const following = { ...waiting, recorded: false };
  if (state.closeReported === true) {
    const closing = closingRecord(records);
    if (closing !== undefined) return compose((threads) => roundResult(following, state, closing, threads));
    // The queue ended on a round that failed and closed the episode.
    const failed = failedClose(records);
    if (failed !== undefined) {
      // Until the round host records it, the close is still posting its summary.
      return closePosting(records, following) ? undefined : compose((threads) => closedUnreviewed(following, records, failed, threads));
    }
    // The closing round writes the close before it posts the summary, and its
    // record only after, so what the posting came to reaches the run from that record.
    if (records.some((record) => record.status === "reviewing")) return undefined;
    return closed(following, state);
  }
  if (records.some((record) => record.status === "queued" || record.status === "reviewing")) return undefined;
  const after = records.slice(records.findIndex((record) => sameState(record, clean)) + 1);
  const last = after.at(-1);
  // A last state reviewed clean has a later one queued behind it, still to be written.
  if (last === undefined || (last.status === "reviewed" && last.result === "clean, episode open")) return undefined;
  return settleRecord(following, state, last, hops + 1);
}

/**
 * A state no round took. One a later state superseded follows that state, or is
 * `undefined` until a trigger has queued it. One a close stopped, or one queued
 * after the close, is handed the close.
 */
function notReviewed(
  waiting: Waiting,
  state: EpisodeState,
  record: NotReviewed,
  hops: number,
): Settled | undefined {
  const records = state.records ?? [];
  if (supersededName(record) !== undefined) {
    // Followed by its full key alone, because the reason names only a commit
    // other states can share.
    const newer = record.supersededBy === undefined ? undefined : recordFor(records, record.supersededBy);
    if (newer === undefined) return undefined;
    return settleRecord({ ...waiting, recorded: false }, state, newer, hops + 1);
  }
  // A state the failed close left is answered once that close has its posting.
  if (closePosting(records, waiting)) return undefined;
  const closing = closingRecord(records);
  const stopped = STOPPED_BY_THE_CLOSE.exec(record.reason);
  if (state.closeReported === true && closing !== undefined && stopped !== null) {
    const closedAt = stopped[1] as ClosingBound;
    const left = records.filter((held) => held.status === "not reviewed" && held.reason === record.reason);
    const names = namedStates(closing, left);
    const name = names[left.findIndex((held) => sameState(held, record))] ?? record.head.slice(0, 7);
    return compose((threads) => roundResult(waiting, state, closing, threads, { state: name, closedAt }));
  }
  if (state.closeReported === true) return closed(waiting, state);
  const reason = `${waiting.name} at ${record.head.slice(0, 7)} was not reviewed: ${record.reason}`;
  return { kind: "result", result: { outcome: "not run", key: waiting.key, reason } };
}

type NotReviewed = Extract<StateRecord, { readonly status: "not reviewed" }>;

/** The reason of a state a round's close at a bound left queued behind it, capturing the bound. */
const STOPPED_BY_THE_CLOSE = /^the episode closed at the (round cap|token bound), after reviewing /u;

type Failed = Extract<StateRecord, { readonly status: "failed" }>;

/** The state whose failed round closed the episode, which carries the close. */
type ClosedFirst = Failed & { readonly closed: ClosedOnFailure };

/** The record of the failed round that closed the episode, where one did. */
function failedClose(records: readonly StateRecord[]): ClosedFirst | undefined {
  return records.find((held): held is ClosedFirst => held.status === "failed" && held.closed !== undefined);
}

/**
 * The close a failed round reached, for the run waiting on that round's state.
 * The state is named after the last state the episode reviewed, and its reason
 * is why the round failed.
 */
function closedUnreviewed(
  waiting: Waiting,
  records: readonly StateRecord[],
  first: ClosedFirst,
  threads: readonly ReviewThread[],
): ReviewResult {
  const { closed } = first;
  const problems = closed.problems ?? [];
  return {
    outcome: "closed unreviewed",
    key: waiting.key,
    name: waiting.name, rerun: waiting.rerun, summaryAt: waiting.summaryAt,
    exit: 3,
    state: namedStates(lastReviewed(records), [first])[0] ?? first.head.slice(0, 7),
    reason: first.reason,
    closedAt: closed.closedAt,
    threads: threads.filter((thread) => closed.openThreads.includes(thread.id)),
    // The close records a problem only where its summary is not on the pull request,
    // and one its round host never recorded may not be on it either.
    summarised: problems.length === 0 && first.round !== undefined,
    // Where the failure comment went follows what the close left failing.
    problems: [...problems, ...(first.round === undefined ? [unrecordedSummary(waiting)] : []), ...(first.lines ?? [])],
  };
}

const SUPERSEDED = "superseded by ";

/** The state that superseded `record` as its reason names it, or `undefined` where none did. */
function supersededName(record: NotReviewed): string | undefined {
  return record.reason.startsWith(SUPERSEDED) ? record.reason.slice(SUPERSEDED.length) : undefined;
}

function compose(build: (threads: readonly ReviewThread[]) => ReviewResult): Settled {
  return { kind: "compose", compose: build };
}

function closed(context: Context, state: EpisodeState): Settled {
  return compose((threads) => closedResult(context, state, threads));
}

/** The round that closed the episode: the last reviewed record with an exit that closes. */
function closingRecord(records: readonly StateRecord[]): Reviewed | undefined {
  return records.findLast(
    (record): record is Reviewed => record.status === "reviewed" && record.result === "exited" && record.exitStatus !== 2,
  );
}

/**
 * The result `record`'s round reached. `handed` is the close as a run on another
 * state is handed it, which exits 3 though nothing is open: `state` names the
 * run's own state where no round reviewed it.
 */
function roundResult(
  waiting: Waiting,
  state: EpisodeState,
  record: Reviewed,
  threads: readonly ReviewThread[],
  handed?: { readonly state: string | undefined; readonly closedAt: ClosingBound },
): ReviewResult {
  const round = record.round.number;
  const unposted = record.unposted;
  const lost =
    unposted === undefined
      ? []
      : [`round ${round} could not post ${unposted.failed} of its ${unposted.of} findings to ${waiting.name}`];
  // A round that left the episode open posted no summary, so stderr is where the
  // coding agent working it reads what no thread holds.
  const unthreaded = (record.unthreaded ?? []).map((note) => `round ${round} raised this on no thread: ${note}`);
  const problems = [...lost, ...unthreaded, ...(record.problems ?? [])];
  const base = {
    outcome: "reviewed" as const,
    key: waiting.key,
    name: waiting.name, rerun: waiting.rerun, summaryAt: waiting.summaryAt,
    commit: record.head.slice(0, 7),
    round,
    cap: waiting.cap,
    newFindings: record.newFindings,
    threads: threads.filter((thread) => record.openThreads.includes(thread.id)),
    recorded: waiting.recorded,
    problems,
  };
  switch (record.exitStatus) {
    case 2:
      return { ...base, exit: 2, followUp: waiting.followUp };
    case 0:
      if (handed !== undefined) return { ...base, exit: 3, closedAt: handed.closedAt, notReviewed: notReviewedAs(handed.state) };
      return { ...base, exit: 0 };
    case 3:
      return {
        ...base,
        exit: 3,
        // A record written before records kept the bound: the cap where it is spent.
        closedAt: record.closedAt ?? (state.rounds.length >= waiting.cap ? "round cap" : "token bound"),
        notReviewed: notReviewedAs(handed?.state),
      };
  }
}

function notReviewedAs(state: string | undefined): { readonly state: string } | undefined {
  return state === undefined ? undefined : { state };
}

/** The close of an episode already over, exiting as it did, with what the close recorded failing. */
function closedResult(context: Context, state: EpisodeState, threads: readonly ReviewThread[]): ReviewResult {
  const records = state.records ?? [];
  const closing = closingRecord(records);
  const first = failedClose(records);
  // An episode a failed round closed has no closing round to read them from, so its threads are all the reviewer opened.
  const left =
    closing === undefined
      ? threads.filter((thread) => readComment(thread.comments[0]?.body ?? "").by === "reviewer")
      : threads.filter((thread) => closing.openThreads.includes(thread.id));
  const open = left.filter((thread) => !thread.isResolved);
  // Named, because the close can be about a head other than the one the run read.
  const head = state.cleanClose?.head ?? closing?.head ?? first?.head;
  const unreviewed = state.cleanClose === undefined ? unreviewedBy(context, state, closing, first) : undefined;
  return {
    outcome: "closed",
    key: context.key,
    name: context.name, rerun: context.rerun, summaryAt: context.summaryAt,
    // A close a failed round reached is never clean, whatever is open.
    exit: unreviewed !== undefined || first !== undefined || (closing?.exitStatus ?? (open.length === 0 ? 0 : 3)) !== 0 ? 3 : 0,
    ...(head === undefined ? {} : { commit: head.slice(0, 7) }),
    ...(unreviewed === undefined ? {} : { unreviewed }),
    reopens: state.cleanClose !== undefined,
    rounds: state.rounds.length,
    threads: left,
    problems: [
      ...((closing === undefined ? first?.closed.problems : closing.problems) ?? []),
      // Printed only once the run found the round host gone, since one that runs is waited on.
      ...(closing === undefined && first !== undefined && first.round === undefined ? [unrecordedSummary(context)] : []),
      // Where the failed round's comment went, as the run that waited on it printed.
      ...(closing === undefined ? (first?.lines ?? []) : []),
    ],
  };
}

/**
 * The run's own state as a close at a bound left it, and why, or `undefined`
 * where a round reviewed it. A state the close recorded is named and given its
 * reason as the run that waited on it was, and a superseded one as the state it
 * was followed to. Any other arrived after the close.
 */
function unreviewedBy(
  context: Context,
  state: EpisodeState,
  closing: Reviewed | undefined,
  first: ClosedFirst | undefined,
): { readonly state: string; readonly reason: string } | undefined {
  const records = state.records ?? [];
  let own = recordFor(records, context.own);
  // The count of records ends a loop of states superseding each other.
  for (let hops = 0; hops < records.length && own?.status === "not reviewed" && own.supersededBy !== undefined; hops += 1) {
    const newer = recordFor(records, own.supersededBy);
    if (newer === undefined) break;
    own = newer;
  }
  if (own?.status === "reviewed") return undefined;
  if (own?.status === "failed" && own.closed !== undefined) {
    return { state: namedStates(lastReviewed(records), [own])[0] ?? own.head.slice(0, 7), reason: own.reason };
  }
  if (own?.status === "not reviewed" && supersededName(own) === undefined) {
    const { reason } = own;
    const left = records.filter((held) => held.status === "not reviewed" && held.reason === reason);
    // A failed round's close named the states it left after the state that round took.
    const name = namedStates(first ?? lastReviewed(records), left)[left.findIndex((held) => own !== undefined && sameState(held, own))];
    return { state: name ?? own.head.slice(0, 7), reason };
  }
  const name = namedStates(null, [...records, context.own]).at(-1) ?? context.own.head.slice(0, 7);
  const bound = closedAtBound(context, state, closing?.closedAt ?? first?.closed.closedAt);
  const reason =
    closing === undefined
      ? `the episode closed at the ${bound} before a round took this state`
      : `the episode closed at the ${bound}, after reviewing ${closing.head.slice(0, 7)}`;
  return { state: name, reason };
}

/** Exit 4, saying what the run's state is waiting on. */
function stillReviewing(context: Context, state: EpisodeState): ReviewResult {
  const records = state.records ?? [];
  const record = recordFor(records, context.own);
  const commit = context.own.head.slice(0, 7);
  const about = { outcome: "reviewing" as const, key: context.key, name: context.name, rerun: context.rerun, summaryAt: context.summaryAt };
  if (closePosting(records, context)) return { ...about, wait: "posting", commit };
  // A state that left threads open, or failed, waits on a later close for its posting alone.
  const handedOn = (record?.status === "reviewed" && record.result === "exited") || record?.status === "failed";
  if (handedOn && closeUnrecorded(state)) return { ...about, wait: "posting", commit };
  const underway = records.find((held) => held.status === "reviewing" && !sameState(held, context.own));
  if (record?.status === "queued" && underway !== undefined) {
    return { ...about, wait: "queued", commit, reviewing: underway.head.slice(0, 7) };
  }
  if (record?.status === "reviewed") {
    const next = underway ?? records.find((held) => held.status === "queued");
    if (next !== undefined) return { ...about, wait: "clean", commit, reviewing: next.head.slice(0, 7) };
  }
  const superseded = record?.status === "not reviewed" ? supersededName(record) : undefined;
  if (superseded !== undefined) return { ...about, wait: "superseded", commit, reviewing: superseded };
  return { ...about, wait: "under review", commit };
}
