/**
 * `squiz host` as a process, run in a linked worktree with nothing queued, so
 * that which `.squiz.json` it read is told from its stderr and its `host.log`
 * alone.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { standIn } from "../testing/stand-in.ts";

const binary = fileURLToPath(new URL("../../bin/squiz", import.meta.url));

/**
 * A main worktree holding `mainJson` as its `.squiz.json`, or none where it is
 * null, and a linked worktree holding `linkedJson`.
 */
function linkedPair(mainJson: string | null, linkedJson: string): { main: string; linked: string; base: string } {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "squiz-host-command-")));
  const main = join(base, "main");
  const linked = join(base, "linked");
  mkdirSync(main);
  for (const args of [
    ["init", "--quiet"],
    ["commit", "--quiet", "--allow-empty", "-m", "first"],
    ["worktree", "add", "--quiet", "--detach", linked],
  ]) {
    const ran = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: main, encoding: "utf8" });
    assert.equal(ran.status, 0, ran.stderr);
  }
  if (mainJson !== null) writeFileSync(join(main, ".squiz.json"), mainJson);
  writeFileSync(join(linked, ".squiz.json"), linkedJson);
  return { main, linked, base };
}

function host(directory: string): { status: number | null; stderr: string; log: string } {
  const ran = spawnSync(binary, ["host", "41"], { cwd: directory, encoding: "utf8", timeout: 30_000 });
  const logFile = join(directory, ".squiz", "41", "host.log");
  return { status: ran.status, stderr: ran.stderr, log: existsSync(logFile) ? readFileSync(logFile, "utf8") : "" };
}

test("#745: a round host in a linked worktree reads the main worktree's .squiz.json, never its own", () => {
  const pair = linkedPair('{"reviewer": "claude"}', '{"reviewer": "pi"}');
  try {
    const ran = host(pair.linked);

    assert.equal(ran.status, 0);
    assert.equal(
      ran.stderr,
      `squiz: no round host started: ${join(pair.main, ".squiz.json")}: "reviewer" is "claude", but it must be "pi" or "copilot"\n`,
    );
  } finally {
    rmSync(pair.base, { recursive: true, force: true });
  }
});

test("#745: a round host whose main worktree has no .squiz.json says in host.log that the defaults are in use", () => {
  const pair = linkedPair(null, '{"reviewer": "copilot"}');
  try {
    const ran = host(pair.linked);

    assert.equal(ran.status, 0, ran.stderr);
    assert.equal(ran.stderr, "");
    assert.match(
      ran.log,
      new RegExp(`^\\S+ no \\.squiz\\.json was found in the main worktree, ${pair.main}, so the defaults are in use$`, "mu"),
      "the host must say it in host.log, and only there",
    );
  } finally {
    rmSync(pair.base, { recursive: true, force: true });
  }
});

test("#838: a round host started with nothing but PATH in its environment takes the local venue from the main worktree's .squiz.json", () => {
  const pair = linkedPair('{"venue": "local"}', '{"venue": "github"}');
  try {
    const ran = spawnSync(binary, ["host", "local"], { cwd: pair.linked, encoding: "utf8", timeout: 30_000, env: { PATH: process.env["PATH"] ?? "" } });

    assert.equal(ran.status, 0, ran.stderr);
    assert.equal(ran.stderr, "", "the host chose no venue, or the GitHub one");
    assert.equal(existsSync(join(pair.linked, ".squiz", "local", "host.log")), true, "the host wrote no host.log in the local venue's episode");
  } finally {
    rmSync(pair.base, { recursive: true, force: true });
  }
});

test("#838: a round host with SQUIZ_VENUE=local and no .squiz.json is under the GitHub venue", () => {
  const pair = linkedPair(null, '{"venue": "local"}');
  try {
    const ran = spawnSync(binary, ["host", "local"], { cwd: pair.linked, encoding: "utf8", timeout: 30_000, env: { PATH: process.env["PATH"] ?? "", SQUIZ_VENUE: "local" } });

    assert.equal(ran.status, 0);
    assert.notEqual(ran.stderr, "", "the GitHub venue took the key local");
    assert.equal(existsSync(join(pair.linked, ".squiz", "local")), false, "SQUIZ_VENUE chose the local venue");
  } finally {
    rmSync(pair.base, { recursive: true, force: true });
  }
});

test("#960: a round host gives up on a git that hangs finding its worktree, and says git ran out of time", () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "squiz-host-command-")));
  try {
    const binaries = join(base, "bin");
    mkdirSync(binaries);
    standIn(binaries, "git", "#!/bin/sh\nexec sleep 10\n");
    // The command's own bound is too long to wait out here, so the command is
    // run in a process of its own and handed a shorter one.
    const script = [
      `const { hostCommand } = await import(${JSON.stringify(new URL("./command.ts", import.meta.url).href)});`,
      `const { deadlineIn } = await import(${JSON.stringify(new URL("../reviewers/deadline.ts", import.meta.url).href)});`,
      "process.exitCode = await hostCommand(['41'], process.cwd(), deadlineIn(500));",
    ].join("\n");

    const began = Date.now();
    const ran = spawnSync(process.execPath, ["--input-type=module", "--eval", script], {
      cwd: base,
      encoding: "utf8",
      timeout: 30_000,
      env: { ...process.env, PATH: `${binaries}:${process.env["PATH"] ?? ""}` },
    });
    const took = Date.now() - began;

    assert.equal(ran.status, 0, ran.stderr);
    assert.equal(ran.stderr, "squiz: no round host started: the worktree could not be resolved: git ran out of the time it was given\n");
    assert.ok(took < 5_000, `the host ran ${took}ms on a 500ms deadline`);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
