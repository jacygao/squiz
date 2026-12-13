/**
 * `squiz status`: every review recorded in any worktree of the repository, one
 * line per pull request state.
 *
 * It reads state files, asks `ps` whether a round host is still running, and
 * runs `git worktree list`. It starts nothing and asks nothing of GitHub, so a
 * coordinator can run it as often as it likes.
 *
 * One worktree that cannot be read never hides another. What could not be read
 * goes to stderr, a line each, and the table on stdout holds everything that
 * could.
 */

import { readdirSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";

import { failureLine, oneLine } from "../hook/report.ts";
import { deadlineIn } from "../reviewers/deadline.ts";
import { archivedEpisodes } from "../loop/archive.ts";
import { episodeAt, type Episode } from "../loop/episode.ts";
import { readState } from "../loop/episode-state.ts";
import type { ReviewerPlace, StateRecord } from "../loop/state-record.ts";
import { stillRunning, type Presence, type ProcessIdentity } from "../sessions/process.ts";
import type { Venue } from "../venues/venue.ts";
import { runGit } from "../worktree/git.ts";
import { listWorktrees, worktreeEntries } from "../worktree/toplevel.ts";

// Long enough for a loaded machine, short enough that a status over many
// records still returns promptly.
const PS_BOUND_MS = 2_000;
const GIT_BOUND_MS = 10_000;

/** Where to look, and how to tell what is running, for `collectStatus`. */
export type StatusOptions = {
  /** The main worktree. Every other worktree's path is printed relative to it. */
  readonly main: string;
  readonly presence: (identity: ProcessIdentity) => Presence;
  /** Whole seconds since the epoch. */
  readonly now: number;
  /** What says which of `.squiz/`'s entries is an episode, and where its state is. */
  readonly venue: Pick<Venue, "episodeDirectory">;
};

/** One line of the table, every cell as printed. */
type Row = readonly [string, string, string, string, string, string, string, string, string, string];

/** One state's line, and what its round recorded that went wrong, a line each. */
type StateLines = { readonly row: Row; readonly problems: readonly string[] };

/** The lines of one episode, newest first, and what orders it among the others. */
type EpisodeLines = {
  readonly rows: readonly StateLines[];
  /** A review waits or runs in it. */
  readonly active: boolean;
  /** The latest time any of its records carries, or `undefined` where none carries one. */
  readonly latest: number | undefined;
  readonly key: string;
  readonly worktree: string;
};

export type Collected = {
  readonly episodes: readonly EpisodeLines[];
  /** One line each, for what could not be read. */
  readonly problems: readonly string[];
};

const HEADER: Row = ["PR", "Commit", "Replies", "State", "Started", "Elapsed", "Result", "Session", "Worktree", "Resume"];
const NONE = "—";

/**
 * List every review recorded in the worktrees of the repository holding
 * `directory`. Never throws.
 */
export function squizStatus(directory: string, venue: Venue): { readonly stdout: string; readonly stderr: string } {
  const until = deadlineIn(GIT_BOUND_MS);
  const listed = listWorktrees((args) => runGit(directory, args, { until }));
  if (!listed.ran) {
    return { stdout: "", stderr: failureLine(`no reviews listed: the worktrees could not be listed: ${listed.reason}`) };
  }
  const worktrees = worktreesIn(listed.stdout);
  const collected = collectStatus(worktrees, {
    // git lists the main worktree first.
    main: worktrees[0] ?? directory,
    presence: (identity) => stillRunning(identity, PS_BOUND_MS),
    now: Math.floor(Date.now() / 1_000),
    venue,
  });
  return composeStatus(collected);
}

/** The worktree paths in `git worktree list --porcelain` output, the main one first. */
export function worktreesIn(listing: string): string[] {
  // A bare repository has no files checked out, so no episode can live in it.
  return worktreeEntries(listing).filter((entry) => !entry.bare).map((entry) => entry.path);
}

/** Read every episode in `worktrees` into lines. */
export function collectStatus(worktrees: readonly string[], options: StatusOptions): Collected {
  const episodes: EpisodeLines[] = [];
  const problems: string[] = [];
  for (const worktree of worktrees) {
    let names: string[];
    try {
      names = readdirSync(join(worktree, ".squiz"));
    } catch (cause) {
      // A worktree removed from disk that git still lists has taken its records
      // with it, as has one no review ever ran in. Neither hides anything.
      if (codeOf(cause) === "ENOENT" || codeOf(cause) === "ENOTDIR") continue;
      problems.push(`the reviews in ${worktree} could not be read: ${messageOf(cause)}`);
      continue;
    }
    for (const name of names) {
      // An entry the venue names no episode for is nobody's, and reading under
      // it would read at paths no episode owns.
      const named = episodeAt(options.venue, worktree, name);
      if (named.outcome === "failed") continue;
      // A closed episode a new one replaced is listed beside it, as an episode of its own.
      const archives = archivedEpisodes(named.episode);
      if (archives.outcome === "failed") {
        problems.push(`the closed reviews of ${keyColumn(named.episode.key)} in ${worktree} could not be read: ${archives.reason}`);
      }
      for (const episode of [named.episode, ...(archives.outcome === "listed" ? archives.episodes : [])]) {
        const read = readState(episode);
        if (read.outcome === "absent") continue;
        if (read.outcome === "unreadable") {
          problems.push(`the reviews of ${keyColumn(episode.key)} in ${worktree} could not be read: ${read.reason}`);
          continue;
        }
        const records = read.state.records ?? [];
        if (records.length === 0) continue;
        episodes.push(linesOf(episode, records, options, problems));
      }
    }
  }
  return { episodes, problems };
}

/**
 * The table and the problem lines for what `collectStatus` read.
 *
 * Episodes are ordered newest first by what their records carry:
 *
 * - an episode with a state queued or under review comes first, because a
 *   queued record carries no time and is newer than anything started;
 * - then the latest start or end any of its records carries;
 * - then the episode none of whose records carries a time, highest pull
 *   request number first.
 *
 * Within an episode, the state file keeps records in the order their states
 * were first queued, and they are printed in the reverse of it.
 */
export function composeStatus(collected: Collected): { readonly stdout: string; readonly stderr: string } {
  const stderr = collected.problems.map(failureLine).join("");
  const ordered = [...collected.episodes].sort(newestFirst);
  const rows = ordered.flatMap((episode) => episode.rows);
  if (rows.length === 0) {
    // With anything unread, no rows is not no reviews, and stdout says nothing.
    const none = collected.problems.length === 0 ? "No review is recorded in any worktree of this repository.\n" : "";
    return { stdout: none, stderr };
  }
  return { stdout: table(rows), stderr };
}

/** The PR column for an episode keyed `key`: `#41` for a pull request's number, and any other key as it is. */
function keyColumn(key: string): string {
  return /^[1-9][0-9]*$/u.test(key) ? `#${key}` : key;
}

function newestFirst(one: EpisodeLines, other: EpisodeLines): number {
  if (one.active !== other.active) return one.active ? -1 : 1;
  const latest = (other.latest ?? -1) - (one.latest ?? -1);
  if (latest !== 0) return latest;
  // The longer key first, then the later spelling, which puts the highest pull
  // request number first.
  if (one.key.length !== other.key.length) return other.key.length - one.key.length;
  if (one.key !== other.key) return one.key < other.key ? 1 : -1;
  return one.worktree < other.worktree ? -1 : one.worktree > other.worktree ? 1 : 0;
}

function linesOf(
  episode: Episode,
  records: readonly StateRecord[],
  options: StatusOptions,
  problems: string[],
): EpisodeLines {
  const place = worktreeShown(episode.worktree, options.main);
  let active = false;
  let latest: number | undefined;
  const rows: StateLines[] = [];
  const holders = roundHolders(records);
  for (const record of [...records].reverse()) {
    const line = lineOf(episode, record, holders.has(record), options, problems);
    if (record.status === "queued" || record.status === "reviewing") active = true;
    for (const time of line.times) latest = latest === undefined ? time : Math.max(latest, time);
    const row: Row = [
      keyColumn(episode.key),
      record.head.slice(0, 7),
      record.activity === null ? NONE : record.activity.slice(-6),
      line.state,
      line.started === undefined ? NONE : startedShown(line.started, options.now),
      line.elapsed === undefined ? NONE : duration(line.elapsed),
      line.result,
      line.session,
      place,
      line.resume,
    ];
    rows.push({ row, problems: record.status === "reviewed" ? (record.problems ?? []) : [] });
  }
  return { rows, active, latest, key: episode.key, worktree: episode.worktree };
}

/**
 * The records that hold their round's number: for each number, the last record
 * to carry it.
 *
 * An attempt that spends no round leaves its number to the next round, which
 * opens its reviewer under the same label and writes the same `rounds/<k>/`.
 * The records are in the order the rounds took them, so the last one to carry a
 * number is the one that label and directory now belong to.
 */
function roundHolders(records: readonly StateRecord[]): ReadonlySet<StateRecord> {
  const last = new Map<number, StateRecord>();
  for (const record of records) {
    const number = roundNumberOf(record);
    if (number !== undefined) last.set(number, record);
  }
  return new Set(last.values());
}

function roundNumberOf(record: StateRecord): number | undefined {
  switch (record.status) {
    case "reviewing":
    case "reviewed":
    case "failed":
      return record.round?.number;
    case "queued":
    case "not reviewed":
      return undefined;
  }
}

type Line = {
  readonly state: string;
  readonly started: number | undefined;
  readonly elapsed: number | undefined;
  readonly result: string;
  readonly session: string;
  readonly resume: string;
  /** Every time the record carries, for ordering. */
  readonly times: readonly number[];
};

/** A record that does not hold its round's number shows its reviewer's backend alone and no resume line. */
function lineOf(
  episode: Episode,
  record: StateRecord,
  holdsRound: boolean,
  options: StatusOptions,
  problems: string[],
): Line {
  switch (record.status) {
    case "queued":
      return { state: "queued", started: undefined, elapsed: undefined, result: NONE, session: NONE, resume: NONE, times: [] };
    case "not reviewed":
      return { state: "not reviewed", started: undefined, elapsed: undefined, result: record.reason, session: NONE, resume: NONE, times: [] };
    case "reviewing": {
      // The reviewer's start is the round's. Before the reviewer starts, the
      // host's start is the only time the record carries.
      const started = record.reviewer?.process.startedAt ?? record.host.startedAt;
      const { reviewer } = record;
      const session =
        reviewer === undefined ? NONE : sessionOf(reviewer, episode, holdsRound ? record.round.number : undefined);
      const presence = options.presence(record.host);
      const times = [record.host.startedAt, started];
      if (presence.outcome === "gone") {
        // Nothing is running it, so no time is passing on it.
        return { state: "killed", started, elapsed: undefined, result: NONE, session, resume: NONE, times };
      }
      // A host nobody can say is gone may still be running the round, so the
      // line says what a running one says, and why that is not certain.
      const result = presence.outcome === "unknown" ? `the round host could not be checked: ${presence.reason}` : NONE;
      return { state: "reviewing", started, elapsed: options.now - started, result, session, resume: NONE, times };
    }
    case "reviewed":
    case "failed": {
      const result = record.status === "failed" ? record.reason : reviewedResult(record);
      const { round } = record;
      if (round === undefined) {
        return { state: record.status, started: undefined, elapsed: undefined, result, session: NONE, resume: NONE, times: [] };
      }
      return {
        state: record.status,
        started: round.startedAt,
        elapsed: round.endedAt - round.startedAt,
        result,
        session: round.reviewer === undefined ? NONE : sessionOf(round.reviewer, episode, holdsRound ? round.number : undefined),
        resume: holdsRound ? resumeOf(episode, round.number, problems) : NONE,
        times: [round.startedAt, round.endedAt],
      };
    }
  }
}

function reviewedResult(record: StateRecord & { readonly status: "reviewed" }): string {
  const { unposted } = record;
  const lost =
    unposted === undefined
      ? ""
      : `, ${unposted.failed} of ${unposted.of} finding${unposted.of === 1 ? "" : "s"} not posted`;
  return `${outcomeOf(record)}${lost}`;
}

function outcomeOf(record: StateRecord & { readonly status: "reviewed" }): string {
  if (record.result === "clean, episode open") return "nothing open, episode open";
  const count = record.openThreads.length;
  const open = count === 0 ? "nothing open" : `${count} thread${count === 1 ? "" : "s"} open`;
  // Exit 2 is a round that left threads open and the episode with them. 0 and 3
  // closed the episode.
  if (record.exitStatus === 2) return open;
  return record.closedAt === undefined ? `${open}, review closed` : `${open}, review closed at the ${record.closedAt}`;
}

/**
 * The backend and the label its pane or window was opened under,
 * `squiz-<number>-r<k>`. A person finds it by that label, never by the
 * backend's own id. A detached reviewer has no label, and neither has one
 * whose `round` is not given; each is named by its backend alone.
 */
function sessionOf(place: ReviewerPlace, episode: Episode, round: number | undefined): string {
  if (place.backend === "detached" || round === undefined) return place.backend;
  return `${place.backend} squiz-${episode.key}-r${round}`;
}
/**
 * The command in the round's `resume.txt`, or `—` where it has none.
 *
 * A file that is there and will not be read is a problem line as well, so `—`
 * is not taken for a session the round never kept.
 */
function resumeOf(episode: Episode, round: number, problems: string[]): string {
  const path = join(episode.directory, "rounds", String(round), "resume.txt");
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (cause) {
    if (codeOf(cause) !== "ENOENT") problems.push(`${path} could not be read: ${messageOf(cause)}`);
    return NONE;
  }
  const line = text.split("\n", 1)[0]?.trim() ?? "";
  return line === "" ? NONE : line;
}

function worktreeShown(worktree: string, main: string): string {
  const path = relative(main, worktree);
  if (path === "") return ".";
  if (path.startsWith("..") || isAbsolute(path)) return worktree;
  return path;
}

/** The local time of day on the local day of `now`, and the date and minute on any other. */
function startedShown(seconds: number, now: number): string {
  const at = new Date(seconds * 1_000);
  const today = new Date(now * 1_000);
  const sameDay =
    at.getFullYear() === today.getFullYear() &&
    at.getMonth() === today.getMonth() &&
    at.getDate() === today.getDate();
  if (sameDay) return [at.getHours(), at.getMinutes(), at.getSeconds()].map(twoDigits).join(":");
  const date = `${at.getFullYear()}-${twoDigits(at.getMonth() + 1)}-${twoDigits(at.getDate())}`;
  return `${date} ${twoDigits(at.getHours())}:${twoDigits(at.getMinutes())}`;
}

function duration(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  if (whole < 60) return `${whole}s`;
  if (whole < 3_600) return `${Math.floor(whole / 60)}m ${twoDigits(whole % 60)}s`;
  return `${Math.floor(whole / 3_600)}h ${twoDigits(Math.floor(whole / 60) % 60)}m`;
}

function twoDigits(value: number): string {
  return String(value).padStart(2, "0");
}

/**
 * Each column as wide as its widest cell, two spaces apart, the last unpadded.
 * A state's problems follow its line, indented by two spaces, and set no width.
 */
function table(states: readonly StateLines[]): string {
  // A cell or a problem is one line, so text with line breaks in it cannot
  // split a state's line or pass for one.
  const rows = [HEADER, ...states.map((state) => state.row)].map((row) => row.map(oneLine));
  const widths = HEADER.map((_, column) => Math.max(...rows.map((row) => [...row[column]!].length)));
  const shown = (row: readonly string[]): string =>
    row
      .map((cell, column) => (column === row.length - 1 ? cell : cell + " ".repeat(widths[column]! - [...cell].length)))
      .join("  ")
      .trimEnd();
  const below: readonly (readonly string[])[] = [[], ...states.map((state) => state.problems)];
  return rows
    .flatMap((row, at) => [shown(row), ...below[at]!.map((problem) => `  ${oneLine(problem)}`)])
    .map((line) => `${line}\n`)
    .join("");
}

function codeOf(cause: unknown): unknown {
  return typeof cause === "object" && cause !== null && "code" in cause ? cause.code : undefined;
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
