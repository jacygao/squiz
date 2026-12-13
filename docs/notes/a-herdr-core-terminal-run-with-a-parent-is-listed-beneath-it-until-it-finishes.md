---
settles: "§ 5 The reviewer session: how the round host starts a reviewer under the coding agent's herdr-core terminal, what it records to do so, and which refusals it falls through on"
issue: 998
recorded: 2026-12-13
versions: { herdr-core: 0.1.23, herdr-app: 0.1.21, macos: 26.6.2, node: 24.15.0 }
recheck-when: herdr-core changes terminal.run's parameters or errors, how the app lists a child terminal, or how a client finds the core
---

# A herdr-core terminal run with a parent is listed beneath it until it finishes

## Intent

- Whether a process outside every herdr-core terminal can start a terminal
  under a given one, and with what.
- Whether the Herdr app lists such a terminal under its parent, and for how long.
- Whether the terminal survives its parent's program ending.
- Which refusals of `terminal.run` leave nothing running.

## Decisions

- **Record `HC_TERMINAL_ID` and `HC_TERMINAL_SOCKET` in the trigger, and call
  `terminal.run` on that socket with `parent` set to that id.** A process whose
  environment held no `HC_` variable at all, run under `env -i`, reached the
  core on the socket and got a terminal whose `parent` was the one named.
  Nothing else is needed: no `hello`, no `caller`, no `HC_SCOPE`.
- **Expect the reviewer beneath the coding agent in the agents list, status or
  none.** `herdr-app ls` gave the child's id in its parent's `sub_agents`, and
  the window showed it nested under the parent, with a spinner when it reported
  working and a plain terminal icon when it never reported. No label was
  needed.
- **Expect the entry to leave the list once its program exits.** A finished
  child left `sub_agents` and the window at once, though `hc ls --all` still
  had it until `terminal.rm`.
- **Pass `outlive_parent: true`.** With it, a child stayed live after its
  parent's program was killed. Without it, a sibling under the same parent was
  killed with it (`reason: killed`, `signal: 1`).
- **Pass `no_notify: true`.** herdr-core types notes about a child into its
  parent unless told not to, and the parent is the coding agent's input.
- **Pass the reviewer's variables, `PATH` included, in `env`, not on the
  command line.** `env` reached the program literally: a value holding a quote,
  `$HOME` and double quotes arrived as written. The CLI's `hc run` has no
  option for it, so it would put a token in the argv `ps` shows.
- **Fall through on `spawn_failed`, `not_found` and `name_taken`, and on a
  socket nothing answers on.** Each left no terminal behind, live or finished.
  Any other error may follow a program that ran.

## Needs your input

Nothing.

## Reference

The request, one line of JSON-RPC 2.0 on the socket, answered with one line:

```json
{"jsonrpc":"2.0","id":1,"method":"terminal.run","params":{"argv":["/bin/sleep","120"],"name":"squiz-41-r2","cwd":"/tmp/…","parent":"t3","outlive_parent":true,"no_notify":true,"env":{"PATH":"…","MARK":"…"}}}
```

```json
{"id":1,"jsonrpc":"2.0","result":{"address":"t6","argv":["/bin/sleep","120"],"cwd":"/tmp/…","parent":"t3","pid":80029,"name":"squiz-41-r2","notify":false,"state":"live","status":null,…}}
```

Refusals, each with nothing started:

| Request | `error.data.kind` | `error.message` |
|---|---|---|
| A program not there | `spawn_failed` | `cannot start "no-such-program-xyz": No such file or directory (os error 2)` |
| A `cwd` not there | `spawn_failed` | `cannot start "/bin/sleep": No such file or directory (os error 2)` |
| `parent: "t999"` | `not_found` | `no terminal "t999"` |
| A name a live terminal holds | `name_taken` | `a live terminal is already named "squiz-test-2"` |

- **Inside a terminal**, herdr-core sets `HC_TERMINAL_ID` (such as `t3`),
  `HC_TERMINAL_SOCKET` (the core's socket, here
  `~/.local/state/herdr-core/default/default.sock`) and `HC_SCOPE`.
- **The started program gets the core's login environment**, with `TERM`,
  `TERM_PROGRAM` and its own `HC_TERMINAL_ID`, over which `env` applies.
- **Names are unique only among live terminals.** A finished one keeps its name
  until it is removed, and does not block a new terminal of that name
  *(unverified)*.

## Limits

- **macOS only, against the owner's own core**, one run of each case.
- **Whether a note would have reached an agent parent was not seen.** A parent
  running `cat` got nothing typed in 90 seconds without `no_notify`, which fits
  notes going only to agents. The coding agent's own terminal was not used to
  find out.
- **A parent that had finished but was not removed was not tried.**
- **A core started under a session other than the default** was not tried; the
  socket recorded from the terminal is what reaches it *(unverified)*.
