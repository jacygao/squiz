---
settles: "§ 8 The review budget: how the round host's hold on idle sleep ends with a round host that is killed, and how to tell a hold took"
issue: 744
recorded: 2026-12-13
versions: { macos: 26.6.2, node: 24.15.0 }
recheck-when: macOS changes `caffeinate` or how `pmset -g assertions` lists an assertion; the hold stops passing `-w` with the host's pid
---

# `caffeinate -w` drops its assertion when the process it waits on is killed

## Intent

- Whether `caffeinate -i -w <pid>` ends, and its assertion with it, when the
  process `<pid>` is killed with `SIGKILL`.
- How to see that a hold took while a round runs.

## Decisions

- **Tie the macOS hold to the round host with `caffeinate -i -w <host pid>`.**
  In three runs of three, `caffeinate` was gone 7 to 16 ms after its host got
  `SIGKILL`, and `pmset -g assertions` no longer listed its assertion. Nothing
  else ends it, so nothing else is needed.
- **Read `pmset -g assertions` for the line naming `caffeinate`'s pid to see
  that a hold took.** While held it lists `PreventUserIdleSystemSleep` under
  that pid, on behalf of the host's pid. A release by `SIGTERM` removes the
  line, as the kill does.

## Needs your input

Nothing.

## Reference

The line a held round shows, under `pmset -g assertions`:

```
pid 19596(caffeinate): [0x002014480001a78b] 00:00:01 PreventUserIdleSystemSleep named: "caffeinate command-line tool"
	Details: caffeinate asserting on behalf of Process ID 19564
```

Other `caffeinate` assertions on the machine, such as `asserting for 300 secs`,
belong to other programs. Match on the pid, not on the name.

## Limits

- **macOS only, on battery power.** That the assertion holds off idle sleep was
  not observed: the machine was not left to idle with it held.
- **The host was a stand-in that takes the hold for its own pid**, not
  `squiz host` serving a round.
- **`systemd-inhibit` was not run.** That its lock lasts while the command it
  runs is running, and so ends with a `cat` reading a pipe from a killed host,
  rests on its documentation (unverified).
