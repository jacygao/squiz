import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import type { Confinement, Invocation } from "../adapter.ts";
import { AGENT_NAME } from "./argv.ts";
import { confine } from "./confine.ts";

const CHARTER = "# Squiz review charter\n\nReview the change.\n";

type Fixture = { readonly invocation: Invocation; readonly home: string; readonly session: string };

/** A tree with a charter, and a home directory with no Copilot settings yet. */
function fixture(t: TestContext): Fixture {
  const root = mkdtempSync(join(tmpdir(), "squiz-copilot-confine-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const tree = join(root, "tree");
  const home = join(root, "home");
  mkdirSync(tree);
  mkdirSync(home);
  writeFileSync(join(root, "charter.md"), CHARTER);
  const invocation: Invocation = {
    directory: tree,
    charterFile: join(root, "charter.md"),
    instructions: "",
    prompt: "Review pull request 142.",
    sessionDirectory: ".squiz/7/rounds/1/session",
    promptFile: ".squiz/7/rounds/1/prompt.md",
    reportsFile: ".squiz/7/rounds/1/reports.jsonl",
    githubConfigDirectory: ".squiz/7/rounds/1/gh",
    thinking: "medium",
    model: null,
    terminal: "none",
  };
  return { invocation, home, session: join(tree, ".squiz/7/rounds/1/session") };
}

function environmentOf(confinement: Confinement): Readonly<Record<string, string>> {
  assert.equal(confinement.outcome, "prepared", JSON.stringify(confinement));
  return confinement.outcome === "prepared" ? confinement.environment : {};
}

function settingsIn(directory: string, text: string): void {
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "settings.json"), text);
}

test("COPILOT_HOME is the session directory, holding the agent whose instructions are the charter and nothing else", (t) => {
  const { invocation, home, session } = fixture(t);
  const environment = environmentOf(confine(invocation, { HOME: home }));
  assert.equal(environment["COPILOT_HOME"], session);
  assert.deepEqual(readdirSync(session), ["agents"]);
  assert.deepEqual(readdirSync(join(session, "agents")), [`${AGENT_NAME}.agent.md`]);
  const agent = readFileSync(join(session, "agents", `${AGENT_NAME}.agent.md`), "utf8");
  assert.equal(
    agent,
    `---\nname: ${AGENT_NAME}\ndescription: Reviews a pull request for squiz.\n---\n\n${CHARTER}`,
  );
});

// Set to exactly `true`, the host's value would trust the tree under review.
test("COPILOT_ALLOW_ALL is set, and set empty, whatever the host carries", (t) => {
  const { invocation, home } = fixture(t);
  const environment = environmentOf(confine(invocation, { HOME: home, COPILOT_ALLOW_ALL: "true" }));
  assert.ok("COPILOT_ALLOW_ALL" in environment, "an unset variable leaves the host's value in place");
  assert.equal(environment["COPILOT_ALLOW_ALL"], "");
});

test("the user's default model is read from their own settings and handed over as COPILOT_MODEL", (t) => {
  const { invocation, home } = fixture(t);
  settingsIn(join(home, ".copilot"), JSON.stringify({ model: "gpt-6-astra", effortLevel: "high" }));
  const environment = environmentOf(confine(invocation, { HOME: home }));
  assert.equal(environment["COPILOT_MODEL"], "gpt-6-astra");
  assert.deepEqual(Object.keys(environment).toSorted(), ["COPILOT_ALLOW_ALL", "COPILOT_HOME", "COPILOT_MODEL"]);
});

// The configured model is on the command line, and `--model` wins over the
// variable. Nothing of the user's model is read, so settings that would fail the
// read do not fail a round that has no use for them.
test("a configured model hands over no COPILOT_MODEL, and reads none of the user's settings", (t) => {
  const { invocation, home } = fixture(t);
  settingsIn(join(home, ".copilot"), "{ not json");
  const environment = environmentOf(
    confine({ ...invocation, model: "gpt-5-mini" }, { HOME: home, COPILOT_MODEL: "gpt-6-astra" }),
  );
  assert.deepEqual(Object.keys(environment).toSorted(), ["COPILOT_ALLOW_ALL", "COPILOT_HOME"]);
});

test("the user's settings are read under the COPILOT_HOME the user set", (t) => {
  const { invocation, home } = fixture(t);
  settingsIn(join(home, ".copilot"), JSON.stringify({ model: "not-this-one" }));
  settingsIn(join(home, "elsewhere"), JSON.stringify({ model: "claude-haiku-4.5" }));
  const environment = environmentOf(confine(invocation, { HOME: home, COPILOT_HOME: join(home, "elsewhere") }));
  assert.equal(environment["COPILOT_MODEL"], "claude-haiku-4.5");
  assert.equal(environment["COPILOT_HOME"], join(invocation.directory, invocation.sessionDirectory));
});

test("a COPILOT_MODEL the host carries is the user's default, and is handed on over the settings", (t) => {
  const { invocation, home } = fixture(t);
  settingsIn(join(home, ".copilot"), JSON.stringify({ model: "gpt-6-astra" }));
  const environment = environmentOf(confine(invocation, { HOME: home, COPILOT_MODEL: "gpt-5-mini" }));
  assert.equal(environment["COPILOT_MODEL"], "gpt-5-mini");
});

// A pane runs with its server's environment, and the line puts a non-empty
// COPILOT_MODEL on `--model`, so a stale one there would be made mandatory.
test("where the user has no default model, COPILOT_MODEL is handed over empty, so a pane's own cannot reach --model", (t) => {
  const { invocation, home } = fixture(t);
  const environment = environmentOf(confine(invocation, { HOME: home }));
  assert.equal(environment["COPILOT_MODEL"], "", "an absent variable leaves whatever a pane's server carries");
  settingsIn(join(home, ".copilot"), JSON.stringify({ effortLevel: "high" }));
  assert.equal(environmentOf(confine(invocation, { HOME: home, COPILOT_MODEL: "" }))["COPILOT_MODEL"], "");
});

test("settings carrying a comment line are still read", (t) => {
  const { invocation, home } = fixture(t);
  settingsIn(join(home, ".copilot"), '// User settings.\n{\n  "model": "gpt-6-astra"\n}\n');
  assert.equal(environmentOf(confine(invocation, { HOME: home }))["COPILOT_MODEL"], "gpt-6-astra");
});

// A round run on a model other than the user's could be the coding agent's own.
test("settings that cannot be read as JSON fail the confinement", (t) => {
  const { invocation, home } = fixture(t);
  settingsIn(join(home, ".copilot"), '{ "model": ');
  const confinement = confine(invocation, { HOME: home });
  assert.equal(confinement.outcome, "failed");
  assert.match(confinement.outcome === "failed" ? confinement.reason : "", /settings\.json/u);
});

test("a charter that cannot be read fails the confinement", (t) => {
  const { invocation, home } = fixture(t);
  const confinement = confine({ ...invocation, charterFile: join(home, "no-charter.md") }, { HOME: home });
  assert.equal(confinement.outcome, "failed");
  assert.match(confinement.outcome === "failed" ? confinement.reason : "", /charter/u);
});

test("a session directory that cannot be made fails the confinement", (t) => {
  const { invocation, home } = fixture(t);
  // A file where the directory would go.
  writeFileSync(join(invocation.directory, ".squiz"), "");
  const confinement = confine(invocation, { HOME: home });
  assert.equal(confinement.outcome, "failed", JSON.stringify(confinement));
});


/** A user's `config.json` as `copilot login` leaves it, with a token, a trusted folder, and who is signed in. */
const SIGNED_IN = `// User configuration.
{
  "authTokens": { "https://github.com:octocat": "gho_users_own" },
  "trustedFolders": ["/home/octocat"],
  "loggedInUsers": [{ "host": "https://github.com", "kind": "oauth", "login": "octocat" }],
  "lastLoggedInUser": { "host": "https://github.com", "login": "octocat" }
}
`;

test("who the user is signed in as reaches COPILOT_HOME's config.json, and their tokens and trusted folders do not (#850)", (t) => {
  const { invocation, home, session } = fixture(t);
  mkdirSync(join(home, ".copilot"));
  writeFileSync(join(home, ".copilot", "config.json"), SIGNED_IN);

  environmentOf(confine(invocation, { HOME: home }));

  const carried = readFileSync(join(session, "config.json"), "utf8");
  assert.deepEqual(JSON.parse(carried), {
    loggedInUsers: [{ host: "https://github.com", kind: "oauth", login: "octocat" }],
    lastLoggedInUser: { host: "https://github.com", login: "octocat" },
  });
  assert.equal(statSync(join(session, "config.json")).mode & 0o777, 0o600);
});

test("a user's configuration that cannot be read as JSON fails the confinement (#850)", (t) => {
  const { invocation, home } = fixture(t);
  mkdirSync(join(home, ".copilot"));
  writeFileSync(join(home, ".copilot", "config.json"), '{ "loggedInUsers": ');
  const confinement = confine(invocation, { HOME: home });
  assert.equal(confinement.outcome, "failed");
  assert.match(confinement.outcome === "failed" ? confinement.reason : "", /config\.json is not JSON/u);
});

test("a user's configuration naming no login leaves COPILOT_HOME with no config.json (#850)", (t) => {
  const { invocation, home, session } = fixture(t);
  mkdirSync(join(home, ".copilot"));
  writeFileSync(join(home, ".copilot", "config.json"), '{ "trustedFolders": ["/home/octocat"] }');
  environmentOf(confine(invocation, { HOME: home }));
  assert.deepEqual(readdirSync(session), ["agents"]);
});

test("#895: a copilotTokenFile that cannot be read, or is empty, fails the confinement naming the file and no token", (t) => {
  const { invocation, home } = fixture(t);
  const missing = confine({ ...invocation, copilotTokenFile: join(home, "missing") }, { HOME: home });
  assert.equal(missing.outcome, "failed");
  assert.match(missing.outcome === "failed" ? missing.reason : "", /^the Copilot token file .*missing could not be read: /u);
  writeFileSync(join(home, "empty"), " \n");
  const empty = confine({ ...invocation, copilotTokenFile: join(home, "empty") }, { HOME: home });
  assert.equal(empty.outcome === "failed" ? empty.reason : "", `the Copilot token file ${join(home, "empty")} is empty`);
});

test("#895: a readable copilotTokenFile prepares the round with no token in the environment it hands over", (t) => {
  const { invocation, home } = fixture(t);
  writeFileSync(join(home, "token"), "gho_madeup123\n");
  const environment = environmentOf(confine({ ...invocation, copilotTokenFile: join(home, "token") }, { HOME: home }));
  assert.ok(!Object.values(environment).some((value) => value.includes("gho_madeup123")), JSON.stringify(environment));
});

test("#895: a copilotTokenFile holding anything but one token, a byte-order mark or inner whitespace among it, fails the confinement without repeating it", (t) => {
  const { invocation, home } = fixture(t);
  for (const text of ["\ufeffgho_madeup123\n", "gho_made up123\n", "gho_madeup123\n\fgho_other\n", "\u00a0gho_madeup123"]) {
    writeFileSync(join(home, "token"), text);
    const confinement = confine({ ...invocation, copilotTokenFile: join(home, "token") }, { HOME: home });
    assert.equal(confinement.outcome === "failed" ? confinement.reason : "", `the Copilot token file ${join(home, "token")} holds something other than one token of letters, digits and _`, JSON.stringify(text));
  }
  writeFileSync(join(home, "token"), " \t gho_madeup123\r\n\n");
  assert.equal(confine({ ...invocation, copilotTokenFile: join(home, "token") }, { HOME: home }).outcome, "prepared");
});
