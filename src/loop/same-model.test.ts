/**
 * The coding agent's runtime and the reviewer's CLI spell one model in
 * different ways, and the summary warns on every round this reads as the same.
 * A false match is a warning on every round of every review, so each near miss
 * is asserted both ways.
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

const DIFFERENT: readonly (readonly [string, string])[] = [
  ["claude-opus-5-5", "claude-opus-5"],
  ["claude-opus-5", "claude-opus-5-5"],
  ["claude-opus-5-5", "claude-sonnet-5-5"],
  ["claude-opus-4-5", "claude-opus-4-1"],
  ["gpt-5", "openai/gpt-5-mini"],
  ["gpt-5.1", "gpt-51"],
  ["claude-haiku-5-5", "claude-haiku-5-5-fast"],
];

test("#922: a model spelled the way another runtime or CLI spells it is the same model", () => {
  for (const [codingAgent, reviewer] of SAME) {
    assert.equal(sameModel(codingAgent, reviewer), true, `${codingAgent} and ${reviewer} read as different models`);
  }
});

test("#922: a model whose name differs in anything but its spelling is another model", () => {
  for (const [codingAgent, reviewer] of DIFFERENT) {
    assert.equal(sameModel(codingAgent, reviewer), false, `${codingAgent} and ${reviewer} read as the same model`);
  }
});
