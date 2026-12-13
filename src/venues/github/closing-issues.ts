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
    if (line === null) {
      paragraph = [];
      inList = false;
      continue;
    }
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
      } else if (LIST_ITEM.test(line) || inList) {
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
 * `lines` with each HTML comment outside a code block taken out.
 *
 * - A comment block runs from a line that opens with `<!--` to the line holding
 *   `-->`. It leaves `null` in its place, which ends the paragraph above it as a
 *   blank line would, and is carried as nothing.
 * - Any other comment lies within one block of text, which ends at a blank line
 *   or at a line that starts another block, and may cross that block's lines.
 *   A code span is matched first, so a comment inside one stays as written, and
 *   a `<!--` that nothing in its block closes is text.
 * - A code block, fenced or indented, is carried as written. A line is in an
 *   indented one when no paragraph runs on to it and it starts four columns
 *   past the text of the list item it sits under, or past the margin outside a
 *   list.
 */
function withoutComments(lines: readonly string[]): readonly (string | null)[] {
  const kept: (string | null)[] = [];
  let block: string[] = [];
  // The column the text of the list item being read starts at, or null outside a list.
  let listMargin: number | null = null;
  const endBlock = (): void => {
    if (block.length === 0) return;
    const text = block.join("\n").replaceAll(INLINE, (match) => (match.startsWith("`") ? match : ""));
    // A line that held only comment would end the paragraph it sat in.
    kept.push(...text.split("\n").filter((line) => line.trim() !== ""));
    block = [];
  };
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at] ?? "";
    const item = LIST_ITEM.exec(line);
    if (item !== null) listMargin = width(item[0]);
    else if (/^\S/u.test(line) && (block.length === 0 || ENDS_PARAGRAPH.test(line))) listMargin = null;
    if (block.length === 0 && line.trim() !== "" && width(/^\s*/u.exec(line)?.[0] ?? "") >= (listMargin ?? 0) + 4) {
      kept.push(line);
      continue;
    }
    const fence = opensFence(line);
    if (fence !== null) {
      endBlock();
      kept.push(line);
      while (++at < lines.length) {
        const inside = lines[at] ?? "";
        kept.push(inside);
        if (closesFence(inside, fence)) break;
      }
      continue;
    }
    if (/^\s{0,3}<!--/u.test(line)) {
      endBlock();
      kept.push(null);
      let end = line.indexOf("-->", line.indexOf("<!--") + 4);
      while (end < 0 && ++at < lines.length) end = (lines[at] ?? "").indexOf("-->");
      // A comment block that nothing closes runs to the end of the body.
      if (end < 0) break;
      const rest = (lines[at] ?? "").slice(end + 3).trim();
      if (rest !== "") kept.push(rest, null);
      continue;
    }
    if (line.trim() === "") {
      endBlock();
      kept.push(line);
      continue;
    }
    if (item !== null) endBlock();
    block.push(line);
    // A heading or a rule is a block of one line.
    if (atxHeading(line) !== null || RULE.test(line)) endBlock();
  }
  endBlock();
  return kept;
}

// A code span, opened and closed by runs of backticks of one length, or a comment with the spaces before it.
const INLINE = /(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)|[ \t]*<!--[\s\S]*?-->/gu;
const LIST_ITEM = /^\s{0,3}([-*+]|\d{1,9}[.)])(\s{1,4}|$)/u;
// A line that ends the paragraph above it at the margin, and with it the list that paragraph sits in.
const ENDS_PARAGRAPH = /^(#{1,6}(\s|$)|`{3,}|~{3,}|<!--|(=+|-+)\s*$)/u;

/** The columns `indent` spans, with a tab running to the next multiple of four. */
function width(indent: string): number {
  let columns = 0;
  for (const character of indent) columns = character === "\t" ? columns + 4 - (columns % 4) : columns + 1;
  return columns;
}
const RULE = /^\s{0,3}(=+|-+)\s*$/u;

type Heading = { readonly depth: number; readonly text: string; readonly underlined: boolean };

function atxHeading(line: string): Heading | null {
  const heading = /^\s{0,3}(#{1,6})(?:\s+(.*?))?\s*(?:\s#+)?\s*$/u.exec(line);
  if (heading === null) return null;
  return { depth: (heading[1] ?? "").length, text: heading[2] ?? "", underlined: false };
}

/** The heading `line` makes of the `paragraph` above it, where `line` is a rule of `=` or `-`. */
function underlined(line: string, paragraph: readonly string[]): Heading | null {
  const rule = RULE.exec(line)?.[1];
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
