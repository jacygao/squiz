/**
 * The issues a pull request closes, each with the acceptance criteria its body
 * states under an `Acceptance criteria` heading.
 *
 * One GraphQL query reads them all. An answer that carries an error, such as an
 * issue in a repository the token cannot see, fails the whole read rather than
 * handing over the part GitHub did answer.
 */

import { callGraphql, saidBy, type GhCall } from "./gh.ts";
import type { ClosingIssue } from "../venue.ts";

// More than the prompt carries, so the issues it leaves out are ones past what it carries.
const MOST_READ = 10;

const QUERY = `query($pullRequest: ID!) {
  node(id: $pullRequest) {
    ... on PullRequest {
      repository { nameWithOwner }
      closingIssuesReferences(first: ${MOST_READ}) {
        nodes { number title body repository { nameWithOwner } }
      }
    }
  }
}`;

export type ClosingIssuesRead =
  | { readonly outcome: "read"; readonly issues: readonly ClosingIssue[] }
  | { readonly outcome: "failed"; readonly reason: string };

/** The closing issues of the pull request whose `PR_` node id is `pullRequest`, leaving out each that states no criteria. Never throws. */
export function readClosingIssues(pullRequest: string, call: GhCall): ClosingIssuesRead {
  const answer = callGraphql({ query: QUERY, variables: { pullRequest } }, call);
  if (answer.outcome !== "answered") return { outcome: "failed", reason: answer.reason };
  const node = field(field(answer.body, "data"), "node");
  const own = text(field(field(node, "repository"), "nameWithOwner"));
  const nodes = field(field(node, "closingIssuesReferences"), "nodes");
  if (own === null || !Array.isArray(nodes)) {
    return { outcome: "failed", reason: `GitHub answered with no closing issues it can be read by: ${saidBy(JSON.stringify(answer.body))}` };
  }
  const issues: ClosingIssue[] = [];
  for (const node of nodes as readonly unknown[]) {
    const number = field(node, "number");
    const title = text(field(node, "title"));
    const body = field(node, "body");
    const repository = text(field(field(node, "repository"), "nameWithOwner"));
    // A null node is an issue GitHub would not show, and one without these fields is none it showed.
    if (typeof number !== "number" || title === null || typeof body !== "string" || repository === null) continue;
    const criteria = acceptanceCriteria(body);
    if (criteria === null) continue;
    const reference = repository === own ? `#${number}` : `${repository}#${number}`;
    issues.push({ reference, title, criteria });
  }
  return { outcome: "read", issues };
}

/**
 * The text under the body's first `Acceptance criteria` heading, up to the next
 * heading of its level or above, or `null` where there is no such heading or
 * nothing under it.
 *
 * A heading is a `#` line, or the lines of a paragraph underlined with `=` or
 * `-`. A `#` line inside a fenced block is the block's text, and so is a rule
 * under a list item or after a blank line, which underlines nothing. An HTML
 * comment outside a fenced block is no part of the body.
 */
function acceptanceCriteria(body: string): string | null {
  const lines = withoutComments(body.replaceAll("\r\n", "\n").split("\n"));
  let level = 0;
  let fence: string | null = null;
  // The lines of the paragraph above, which a rule under it makes a heading of.
  // A paragraph a list item began is never one.
  let paragraph: string[] = [];
  let inList = false;
  const section: string[] = [];
  for (const line of lines) {
    if (fence !== null) {
      if (closesFence(line, fence)) fence = null;
      if (level > 0) section.push(line);
      continue;
    }
    const opened = opensFence(line);
    if (opened !== null) {
      fence = opened;
      paragraph = [];
      inList = false;
      if (level > 0) section.push(line);
      continue;
    }
    const heading = atxHeading(line) ?? (paragraph.length > 0 ? underlined(line, paragraph) : null);
    if (heading === null) {
      if (line.trim() === "") {
        paragraph = [];
        inList = false;
      } else if (/^\s{0,3}([-*+]|\d{1,9}[.)])(\s|$)/u.test(line) || inList) {
        paragraph = [];
        inList = true;
      } else {
        paragraph.push(line);
      }
      if (level > 0) section.push(line);
      continue;
    }
    if (level === 0) {
      if (/^acceptance criteria:?$/iu.test(heading.text)) level = heading.depth;
    } else if (heading.depth > level) {
      section.push(line);
    } else {
      // An underlined heading's text is the paragraph above, which the section took as text.
      if (heading.underlined) section.splice(section.length - paragraph.length);
      break;
    }
    paragraph = [];
    inList = false;
  }
  const criteria = section.join("\n").trim();
  return criteria === "" ? null : criteria;
}

/**
 * `lines` with each HTML comment outside a fenced block taken out, and a line
 * that held only comment dropped.
 *
 * A comment is a block from a line that opens with `<!--` to the line holding
 * `-->`, or `<!-- … -->` whole within one line and outside a code span. Any
 * other `<!--` is text.
 */
function withoutComments(lines: readonly string[]): readonly string[] {
  const kept: string[] = [];
  let fence: string | null = null;
  let inBlock = false;
  for (const line of lines) {
    if (fence !== null) {
      if (closesFence(line, fence)) fence = null;
      kept.push(line);
      continue;
    }
    let rest = line;
    let from = 0;
    if (!inBlock && /^\s{0,3}<!--/u.test(line)) {
      inBlock = true;
      from = line.indexOf("<!--") + 4;
    }
    if (inBlock) {
      const end = line.indexOf("-->", from);
      if (end < 0) continue;
      inBlock = false;
      rest = line.slice(end + 3);
    }
    // A code span, which opens and closes on runs of backticks of one length, is
    // matched first, so a comment inside one stays as written.
    const left = rest.replaceAll(/(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)|<!--.*?-->/gu, (match) => (match.startsWith("<!--") ? "" : match));
    if (left.trim() === "" && left !== line) continue;
    fence = opensFence(left);
    kept.push(left === line ? line : left.trimEnd());
  }
  return kept;
}

type Heading = { readonly depth: number; readonly text: string; readonly underlined: boolean };

function atxHeading(line: string): Heading | null {
  const heading = /^\s{0,3}(#{1,6})(?:\s+(.*?))?\s*(?:\s#+)?\s*$/u.exec(line);
  if (heading === null) return null;
  return { depth: (heading[1] ?? "").length, text: heading[2] ?? "", underlined: false };
}

/** The heading `line` makes of the `paragraph` above it, where `line` is a rule of `=` or `-`. */
function underlined(line: string, paragraph: readonly string[]): Heading | null {
  const rule = /^\s{0,3}(=+|-+)\s*$/u.exec(line)?.[1];
  if (rule === undefined) return null;
  const text = paragraph.map((above) => above.trim()).join(" ");
  return { depth: rule.startsWith("=") ? 1 : 2, text, underlined: true };
}

/** The marker `line` opens a fenced block with, or `null`. A backtick marker takes no backtick after it. */
function opensFence(line: string): string | null {
  const opened = /^\s{0,3}(`{3,}|~{3,})(.*)$/u.exec(line);
  if (opened === null) return null;
  const marker = opened[1] ?? "";
  if (marker.startsWith("`") && (opened[2] ?? "").includes("`")) return null;
  return marker;
}

/** Whether `line` closes the block `fence` opened: the same marker, at least as long, and nothing after it. */
function closesFence(line: string, fence: string): boolean {
  const marker = /^\s{0,3}(`{3,}|~{3,})\s*$/u.exec(line)?.[1];
  return marker !== undefined && marker[0] === fence[0] && marker.length >= fence.length;
}

function field(value: unknown, name: string): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return (value as Readonly<Record<string, unknown>>)[name];
}

function text(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}
