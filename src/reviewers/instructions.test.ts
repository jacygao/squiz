import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";

import type { Invocation } from "./adapter.ts";
import { AGENT_NAME } from "./copilot/argv.ts";
import { confine as confineCopilot } from "./copilot/confine.ts";
import { argv as piArgv } from "./pi/argv.ts";
import { confine as confinePi } from "./pi/confine.ts";
import { INSTRUCTION_BOUND_BYTES, instructionsOf } from "./instructions.ts";

const CHARTER = "# Squiz review charter\n\nReview the change.\n";

type Place = { readonly root: string; readonly tree: string; readonly home: string };

/** A snapshot with nothing in it yet, a charter beside it, and an empty home. */
function place(t: TestContext): Place {
  const root = mkdtempSync(join(tmpdir(), "squiz-instructions-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const tree = join(root, "tree");
  const home = join(root, "home");
  mkdirSync(tree);
  mkdirSync(home);
  writeFileSync(join(root, "charter.md"), CHARTER);
  return { root, tree, home };
}

function invocationFor({ root, tree }: Place): Invocation {
  return {
    directory: tree,
    charterFile: join(root, "charter.md"),
    instructions: instructionsOf(tree),
    prompt: "Review pull request 142.",
    sessionDirectory: ".squiz/7/rounds/1/session",
    promptFile: ".squiz/7/rounds/1/prompt.md",
    reportsFile: ".squiz/7/rounds/1/reports.jsonl",
    githubConfigDirectory: ".squiz/7/rounds/1/gh",
    thinking: "medium",
    model: null,
    terminal: "none",
  };
}

/** Everything `pi` appends to its system prompt: each `--append-system-prompt` file, read as `pi` reads it. */
function piHanded(at: Place): string {
  const invocation = invocationFor(at);
  const confined = confinePi(invocation, {});
  assert.equal(confined.outcome, "prepared", JSON.stringify(confined));
  const { args, directory } = piArgv(invocation);
  assert.ok(args.includes("--no-context-files"), "pi would load the tree's AGENTS.md itself, a second copy");
  const appended: string[] = [];
  args.forEach((arg, index) => {
    if (arg !== "--append-system-prompt") return;
    const file = args[index + 1];
    assert.ok(file !== undefined, "--append-system-prompt must be followed by its file");
    appended.push(readFileSync(resolve(directory, file), "utf8"));
  });
  return appended.join("\n\n");
}

/** The body of the custom agent Copilot is run as, which it puts in its system prompt. */
function copilotHanded(at: Place): string {
  const invocation = invocationFor(at);
  const confined = confineCopilot(invocation, { HOME: at.home });
  assert.equal(confined.outcome, "prepared", JSON.stringify(confined));
  const home = confined.outcome === "prepared" ? confined.environment["COPILOT_HOME"] : undefined;
  assert.ok(home !== undefined);
  return readFileSync(join(home, "agents", `${AGENT_NAME}.agent.md`), "utf8");
}

const reviewers = [
  { name: "pi", handed: piHanded },
  { name: "Copilot", handed: copilotHanded },
] as const;

function count(text: string, marker: string): number {
  return text.split(marker).length - 1;
}

for (const { name, handed } of reviewers) {
  test(`${name}: a separate AGENTS.md and CLAUDE.md are each handed once, AGENTS.md first, after the charter`, (t) => {
    const at = place(t);
    writeFileSync(join(at.tree, "AGENTS.md"), "Rule from AGENTS.\n");
    writeFileSync(join(at.tree, "CLAUDE.md"), "Rule from CLAUDE.\n");
    const text = handed(at);
    assert.equal(count(text, "Rule from AGENTS."), 1);
    assert.equal(count(text, "Rule from CLAUDE."), 1);
    assert.equal(count(text, "Review the change."), 1);
    assert.ok(text.indexOf("Review the change.") < text.indexOf("Rule from AGENTS."), "the charter comes first");
    assert.ok(text.indexOf("Rule from AGENTS.") < text.indexOf("Rule from CLAUDE."), "AGENTS.md comes before CLAUDE.md");
  });

  test(`${name}: a CLAUDE.md that links to AGENTS.md is handed once`, (t) => {
    const at = place(t);
    writeFileSync(join(at.tree, "AGENTS.md"), "Rule from AGENTS.\n");
    symlinkSync("AGENTS.md", join(at.tree, "CLAUDE.md"));
    assert.equal(count(handed(at), "Rule from AGENTS."), 1);
  });

  test(`${name}: an AGENTS.md that links to CLAUDE.md is handed once`, (t) => {
    const at = place(t);
    writeFileSync(join(at.tree, "CLAUDE.md"), "Rule from CLAUDE.\n");
    symlinkSync("CLAUDE.md", join(at.tree, "AGENTS.md"));
    assert.equal(count(handed(at), "Rule from CLAUDE."), 1);
  });

  test(`${name}: AGENTS.md alone is handed`, (t) => {
    const at = place(t);
    writeFileSync(join(at.tree, "AGENTS.md"), "Rule from AGENTS.\n");
    const text = handed(at);
    assert.equal(count(text, "Rule from AGENTS."), 1);
    assert.equal(count(text, "CLAUDE.md"), 0, "a file the tree does not have is not mentioned");
  });

  test(`${name}: CLAUDE.md alone is handed`, (t) => {
    const at = place(t);
    writeFileSync(join(at.tree, "CLAUDE.md"), "Rule from CLAUDE.\n");
    const text = handed(at);
    assert.equal(count(text, "Rule from CLAUDE."), 1);
    assert.equal(count(text, "AGENTS.md"), 0, "a file the tree does not have is not mentioned");
  });

  test(`${name}: a link out of the snapshot is not followed`, (t) => {
    const at = place(t);
    writeFileSync(join(at.root, "secret.md"), "Text from outside the snapshot.\n");
    symlinkSync(join(at.root, "secret.md"), join(at.tree, "AGENTS.md"));
    symlinkSync("../secret.md", join(at.tree, "CLAUDE.md"));
    const text = handed(at);
    assert.equal(count(text, "Text from outside the snapshot."), 0);
    assert.match(text, /`AGENTS\.md` links outside the commit under review/u);
  });

  test(`${name}: a link to another file in the snapshot hands that file`, (t) => {
    const at = place(t);
    mkdirSync(join(at.tree, "docs"));
    writeFileSync(join(at.tree, "docs", "rules.md"), "Rule from docs.\n");
    symlinkSync("docs/rules.md", join(at.tree, "CLAUDE.md"));
    assert.equal(count(handed(at), "Rule from docs."), 1);
  });

  test(`${name}: an AGENTS.md past the bound is handed cut at it, and the reviewer is told to read the rest`, (t) => {
    const at = place(t);
    const head = "Rule at the top.\n";
    writeFileSync(join(at.tree, "AGENTS.md"), head + "x".repeat(INSTRUCTION_BOUND_BYTES * 4) + "\nRule past the bound.\n");
    const text = handed(at);
    assert.equal(count(text, "Rule at the top."), 1);
    assert.equal(count(text, "Rule past the bound."), 0);
    assert.ok(Buffer.byteLength(text) < INSTRUCTION_BOUND_BYTES + 4096, `handed ${Buffer.byteLength(text)} bytes`);
    assert.match(text, /`AGENTS\.md` is cut here/u);
  });

  test(`${name}: a binary AGENTS.md is not handed, and CLAUDE.md still is`, (t) => {
    const at = place(t);
    writeFileSync(join(at.tree, "AGENTS.md"), Buffer.from([0x52, 0x75, 0x6c, 0x65, 0x00, 0xff, 0xfe, 0x42, 0x49, 0x4e]));
    writeFileSync(join(at.tree, "CLAUDE.md"), "Rule from CLAUDE.\n");
    const text = handed(at);
    assert.equal(count(text, "BIN"), 0);
    assert.equal(count(text, "\u0000"), 0);
    assert.match(text, /`AGENTS\.md` is not text/u);
    assert.equal(count(text, "Rule from CLAUDE."), 1);
  });
}

test("a cut falls between characters, never inside one", (t) => {
  const at = place(t);
  // Three-byte characters, so the bound lands inside one for any bound not divisible by three.
  writeFileSync(join(at.tree, "AGENTS.md"), "€".repeat(INSTRUCTION_BOUND_BYTES));
  const text = instructionsOf(at.tree);
  assert.ok(count(text, "€") > 0, "the file was handed");
  assert.equal(count(text, "�"), 0);
});

// Copilot's agent file holding the charter alone is pinned where its confinement is tested.
test("pi: with neither file, the charter is handed alone", (t) => {
  assert.equal(piHanded(place(t)), CHARTER);
});
