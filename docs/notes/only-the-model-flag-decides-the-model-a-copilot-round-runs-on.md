---
settles: "§ 5 The Copilot adapter: how squiz's default model reaches Copilot over the user's COPILOT_MODEL and settings.json; § 7 The setup check: which model the Copilot sign-in prompt runs on"
issue: [929]
recorded: 2026-12-13
versions: { copilot: "1.0.125 (its sessions record 1.0.124)", macos: 26.6.2 }
recheck-when: Copilot CLI changes how it picks a session's model, or an account's administrator sets a model it marks as not overridable
---

# Only `--model` decides the model a Copilot round runs on

## Intent

- Whether `--model` wins over `COPILOT_MODEL` in Copilot's environment.
- Whether `--model` wins over a `model` in a `settings.json` Copilot could read.
- Which model a round runs on where it names none on `--model`.

## Decisions

- **Put the round's model on `--model`, every round, configured or squiz's
  default.** A run given `--model` ran on that model with `COPILOT_MODEL`, a
  `model` in `<COPILOT_HOME>/settings.json`, and both, naming another.
- **Never leave a round to name its model through `COPILOT_MODEL` or
  `settings.json`.** On this account a model named only there was replaced at
  startup by the one an administrator set, so the round ran on a model nobody
  in squiz chose.
- **Set `COPILOT_MODEL` empty in the reviewer's environment anyway.** It cannot
  move the model while `--model` is on the line, and empty keeps the user's
  value out of a reviewer that should carry nothing of theirs.

## Needs your input

Nothing.

## Reference

What a session's `events.jsonl` records where the model was named only through
`COPILOT_MODEL` or `settings.json`, and what Copilot prints on stderr:

```
{"type":"session.model_change","data":{"source":"managed_settings","newModel":"gpt-6.1-sol","previousModel":"claude-haiku-4.5", ... "managedModelControls":{"model":"overridable", ...}}}
```

```
● Using model "gpt-6.1-sol" for this session because of an administrator-managed setting. Contact your administrator if this is unexpected.
```

With `--model`, `session.start` records the flag's model as `selectedModel`, no
`managed_settings` change follows, and the usage file's `currentModel` is the
flag's model.

Under a `COPILOT_HOME` of the round's own, Copilot read the model from neither
`~/.copilot/settings.json` nor a `settings.json` under the working directory's
`.github/copilot/` or `.copilot/`: `session.start` recorded no `selectedModel`.

## Limits

- **An administrator model marked anything but `overridable`** was not seen.
  Whether `--model` wins over one is not known.
- **`--model` was seen winning as `claude-haiku-4.5` over `gpt-6-astra`** named
  elsewhere, and in no other pairing, on one account.
- **The account's own fallback, with no administrator model,** was not seen.
