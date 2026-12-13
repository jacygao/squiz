/**
 * A round host for the sleep hold tests, run as a process of its own so a test
 * can kill it with SIGKILL.
 *
 * Its arguments are the platform and the `PATH` to find the tool on. It takes
 * the hold for its own pid, prints `held` once the tool has started, and waits
 * a minute without releasing it.
 */

import { holdOffSleep } from "../host/sleep-hold.ts";

const [platform = "", path = ""] = process.argv.slice(2);

await holdOffSleep({ platform: platform as NodeJS.Platform, pid: process.pid, environment: { PATH: path }, log: () => {} });
process.stdout.write("held\n");
setTimeout(() => {}, 60_000);
