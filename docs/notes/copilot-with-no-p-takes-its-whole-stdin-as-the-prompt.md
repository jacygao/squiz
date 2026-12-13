---
settles: "§ 5 The Copilot adapter: how a prompt too long for one argument reaches Copilot"
issue: 926
recorded: 2026-12-13
versions: { copilot: 1.0.125, models: "gpt-6-astra, gpt-6.1-sol", macos: 26.6.2, linux: "Debian, dash, aarch64, 4 KiB pages, in Docker", node: "24.15.0, 24.21.0" }
recheck-when: Copilot CLI upgrades past 1.0.125, or changes how it reads a prompt from stdin, or how -p and stdin combine
---

# Copilot with no `-p` takes its whole stdin as the prompt

## Intent

- How long one argument may be on Linux and on macOS, which bounds the prompt
  `copilot -p` can be handed.
- Whether Copilot takes a prompt by a channel with no argument limit.
- Whether the whole of a long prompt reaches the model that way, and whether
  the round's other flags still apply.

## Decisions

- **Hand Copilot a prompt of 131,072 bytes or more on its stdin, with no `-p`,
  and keep `-p` for a shorter one.** Linux refuses to start a program with any
  one argument of 131,072 bytes or more, the terminating NUL counted:
  `sh: 1: copilot: Argument list too long`, and `sh` exits 126. A 131,071-byte
  argument starts. macOS has no limit on one argument, only on the whole
  argument list and environment together, at 1,048,576 bytes.
- **Never give `-p` and stdin together.** With `-p` Copilot ignores its stdin:
  a context piped beside `-p` was not seen, and the model answered that there
  was none. Only `--decision` reads stdin beside `-p`.
- **Count the prompt in UTF-8 bytes, not characters.** The kernel's limit is
  on bytes.

## Needs your input

Nothing.

## Reference

- **With no `-p` and a stdin that is not a terminal, Copilot runs as it does
  under `-p`**: no folder-trust dialog, the reply and the usage summary
  printed, then it exits. It did so with stdout on a pseudo-terminal, as in a
  pane, and with stdin a regular file.
- **The prompt arrived byte for byte.** A 205,081-byte prompt handed on stdin
  through the adapter's whole line was the `user.message` event's `content` in
  `<COPILOT_HOME>/session-state/<id>/events.jsonl`, equal to the file's bytes,
  its trailing newline kept.
- **A model saw both ends.** Asked at the end of a 204,941-byte prompt to repeat
  a word from its first line and one from its last, it replied
  `OSPREY-1904 KESTREL-7731`.
- **Every other flag of the line held under stdin**: `--agent squiz-reviewer`
  was selected (a `subagent.selected` event), the reporting server answered
  `finish_review`, `--available-tools` left out the shell, and
  `--usage-output-file` was written.

## Limits

- **Linux was a Docker container on Apple silicon**, with 4 KiB pages. The
  limit is 32 pages, so a kernel with larger pages allows a longer argument
  (unverified). GitHub's `ubuntu-latest` runner, x86_64 with 4 KiB pages, runs
  the adapter's tests at both sides of the boundary.
- **Copilot itself was run only on macOS.** On Linux only the shell's refusal
  was seen, against a stand-in `copilot`.
- **The longest prompt sent to a model was 205 KiB.** A prompt longer than the
  model's context window fails on the model's side whichever way it is handed.
- **A pane was a pseudo-terminal from `script`**, not tmux or Herdr.
