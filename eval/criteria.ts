/**
 * The issue's acceptance criteria, appended to a measured round's prompt for the
 * intent arm. The rig adds them, so the prompt every real round gets is
 * unchanged.
 */

import { longestBacktickRun } from "../src/reviewers/prompt.ts";

const INSTRUCTION =
  "The issue this change closes states these acceptance criteria. They are what the change must do, and they outrank the description: a criterion the change does not meet is a finding, even where the description says it is met. Quote the criterion in the finding's reasoning. Meeting every criterion is not the whole review, because a change that meets them all can still be wrong.";

/** `prompt`, then the criteria as a list fenced so that no criterion can end the block early. */
export function withCriteria(prompt: string, criteria: readonly string[]): string {
  const list = criteria.map((criterion) => `- ${criterion}`).join("\n");
  const fence = "`".repeat(Math.max(3, longestBacktickRun(list) + 1));
  return [prompt, "## Acceptance criteria", INSTRUCTION, `${fence}\n${list}\n${fence}`].join("\n\n");
}
