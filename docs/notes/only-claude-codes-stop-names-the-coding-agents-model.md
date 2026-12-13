---
settles: "§ 3: which stop firing tells squiz the model the work ran on; § 6: when the summary can say the reviewer ran on the coding agent's own model, and which names are one model"
issue: 922
recorded: 2026-12-13
versions: { claude-code: 2.1.346, copilot: 1.0.125, pi: 0.85.1 }
recheck-when: Claude Code or Copilot CLI changes its stop payloads, or Copilot or pi changes how it spells a Claude model
---

# Only Claude Code's stop names the coding agent's model

## Intent

- Where squiz can learn the coding agent's model: a hook payload, the hook's
  environment, or a settings file.
- Whether it is known for a subagent's work as well as a session's.
- How each side spells one model, so that a comparison neither misses the
  common case nor warns on every round.

## Decisions

- **Take the coding agent's model from the `model` field of Claude Code's
  `Stop` and `SubagentStop`.** It is the model the turn actually ran on: an
  alias such as `sonnet` arrives resolved, as `claude-sonnet-5-5`, and a
  subagent's `SubagentStop` names the subagent's own model, not its parent's.
  The settings file names only what the user chose, such as `opus`, and goes
  stale when `/model` or a subagent's `model` changes it.
- **Treat a Copilot coding agent's model as unknown.** No Copilot stop payload
  carries a model, and neither does the hook's environment.
- **Compare names after removing their spelling: case, a provider before the
  last `/`, a bracketed suffix, a trailing eight-digit date, and `.` against
  `-`.** Claude Code writes `claude-sonnet-5-5` where Copilot writes
  `claude-sonnet-5.5` and `pi` writes `anthropic/claude-sonnet-5-5`, so exact
  equality misses the one case a warning is for.

## Needs your input

Nothing.

## Reference

The model fields of Claude Code 2.1.346's payloads, from a print-mode run on
`--model sonnet` that dispatched one subagent on `model: "haiku"`:

| Event | `model` | `context_window` |
|---|---|---|
| `SessionStart` | absent | absent |
| `UserPromptSubmit` | absent | absent |
| `SubagentStart` | absent | absent |
| `PreToolUse` | `claude-sonnet-5-5` | `{"context_window_size":1000000}` |
| `SubagentStop` | `claude-haiku-5-5` | `{"context_window_size":1000000}` |
| `Stop` | `claude-sonnet-5-5` | `{"context_window_size":1000000}` |

- **`--model 'claude-opus-5-5[1m]'` arrives as `claude-opus-5-5`.** The
  context window moves to `context_window` rather than staying in the name.
- **No `--model` arrives as the default resolved**, `claude-opus-5-5` where
  `~/.claude/settings.json` holds `"model": "opus"`.
- **No variable in a Claude Code hook's environment names the model.**
  `CLAUDE_EFFORT` is there; nothing like it for the model.

Copilot 1.0.125's `SessionStart`, `UserPromptSubmit`, `Stop` and
`SubagentStop` carry no model field, and its hooks' environment holds none.
Its transcript, `events.jsonl`, does: `data.model` on each `assistant.message`,
and `data.selectedModel` on `session.start`. A managed policy changed the model
mid-run from `gpt-6-astra` to `gpt-6.1-sol`, recorded as a
`session.model_change` event, so only the assistant messages say what ran.

The spellings seen of one model family:

| Where | Spelling |
|---|---|
| Claude Code's payload | `claude-sonnet-5-5` |
| Copilot's `events.jsonl` | `claude-sonnet-5.5` |
| `pi`, as squiz records its run | `<provider>/<id>`, such as `openai/gpt-5-mini` |

## Limits

- **Print mode only.** A model changed with `/model` during an interactive
  session was not tried, so whether the next `Stop` names the new model is
  unverified.
- **`pi`'s spelling of a Claude model was not seen.** No Anthropic provider has
  a credential on this machine, so `anthropic/claude-sonnet-5-5` is
  (unverified).
- **Bedrock and Vertex ids**, such as `us.anthropic.claude-…-v1:0`, were not
  seen from either side, and the comparison reads them as other models.
- **Reading Copilot's transcript for the model was not built.** It is an
  internal format squiz reads nowhere else.
