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
 * nothing under it. A `#` line inside a fenced block is the block's text, not a
 * heading.
 */
function acceptanceCriteria(body: string): string | null {
  const lines = body.replaceAll("\r\n", "\n").split("\n");
  let level = 0;
  let fence: string | null = null;
  const section: string[] = [];
  for (const line of lines) {
    const fenced = /^\s{0,3}(`{3,}|~{3,})/u.exec(line)?.[1];
    if (fenced !== undefined && (fence === null || (fenced[0] === fence[0] && fenced.length >= fence.length))) {
      fence = fence === null ? fenced : null;
    } else if (fence === null) {
      const heading = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/u.exec(line);
      if (heading !== null) {
        const depth = (heading[1] ?? "").length;
        if (level > 0 && depth <= level) break;
        if (level === 0) {
          if (/^acceptance criteria:?$/iu.test(heading[2] ?? "")) level = depth;
          continue;
        }
      }
    }
    if (level > 0) section.push(line);
  }
  const criteria = section.join("\n").trim();
  return criteria === "" ? null : criteria;
}

function field(value: unknown, name: string): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return (value as Readonly<Record<string, unknown>>)[name];
}

function text(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}
