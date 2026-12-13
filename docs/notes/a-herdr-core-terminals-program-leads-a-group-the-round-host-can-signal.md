---
settles: "§ 5 The reviewer session and § 8 The review budget: how the round host stops a reviewer in a herdr-core terminal at the time bound, and how it closes the terminal"
issue: 998
recorded: 2026-12-13
versions: { herdr-core: 0.1.23, macos: 26.6.2, node: 24.15.0 }
recheck-when: herdr-core changes how its holder spawns a terminal's program, how terminal.kill escalates, or when it removes a finished terminal
---

# A herdr-core terminal's program leads a group the round host can signal

## Intent

- Whether the program `terminal.run` starts is in a process group a process
  outside herdr-core can signal.
- What `terminal.kill` does to the program and its group.
- What closing a terminal takes.

## Decisions

- **Stop the reviewer at the bound by signalling the group of the pid
  `terminal.run` answers with, as for every other backend.** `ps` showed that
  pid leading its own session, group and terminal foreground group (`pid =
  pgid = tpgid`, `Ss+`), a child of herdr-core's holder. A `SIGTERM` to its
  group from a process with an empty environment ended it, and herdr-core
  recorded the terminal finished with `signal: 15`.
- **Close the terminal with `terminal.kill`, then `terminal.rm`, and count it
  closed only once `terminal.get` answers `not_found`.** A finished terminal
  stays until it is removed, and `terminal.rm` refuses a live one as `live`.
- **Count `terminal.kill` as a stop too.** It returned once the program had
  ended, about a second after the call, having reached a leader and a member of
  its group that both ignored `SIGHUP` and `SIGTERM` (`signal: 9`). A kill of a
  finished terminal answers with its record and changes nothing.

## Needs your input

Nothing.

## Reference

| Call on a terminal | Live | Finished | Removed |
|---|---|---|---|
| `terminal.kill` | Ends it, answers its record with `state: finished`, `reason: killed` | Answers its record | `not_found` |
| `terminal.rm` | `live`: `t7 is still running` | `{"removed":"t7"}` | `not_found` |
| `terminal.get` | Its record | Its record, `foreground: null`, `status: null` | `not_found`: `no terminal "t7"` |

## Limits

- **macOS only**, one run of each case.
- **A process in a session of its own under the program** was not tried.
  The manual says a kill does not sweep detached processes.
