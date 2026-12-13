---
settles: "§ 5: how the project's AGENTS.md and CLAUDE.md reach a pi or Copilot reviewer, and that neither CLI loads a second copy"
issue: [978, 683]
recorded: 2026-12-13
versions: { pi: 0.85.1, copilot: 1.0.125, node: 24.15.0, macos: 26.6.2 }
recheck-when: pi upgrades past 0.85.1 or changes its context-file discovery, or Copilot changes where an agent's body lands or what --no-custom-instructions drops
---

# The instruction files reach either reviewer only as squiz appends them

## Intent

- Which of `AGENTS.md` and `CLAUDE.md` `pi` loads by itself.
- Whether `--no-context-files` stops `pi` loading any of them.
- Whether the instruction files reach a Copilot reviewer's model when they are
  appended to the custom agent's body, with `--no-custom-instructions` on.

## Decisions

- **Pass `pi` `--no-context-files`, and hand it the files as a second
  `--append-system-prompt`.** By itself `pi` loads only the first of
  `AGENTS.override.md`, `AGENTS.md`, `AGENTS.MD`, `CLAUDE.md` and `CLAUDE.MD`
  in each directory from the working directory up to `/`, plus the user's own
  `AGENTS.md` in its agent directory. A tree with both files reached the system
  prompt with `AGENTS.md` alone. With the flag, neither file reached it, and
  both appended files did, in order.
- **Append the files to the Copilot reviewer's agent body, after the charter.**
  The body reaches the system prompt inside `<agent_instructions>`, once, and
  costs nothing against the prompt argument. Asked questions only the files
  answered, the model answered from both and from neither file the tree's
  `.github/copilot-instructions.md` held.

## Needs your input

Nothing.

## Reference

What `pi` puts in its system prompt for a file it loads itself, which squiz's
appended text mirrors:

```
<project_context>

Project-specific instructions and guidelines:

<project_instructions path="/abs/path/AGENTS.md">
…
</project_instructions>

</project_context>
```

- **`--append-system-prompt` takes a path or text.** An argument naming no
  existing file is appended as the text itself, so the flag must only ever name
  a file that has been written.
- **`pi`'s own loader follows a symlink anywhere**: it checks the target is a
  file, not where it is.
- **A pi extension's `before_agent_start` event carries the assembled
  `systemPrompt`**, and exiting there sends no request. That is how `pi`'s
  system prompt was read.
- **Copilot 1.0.125 writes the system prompt into its session's
  `events.jsonl`** as a `system.message` event, under
  `<COPILOT_HOME>/session-state/<id>/`. That is how Copilot's was read.

## Limits

- **Copilot was run once, on the user's default model, at `low` effort.**
- **Neither CLI was given an instruction file near the 64 KiB bound.**
