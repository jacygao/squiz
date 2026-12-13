import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { oldGitScript, realGit } from "../testing/old-git.ts";
import { standIn } from "../testing/stand-in.ts";
import { CHECKS, copilotCopies, pathLink, squizDoctor, type Check, type DoctorContext } from "./doctor.ts";

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "squiz-653-doctor-")));
after(() => {
  rmSync(scratch, { recursive: true, force: true });
});

let made = 0;

const SIGNED_IN = JSON.stringify({
  hosts: { "github.com": [{ state: "success", active: true, host: "github.com", login: "ana", tokenSource: "keyring" }] },
});

/** What each fake prints, keyed by its name. A name left out has no fake, so nothing by that name is on `PATH`. */
type Fakes = Partial<Record<"git" | "gh" | "claude" | "tmux" | "herdr" | "pi" | "copilot", string>>;

// Every call but the version goes to the real git, so the reviewer's row finds the repository it runs in.
const GIT = 'if [ "$1" = "--version" ]; then echo "git version 2.51.0 (Apple Git-157)"; exit 0; fi\nexec /usr/bin/git "$@"';

const EVERY_FAKE: Fakes = {
  git: GIT,
  gh: ghAnswering(SIGNED_IN),
  claude: 'echo "2.4.1 (Claude Code)"',
  tmux: 'echo "tmux 3.7b"',
  herdr: 'echo "herdr 0.9.3"',
  pi: piAnswering(["off", "minimal", "low", "medium", "high", "xhigh", "max"]),
};

/**
 * A `pi` that prints its version, and in RPC mode answers that the model offers
 * `offered` and that the round runs at `runs`, or at the level `--thinking`
 * asked for where `runs` is left out. It reads its stdin with a builtin, since
 * nothing but the fakes is on `PATH`.
 */
function piAnswering(offered: readonly string[], runs?: string): string {
  const levels = JSON.stringify({ id: "levels", type: "response", success: true, data: { levels: offered } });
  return [
    'if [ "$1" = "--version" ]; then echo "0.85.1"; exit 0; fi',
    'asked=; previous=; for each in "$@"; do [ "$previous" = "--thinking" ] && asked=$each; previous=$each; done',
    "while read -r _; do :; done",
    `printf '%s\\n' '${levels}'`,
    `printf '{"id":"state","type":"response","success":true,"data":{"thinkingLevel":"%s"}}\\n' "${runs ?? "$asked"}"`,
  ].join("\n");
}

/** A `gh` that prints its version, and answers `gh auth status --json hosts --active` with `json`. */
function ghAnswering(json: string): string {
  return [
    'if [ "$1" = "--version" ]; then echo "gh version 2.97.0 (2026-07-31)"; exit 0; fi',
    'if [ "$1 $2 $3 $4 $5" = "auth status --json hosts --active" ]; then',
    `  printf '%s\\n' '${json}'`,
    "  exit 0",
    "fi",
    'echo "unexpected: $*" >&2',
    "exit 64",
  ].join("\n");
}

/**
 * A directory holding only the fakes named, and a context whose `PATH` is that
 * directory alone, so no tool installed on this machine can answer. `HOME` is an
 * empty directory of its own, and the check runs outside any repository.
 */
function context(fakes: Fakes, overrides: Partial<DoctorContext> = {}): DoctorContext {
  made += 1;
  const bin = join(scratch, `bin-${made}`);
  const home = join(scratch, `home-${made}`);
  const outside = join(scratch, `outside-${made}`);
  for (const directory of [bin, home, outside]) mkdirSync(directory);
  for (const [name, script] of Object.entries(fakes)) standIn(bin, name, script);
  return {
    environment: { PATH: bin, HOME: home },
    directory: outside,
    nodeVersion: "24.6.0",
    boundMs: 10_000,
    signInBoundMs: 10_000,
    platform: "darwin",
    ...overrides,
  };
}

test("every dependency present prints a line each and exits 0", () => {
  const printed = squizDoctor(context(EVERY_FAKE));

  assert.equal(
    printed.stdout,
    [
      "git 2.51.0",
      "Venue github",
      "gh 2.97.0, signed in as ana",
      "Claude Code 2.4.1",
      "Node 24.6.0",
      "tmux 3.7b",
      "Herdr 0.9.3",
      NO_LINK,
      "Reviewer pi 0.85.1, model unknown: neither .squiz.json nor pi's settings name one",
      "",
    ].join("\n"),
  );
  assert.equal(printed.stderr, "");
  assert.equal(printed.exit, 0);
});

test("nothing on PATH names every required dependency as not found and exits 1", () => {
  const printed = squizDoctor(context({}));

  assert.equal(
    printed.stdout,
    [
      "git: not found",
      "Venue: the repository could not be found: git is not on PATH",
      "gh: not found",
      "Claude Code: not found",
      "Node 24.6.0",
      "tmux: not found. Not required: without tmux or Herdr, reviews run detached",
      "Herdr: not found. Not required: without tmux or Herdr, reviews run detached",
      NO_LINK,
      "Reviewer: the repository could not be found: git is not on PATH",
      "",
    ].join("\n"),
  );
  assert.equal(printed.exit, 1);
});

test("neither tmux nor Herdr being installed is not a failure", () => {
  const { tmux: _tmux, herdr: _herdr, ...required } = EVERY_FAKE;

  const printed = squizDoctor(context(required));

  assert.match(printed.stdout, /^tmux: not found\. Not required/mu);
  assert.match(printed.stdout, /^Herdr: not found\. Not required/mu);
  assert.equal(printed.exit, 0, "a multiplexer is optional, so its absence must not fail the check");
});

test("a gh with no login is unauthenticated, not missing", () => {
  const printed = squizDoctor(context({ ...EVERY_FAKE, gh: ghAnswering('{"hosts":{}}') }));

  assert.match(printed.stdout, /^gh 2\.97\.0: not signed in\. Run gh auth login$/mu);
  assert.doesNotMatch(printed.stdout, /gh: not found/u);
  assert.equal(printed.exit, 1);
});

test("a gh whose login GitHub refused is unauthenticated, with the host and account named", () => {
  const refused = JSON.stringify({
    hosts: {
      "github.com": [{ state: "error", error: "non-200 OK status code: 401 Unauthorized", active: true, host: "github.com", login: "ana" }],
    },
  });

  const printed = squizDoctor(context({ ...EVERY_FAKE, gh: ghAnswering(refused) }));

  assert.match(
    printed.stdout,
    /^gh 2\.97\.0: not signed in: the login ana on github\.com failed its check: non-200 OK status code: 401 Unauthorized$/mu,
  );
  assert.equal(printed.exit, 1);
});

test("a gh whose sign-in check exits non-zero says it could not be checked, and fails", () => {
  // A gh older than `auth status --json` refuses the flag rather than answering.
  const old = 'if [ "$1" = "--version" ]; then echo "gh version 2.20.0"; exit 0; fi\necho "unknown flag: --json" >&2\nexit 1';

  const printed = squizDoctor(context({ ...EVERY_FAKE, gh: old }));

  assert.match(printed.stdout, /^gh 2\.20\.0: its sign-in could not be checked: gh exited 1: unknown flag: --json$/mu);
  assert.doesNotMatch(printed.stdout, /signed in as/u);
  assert.equal(printed.exit, 1);
});

test("a gh whose sign-in check prints something other than JSON fails", () => {
  const printed = squizDoctor(context({ ...EVERY_FAKE, gh: ghAnswering("not json") }));

  assert.match(printed.stdout, /^gh 2\.97\.0: its sign-in could not be checked: gh printed something other than JSON$/mu);
  assert.equal(printed.exit, 1);
});

test("a git that runs and exits non-zero is reported as failing to run, not as missing or present", () => {
  const printed = squizDoctor(context({ ...EVERY_FAKE, git: 'echo "xcrun: error: invalid active developer path" >&2\nexit 1' }));

  assert.match(printed.stdout, /^git: could not be run: git exited 1: xcrun: error: invalid active developer path$/mu);
  assert.doesNotMatch(printed.stdout, /^git: not found/mu);
  assert.equal(printed.exit, 1);
});

test("a tool that prints no version it can read is not reported as present", () => {
  const printed = squizDoctor(context({ ...EVERY_FAKE, claude: 'echo "hello"' }));

  assert.match(printed.stdout, /^Claude Code: could not be run: claude printed no version: hello$/mu);
  assert.equal(printed.exit, 1);
});

test("a tool that does not answer within its bound is named, and fails", () => {
  const printed = squizDoctor(context({ ...EVERY_FAKE, git: "/bin/sleep 5" }, { boundMs: 300 }));

  assert.match(printed.stdout, /^git: could not be run: git did not answer within 0\.3 seconds$/mu);
  assert.equal(printed.exit, 1);
});

test("an installed tmux that fails to run is a warning, and the check still exits 0", () => {
  const printed = squizDoctor(context({ ...EVERY_FAKE, tmux: 'echo "dyld: Library not loaded" >&2\nexit 134' }));

  assert.match(printed.stdout, /^tmux: warning: could not be run: tmux exited 134: dyld: Library not loaded$/mu);
  assert.equal(printed.exit, 0);
});

test("a Node older than 24 is named as too old, with the version found", () => {
  const printed = squizDoctor(context(EVERY_FAKE, { nodeVersion: "23.6.0" }));

  assert.match(printed.stdout, /^Node 23\.6\.0: too old\. Squiz needs Node 24 or later$/mu);
  assert.equal(printed.exit, 1);
});

test("a row a later check adds prints after the others, and only a failed one changes the exit", () => {
  const warned: Check = () => ({ level: "warning", line: "Copilot: warning: its experimental features are off" });
  const failed: Check = () => ({ level: "failed", line: "pi: not found" });

  const warning = squizDoctor(context(EVERY_FAKE), [...CHECKS, warned]);
  const failure = squizDoctor(context(EVERY_FAKE), [...CHECKS, failed]);

  assert.match(warning.stdout, /\nCopilot: warning: its experimental features are off\n$/u);
  assert.equal(warning.exit, 0, "a warning never changes the exit status");
  assert.match(failure.stdout, /\npi: not found\n$/u);
  assert.equal(failure.exit, 1);
});

// Copilot as a coding agent.

const COPILOT_1_2 = 'echo "GitHub Copilot CLI 1.2.0."';

const FEATURES_OFF =
  "warning: copilot 1.2.0 has experimental features off. If Copilot writes your code, it is never woken when a review finishes. Run /experimental on in Copilot, or start it once with copilot --experimental";

/** Every line that is about Copilot as a coding agent: those naming copilot, but not the reviewer's. */
function copilotLines(stdout: string): string[] {
  return stdout.split("\n").filter((line) => /copilot/iu.test(line) && !line.startsWith("Reviewer"));
}

/** A context with `copilot` on PATH, a `COPILOT_HOME` of `copilotHome`, and its settings.json, where given, holding `settings`. */
function withCopilot(settings: string | undefined, overrides: Partial<DoctorContext> = {}, copilotHome?: string): DoctorContext {
  const base = context({ ...EVERY_FAKE, copilot: COPILOT_1_2 }, overrides);
  const environment = copilotHome === undefined ? base.environment : { ...base.environment, COPILOT_HOME: copilotHome };
  const home = copilotHome ?? join(String(base.environment.HOME), ".copilot");
  if (settings !== undefined) settingsAt(home, "settings.json", settings);
  return { ...base, environment };
}

test("copilot with experimental features on in the user's settings is an ordinary line after Claude Code's", () => {
  const printed = squizDoctor(withCopilot('// Managed by Copilot\n{"experimental": true}'));

  const lines = printed.stdout.split("\n");
  assert.equal(lines[lines.indexOf("Claude Code 2.4.1") + 1], "copilot 1.2.0, experimental features on");
  assert.equal(printed.exit, 0);
});

test("copilot with no experimental setting is a warning, and the check still exits 0", () => {
  const printed = squizDoctor(withCopilot(undefined));

  assert.ok(copilotLines(printed.stdout).includes(FEATURES_OFF), printed.stdout);
  assert.equal(printed.exit, 0, "features off is a warning, never a failure");
});

test("copilot --no-experimental's false is off", () => {
  const printed = squizDoctor(withCopilot('{"experimental": false, "model": "gpt-6-astra"}'));

  assert.ok(copilotLines(printed.stdout).includes(FEATURES_OFF), printed.stdout);
});

test("the setting is read from COPILOT_HOME where it is set, and not from ~/.copilot", () => {
  const elsewhere = join(scratch, "copilot-home-elsewhere");
  const base = withCopilot('{"experimental": true}', {}, elsewhere);
  settingsAt(String(base.environment.HOME), ".copilot/settings.json", '{"experimental": false}');

  const printed = squizDoctor(base);

  assert.ok(copilotLines(printed.stdout).includes("copilot 1.2.0, experimental features on"), printed.stdout);
});

test("a repository's .github/copilot/settings.json does not turn the features on", () => {
  const project = repository();
  settingsAt(project, ".github/copilot/settings.json", '{"experimental": true}');

  const printed = squizDoctor({ ...withCopilot(undefined), directory: project });

  assert.ok(copilotLines(printed.stdout).includes(FEATURES_OFF), printed.stdout);
  assert.ok(!copilotLines(printed.stdout).includes("copilot 1.2.0, experimental features on"));
});

test("Copilot settings that are not JSON leave the features unknown with the reason, not read as off", () => {
  const base = withCopilot("{ experimental: true");
  const file = join(String(base.environment.HOME), ".copilot", "settings.json");

  const printed = squizDoctor(base);

  const lines = copilotLines(printed.stdout);
  assert.ok(!lines.includes(FEATURES_OFF), "settings that could not be read must not read as off");
  assert.ok(
    lines.some((line) =>
      line.startsWith(`warning: copilot 1.2.0: whether experimental features are on is unknown: the user's Copilot settings ${file} are not JSON: `),
    ),
    printed.stdout,
  );
  assert.equal(printed.exit, 0);
});

test("an experimental setting that is neither true nor false is named, not read as off", () => {
  const printed = squizDoctor(withCopilot('{"experimental": "yes"}'));

  assert.ok(
    copilotLines(printed.stdout).some((line) =>
      line.startsWith('warning: copilot 1.2.0: whether experimental features are on is unknown: "experimental" is "yes" in '),
    ),
    printed.stdout,
  );
});

test("a copilot that is installed and fails to run is a warning", () => {
  const printed = squizDoctor(context({ ...EVERY_FAKE, copilot: 'echo "segfault" >&2\nexit 139' }));

  assert.deepEqual(copilotLines(printed.stdout), ["copilot: warning: could not be run: copilot exited 139: segfault"]);
  assert.equal(printed.exit, 0);
});

/** A COPILOT_HOME, which need not exist, that puts the socket path at exactly `bytes` bytes. */
function copilotHomeFor(bytes: number): string {
  // `/session-state/`, a 36-character session id, and `/squiz.sock`.
  const below = 15 + 36 + 11;
  return `/h${"o".repeat(bytes - below - 2)}`;
}

test("a socket path of 104 bytes fits on macOS, and of 105 is a warning that the extension cannot listen", () => {
  const fits = squizDoctor(withCopilot(undefined, {}, copilotHomeFor(104)));
  const over = squizDoctor(withCopilot(undefined, {}, copilotHomeFor(105)));

  assert.doesNotMatch(fits.stdout, /cannot listen/u);
  assert.ok(
    copilotLines(over.stdout).includes(
      `warning: copilot's extension cannot listen: its socket ${copilotHomeFor(105)}/session-state/<session id>/squiz.sock is 105 bytes, over the 104 macOS allows. Set COPILOT_HOME to a shorter directory`,
    ),
    over.stdout,
  );
  assert.equal(over.exit, 0);
});

test("a socket path of 108 bytes fits on Linux, and of 109 is a warning", () => {
  const fits = squizDoctor(withCopilot(undefined, { platform: "linux" }, copilotHomeFor(108)));
  const over = squizDoctor(withCopilot(undefined, { platform: "linux" }, copilotHomeFor(109)));

  assert.doesNotMatch(fits.stdout, /cannot listen/u);
  assert.match(over.stdout, /^warning: copilot's extension cannot listen: .+ is 109 bytes, over the 108 Linux allows\. /mu);
});

test("the socket path is measured in bytes, not characters", () => {
  // 104 characters, which fit, and 105 bytes, which do not.
  const home = `${copilotHomeFor(103)}é`;

  const printed = squizDoctor(withCopilot(undefined, {}, home));

  assert.match(printed.stdout, /^warning: copilot's extension cannot listen: .+ is 105 bytes, over the 104 macOS allows\. /mu);
});

test("with Claude Code missing and copilot installed, Claude Code is not required and the check exits 0", () => {
  const { claude: _claude, ...rest } = EVERY_FAKE;

  const printed = squizDoctor(context({ ...rest, copilot: COPILOT_1_2 }));

  assert.match(printed.stdout, /^Claude Code: not found\. Not required: copilot is installed, and either can be the coding agent$/mu);
  assert.equal(printed.exit, 0, printed.stdout);
});

test("with copilot both the reviewer and installed, the coding agent's row says its features and the reviewer's its model", () => {
  const base = withCopilot('{"experimental": true, "model": "gpt-6-astra"}');

  const printed = squizDoctor({ ...base, directory: repository('{"reviewer":"copilot"}') });

  assert.deepEqual(
    printed.stdout.split("\n").filter((line) => /copilot/iu.test(line) && !/cannot listen/u.test(line)),
    ["copilot 1.2.0, experimental features on", `Reviewer copilot 1.2.0 (${squizFile()}), model gpt-6-astra, Copilot's default. Signed in with Copilot's own login; the check spent one request on gpt-6-astra`],
  );
});

// The reviewer's row.

/** A repository holding `squizJson` as its `.squiz.json`, or none where it is left out. */
function repository(squizJson?: string): string {
  made += 1;
  const root = join(scratch, `repository-${made}`);
  mkdirSync(root);
  const init = spawnSync("git", ["init", "--quiet"], { cwd: root, encoding: "utf8" });
  assert.equal(init.status, 0, init.stderr);
  if (squizJson !== undefined) writeFileSync(join(root, ".squiz.json"), squizJson, "utf8");
  lastRepository = root;
  return root;
}

let lastRepository = "";

/** The `.squiz.json` of the repository `repository` made last, which the reviewer's row names where it was read. */
function squizFile(): string {
  return join(lastRepository, ".squiz.json");
}

/** The reviewer's line in `stdout`. */
function reviewerLine(stdout: string): string {
  return stdout.split("\n").find((row) => row.startsWith("Reviewer")) ?? "no reviewer line";
}

/** Write `settings` as the JSON file at `path` under `root`, making its directories. */
function settingsAt(root: string, path: string, settings: string): void {
  const file = join(root, path);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, settings, "utf8");
}

/** The reviewer's line, run in `directory` with `fakes` on `PATH`, and the exit. */
function reviewerRow(fakes: Fakes, directory: string, environment: NodeJS.ProcessEnv = {}): { line: string; exit: number } {
  const base = context(fakes);
  const printed = squizDoctor({ ...base, directory, environment: { ...base.environment, ...environment } });
  const line = printed.stdout.split("\n").find((row) => row.startsWith("Reviewer")) ?? "no reviewer line";
  return { line, exit: printed.exit };
}

const COPILOT = 'echo "GitHub Copilot CLI 1.0.92."\necho "Run \'copilot update\' to check for updates."';

test("with no reviewer set, the row names pi and the default model in pi's own settings", () => {
  const base = context(EVERY_FAKE);
  settingsAt(String(base.environment.HOME), ".pi/agent/settings.json", '{"defaultProvider":"deepseek","defaultModel":"deepseek-v4-pro"}');

  const printed = squizDoctor({ ...base, directory: repository() });

  assert.equal(reviewerLine(printed.stdout), `Reviewer pi 0.85.1 (no ${squizFile()}), model deepseek/deepseek-v4-pro, pi's default; thinking medium`);
  assert.equal(printed.exit, 0);
});

test("#969: under a git with no -z for worktree list, as before 2.36, the reviewer's row reads the repository's .squiz.json", () => {
  const base = context({ ...EVERY_FAKE, git: oldGitScript(realGit()) });

  const printed = squizDoctor({ ...base, directory: repository('{"model":"openai/gpt-5-mini"}') });

  assert.equal(reviewerLine(printed.stdout), `Reviewer pi 0.85.1 (${squizFile()}), model openai/gpt-5-mini, from .squiz.json; thinking medium`);
});

test("a model .squiz.json names is the one the row names, over pi's own default", () => {
  const base = context(EVERY_FAKE);
  settingsAt(String(base.environment.HOME), ".pi/agent/settings.json", '{"defaultProvider":"deepseek","defaultModel":"deepseek-v4-pro"}');

  const printed = squizDoctor({ ...base, directory: repository('{"reviewer":"pi","model":"openai/gpt-5-mini"}') });

  assert.equal(reviewerLine(printed.stdout), `Reviewer pi 0.85.1 (${squizFile()}), model openai/gpt-5-mini, from .squiz.json; thinking medium`);
});

test("a thinking level the model does not offer is a warning naming the level pi runs it at and the levels the model offers (#709)", () => {
  const base = context({ ...EVERY_FAKE, pi: piAnswering(["off", "high", "max"], "high") });
  settingsAt(String(base.environment.HOME), ".pi/agent/settings.json", '{"defaultProvider":"deepseek","defaultModel":"deepseek-v4-pro"}');

  const printed = squizDoctor({ ...base, directory: repository() });

  assert.equal(
    reviewerLine(printed.stdout),
    `Reviewer pi 0.85.1 (no ${squizFile()}), model deepseek/deepseek-v4-pro, pi's default: warning: thinking medium runs at high on this model, which offers only off, high and max`,
  );
  assert.equal(printed.exit, 0, "the round still runs, so the row is a warning and not a failure");
});

test("the level .squiz.json sets and its model are the ones pi is asked about", () => {
  const project = repository('{"reviewer":"pi","model":"openai/gpt-5-mini","thinking":"low"}');
  const asked = join(project, ".git", "pi-asked");
  const recording = [
    `if [ "$1" != "--version" ]; then printf '%s ' "$@" > '${asked}'; fi`,
    piAnswering(["minimal", "low", "medium", "high"]),
  ].join("\n");

  const row = reviewerRow({ ...EVERY_FAKE, pi: recording }, project);

  assert.equal(row.line, `Reviewer pi 0.85.1 (${squizFile()}), model openai/gpt-5-mini, from .squiz.json; thinking low`);
  assert.match(readFileSync(asked, "utf8"), /--thinking low --model openai\/gpt-5-mini $/u);
});

test("a thinking level pi does not report is a warning with the reason, and not read as the level asked", () => {
  const project = repository('{"reviewer":"pi","model":"openai/gpt-5-mini"}');

  const row = reviewerRow({ ...EVERY_FAKE, pi: 'echo "0.85.1"' }, project);

  assert.equal(
    row.line,
    `Reviewer pi 0.85.1 (${squizFile()}), model openai/gpt-5-mini, from .squiz.json: warning: thinking level unknown: pi did not report its thinking level`,
  );
  assert.equal(row.exit, 0);
});

test("with no model anywhere, the row says nothing of thinking, since pi has no model to report a level for", () => {
  const row = reviewerRow({ ...EVERY_FAKE, pi: piAnswering(["off"], "off") }, repository());

  assert.equal(row.line, `Reviewer pi 0.85.1 (no ${squizFile()}), model unknown: neither .squiz.json nor pi's settings name one`);
});

test("pi's default is read from PI_CODING_AGENT_DIR where it is set", () => {
  const agent = join(scratch, "pi-agent-elsewhere");
  settingsAt(agent, "settings.json", '{"defaultProvider":"openrouter","defaultModel":"qwen/qwen3-coder"}');

  const row = reviewerRow(EVERY_FAKE, repository(), { PI_CODING_AGENT_DIR: agent });

  assert.equal(row.line, `Reviewer pi 0.85.1 (no ${squizFile()}), model openrouter/qwen/qwen3-coder, pi's default; thinking medium`);
});

test("a project's own .pi/settings.json is not read as the model, because a review does not apply it", () => {
  const project = repository();
  settingsAt(project, ".pi/settings.json", '{"defaultProvider":"openai","defaultModel":"gpt-5-mini"}');

  const row = reviewerRow(EVERY_FAKE, project);

  assert.equal(row.line, `Reviewer pi 0.85.1 (no ${squizFile()}), model unknown: neither .squiz.json nor pi's settings name one`);
});

test("pi settings that are not JSON leave the model unknown with the reason, as a warning", () => {
  const base = context(EVERY_FAKE);
  const home = String(base.environment.HOME);
  settingsAt(home, ".pi/agent/settings.json", "{ not json");

  const printed = squizDoctor({ ...base, directory: repository() });

  assert.match(
    printed.stdout,
    new RegExp(`^Reviewer pi 0\\.85\\.1 \\(no ${squizFile()}\\): warning: model unknown: pi's settings ${home}/\\.pi/agent/settings\\.json are not JSON: .+$`, "mu"),
  );
  assert.equal(printed.exit, 0);
});

test("a pi that is not installed fails the row and names pi", () => {
  const { pi: _pi, ...rest } = EVERY_FAKE;

  const row = reviewerRow(rest, repository());

  assert.equal(row.line, `Reviewer pi (no ${squizFile()}): not found`);
  assert.equal(row.exit, 1);
});

test("with copilot as the reviewer, the row names Copilot and its default model, and that it is signed in", () => {
  const base = context({ ...EVERY_FAKE, copilot: COPILOT });
  settingsAt(String(base.environment.HOME), ".copilot/settings.json", '// Managed by Copilot\n{"model":"gpt-6-astra"}');

  const printed = squizDoctor({ ...base, directory: repository('{"reviewer":"copilot"}') });

  assert.equal(reviewerLine(printed.stdout), `Reviewer copilot 1.0.92 (${squizFile()}), model gpt-6-astra, Copilot's default. Signed in with Copilot's own login; the check spent one request on gpt-6-astra`);
  assert.doesNotMatch(printed.stdout, /^Reviewer pi/mu);
  assert.equal(printed.exit, 0);
});

test("Copilot's default is COPILOT_MODEL where the environment sets it", () => {
  const row = reviewerRow({ ...EVERY_FAKE, copilot: COPILOT }, repository('{"reviewer":"copilot"}'), { COPILOT_MODEL: "claude-sonnet-5" });

  assert.equal(row.line, `Reviewer copilot 1.0.92 (${squizFile()}), model claude-sonnet-5, Copilot's default. Signed in with Copilot's own login; the check spent one request on claude-sonnet-5`);
});

test("with copilot as the reviewer and no model anywhere, the model is unknown", () => {
  const row = reviewerRow({ ...EVERY_FAKE, copilot: COPILOT }, repository('{"reviewer":"copilot"}'));

  assert.equal(
    row.line,
    `Reviewer copilot 1.0.92 (${squizFile()}), model unknown: neither .squiz.json nor Copilot's settings name one. Signed in with Copilot's own login; the check spent one request on the model Copilot falls back to`,
  );
});

test("Copilot settings a round could not read fail the row, because the round would fail on them", () => {
  const base = context({ ...EVERY_FAKE, copilot: COPILOT });
  settingsAt(String(base.environment.HOME), ".copilot/settings.json", "[1, 2]");

  const printed = squizDoctor({ ...base, directory: repository('{"reviewer":"copilot"}') });

  assert.match(reviewerLine(printed.stdout), /: model unknown: the user's Copilot settings .+ are not an object$/u);
  assert.ok(reviewerLine(printed.stdout).startsWith(`Reviewer copilot 1.0.92 (${squizFile()}): `), reviewerLine(printed.stdout));
  assert.equal(printed.exit, 1);
});

test("a model .squiz.json names leaves Copilot's own settings unread, as a round leaves them", () => {
  const base = context({ ...EVERY_FAKE, copilot: COPILOT });
  settingsAt(String(base.environment.HOME), ".copilot/settings.json", "[1, 2]");

  const printed = squizDoctor({ ...base, directory: repository('{"reviewer":"copilot","model":"gpt-5-mini"}') });

  assert.equal(reviewerLine(printed.stdout), `Reviewer copilot 1.0.92 (${squizFile()}), model gpt-5-mini, from .squiz.json. Signed in with Copilot's own login; the check spent one request on gpt-5-mini`);
  assert.equal(printed.exit, 0);
});

test("a Copilot that is not installed fails the row and names copilot, though pi is installed", () => {
  const row = reviewerRow(EVERY_FAKE, repository('{"reviewer":"copilot"}'));

  assert.equal(row.line, `Reviewer copilot (${squizFile()}): not found`);
  assert.equal(row.exit, 1);
});

// Copilot's sign-in, read from one real request.

const ROUND_VARIABLES = [
  "COPILOT_HOME",
  "COPILOT_ALLOW_ALL",
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "GH_ENTERPRISE_TOKEN",
  "GITHUB_ENTERPRISE_TOKEN",
  "GH_CONFIG_DIR",
  "COPILOT_MODEL",
  "COPILOT_GITHUB_TOKEN",
] as const;

/**
 * A `copilot` that prints its version, and answers anything else by running
 * `answer`. Before answering, it appends to `record` its arguments, its
 * directory, and each variable a round sets, as `name=value` lines, or
 * `name unset` where the variable is absent.
 */
function copilotSigningIn(record: string, answer: string): string {
  return [
    'if [ "$1" = "--version" ]; then echo "GitHub Copilot CLI 1.0.93."; exit 0; fi',
    "{",
    '  for argument in "$@"; do echo "argument=$argument"; done',
    '  echo "directory=$(pwd -P)"',
    ...ROUND_VARIABLES.map((name) => `  if [ -n "\${${name}+set}" ]; then echo "${name}=\${${name}}"; else echo "${name} unset"; fi`),
    '  if [ -d "$COPILOT_HOME" ]; then echo "home exists"; fi',
    '  if [ -d "$GH_CONFIG_DIR" ]; then echo "github exists"; fi',
    '  if [ -f "$COPILOT_HOME/config.json" ]; then echo "config=$(/bin/cat "$COPILOT_HOME/config.json")"; fi',
    `} >> '${record}'`,
    answer,
  ].join("\n");
}

type SignIn = { readonly line: string; readonly exit: number; readonly started: string[]; readonly directory: string; readonly printed: string };

/**
 * The reviewer's line where `.squiz.json` names Copilot and `copilot` answers a
 * prompt with `answer`, and what that `copilot` was started with. The user's
 * own environment carries a token and a `gh` configuration, which the check
 * must not pass on.
 */
function signInRow(
  answer: string,
  overrides: Partial<DoctorContext> = {},
  squizJson = '{"reviewer":"copilot","model":"gpt-6-astra"}',
  copilotSettings?: string,
  copilotConfig?: string,
  defaultToken?: string,
): SignIn {
  made += 1;
  const record = join(scratch, `copilot-record-${made}`);
  const base = context({ ...EVERY_FAKE, copilot: copilotSigningIn(record, answer) }, overrides);
  if (copilotSettings !== undefined) settingsAt(String(base.environment.HOME), ".copilot/settings.json", copilotSettings);
  if (copilotConfig !== undefined) settingsAt(String(base.environment.HOME), ".copilot/config.json", copilotConfig);
  if (defaultToken !== undefined) settingsAt(String(base.environment.HOME), ".config/squiz/copilot-token", defaultToken);
  const directory = repository(squizJson);
  const environment = { ...base.environment, GH_TOKEN: "gho_users_own", GH_CONFIG_DIR: join(scratch, "users-gh") };
  const printed = squizDoctor({ ...base, directory, environment });
  const line = printed.stdout.split("\n").find((row) => row.startsWith("Reviewer")) ?? "no reviewer line";
  let started: string[] = [];
  try {
    started = readFileSync(record, "utf8").trim().split("\n");
  } catch {
    started = [];
  }
  return { line, exit: printed.exit, started, directory, printed: `${printed.stdout}${printed.stderr}` };
}

function valueOf(started: readonly string[], name: string): string | undefined {
  const prefix = `${name}=`;
  return started.find((line) => line.startsWith(prefix))?.slice(prefix.length);
}

/** A `copilot` answer that prints `said` on stderr and exits 1. */
function failingWith(said: string): string {
  made += 1;
  const file = join(scratch, `copilot-said-${made}`);
  writeFileSync(file, `${said}\n`, "utf8");
  return `/bin/cat '${file}' >&2\nexit 1`;
}

// What Copilot CLI 1.0.93 printed with no login reachable: gh off PATH and no token variable.
const SIGNED_OUT = `Error: No authentication information found.

Copilot can be authenticated with GitHub using an OAuth Token or a Fine-Grained Personal Access Token.

To authenticate, you can use any of the following methods:
  • Start 'copilot' and run the '/login' command
  • Set the COPILOT_GITHUB_TOKEN, GH_TOKEN, or GITHUB_TOKEN environment variable
  • Run 'gh auth login' to authenticate with the GitHub CLI`;

// What it printed with gh off PATH and a made-up fine-grained token in COPILOT_GITHUB_TOKEN.
const NOT_VALIDATED = `Error: Authentication token found but could not be validated.

  Failed to fetch PAT user login (401): GitHub returned: Bad credentials

Your token may still be valid. Check your network connection and try again.

To authenticate, you can use any of the following methods:
  • Start 'copilot' and run the '/login' command`;

test("a Copilot that answers the prompt is signed in, and the line says the check spent a request", () => {
  const row = signInRow("echo OK");

  assert.equal(row.line, `Reviewer copilot 1.0.93 (${squizFile()}), model gpt-6-astra, from .squiz.json. Signed in with Copilot's own login; the check spent one request on gpt-6-astra`);
  assert.equal(row.exit, 0);
});

test("#895: the sign-in check signs in with the token in copilotTokenFile, and fails naming the file where it cannot be read", () => {
  const tokenFile = join(scratch, "copilot-token");
  writeFileSync(tokenFile, "gho_madeup123\n");
  const row = signInRow("echo OK", {}, JSON.stringify({ reviewer: "copilot", model: "gpt-6-astra", copilotTokenFile: tokenFile }));
  assert.equal(valueOf(row.started, "COPILOT_GITHUB_TOKEN"), "gho_madeup123");
  assert.ok(!row.line.includes("gho_madeup123"), row.line);

  const missing = signInRow("echo OK", {}, JSON.stringify({ reviewer: "copilot", model: "gpt-6-astra", copilotTokenFile: join(scratch, "no-token") }));
  assert.match(missing.line, /\. Its sign-in could not be checked: the Copilot token file .*no-token could not be read: /u);
  assert.equal(missing.exit, 1);
  assert.deepEqual(missing.started, [], "Copilot was asked with no token");
});

const PLANTED = "gho_planted914";
const ASTRA = JSON.stringify({ reviewer: "copilot", model: "gpt-6-astra" });
const signedInLine = (source: string): string =>
  `Reviewer copilot 1.0.93 (${squizFile()}), model gpt-6-astra, from .squiz.json. Signed in with ${source}; the check spent one request on gpt-6-astra`;

test("#914: the sign-in row names the token file copilotTokenFile names as its source, over the default file", () => {
  const tokenFile = join(scratch, "named-token-914");
  writeFileSync(tokenFile, "gho_named914\n");
  const row = signInRow("echo OK", {}, JSON.stringify({ reviewer: "copilot", model: "gpt-6-astra", copilotTokenFile: tokenFile }), undefined, undefined, `${PLANTED}\n`);
  assert.equal(row.line, signedInLine(`the token in copilotTokenFile, ${tokenFile}`));
  assert.equal(valueOf(row.started, "COPILOT_GITHUB_TOKEN"), "gho_named914");
});

test("#914: with no copilotTokenFile, the sign-in check signs in with the default file's token, names the file, and prints no token", () => {
  const row = signInRow("echo OK", {}, ASTRA, undefined, undefined, `${PLANTED}\n`);
  assert.equal(valueOf(row.started, "COPILOT_GITHUB_TOKEN"), PLANTED);
  assert.match(row.line, /Signed in with the token in the default file, \/.*\/\.config\/squiz\/copilot-token; the check spent one request on gpt-6-astra$/u);
  assert.equal(row.exit, 0);
  assert.ok(!row.printed.includes(PLANTED), row.printed);
});

test("#914: with no copilotTokenFile and no default file, the sign-in row says it used Copilot's own login", () => {
  const row = signInRow("echo OK", {}, ASTRA);
  assert.equal(row.line, signedInLine("Copilot's own login"));
  assert.equal(valueOf(row.started, "COPILOT_GITHUB_TOKEN") ?? "", "");
});

test("#914: a default file that cannot be used is a warning naming it, and the check runs on Copilot's own login without the token", () => {
  const row = signInRow("echo OK", {}, ASTRA, undefined, undefined, `${PLANTED} ${PLANTED}\n`);
  assert.match(
    row.line,
    /Signed in with Copilot's own login; the check spent one request on gpt-6-astra: warning: the Copilot token file \/.*\/\.config\/squiz\/copilot-token holds something other than one token of letters, digits and _$/u,
  );
  assert.equal(row.exit, 0);
  assert.equal(valueOf(row.started, "COPILOT_GITHUB_TOKEN") ?? "", "");
  assert.ok(!row.printed.includes(PLANTED), row.printed);
});

test("#914: a sign-in that fails on Copilot's own login names the default file it passed over", () => {
  const row = signInRow(failingWith(SIGNED_OUT), {}, ASTRA, undefined, undefined, "");
  assert.match(
    row.line,
    /\. Its sign-in check failed: copilot exited 1: Error: No authentication information found\. The default token file was passed over: the Copilot token file \/.*\/\.config\/squiz\/copilot-token is empty$/u,
  );
  assert.equal(row.exit, 1);
});

test("the sign-in is checked with one prompt on the model .squiz.json configures (#771)", () => {
  const row = signInRow("echo OK");

  assert.deepEqual(
    row.started.filter((line) => line.startsWith("argument=")),
    ["argument=-p", "argument=Reply with the single word OK.", "argument=--model", "argument=gpt-6-astra", "argument=--no-ask-user"],
  );
});

test("with no model in .squiz.json, the sign-in prompt runs on Copilot's default, which the prompt's own COPILOT_HOME would not name (#771)", () => {
  const row = signInRow("echo OK", {}, '{"reviewer":"copilot"}', '{"model":"claude-sonnet-5"}');

  assert.deepEqual(
    row.started.filter((line) => line.startsWith("argument=")),
    ["argument=-p", "argument=Reply with the single word OK.", "argument=--model", "argument=claude-sonnet-5", "argument=--no-ask-user"],
  );
  assert.equal(row.line, `Reviewer copilot 1.0.93 (${squizFile()}), model claude-sonnet-5, Copilot's default. Signed in with Copilot's own login; the check spent one request on claude-sonnet-5`);
});

test("with no model anywhere, the sign-in prompt names none and runs on what Copilot falls back to, as a round does (#771)", () => {
  const row = signInRow("echo OK", {}, '{"reviewer":"copilot"}');

  assert.deepEqual(
    row.started.filter((line) => line.startsWith("argument=")),
    ["argument=-p", "argument=Reply with the single word OK.", "argument=--no-ask-user"],
  );
  assert.equal(valueOf(row.started, "COPILOT_MODEL"), "", "COPILOT_MODEL was not set empty, so one in the user's environment could reach the prompt");
  assert.equal(
    row.line,
    `Reviewer copilot 1.0.93 (${squizFile()}), model unknown: neither .squiz.json nor Copilot's settings name one. Signed in with Copilot's own login; the check spent one request on the model Copilot falls back to`,
  );
});

test("the sign-in check runs under a COPILOT_HOME and gh configuration of its own, with the token variables empty, as a round does", () => {
  const row = signInRow("echo OK");

  const home = valueOf(row.started, "COPILOT_HOME");
  const github = valueOf(row.started, "GH_CONFIG_DIR");
  assert.ok(home !== undefined && github !== undefined, row.started.join("\n"));
  assert.ok(row.started.includes("home exists") && row.started.includes("github exists"), row.started.join("\n"));
  assert.notEqual(home, join(String(context({}).environment.HOME), ".copilot"));
  assert.notEqual(github, join(scratch, "users-gh"), "the user's own gh configuration reached the check");
  for (const name of ["COPILOT_ALLOW_ALL", "GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"]) {
    assert.equal(valueOf(row.started, name), "", `${name} was not set empty`);
  }
});

test("the sign-in check's COPILOT_HOME is given who the user is signed in as, and none of their tokens, as a round's is (#850)", () => {
  const row = signInRow(
    "echo OK",
    {},
    undefined,
    undefined,
    '{"authTokens":{"https://github.com:octocat":"gho_users_own"},"loggedInUsers":[{"host":"https://github.com","login":"octocat"}]}',
  );

  assert.equal(valueOf(row.started, "config"), '{"loggedInUsers":[{"host":"https://github.com","login":"octocat"}]}', row.started.join("\n"));
});

test("the sign-in prompt runs outside the repository, so none of its files reach Copilot", () => {
  const row = signInRow("echo OK");

  const directory = valueOf(row.started, "directory") ?? "";
  assert.notEqual(directory, "");
  assert.ok(!directory.startsWith(realpathSync(row.directory)), `the prompt ran in ${directory}`);
});

test("a copilot found through a relative PATH entry is the one sent the sign-in prompt, though it runs elsewhere", () => {
  made += 1;
  const record = join(scratch, `copilot-record-${made}`);
  const { copilot: _copilot, ...rest } = { ...EVERY_FAKE };
  const base = context(rest);
  const directory = repository('{"reviewer":"copilot","model":"gpt-6-astra"}');
  mkdirSync(join(directory, "tools"));
  standIn(join(directory, "tools"), "copilot", copilotSigningIn(record, "echo OK"));

  const printed = squizDoctor({ ...base, directory, environment: { ...base.environment, PATH: `tools:${String(base.environment.PATH)}` } });

  assert.equal(reviewerLine(printed.stdout), `Reviewer copilot 1.0.93 (${squizFile()}), model gpt-6-astra, from .squiz.json. Signed in with Copilot's own login; the check spent one request on gpt-6-astra`);
});

test("the sign-in check's scratch directory is gone once the row is printed", () => {
  const row = signInRow("echo OK");

  const home = valueOf(row.started, "COPILOT_HOME") ?? "";
  const directory = valueOf(row.started, "directory") ?? "";
  assert.notEqual(home, "");
  assert.throws(() => statSync(home), { code: "ENOENT" }, `${home} was left behind`);
  assert.throws(() => statSync(directory), { code: "ENOENT" }, `${directory} was left behind`);
});

test("a Copilot with no login fails the row with the first line it printed", () => {
  const row = signInRow(failingWith(SIGNED_OUT));

  assert.equal(
    row.line,
    `Reviewer copilot 1.0.93 (${squizFile()}), model gpt-6-astra, from .squiz.json. Its sign-in check failed: copilot exited 1: Error: No authentication information found.`,
  );
  assert.equal(row.exit, 1);
});

test("a token Copilot could not validate fails the row with the reason GitHub gave", () => {
  const row = signInRow(failingWith(NOT_VALIDATED));

  assert.equal(
    row.line,
    `Reviewer copilot 1.0.93 (${squizFile()}), model gpt-6-astra, from .squiz.json. Its sign-in check failed: copilot exited 1: Error: Authentication token found but could not be validated. Failed to fetch PAT user login (401): GitHub returned: Bad credentials`,
  );
  assert.equal(row.exit, 1);
});

test("a sign-in check that outlasts its bound fails the row, and leaves no scratch directory", () => {
  const row = signInRow("/bin/sleep 5", { signInBoundMs: 300 });

  assert.equal(row.line, `Reviewer copilot 1.0.93 (${squizFile()}), model gpt-6-astra, from .squiz.json. Its sign-in check failed: copilot did not answer within 0.3 seconds`);
  assert.equal(row.exit, 1);
  const home = valueOf(row.started, "COPILOT_HOME") ?? "";
  assert.notEqual(home, "");
  assert.throws(() => statSync(home), { code: "ENOENT" }, `${home} was left behind`);
});

test("the sign-in check is bounded by its own bound, not a version probe's", () => {
  const row = signInRow("/bin/sleep 1\necho OK", { boundMs: 300 });

  assert.equal(row.line, `Reviewer copilot 1.0.93 (${squizFile()}), model gpt-6-astra, from .squiz.json. Signed in with Copilot's own login; the check spent one request on gpt-6-astra`);
});

test("a .squiz.json the configuration refuses is reported as refused, naming the setting, and is not checked as pi", () => {
  const project = repository('{"reviewer":"claude"}');

  const row = reviewerRow(EVERY_FAKE, project);

  assert.equal(
    row.line,
    `Reviewer: .squiz.json refused: ${project}/.squiz.json: "reviewer" is "claude", but it must be "pi" or "copilot"`,
  );
  assert.equal(row.exit, 1);
});

test("a .squiz.json that is not JSON is refused, not read as no file", () => {
  const project = repository("{ reviewer: copilot");

  const row = reviewerRow(EVERY_FAKE, project);

  assert.match(row.line, new RegExp(`^Reviewer: \\.squiz\\.json refused: ${project}/\\.squiz\\.json is not valid JSON: `, "u"));
  assert.equal(row.exit, 1);
});

test("outside a repository the reviewer is the default, whatever .squiz.json sits in the directory", () => {
  const base = context(EVERY_FAKE);
  writeFileSync(join(base.directory, ".squiz.json"), '{"reviewer":"claude"}', "utf8");

  const printed = squizDoctor(base);

  assert.match(printed.stdout, /^Reviewer pi 0\.85\.1, /mu);
  assert.doesNotMatch(printed.stdout, /refused/u);
});

test("a git that cannot name the repository it runs in fails the row with its reason, rather than reading as outside one", () => {
  const refusing = [
    'if [ "$1" = "--version" ]; then echo "git version 2.51.0"; exit 0; fi',
    `echo "fatal: detected dubious ownership in repository at '$PWD'" >&2`,
    "exit 128",
  ].join("\n");
  const project = repository('{"reviewer":"copilot"}');

  const row = reviewerRow({ ...EVERY_FAKE, git: refusing, copilot: COPILOT }, project);

  assert.equal(
    row.line,
    `Reviewer: the repository could not be found: git exited 128: fatal: detected dubious ownership in repository at '${project}'`,
  );
  assert.equal(row.exit, 1);
});

test("the .squiz.json read is the one at the repository's root, from a directory below it", () => {
  const project = repository('{"reviewer":"copilot"}');
  const below = join(project, "src", "deep");
  mkdirSync(below, { recursive: true });

  const row = reviewerRow({ ...EVERY_FAKE, copilot: COPILOT }, below);

  assert.ok(row.line.startsWith(`Reviewer copilot 1.0.92 (${project}/.squiz.json), `), row.line);
});

/**
 * A worktree made by `git worktree add` from a repository holding `mainJson` as
 * its `.squiz.json`, holding `linkedJson` as its own.
 */
function linkedWorktree(mainJson: string, linkedJson: string): { main: string; linked: string } {
  const main = repository(mainJson);
  const linked = `${main}-linked`;
  for (const args of [
    ["commit", "--quiet", "--allow-empty", "-m", "first"],
    ["worktree", "add", "--quiet", "--detach", linked],
  ]) {
    const ran = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: main, encoding: "utf8" });
    assert.equal(ran.status, 0, ran.stderr);
  }
  writeFileSync(join(linked, ".squiz.json"), linkedJson, "utf8");
  return { main, linked };
}

test("#745: in a linked worktree the row reads the main worktree's .squiz.json, never its own, and names it", () => {
  const { main, linked } = linkedWorktree('{"reviewer":"copilot"}', '{"reviewer":"pi"}');

  const row = reviewerRow({ ...EVERY_FAKE, copilot: COPILOT }, linked);

  assert.ok(row.line.startsWith(`Reviewer copilot 1.0.92 (${main}/.squiz.json), `), row.line);
});

test("#745: a .squiz.json the main worktree holds and the configuration refuses fails the row, naming that file", () => {
  const { main, linked } = linkedWorktree('{"reviewer":"claude"}', '{"reviewer":"pi"}');

  const row = reviewerRow(EVERY_FAKE, linked);

  assert.equal(row.line, `Reviewer: .squiz.json refused: ${main}/.squiz.json: "reviewer" is "claude", but it must be "pi" or "copilot"`);
  assert.equal(row.exit, 1);
});

// The row naming the project's pi settings a review does not use.

/** Every path under `root` with its size and modification time, so any write shows. */
function snapshot(root: string): string[] {
  const entries: string[] = [];
  for (const name of readdirSync(root, { recursive: true, encoding: "utf8" }).sort()) {
    const stats = statSync(join(root, name));
    entries.push(`${name} ${stats.size} ${stats.mtimeMs}`);
  }
  return entries;
}

test("squiz doctor through the binary exits as its rows say and writes nothing in the repository", () => {
  const repository = join(scratch, "repository");
  mkdirSync(repository);
  const init = spawnSync("git", ["init", "--quiet", "--initial-branch", "main"], { cwd: repository, encoding: "utf8" });
  assert.equal(init.status, 0, init.stderr);
  const before = snapshot(repository);

  // The binary's shim runs `node` and `dirname` by name, so those alone are
  // linked in beside the fakes, and nothing else on this machine is reachable.
  const shimNeeds = join(scratch, "shim-needs");
  mkdirSync(shimNeeds);
  symlinkSync(process.execPath, join(shimNeeds, "node"));
  for (const tool of ["dirname", "readlink"]) symlinkSync(join("/usr/bin", tool), join(shimNeeds, tool));
  const shim = fileURLToPath(new URL("../../bin/squiz", import.meta.url));
  const run = (path: string) =>
    spawnSync(shim, ["doctor"], { cwd: repository, encoding: "utf8", env: { PATH: path, HOME: scratch } });

  const present = run(`${String(context(EVERY_FAKE).environment.PATH)}:${shimNeeds}`);
  assert.equal(present.status, 0, present.stdout + present.stderr);
  assert.match(present.stdout, /^gh 2\.97\.0, signed in as ana$/mu);

  const absent = run(shimNeeds);
  assert.equal(absent.status, 1, absent.stdout + absent.stderr);
  assert.match(absent.stdout, /^git: not found$/mu);

  assert.deepEqual(snapshot(repository), before, "squiz doctor must write nothing where it is run");
});

/** A copy of squiz's plugin layout under `root`: a manifest naming squiz, and a bin/squiz. */
function squizCopy(root: string, manifest: string = JSON.stringify({ name: "squiz" })): string {
  mkdirSync(join(root, ".claude-plugin"), { recursive: true });
  writeFileSync(join(root, ".claude-plugin", "plugin.json"), manifest, "utf8");
  mkdirSync(join(root, "bin"), { recursive: true });
  const binary = join(root, "bin", "squiz");
  writeFileSync(binary, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  return binary;
}

/** A fresh directory under the scratch space, standing in for a directory on `PATH`. */
function directoryOnPath(name: string): string {
  made += 1;
  const path = join(scratch, `${made}-${name}`);
  mkdirSync(path, { recursive: true });
  return path;
}

/** The PATH-link row for `target`, with `path` as the whole of `PATH`. */
function linkRow(target: string, path: string) {
  return pathLink(
    () => target,
    () => scratch,
  )({ environment: { PATH: path, HOME: scratch }, directory: scratch, nodeVersion: "24.6.0", boundMs: 10_000, signInBoundMs: 10_000, platform: "darwin" });
}

const NO_LINK =
  "squiz link: none on PATH. Not required in Claude Code, whose own shell runs squiz; for another coding agent, run squiz init";

test("no squiz on PATH is no link, which Claude Code alone does not need, so it is not a failure", () => {
  const target = squizCopy(directoryOnPath("this-squiz"));

  assert.deepEqual(linkRow(target, directoryOnPath("empty")), { level: "present", line: NO_LINK });
});

test("this squiz's own bin/ on PATH, as Claude Code's shell has it, is not read as the link other agents need", () => {
  const target = squizCopy(directoryOnPath("this-squiz"));

  const row = linkRow(target, `${dirname(target)}:${directoryOnPath("empty")}`);

  assert.deepEqual(row, { level: "present", line: NO_LINK }, "Claude Code's own PATH says nothing about another agent's");
});

test("a link to this squiz is named, as squiz init names it", () => {
  const target = squizCopy(directoryOnPath("this-squiz"));
  const localBin = directoryOnPath("local-bin");
  symlinkSync(target, join(localBin, "squiz"));

  assert.deepEqual(linkRow(target, `${dirname(target)}:${localBin}`), {
    level: "present",
    line: `squiz link: ${join(localBin, "squiz")} already links to this squiz`,
  });
});

test("a link to another version of the same plugin-cache install is a warning saying to run squiz init", () => {
  const install = join(directoryOnPath("claude"), "plugins", "cache", "squiz-marketplace", "squiz");
  const earlier = squizCopy(join(install, "0.1.0"));
  const target = squizCopy(join(install, "0.2.0"));
  const localBin = directoryOnPath("local-bin");
  symlinkSync(earlier, join(localBin, "squiz"));

  assert.deepEqual(linkRow(target, localBin), {
    level: "warning",
    line: `squiz link: warning: ${join(localBin, "squiz")} links to ${earlier}, another version of this install. Run squiz init to move it to this one`,
  });
});

test("a link to another squiz is a warning, named with squiz init's own words", () => {
  const target = squizCopy(directoryOnPath("this-squiz"));
  const other = squizCopy(directoryOnPath("other-checkout"));
  const localBin = directoryOnPath("local-bin");
  const link = join(localBin, "squiz");
  symlinkSync(other, link);

  assert.deepEqual(linkRow(target, localBin), {
    level: "warning",
    line: `squiz link: warning: ${link} links to another squiz, ${other}. To use this one instead, remove ${link} and run squiz init again`,
  });
});

test("another squiz's own bin/ on PATH is a warning, even ahead of a link to this squiz", () => {
  const target = squizCopy(directoryOnPath("this-squiz"));
  const other = squizCopy(directoryOnPath("other-plugin"));
  const localBin = directoryOnPath("local-bin");
  symlinkSync(target, join(localBin, "squiz"));

  const row = linkRow(target, `${dirname(other)}:${localBin}`);

  assert.equal(row.level, "warning");
  assert.equal(
    row.line,
    `squiz link: warning: ${dirname(other)} is another squiz's bin/ on PATH, the way Claude Code puts an enabled plugin's there. Run squiz init by name in that session, so the link points at the squiz it uses`,
  );
});

test("something named squiz that is not squiz, or a link to nothing, is a warning", () => {
  const target = squizCopy(directoryOnPath("this-squiz"));
  const unrelated = directoryOnPath("unrelated");
  writeFileSync(join(unrelated, "squiz"), "#!/bin/sh\n", { mode: 0o755 });
  const dangling = directoryOnPath("dangling");
  symlinkSync(join(scratch, "gone", "squiz"), join(dangling, "squiz"));

  assert.deepEqual(linkRow(target, unrelated), {
    level: "warning",
    line: `squiz link: warning: ${join(unrelated, "squiz")} is not squiz, and squiz leaves it alone. Move it off PATH, then run squiz init again`,
  });
  assert.deepEqual(linkRow(target, dangling), {
    level: "warning",
    line: `squiz link: warning: ${join(dangling, "squiz")} links to ${join(scratch, "gone", "squiz")}, which does not exist. Remove ${join(dangling, "squiz")}, then run squiz init again`,
  });
});

test("squiz doctor run through squiz init's link identifies the squiz it runs as this one", () => {
  const shimNeeds = directoryOnPath("shim-needs");
  symlinkSync(process.execPath, join(shimNeeds, "node"));
  for (const tool of ["dirname", "readlink"]) symlinkSync(join("/usr/bin", tool), join(shimNeeds, tool));
  const shim = fileURLToPath(new URL("../../bin/squiz", import.meta.url));
  const fakes = String(context(EVERY_FAKE).environment.PATH);
  const run = (path: string) =>
    spawnSync("squiz", ["doctor"], { cwd: scratch, encoding: "utf8", env: { PATH: path, HOME: scratch } });

  const localBin = directoryOnPath("local-bin");
  const link = join(localBin, "squiz");
  symlinkSync(shim, link);
  const throughLink = run(`${localBin}:${fakes}:${shimNeeds}`);
  assert.equal(throughLink.status, 0, throughLink.stdout + throughLink.stderr);
  assert.match(throughLink.stdout, new RegExp(`^squiz link: ${escaped(link)} already links to this squiz$`, "mu"));

  // As Claude Code's Bash tool runs it: this checkout's own bin/ on PATH, and no link.
  const asClaudeCode = run(`${dirname(shim)}:${fakes}:${shimNeeds}`);
  assert.equal(asClaudeCode.status, 0, asClaudeCode.stdout + asClaudeCode.stderr);
  assert.match(asClaudeCode.stdout, new RegExp(`^${escaped(NO_LINK)}$`, "mu"));
});

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

// Copilot's own copy of squiz.

/** A squiz copy at `root` whose manifest carries `version`, returning the copy's root. */
function versioned(root: string, version: string): string {
  squizCopy(root, JSON.stringify({ name: "squiz", version }));
  return root;
}

/**
 * The row comparing Copilot's copies with a squiz at `version`, under a fresh
 * COPILOT_HOME that `arrange` fills, with `copilot` on PATH unless `fakes` says
 * otherwise. Never the owner's own ~/.copilot.
 */
function copiesRow(
  version: string,
  arrange: (home: string) => void,
  fakes: Fakes = { copilot: COPILOT_1_2 },
  overrides: Partial<DoctorContext> = {},
) {
  const base = context(fakes, overrides);
  const home = join(scratch, `copilot-home-${made}`);
  mkdirSync(home);
  arrange(home);
  const thisOne = versioned(directoryOnPath("this-squiz"), version);
  const rows = copilotCopies(() => join(thisOne, "bin", "squiz"))({
    ...base,
    environment: { ...base.environment, COPILOT_HOME: home },
  });
  return { rows: [rows].flat(), home, thisOne };
}

const marketplaceCopy = (home: string) => join(home, "installed-plugins", "squiz", "squiz");
const directCopy = (home: string) => join(home, "installed-plugins", "_direct", "jacygao--squiz");

test("with no copy of squiz in Copilot, nothing is printed about one", () => {
  assert.deepEqual(copiesRow("0.2.0", () => {}).rows, []);
  assert.deepEqual(
    copiesRow("0.2.0", (home) => mkdirSync(join(home, "installed-plugins", "_direct"), { recursive: true })).rows,
    [],
  );
});

test("with copilot not on PATH, a copy left in its home is not compared", () => {
  const { rows } = copiesRow("0.2.0", (home) => versioned(marketplaceCopy(home), "0.1.0"), {});

  assert.deepEqual(rows, []);
});

test("Copilot's copy at this squiz's version is named as the same", () => {
  const { rows, home } = copiesRow("0.2.0", (home) => versioned(marketplaceCopy(home), "0.2.0"));

  assert.deepEqual(rows, [{ level: "present", line: `Copilot's squiz: ${marketplaceCopy(home)} is 0.2.0, as this squiz is` }]);
});

test("an older Copilot copy is a warning naming both versions and both paths, and saying to update Copilot's", () => {
  const { rows, home, thisOne } = copiesRow("0.2.0", (home) => versioned(marketplaceCopy(home), "0.1.0"));

  assert.deepEqual(rows, [
    {
      level: "warning",
      line: `Copilot's squiz: warning: ${marketplaceCopy(home)} is 0.1.0, and this squiz at ${thisOne} is 0.2.0. Copilot's hook runs its own copy, so two versions write one state file. Update Copilot's copy, which is older`,
    },
  ]);
});

test("a newer Copilot copy says to update this squiz, and versions are ordered as numbers, not text", () => {
  const { rows } = copiesRow("0.9.0", (home) => versioned(marketplaceCopy(home), "0.10.0"));

  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.level, "warning");
  assert.match(rows[0]?.line ?? "", /is 0\.10\.0, and this squiz at .* is 0\.9\.0\. .*Update this squiz, which is older$/u);
});

test("versions that cannot be ordered say to update the older one, without guessing which", () => {
  const { rows } = copiesRow("0.2.0", (home) => versioned(marketplaceCopy(home), "0.2.0-beta.1"));

  assert.match(rows[0]?.line ?? "", /\. Update the older one$/u);
});

test("a marketplace copy and a direct one are each compared, not only the first found", () => {
  const { rows, home } = copiesRow("0.2.0", (home) => {
    versioned(marketplaceCopy(home), "0.2.0");
    versioned(directCopy(home), "0.1.0");
  });

  assert.deepEqual(
    rows.map((row) => [row.level, row.line.slice(0, row.line.indexOf(" is "))]),
    [
      ["warning", `Copilot's squiz: warning: ${directCopy(home)}`],
      ["present", `Copilot's squiz: ${marketplaceCopy(home)}`],
    ],
  );
});

test("a direct install of another plugin is not read as a copy of squiz", () => {
  const { rows } = copiesRow("0.2.0", (home) => {
    const other = join(home, "installed-plugins", "_direct", "someone--other");
    mkdirSync(join(other, ".claude-plugin"), { recursive: true });
    writeFileSync(join(other, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "other", version: "9.9.9" }), "utf8");
  });

  assert.deepEqual(rows, []);
});

test("a copy whose plugin.json is not JSON, or names no version, says its version could not be read", () => {
  const { rows, home } = copiesRow("0.2.0", (home) => {
    squizCopy(marketplaceCopy(home), "{ not json");
    squizCopy(directCopy(home), JSON.stringify({ name: "squiz" }));
  });

  assert.deepEqual(
    rows.map((row) => row.level),
    ["warning", "warning"],
    "an unreadable version must never read as the same version",
  );
  assert.match(rows[0]?.line ?? "", new RegExp(`^Copilot's squiz: warning: the version of ${escaped(directCopy(home))} could not be read: .*names no version`, "u"));
  assert.match(rows[1]?.line ?? "", new RegExp(`^Copilot's squiz: warning: the version of ${escaped(marketplaceCopy(home))} could not be read: .*not JSON`, "u"));
});

test("a copy whose plugin.json names no plugin is unreadable, not another plugin's", () => {
  const { rows, home } = copiesRow("0.2.0", (home) => {
    squizCopy(marketplaceCopy(home), "{}");
    squizCopy(directCopy(home), JSON.stringify({ version: "0.1.0" }));
  });

  assert.deepEqual(
    rows.map((row) => row.line),
    [
      `Copilot's squiz: warning: the version of ${directCopy(home)} could not be read: ${join(directCopy(home), ".claude-plugin", "plugin.json")} names no plugin`,
      `Copilot's squiz: warning: the version of ${marketplaceCopy(home)} could not be read: ${join(marketplaceCopy(home), ".claude-plugin", "plugin.json")} names no plugin`,
    ],
  );
});

test("a marketplace that cannot be searched is named as unreadable, not read as holding no copy", () => {
  let marketplace = "";
  const { rows, home } = copiesRow("0.2.0", (home) => {
    versioned(marketplaceCopy(home), "0.2.0");
    marketplace = dirname(marketplaceCopy(home));
    chmodSync(marketplace, 0o000);
  });
  chmodSync(marketplace, 0o755);

  assert.equal(rows.length, 1, "a copy that cannot be looked at must not vanish");
  assert.match(rows[0]?.line ?? "", new RegExp(`^Copilot's squiz: warning: the version of ${escaped(marketplaceCopy(home))} could not be read: .*EACCES`, "u"));
});

test("a _direct that cannot be listed is a warning of its own, and the marketplace copy is still compared", () => {
  let direct = "";
  const { rows, home } = copiesRow("0.2.0", (home) => {
    versioned(marketplaceCopy(home), "0.1.0");
    versioned(directCopy(home), "0.1.0");
    direct = dirname(directCopy(home));
    chmodSync(direct, 0o000);
  });
  chmodSync(direct, 0o755);

  assert.equal(rows.length, 2, "an unlistable _direct must not hide the marketplace copy's mismatch");
  assert.match(rows[0]?.line ?? "", new RegExp(`^Copilot's squiz: warning: ${escaped(direct)} could not be read: .*EACCES`, "u"));
  assert.match(rows[1]?.line ?? "", new RegExp(`^Copilot's squiz: warning: ${escaped(marketplaceCopy(home))} is 0\\.1\\.0, and this squiz at `, "u"));
});

test("a copy whose plugin.json is missing still holding bin/squiz is named as unreadable, not skipped", () => {
  const { rows, home } = copiesRow("0.2.0", (home) => {
    mkdirSync(join(marketplaceCopy(home), "bin"), { recursive: true });
    writeFileSync(join(marketplaceCopy(home), "bin", "squiz"), "#!/bin/sh\n", { mode: 0o755 });
  });

  assert.equal(rows.length, 1);
  assert.match(rows[0]?.line ?? "", new RegExp(`^Copilot's squiz: warning: the version of ${escaped(marketplaceCopy(home))} could not be read`, "u"));
});

/**
 * A `copilot` that prints its version, and answers `copilot plugin list --json`
 * with `listing`. Given `where`, it answers so only when run in that directory,
 * and lists nothing elsewhere, as a project's settings can change the listing.
 */
function copilotListing(listing: readonly object[], where?: string): string {
  return [
    'if [ "$1" = "--version" ]; then echo "GitHub Copilot CLI 1.2.0."; exit 0; fi',
    'if [ "$1 $2 $3" = "plugin list --json" ]; then',
    ...(where === undefined ? [] : [`  if [ "$(pwd -P)" != '${where}' ]; then echo '[]'; exit 0; fi`]),
    `  printf '%s\\n' '${JSON.stringify(listing)}'`,
    "  exit 0",
    "fi",
    'echo "unexpected: $*" >&2',
    "exit 64",
  ].join("\n");
}

const listed = (marketplace: string, enabled: boolean) => ({ name: "squiz", enabled, source: "installed", marketplace, version: "0.1.0" });

test("#865: a copy Copilot lists as disabled is no warning, and says Copilot runs no hook from it", () => {
  const { rows, home } = copiesRow("0.2.0", (home) => versioned(marketplaceCopy(home), "0.1.0"), {
    copilot: copilotListing([listed("squiz", false)]),
  });

  assert.deepEqual(rows, [{ level: "present", line: `Copilot's squiz: ${marketplaceCopy(home)} is disabled in Copilot, which runs no hook from it` }]);
});

test("#865: an older copy Copilot lists as enabled is still a warning", () => {
  const { rows } = copiesRow("0.2.0", (home) => versioned(marketplaceCopy(home), "0.1.0"), {
    copilot: copilotListing([listed("squiz", true)]),
  });

  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.level, "warning", "an enabled copy at another version runs its own hook");
  assert.match(rows[0]?.line ?? "", /is 0\.1\.0, and this squiz at .* is 0\.2\.0\. Copilot's hook runs its own copy/u);
});

test("#865: squiz disabled from another marketplace leaves this marketplace's older copy a warning", () => {
  const { rows } = copiesRow("0.2.0", (home) => versioned(marketplaceCopy(home), "0.1.0"), {
    copilot: copilotListing([listed("elsewhere", false), listed("squiz", true)]),
  });

  assert.deepEqual(rows.map((row) => row.level), ["warning"]);
});

test("#865: where Copilot cannot list its plugins, an older copy is still a warning", () => {
  const failing = [
    'if [ "$1" = "--version" ]; then echo "GitHub Copilot CLI 1.2.0."; exit 0; fi',
    'echo "Failed to list plugins: Failed to read plugin configuration" >&2',
    "exit 1",
  ].join("\n");
  const { rows } = copiesRow("0.2.0", (home) => versioned(marketplaceCopy(home), "0.1.0"), { copilot: failing });

  assert.deepEqual(rows.map((row) => row.level), ["warning"], "a listing that could not be read must not read as disabled");
});

test("#865: Copilot is asked about its plugins in the directory doctor runs in, whose settings can enable or disable one", () => {
  const here = directoryOnPath("project");
  const { rows } = copiesRow(
    "0.2.0",
    (home) => versioned(marketplaceCopy(home), "0.1.0"),
    { copilot: copilotListing([listed("squiz", false)], here) },
    { directory: here },
  );

  assert.deepEqual(rows.map((row) => row.level), ["present"]);
});

test("#865: a lone direct copy Copilot lists as disabled is no warning, and two direct copies are each still compared", () => {
  const lone = copiesRow("0.2.0", (home) => versioned(directCopy(home), "0.1.0"), { copilot: copilotListing([listed("", false)]) });
  assert.deepEqual(lone.rows, [{ level: "present", line: `Copilot's squiz: ${directCopy(lone.home)} is disabled in Copilot, which runs no hook from it` }]);

  const two = copiesRow(
    "0.2.0",
    (home) => {
      versioned(directCopy(home), "0.1.0");
      versioned(join(home, "installed-plugins", "_direct", "squiz-local"), "0.1.0");
    },
    { copilot: copilotListing([listed("", false)]) },
  );
  assert.deepEqual(two.rows.map((row) => row.level), ["warning", "warning"], "Copilot's listing does not say which direct copy it disabled");
});

test("a different version in Copilot's copy leaves the exit at 0, and copilot --version is started once", () => {
  const asked = join(scratch, `copilot-asked-${made}`);
  const base = context({ ...EVERY_FAKE, copilot: `[ "$1" = "--version" ] && echo asked >> '${asked}'\necho "GitHub Copilot CLI 1.2.0."` });
  const home = join(scratch, `copilot-home-full-${made}`);
  versioned(marketplaceCopy(home), "0.0.0");
  settingsAt(home, "settings.json", '{"experimental": true}');

  const printed = squizDoctor({ ...base, environment: { ...base.environment, COPILOT_HOME: home } });

  assert.match(printed.stdout, /^Copilot's squiz: warning: .* is 0\.0\.0, and this squiz at /mu);
  assert.equal(printed.exit, 0, printed.stdout);
  assert.equal(readFileSync(asked, "utf8"), "asked\n", "copilot --version is asked once per run");
});

/** The venue's line in `stdout`. */
function venueLine(stdout: string): string {
  return stdout.split("\n").find((row) => row.startsWith("Venue")) ?? "no venue line";
}

test("#838: under the local venue .squiz.json names, gh is not required: its absence passes, and the venue's line names the file", () => {
  const { gh: _gh, ...withoutGh } = EVERY_FAKE;
  const base = context(withoutGh);

  const printed = squizDoctor({ ...base, directory: repository('{"venue":"local"}') });

  assert.equal(venueLine(printed.stdout), `Venue local (${squizFile()}): reviews run on the working tree, and gh is not required`);
  assert.match(printed.stdout, /^gh: not found\. Not required under the local venue$/mu);
  assert.equal(printed.exit, 0, "a gh the local venue never runs failed the check");
});

test("under the local venue a gh that is not signed in is a warning, not a failure", () => {
  const base = context({ ...EVERY_FAKE, gh: ghAnswering('{"hosts":{}}') });

  const printed = squizDoctor({ ...base, directory: repository('{"venue":"local"}') });

  assert.match(printed.stdout, /^gh 2\.97\.0: warning: not signed in\. Run gh auth login\. Not required under the local venue$/mu);
  assert.equal(printed.exit, 0);
});

test("#838: the GitHub venue's line names the .squiz.json it was read from, or the one that is not there", () => {
  const base = context(EVERY_FAKE);

  const read = squizDoctor({ ...base, directory: repository('{"venue":"github"}') });
  assert.equal(venueLine(read.stdout), `Venue github (${squizFile()})`);

  const absent = squizDoctor({ ...base, directory: repository() });
  assert.equal(venueLine(absent.stdout), `Venue github (no ${squizFile()})`);
  assert.match(absent.stdout, /^Venue github \(no [^\n]*\)\ngh 2\.97\.0, signed in as ana$/mu);
});

test("#838: SQUIZ_VENUE=local with no .squiz.json leaves the venue GitHub, and gh required", () => {
  const { gh: _gh, ...withoutGh } = EVERY_FAKE;
  const base = context(withoutGh);

  const printed = squizDoctor({ ...base, directory: repository(), environment: { ...base.environment, SQUIZ_VENUE: "local" } });

  assert.equal(venueLine(printed.stdout), `Venue github (no ${squizFile()})`);
  assert.match(printed.stdout, /^gh: not found$/mu);
  assert.equal(printed.exit, 1);
});

test("#838: in a linked worktree the venue is the main worktree's, never the linked worktree's own", () => {
  const { main, linked } = linkedWorktree('{"venue":"local"}', '{"venue":"github"}');
  const base = context(EVERY_FAKE);

  const printed = squizDoctor({ ...base, directory: linked });

  assert.equal(venueLine(printed.stdout), `Venue local (${main}/.squiz.json): reviews run on the working tree, and gh is not required`);
});

test("#838: a venue .squiz.json names that is no venue fails the check, naming the setting and the value", () => {
  const base = context(EVERY_FAKE);
  const project = repository('{"venue":"lcoal"}');

  const printed = squizDoctor({ ...base, directory: project });

  assert.equal(venueLine(printed.stdout), `Venue: .squiz.json refused: ${project}/.squiz.json: "venue" is "lcoal", but it must be "github" or "local"`);
  assert.equal(printed.exit, 1);
});
