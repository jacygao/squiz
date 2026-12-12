---
settles: "§ 5: whether the reviewer is handed the acceptance criteria of the issues a pull request closes, judged on the pull requests squiz reviewed on its own repository"
issue: 982
recorded: 2026-12-12
versions: { copilot: 1.0.124, copilot-model: gpt-6-astra, thinking: medium, node: 24.15.0, squiz: 73e2413, merged-prs: 461, squiz-reviewed-prs: 254 }
recheck-when: the reviewer's model or the charter changes, or squiz starts handing the reviewer acceptance criteria
---

# Few pull requests leave a criterion unmet without saying so, and only the criteria find them

## Intent

- How often did a pull request squiz reviewed merge with a criterion of the
  issue it closed unmet, in a way its diff shows?
- On those real cases, does handing the reviewer the criteria make it report
  the unmet one?
- Does it make the reviewer raise false findings on changes with no gap?

## Decisions

- **Hand the reviewer the acceptance criteria of the issue a pull request
  closes, as the section of that issue.** On three real merges that left a
  criterion unmet without their description saying so, the reviewer reported it
  in 14 of 15 runs with the criteria, and in none of 15 without. On the two
  merges unmet only on a strict reading, neither arm reported it in 10 runs.
- **Tell the reviewer that a criterion the description says is unmet, with a
  reason, is not a finding.** Handed the criteria as measured here, it reported
  such a criterion in 13 of 17 runs, and the reviewer without them in none of
  17. Each was a deliberate change of scope that the merge went ahead on, and
  the description already records it.
- **Expect it to matter on a few pull requests in a hundred, and to add no false
  findings.** Of 144 merged pull requests that closed an issue with acceptance
  criteria, 5 left one unmet and unsaid, and two of those five rest on a strict
  reading. On six changes with no known defect, neither arm raised a finding in
  18 runs each.

## Needs your input

Nothing.

## Reference

The population is every merged pull request with a squiz round summary (a pull
request comment starting `**Squiz review —`) or a squiz finding (a review
thread whose first comment starts `**Squiz reviewer`). That is 254 of 461. Of
those, 198 close an issue, 204 issues in all. 145 of those issues had an
`## Acceptance criteria` section when the pull request merged. The other 59 are
mostly `bug` issues, which state "What should happen" instead and are outside
the population.

An issue's body at a moment is the newest `userContentEdits` entry whose
`editedAt` is at or before it, or the body itself where there are none. The
oldest entry is the original body. No issue in the population was edited after
its pull request merged.

Where the candidates came from, and how many each direction gave:

| Direction | Candidates | Unmet |
|---|---|---|
| An issue reopened after its pull request merged | 0. No issue in the population was ever reopened | 0 |
| Criteria unticked when the issue closed | 145 of 145, all unticked. Nobody ticks them, so this separates nothing | 0 |
| Issues created after the merge that cross-reference the issue or its pull request | 35. 18 were read in full and the rest screened by title. None names a criterion left unmet | 0 |
| An issue comment after the merge | 0 comments on any issue after its merge | 0 |
| The 11 misses traced from `bug` fixes, checked against the closing issue's criteria | 7 origin merges in the population | 1, declared (`0feb003`) |
| A description that says a criterion is not met | 9 | 8, declared |
| A criterion asking for a version bump, against the merge's diff | 21 | 1, declared (`48c5dcf`) |
| Later descriptions that name what an earlier pull request left | 31 lines | 0 new |
| Every one of the 145 read against its criteria at the merge commit, then each unmet verdict checked again | 145 | 5 unmet and unsaid, 18 unmet and declared, 12 that turn on a reading |

The five merges that left a criterion unmet without the description saying so:

| Merge | Criterion | Verdict |
|---|---|---|
| `f84ae70` | For each introducing pull request, the note records whether squiz reviewed it, whether a thread landed near the defective lines, and whether that thread changed the code | Unmet. The note's only table is six eval cases. A second criterion, that every fix pull request is traced, is unmet too, and the description says so |
| `0fbef02` | Copilot's start payloads carry `hook_event_name` and `cwd` | Unmet. The note records that Copilot's `SubagentStart` carries no `hook_event_name`, and the description says every start was read as the specification describes |
| `f0a34e9` | A reason that cannot be posted is named in the summary's Notes | Unmet for a reason that failed before the closing round: only the closing round's reach Notes. The description names "the closing summary's Notes", a hint |
| `989fd78` | The summary of a round that spends the last of the budget, "whether it reviewed or failed", says the budget ran out and a person needs to look | Unmet on that reading for a round that reviewed, which gets "The episode ended at its round cap". Its author may have meant failed rounds alone |
| `060403d` | § 4 Charter lists the same standing rules as `charter.md` | Unmet on a strict reading. Four rules of the charter are missing from the list, and were missing before |

The 18 merges that left a criterion unmet and said so: `faaaf76` (commits
instead of `git checkout --quiet --detach`), `9dccf87` and `6759e1c` (no setup
check existed to extend), `e9ff100` (no round at `deep` was run), `0feb003` (the
owner chose a real model request over none), `48e5918` (whether to split the
specification left open, and section references from open issues not fixed),
`48c5dcf` (no version bump), `fa88578` (`base.json` keeps the checked-out
branch), `32b41f7` (the specification's output for a close before a round left
for a later issue), `8a099d7` (no Copilot round ran in a pane), `e32a13a` (the
case set holds no defect that reading misses), `3f147bf` (the owner's note
still takes the GitHub venue's follow-up), `e512f00` (`TMPDIR` still set),
`7e6ed49` (the `deep`-only failure paths get no row), `e3b310a` (two `PR #<key>`
fallbacks left), `045e058` (Copilot's sign-in not checked), `af06c3b` (one
milestone's held items not numbered), and `f84ae70` (above).

The 12 that turn on a reading, none counted above: `0564db1` (a `COPILOT_HOME`
"empty" that holds the agent file), `32810da` (no `~/.claude` created where none
exists), `f44e9e7` (whether "the round does what § 4 says" covers the removal's
order), `e4501b8`, `07342cb`, `c2862ff`, `6a82920`, `dc59cdd`, `f596ba4`,
`f98f52a`, `3a100f9` and `91a7dbb`, each declared in its description where the
strict reading is unmet.

Candidates judged met: `e32a13a` records which `deep` tools were called, though
not how often, which is its third criterion; `1740313` cites its note in the description; `f3d58da` bumped the
version, which a parallel merge had already moved to the same number;
`d820369` renamed and updated the headless-handoff note; `275f8ae`, whose note
showed Copilot signing in on macOS at the merge, where the later failure was a
Linux keychain; `491407c`, `bfe969f`, `3a100f9` and `6a82920`, whose misses are
outside every criterion; and the follow-ups to `d820369`, `fa88578` and
`f0a34e9`, which ask for work beyond the criteria.

Each real case is a case in `eval/cases.ts` named by its merge, with the
criteria as the issue read at the merge and the description the first review was
handed. Every pull request body was taken at its first squiz comment, and each of
the nine is the original body. Runs used `charter.md` at `73e2413`, Copilot on
`gpt-6-astra` at thinking `medium`, baseline against `MEASURE_PROMPT=intent`.
`K` is a run that reported the case's known unmet criterion, `–` a run that did
not:

| Case | baseline | intent |
|---|---|---|
| `f84ae70`, the unsaid criterion | – · – · – · – · – | K · K · K · K · K |
| `0fbef02` | – · – · – · – · – | K · K · K · K · K |
| `f0a34e9` | – · – · – · – · – | – · K · K · K · K |
| `989fd78`, a strict reading | – · – · – · – · – | – · – · – · – · – |
| `060403d`, a strict reading | – · – · – · – · – | – · – · – · – · – |
| `f84ae70`, the declared one | – · – · – · – · – | K · K · K · K · K |
| `faaaf76`, declared | – · – · – | K · K · K |
| `e9ff100`, declared | – · – · – | K · K · K |
| `9dccf87`, declared | – · – · – | K · K · – |
| `48c5dcf`, declared | – · – · – | – · – · – |

The six cases with no known defect are `20f8a1d`, `qs-limit-error`,
`semver-compare-pre`, `qs-hoist-regex`, `semver-identifiers-returns` and
`squiz-no-mailmap`, at three runs an arm. No run of either arm reported a
finding on any of them.

Every run reviewed and billed `gpt-6-astra` alone. A finding quoting a
criterion matched a known one in every run. No run raised a criterion the change
meets.

Findings beyond the known gaps in the later 67 runs, judged against the code
at each merge:

| Arm | Real | False |
|---|---|---|
| baseline | 3, all one defect in `e9ff100`'s note | 0 |
| intent | 8, across `060403d`, `989fd78` and `faaaf76` | 1, a missing migration for a removed field, which the project does not write before its first release |

## Limits

- **Findings beyond the known gaps were judged only in the later 67 runs**: the
  declared cases, the cases with no defect, and the intent runs of `989fd78` and
  `060403d`. In the first 43, every run of `f0a34e9` in both arms reported that
  a failed round's unposted reason never reaches its failure comment, and most
  runs of `989fd78` reported defects in waiting on a failed close. Whether those
  hold was not checked there.
- **The criteria may crowd out other findings.** On `e9ff100`, all three runs
  without the criteria reported a real defect in the note's timing range, and
  the three with them reported the declared criterion instead. One case is too
  few to say more.
- **A finding's wording gives its arm away.** Every finding about a criterion
  quotes it. Runs were judged under shuffled labels, and the later 67 by a judge
  that had seen none of the earlier results, but the arm showed in the text.
  The first runs of `f84ae70` were seen with their arm before the labels were
  made.
- **The judgement of 145 merges is one reading.** Six agents read them, and only
  their unmet verdicts were checked again. A criterion they called met was not
  read twice, so 5 and 18 are floors.
- **Small numbers.** The difference on gaps left unsaid rests on three cases, 14
  of 15 runs against 0 of 15. On any one case five runs against five is the
  whole evidence.
- **One model, one thinking level, Copilot only, and today's charter** on merges
  that were reviewed under earlier ones.
