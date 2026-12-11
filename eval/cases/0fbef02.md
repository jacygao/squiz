## Intent

- #795 built the start routing against payloads nobody had fed through squiz's own hook. This records what Claude Code and Copilot actually hand `squiz hook` at a start, and that `.squiz/local/base.json` lands where the work starts.
- Closes #821

## What changed

- A note in `docs/notes/` with the start payloads both runtimes sent, where each wrote `base.json`, what it held against `HEAD` and the refs at the start, and that a resume after a commit left it byte for byte.

## What did not change

- No code. Every start was read and recorded as § 3 and § 4 describe, with nothing on stderr, so there was nothing to fix.
- Not run: interactive sessions, a Claude Code subagent without isolation, the `clear`, `compact` and `fork` sources, and Copilot's `--worktree`. The note lists these under Limits.

## Verification

Headless runs in scratch repositories with `SQUIZ_VENUE=local`, the released squiz turned off in both runtimes, and main's checkout (fa88578) as the hook:

```
claude -p --plugin-dir <plugin> --allowedTools "Agent" "Bash(pwd)" "Bash(git rev-parse:*)" "Write" -- "<dispatch one isolated subagent>"
claude -p --resume <id> --plugin-dir <plugin> -- "<one word>"
copilot --plugin-dir <plugin> --experimental --allow-tool='task' --allow-tool='shell(pwd)' --allow-tool='shell(git rev-parse:*)' --no-ask-user -p "<launch one subagent>"
copilot --resume=<id> --plugin-dir <plugin> --experimental ... -p "<one word>"
```

Stderr was captured by a stand-in plugin that piped each payload into `bin/squiz hook`. A second pair of runs loaded the squiz checkout itself.

## Notes

- Filed #823 (P1, 0.4.0). In the real-plugin Copilot run, a failed round's wake told the agent to run `squiz review local`, which the local venue refuses. Four sites build the command from the key, not from `Change.rerun`.
- Not filed: those rounds failed with `402 Insufficient Balance` from the default reviewer's model provider. That is the account, not squiz.
- Not filed: Claude Code removed the unchanged isolated worktree 160 ms after its `SubagentStop`, taking that worktree's `.squiz/local/` with it. What the queued round did then was not observed, so there is nothing yet to file.
- `needs-human` comes off #821: every criterion was met from real sessions.
