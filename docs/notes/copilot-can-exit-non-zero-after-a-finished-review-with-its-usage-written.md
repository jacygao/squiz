---
settles: "§ 5 The Copilot adapter: whether a Copilot run that exited non-zero has a cost and names its model; § 6 The format: why a finished Copilot round could read \"an unknown model\""
issue: [977]
recorded: 2026-12-13
versions: { copilot: 1.0.116, model: gpt-6-astra, macos: 26.6.2 }
recheck-when: Copilot CLI changes what it exits with after an empty model response, or stops writing --usage-output-file on a non-zero exit
---

# Copilot can exit non-zero after a finished review, with its usage written

## Intent

- Why a Copilot round that ran on its configured model was summarised as run on
  "an unknown model".
- Whether a Copilot run that exits non-zero leaves a usage file that can be
  trusted.

## Decisions

- **Read the usage file of every Copilot run that exited by itself, whatever its
  exit status.** Copilot can exit non-zero after the reviewer made its finish
  call, and the usage file it wrote is complete. Appending the usage only on
  exit 0 left those rounds reviewed with no cost and no model, which the
  summary prints as "an unknown model".
- **Delete the usage file before each attempt starts Copilot.** An attempt's
  session directory is the round's, so a file a first attempt left would
  otherwise be read as the second attempt's usage.

## Needs your input

Nothing.

## Reference

The two rounds seen were each recorded in `state.json` with no cost and no
model, and ended the same way:

- the report file held a `read` line and a `finish` line, and no `usage` line;
- `usage.json` held `"aiCreditsStatus": "complete"` and one model,
  `gpt-6-astra`, with `requests.count` of 5 and 6 and both `inputTokens` and
  `outputTokens`;
- Copilot's stderr ended its run with this line, then its usual
  `Changes`, `AI Credits`, `Tokens` and `Resume` summary:

```
Error: The model returned an empty response, so the run produced no answer.
```

Every other Copilot usage found on the machine, 742 usage files and usage lines
across `gpt-6-astra`, `claude-sonnet-5.5` and `gpt-6.1-sol`, carried both token
counts for each model it named, but one usage line that held
`"modelMetrics": {}`.

## Limits

- **Copilot's exit status was not recorded.** That it was non-zero is read from
  the shell line, which appended nothing only on a non-zero status or a missing
  file, and the file was there.
- **The rounds the problem was first reported on were not seen.** Their report
  files had been removed. The two rounds here recorded no model on the same
  configured model, and their summaries were not read.
- **What makes the model return an empty response** was not established, nor
  how often it happens.
