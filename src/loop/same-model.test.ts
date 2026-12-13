/**
 * The coding agent's runtime and the reviewer's CLI spell one model in
 * different ways, and the summary warns on every round this reads as the same.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { sameModel } from "./same-model.ts";

const SAME: readonly (readonly [string, string])[] = [
  ["claude-opus-5-5", "claude-opus-5-5"],
  // Copilot puts a dot where Claude Code puts a hyphen.
  ["claude-sonnet-5-5", "claude-sonnet-5.5"],
  // pi names the provider.
  ["claude-opus-5-5", "anthropic/claude-opus-5-5"],
  ["claude-opus-5-5", "openrouter/anthropic/claude-opus-5-5"],
  // A context window is the same model.
  ["claude-opus-5-5[1m]", "claude-opus-5-5"],
  // A dated snapshot is the model its name without the date names.
  ["claude-sonnet-4-5-20250929", "anthropic/claude-sonnet-4-5"],
  ["Claude-Opus-5-5", "claude-opus-5-5"],
];

test("#922: a model spelled the way another runtime or CLI spells it is the same model", () => {
  for (const [codingAgent, reviewer] of SAME) {
    assert.equal(sameModel(codingAgent, reviewer), true, `${codingAgent} and ${reviewer} read as different models`);
  }
});
