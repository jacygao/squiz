/**
 * What a Copilot round is handed outside its command line: a `COPILOT_HOME` of
 * its own, holding the agent whose instructions are the charter and the
 * project's instruction files, and the variables that keep the project and the
 * user out. The agent file is not on the command line, so the instruction
 * files add nothing to the prompt argument's size.
 *
 * **`COPILOT_HOME` is the round's session directory, and holds no trusted
 * folders.** Copilot runs a project's hooks and MCP servers only in a folder it
 * trusts, and a user who trusted any folder above the snapshots would have
 * trusted every one of them. Under a home of the round's own Copilot trusts nothing. The
 * credential is in the system's credential store, and the home is given who the
 * user is signed in as, which is how Copilot finds it there. Nothing else of the
 * user's configuration reaches the reviewer, their model included.
 *
 * Nothing here throws. Every outcome is a value the caller reads.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import type { Confinement, Invocation } from "../adapter.ts";
import { carryLogins, copilotToken } from "../../sessions/copilot-settings.ts";
import { AGENT_NAME } from "./argv.ts";

/**
 * Prepare the round's `COPILOT_HOME`, and say what to add to Copilot's
 * environment. `environment` is the round host's own, where who the user is
 * signed in as is found.
 */
export function confine(invocation: Invocation, environment: NodeJS.ProcessEnv = process.env): Confinement {
  let charter: string;
  try {
    charter = readFileSync(invocation.charterFile, "utf8");
  } catch (cause) {
    return { outcome: "failed", reason: `the charter ${invocation.charterFile} could not be read: ${reasonFor(cause)}` };
  }

  const home = resolve(invocation.directory, invocation.sessionDirectory);
  const agents = join(home, "agents");
  try {
    mkdirSync(agents, { recursive: true });
    writeFileSync(join(agents, `${AGENT_NAME}.agent.md`), agentFile(charter, invocation.instructions), "utf8");
  } catch (cause) {
    return { outcome: "failed", reason: `the reviewer's agent could not be written to ${agents}: ${reasonFor(cause)}` };
  }
  const logins = carryLogins(home, environment);
  if (logins !== undefined) return { outcome: "failed", reason: logins };
  // Read here only to fail at setup, naming the file. The line reads it again, so the token is in no variable a pane's line carries.
  if (invocation.copilotTokenFile !== undefined) {
    const read = copilotToken(invocation.copilotTokenFile);
    if ("problem" in read) return { outcome: "failed", reason: read.problem };
  }

  return {
    outcome: "prepared",
    environment: {
      COPILOT_HOME: home,
      // Exactly `true` would trust the tree under review whatever COPILOT_HOME
      // holds. Copilot reads empty as off, where an unset variable would leave
      // whatever the round host inherited.
      COPILOT_ALLOW_ALL: "",
      // The model is on `--model`. Copilot reads empty as unset, and a pane runs
      // with its server's environment, where an unset variable leaves its value.
      COPILOT_MODEL: "",
    },
  };
}

/** The agent Copilot loads from `<COPILOT_HOME>/agents/`, its body the charter and then the instruction files. */
function agentFile(charter: string, instructions: string): string {
  const body = instructions === "" ? charter : `${charter}\n\n${instructions}`;
  return `---\nname: ${AGENT_NAME}\ndescription: Reviews a pull request for squiz.\n---\n\n${body}`;
}

function reasonFor(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
