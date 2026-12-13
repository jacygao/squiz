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
 */
function acceptanceCriteria(body: string): string | null {
  let level = 0;
  const section: string[] = [];
  for (const block of blocksOf(body)) {
    if (block.heading !== null) {
      if (level === 0) {
        if (/^acceptance criteria:?$/iu.test(block.heading.text)) level = block.heading.depth;
        continue;
      }
      if (block.heading.depth <= level) break;
    }
    if (level > 0) section.push(...block.lines);
  }
  const criteria = section.join("\n").trim();
  return criteria === "" ? null : criteria;
}

type Heading = { readonly depth: number; readonly text: string };

/** A block of the body: the lines it carries, and the heading it is, if it is one. */
type Block = { readonly lines: readonly string[]; readonly heading: Heading | null };

/**
 * The body read into blocks once, as markdown reads it, so that every question
 * about a line asks it of the block it is in.
 *
 * - A code block, fenced or indented, is carried as written.
 * - A comment block, from a line that opens with `<!--` to the line holding
 *   `-->`, is carried as nothing.
 * - A heading is a `#` line, or the lines of a paragraph outside a list
 *   underlined with `=` or `-`.
 * - Any other comment lies within one paragraph or heading, and may cross its
 *   lines. A code span is matched first, so a comment inside one stays as
 *   written, and a `<!--` that nothing in its block closes is text.
 *
 * Indentation is counted in columns, a tab running to the next multiple of four,
 * and from the text of the list item a line sits under.
 */
function blocksOf(body: string): readonly Block[] {
  const lines = body.replaceAll("\r\n", "\n").split("\n");
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  let paragraphInList = false;
  // The column the text of the list item being read starts at, or null outside a list.
  let listMargin: number | null = null;
  const other = (carried: readonly string[]): void => {
    blocks.push({ lines: carried, heading: null });
  };
  const endParagraph = (): void => {
    if (paragraph.length > 0) other(withoutComments(paragraph));
    paragraph = [];
  };
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at] ?? "";
    const { indent, rest } = indented(line);
    if (rest.trim() === "") {
      endParagraph();
      other([line]);
      continue;
    }
    const open = paragraph.length > 0;
    let margin = listMargin !== null && indent >= listMargin ? listMargin : 0;
    // A line indented four columns past its margin starts no block of its own.
    const structural = indent - margin <= 3;
    const item = structural ? LIST_ITEM.exec(rest) : null;
    const fence = structural ? opensFence(rest) : null;
    const atx = structural ? atxHeading(rest) : null;
    const comment = structural && rest.startsWith("<!--");
    const rule = structural ? RULE.exec(rest)?.[1] : undefined;
    const thematic = rule !== undefined && /^-{3,}$/u.test(rule);
    // A line short of the item's text ends the list, unless it carries on the item's paragraph.
    if (listMargin !== null && indent < listMargin && item === null && (!open || fence !== null || atx !== null || comment || thematic)) {
      listMargin = null;
      margin = 0;
    }
    if (!open && indent - margin >= 4) {
      other([line]);
      continue;
    }
    if (fence !== null) {
      endParagraph();
      const carried = [line];
      while (++at < lines.length) {
        const inside = lines[at] ?? "";
        carried.push(inside);
        const closing = indented(inside);
        if (closing.indent - margin <= 3 && closesFence(closing.rest, fence)) break;
      }
      other(carried);
      continue;
    }
    if (comment) {
      endParagraph();
      let end = rest.indexOf("-->", 4);
      let closing = rest;
      while (end < 0 && ++at < lines.length) {
        closing = lines[at] ?? "";
        end = closing.indexOf("-->");
      }
      // A comment block that nothing closes runs to the end of the body.
      if (end < 0) break;
      const after = closing.slice(end + 3).trim();
      other(after === "" ? [] : [after]);
      continue;
    }
    if (atx !== null) {
      endParagraph();
      const carried = withoutComments([line]);
      const heading = atxHeading(indented(carried[0] ?? "").rest) ?? atx;
      blocks.push({ lines: carried, heading });
      continue;
    }
    if (rule !== undefined && open && !paragraphInList) {
      const carried = withoutComments(paragraph);
      const text = carried.map((above) => above.trim()).join(" ");
      blocks.push({ lines: [...carried, line], heading: { depth: rule.startsWith("=") ? 1 : 2, text } });
      paragraph = [];
      continue;
    }
    if (item !== null) {
      endParagraph();
      listMargin = width(line.slice(0, line.length - rest.length) + (item[0] ?? ""));
      paragraph = [line];
      paragraphInList = true;
      continue;
    }
    if (thematic) {
      endParagraph();
      other([line]);
      continue;
    }
    if (!open) paragraphInList = listMargin !== null;
    paragraph.push(line);
  }
  endParagraph();
  return blocks;
}

/** `lines` with each comment outside a code span taken out, and a line that held only comment dropped. */
function withoutComments(lines: readonly string[]): readonly string[] {
  const text = lines.join("\n").replaceAll(INLINE, (match) => (match.startsWith("`") ? match : ""));
  return text.split("\n").filter((line) => line.trim() !== "");
}

// A code span, opened and closed by runs of backticks of one length, or a comment with the spaces before it.
const INLINE = /(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)|[ \t]*<!--[\s\S]*?-->/gu;
const LIST_ITEM = /^([-*+]|\d{1,9}[.)])([ \t]{1,4}|$)/u;
const RULE = /^(=+|-+)[ \t]*$/u;

/** The columns `line` is indented by, and the rest of it. */
function indented(line: string): { readonly indent: number; readonly rest: string } {
  const leading = /^[ \t]*/u.exec(line)?.[0] ?? "";
  return { indent: width(leading), rest: line.slice(leading.length) };
}

/** The columns `indent` spans, with a tab running to the next multiple of four. */
function width(indent: string): number {
  let columns = 0;
  for (const character of indent) columns = character === "\t" ? columns + 4 - (columns % 4) : columns + 1;
  return columns;
}

/** The heading `rest`, a line without its indent, is, if it is a `#` line. */
function atxHeading(rest: string): Heading | null {
  const heading = /^(#{1,6})(?:[ \t]+(.*?))?[ \t]*(?:[ \t]#+)?[ \t]*$/u.exec(rest);
  if (heading === null) return null;
  return { depth: (heading[1] ?? "").length, text: heading[2] ?? "" };
}

/** The marker `rest`, a line without its indent, opens a fenced block with, or `null`. A backtick marker takes no backtick after it. */
function opensFence(rest: string): string | null {
  const opened = /^(`{3,}|~{3,})(.*)$/u.exec(rest);
  if (opened === null) return null;
  const marker = opened[1] ?? "";
  if (marker.startsWith("`") && (opened[2] ?? "").includes("`")) return null;
  return marker;
}

/** Whether `rest`, a line without its indent, closes the block `fence` opened: the same marker, at least as long, and nothing after it. */
function closesFence(rest: string, fence: string): boolean {
  const marker = /^(`{3,}|~{3,})[ \t]*$/u.exec(rest)?.[1];
  return marker !== undefined && marker[0] === fence[0] && marker.length >= fence.length;
}

function field(value: unknown, name: string): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return (value as Readonly<Record<string, unknown>>)[name];
}

function text(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}
