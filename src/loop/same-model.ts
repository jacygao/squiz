/**
 * Whether the coding agent and the reviewer ran one model.
 *
 * Each side names the model in its own CLI's spelling, so a name is compared
 * by what it says rather than letter for letter. Two names match only once
 * their spelling is the one difference left. A false match warns on every round
 * of every review, and a missed one costs only the warning, so anything not
 * known to be spelling keeps two names apart.
 */

/**
 * True where `codingAgent`, the model the coding agent's runtime named, and
 * `reviewer`, one the reviewer's CLI reported, are the same model.
 *
 * These differences are spelling:
 *
 * - case;
 * - a provider before the last `/`, as `pi` names one;
 * - a context window after the name in brackets, as Claude Code's `[1m]`;
 * - a snapshot date of eight digits at the end;
 * - `.` against `-`, as Copilot's `claude-sonnet-5.5` against Claude Code's
 *   `claude-sonnet-5-5`.
 */
export function sameModel(codingAgent: string, reviewer: string): boolean {
  return core(codingAgent) === core(reviewer);
}

function core(name: string): string {
  return name
    .toLowerCase()
    .replace(/^.*\//u, "")
    .replace(/\[[^\]]*\]$/u, "")
    .replace(/-\d{8}$/u, "")
    .replaceAll(".", "-");
}
