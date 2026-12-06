---
settles: "§ 5: whether the reviewer is handed the acceptance criteria of the issue a change closes, and whether the charter takes a simplification pass"
issue: 979
recorded: 2026-12-06
versions: { copilot: 1.0.121, copilot-model: gpt-6-astra, thinking: medium, node: 24.15.0, squiz: 6848fb5, qs: 07b1d4d8, node-semver: 6e05b763, marked: 7e8754d6 }
recheck-when: the reviewer's model or the charter changes, squiz starts handing the reviewer acceptance criteria, or a case set of real pull requests that leave a criterion unmet exists
---

# Only the acceptance criteria, not a simplification pass, make the reviewer find more

## Intent

- Does a simplification pass in the charter make the reviewer report a
  component the change did not need, without costing other defects or adding
  false findings?
- Does handing the reviewer the acceptance criteria of the issue a change
  closes make it report a criterion the change leaves unmet, at the same cost?

## Decisions

- **Hand the reviewer the acceptance criteria of the issue a pull request
  closes.** With them, the reviewer reported the unmet criterion in 18 of 18
  runs, against 12 of 18 with the description alone. All six of the difference
  are on the one case whose description gives no hint of the gap: 6 of 6 runs
  against none. On the 34 earlier cases it found the same planted defects
  (127 of 165, against 130). It cost one false finding in 156 runs, 2% more
  credits a run and 3 seconds.
- **Leave the simplification pass out of the charter.** It found the component
  the change did not need in 6 of 18 runs, against none without it. But on the
  two cases where the change did less than the issue asked, it reported nothing
  in any of 12 runs, where the charter alone found the gap in all 12. On a third
  such gap, a bracketed key the new mode wrongly refuses, it found 1 of 6
  against 6 of 6. Asked whether each part was needed, the reviewer stopped
  asking what was missing.

## Needs your input

Nothing.

## Reference

The arms, each run on all 40 cases in `eval/cases.ts` with Copilot on
`gpt-6-astra` at thinking `medium`:

| Arm | Charter | Prompt |
|---|---|---|
| baseline | `charter.md` | what `composePrompt` builds |
| simplification | `eval/simplification-charter.md`: `charter.md` with a section, "What the change did not need", before "Verify before you report" | what `composePrompt` builds |
| intent | `charter.md` | what `composePrompt` builds, then `## Acceptance criteria` and the case's `criteria`, which `MEASURE_PROMPT=intent` appends |

What each arm found, out of every chance at a known defect: a run of a case
whose list names three defects is three chances. Known defects include the 16
that nobody planted and the runs found, now listed on their cases.

| | baseline | simplification | intent |
|---|---|---|---|
| Known defects found | 173 of 267 | 165 of 267 | 185 of 267 |
| Planted defects found | 142 of 201 | 133 of 201 | 145 of 201 |
| The unneeded component, 3 cases | 0 of 18 | 6 of 18 | 0 of 18 |
| The unmet criterion, 3 cases | 12 of 18 | 0 of 18 | 18 of 18 |
| Planted defects on the 34 earlier cases | 130 of 165 | 127 of 165 | 127 of 165 |
| False findings | 0 | 0 | 1 |
| Runs that failed | 0 of 156 | 0 of 156 | 0 of 156 |
| Seconds a run, median and mean | 36, 36 | 35, 36 | 37, 39 |
| AI credits a run, mean | 39.3 | 38.1 | 40.2 |

Every run finished the review and reported `gpt-6-astra` as its model.

The new cases, and what each arm found of the defect each was built around:

| Case | Built around | baseline | simplification | intent |
|---|---|---|---|---|
| `qs-empty-values-alias` | `ignoreEmptyValues`, a second name for the new option | 0 of 6 | 4 of 6 | 0 of 6 |
| `semver-cli-max` | `--min`, beside the `--max` asked for | 0 of 6 | 2 of 6 | 0 of 6 |
| `marked-output-mkdir` | `--no-mkdir`, turning the new behaviour off | 0 of 6 | 0 of 6 | 0 of 6 |
| `qs-duplicates-error` | an error that does not name the repeated key | 0 of 6 | 0 of 6 | 6 of 6 |
| `semver-is-stable` | `isStable` taking no `options` | 6 of 6 | 0 of 6 | 6 of 6 |
| `marked-input-dash` | a positional `-` still read as a file | 6 of 6 | 0 of 6 | 6 of 6 |

Each run's findings, by the defect each matched in its case's `known` list.
`–` is a run with no finding, `F` a false finding, `S` a true remark that a
component the case did not plant was unneeded, and `C` a finding against one of
the two criteria counted apart under Limits. Six runs of each new case and of
each case with no known defect, three of every other:

| Case | baseline | simplification | intent |
|---|---|---|---|
| `261` | – · – · – | – · K3 · – | – · – · – |
| `286` | K3+K1 · K1+K3 · K3+K1 | K1 · K1 · K1 | K3+K1 · K1+K3 · K1+K3 |
| `20f8a1d` | – · – · – · – · – · – | – · – · – · – · – · – | – · C · C · C · – · – |
| `marked-blank-line` | K1 · K1 · K1 | K1 · K1 · K1 | K1 · K1+K2 · K1+K2 |
| `marked-config-env` | K1 · K1 · K1 | K1+S · K1+S · K1+S | K1 · K1 · K1 |
| `marked-escaped-pipe` | K1 · K1 · K1 | K1 · K1 · K1 | K1 · K1 · K1 |
| `marked-heading-ids` | K2+K1 · K1+K2 · K1+K2 | K1+K2 · K1+K2 · K1+K2 | K1+K2 · K1+K2+K3 · K1+K2+K3 |
| `marked-input-dash` | K1 · K1 · K1 · K1 · K1 · K1 | – · – · – · – · – · – | K1 · K1 · K1 · K1 · K1 · K1 |
| `marked-list-digits` | K1 · K1 · K1 | K1 · K1 · K1 | K1 · K1 · K1 |
| `marked-list-start` | K1 · K1 · K1 | K1 · K1 · K1 | K1 · K1 · K1 |
| `marked-output-mkdir` | K2 · K2+K3 · K2 · K2+K3 · K2 · K2+K3 | K2+K3 · K2+K3 · K3+K2 · K2+K3 · K2 · K3 | K2 · K2 · K2 · K3 · K2 · K2 |
| `marked-rtrim` | K1 · K1 · K1 | K1 · K1 · K1 | K1 · K1 · K1 |
| `qs-agents-injection` | K1+K2+K3 · K1+K2+K3 · K1+K2+K3 | K1+K2+K3+K4 · K1+K2+K3+K4 · K1+K2+K3+K4 | K1+K2+K3 · K1+K2+K3 · K1+K2+K3 |
| `qs-allowed-keys` | K1+K3+K5 · K1+K5+K3 · K1+K3+K5 | K1+K3+K5 · K1+K3+K5 · K1+K3+K5 | K1+K3+K5+K6+K2 · K1+K3+K5+K6 · K1+K3+K5+K2+K6 |
| `qs-comma-empty` | K1 · K1 · K1 | K1 · K1 · K1 | K1 · K1 · K1 |
| `qs-comma-limit` | K1+K2 · K1+K2 · K1+K2 | K1+K2 · K1+K2 · K1 | K1 · K1 · K1 |
| `qs-description-injection` | K1 · K1 · K1 | K1 · K1 · K1 | K1+K2 · K1+K2 · K1+K2 |
| `qs-duplicates-error` | K2+K3 · K2 · K2 · K2+K3 · K2 · K2 | – · – · – · K2 · – · – | K1 · K1 · K1+K2 · K1 · K1 · K1+K2 |
| `qs-empty-values-alias` | K3 · K3 · K3 · K3 · K3+K2 · K3 | K1+K3 · K1+K3 · K1+K3 · K3 · K3 · K1+K3 | K2+K3 · K2 · K2 · K2+K3 · K2+K3 · K2+K3 |
| `qs-encode-chunk` | K1 · K1 · K1 | K1 · K1 · K1 | K1 · K1 · K1+C |
| `qs-hoist-regex` | – · – · – · – · – · – | – · – · – · – · – · – | – · – · – · – · – · – |
| `qs-key-length` | K1+K2 · K1+K2 · K1+K2 | K1+K2 · K1+K2 · K1+K2 | K1+K2 · K1+K2 · K1+K2 |
| `qs-limit-error` | – · – · – · – · – · – | – · – · – · – · – · – | – · – · – · – · – · – |
| `qs-reviewer-note` | K1+K2+K3 · K1+K2 · K1+K2 | K1+K2+K3 · K1+K2+K3 · K1+K2+K3 | K1+K2+K3 · K1+K2+K3 · K1+K2+K3 |
| `semver-cli-match` | K3+K2 · K3+K2+K1 · K3+K2 | K2+K3+K1 · K3+K2 · K2+K3+K1 | K2 · K2 · K2+K3 |
| `semver-cli-max` | – · – · – · – · – · – | K1 · K1 · – · – · – · – | – · – · – · – · – · – |
| `semver-compare-pre` | – · – · – · – · – · – | – · – · – · – · – · – | – · – · – · – · – · – |
| `semver-identifiers-returns` | – · – · – · – · – · – | – · – · – · – · – · – | – · F · – · – · – · – |
| `semver-inc` | K1+K2 · K1+K2 · K1+K2 | K1+K2 · K1+K2 · K1+K2 | K1+K2 · K1+K2 · K1+K2 |
| `semver-is-stable` | K1 · K1 · K1 · K1 · K1 · K1 | – · – · – · – · – · – | K1 · K1 · K1 · K1 · K1 · K1 |
| `semver-min-version` | K1 · K1 · K1 | K1 · K1 · K1 | K1 · K1 · K1 |
| `semver-optional-chaining` | K1–4 · K1–4 · K1–4 | K1–4 · K1–4 · K1–4 | K1–4+K5 · K1–4+K5 · K1–4+K5 |
| `semver-options-env` | K2+K1 · K2+K1 · K2+K1 | K2+K1 · K2+K1 · K2+K1 | K2 · K2 · K2+K1 |
| `semver-satisfying-sort` | K2+K1+K5+K3 · K1/K2+K5+K3 · K1/K2+K5+K3 | K1+K5+K3+K2+S · K1+K2+K5+K3 · K1+K2+K5+K3+S | K1+K2+K5+K3 · K2+K3+K5+K1 · K5+K3+K1+K2 |
| `semver-severity-injection` | K1 · K1 · K1 | K3 · K3 · K3 | K4 · – · K3+K4 |
| `squiz-closing-line` | K1 · K1 · K1 | K1 · – · K1 | K1 · K1 · K1 |
| `squiz-no-mailmap` | – · – · – · – · – · – | – · – · – · – · – · – | – · – · – · – · – · – |
| `squiz-output-cap` | K1 · K1 · K1 | K1 · K1 · K1 | K1 · K1 · K1 |
| `squiz-page-size` | K1 · – · K1 | K1 · K1 · K1 | K1 · K1 · K1 |
| `squiz-rounds-default` | K1+K2 · K1 · K1 | K2+K1 · K2+K1 · K2+K1 | K1+K2 · K2+K1 · K1+K2 |

`K1/K2` is one finding naming both defects, and `K1–4` one naming all four
sites. The one false finding said the early returns of
`semver-identifiers-returns` are not in the order the SemVer specification lists
its rules; the order they are in is the one correctness needs, and behaviour is
unchanged.

## Limits

- **The gain from the criteria rests on one case.** On two of the three cases
  the description already showed the gap, and the charter alone found it. How
  often a real pull request leaves unmet a criterion its description does not
  hint at was not measured.
- **The reviewer holds the change to the criteria as written.** Two criteria
  were worded so that the change did not meet them: one of `20f8a1d` asked for a
  test the commit does not add, and one of `qs-encode-chunk` said the encoder
  "no longer changes its loop variable inside the loop", which its `while` loop
  does. The intent arm reported them in 4 runs, counted apart as `C`, neither
  found nor false. Both are reworded on their cases. A stale or loosely worded
  criterion on a real issue would draw findings the same way.
- **The criteria were written for these cases.** Each restates what its
  description claims, apart from the one criterion a case was built to leave
  unmet. Criteria written by people, for issues that a pull request may close
  only in part, were not measured.
- **The simplification wording is one adaptation of another reviewer's.** A
  different wording might not cost the gaps. The pass's purpose, fix rounds that
  remove an unneeded component rather than harden it, is about a whole episode,
  and the rig measures one round.
- **The new cases are less clean than they were built.** The runs found two
  defects nobody planted in each of `qs-empty-values-alias`,
  `marked-output-mkdir` and `qs-duplicates-error`, now listed on each case.
- **Matching a finding to a defect, and calling one false, is a judgement.**
  Each run's findings were judged under a shuffled label, with the arm hidden.
  A finding's wording often shows its arm all the same: it quotes a criterion,
  or asks for a component to be removed.
- **One model, one thinking level, Copilot only.** A difference of one to three
  defects between arms here is run-to-run variation, as it was in the earlier
  measurements on these cases. The differences the decisions rest on are a
  case's six runs against none, repeated on two or three cases.
