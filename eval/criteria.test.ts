import assert from "node:assert/strict";
import { test } from "node:test";

import { withCriteria } from "./criteria.ts";

const PROMPT = "# Review PR #9001\n\n## Changes\n\n```\nM  lib/parse.js  +3 -1\n```";

test("the prompt is kept whole, and each criterion follows it under its own heading", () => {
  const criteria = ["`skipEmptyValues` drops a parameter whose value is empty.", "It is off by default."];

  const composed = withCriteria(PROMPT, criteria);

  assert.ok(composed.startsWith(`${PROMPT}\n\n## Acceptance criteria\n\n`), composed);
  const after = composed.slice(composed.indexOf("## Acceptance criteria"));
  for (const criterion of criteria) assert.ok(after.includes(`\n- ${criterion}\n`), `${criterion} is missing from:\n${after}`);
});

test("a criterion holding a fence cannot end the block that carries it", () => {
  const composed = withCriteria(PROMPT, ["The README shows:\n````\nqs.parse('a=')\n````"]);

  const lines = composed.split("\n");
  const closing = lines.at(-1) ?? "";
  assert.match(closing, /^`{5,}$/u, "the block closes on a fence longer than any in the criteria");
  assert.equal(lines.filter((line) => line === closing).length, 2, "the block opens on the same fence it closes on");
});
