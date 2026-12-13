---
settles: "§ 5 The reviewer session: how the reviewer's herdr-core terminal shows that it is working, and what it shows once the reviewer ends"
issue: 998
recorded: 2026-12-13
versions: { herdr-core: 0.1.23, herdr-app: 0.1.21, macos: 26.6.2 }
recheck-when: herdr-core changes how it reads OSC 7501, what status a finished terminal keeps, or how the app lists a finished child
---

# A herdr-core terminal shows working only while its program runs

## Intent

- How a program started with no shell of its own can show working in the
  agents list.
- What the entry shows once the program exits, and whether done needs to be
  reported.

## Decisions

- **Have the `/bin/sh` that starts the reviewer `printf` the sequence just
  before it `exec`s the reviewer.** herdr-core showed `status: {app: squiz,
  state: working}` from the `printf`, and kept it after the `exec` while the
  program ran and reported nothing. The program kept the shell's pid, which is
  the pid `terminal.run` answers with, so the leader squiz signals is the
  reviewer. A non-interactive `sh` reads no startup file, and `"$@"` hands
  every argument on as given.
- **Report no done.** Once the program exited, `status` was `null` and the
  entry left the agents list at once, so a done written as the reviewer ends
  would show for no time a person could see. The round host stops the reviewer
  itself after it finishes, by its group, so a shell waiting to write done would
  usually be stopped with it.

## Needs your input

- **Whether a finished reviewer should stay listed as done.** It could only by
  keeping its terminal live after the reviewer ends, until squiz removes it,
  which leaves one more entry per round in the agents list. I recommend not:
  the old Herdr's tab also closes when the reviewer ends.

## Reference

The sequence, as the program writes it:

```
ESC ]7501;state=working:app=squiz ESC \
```

- **`terminal.get` reads it back** as `status` and `reported: true`. Other
  states are `idle`, `done`, `blocked` and `error`.
- **A program that never writes it** has `status: null` and is still listed
  under its parent, with no spinner.

## Limits

- **The app's history view**, behind the clock beside "Agents", was not
  opened: whether it keeps a finished reviewer was not seen.
- **Whether `pi` or Copilot write OSC 7501 themselves** was not checked. One
  that did would replace squiz's working with its own word.
