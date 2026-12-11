---
settles: "§ 5: whether the reviewer is handed the acceptance criteria of the issues a pull request closes, judged on the pull requests squiz reviewed on its own repository"
issue: 982
recorded: 2026-12-11
versions: { copilot: 1.0.121, copilot-model: gpt-6-astra, thinking: medium, node: 24.15.0, squiz: 73e2413, merged-prs: 461, squiz-reviewed-prs: 254 }
recheck-when: the reviewer's model or the charter changes, squiz starts handing the reviewer acceptance criteria, or the runs this measurement did not finish are run
---

# Few pull requests leave a criterion unmet without saying so, and only the criteria find them

## Intent

- How often did a pull request squiz reviewed merge with a criterion of the
  issue it closed unmet, in a way its diff shows?
- On those real cases, does handing the reviewer the criteria make it report
  the unmet one?

## Decisions

- **Hand the reviewer the acceptance criteria of the issue a pull request
  closes, as the section of that issue.** On four real merges that left a
  criterion unmet without their description saying so, the reviewer reported it
  in 14 of 18 runs with the criteria, and in none of 20 without. A fifth such
  merge drew no report in any of 5 runs without them. Its runs with them did not
  finish.
- **Expect it to matter on a few pull requests in a hundred, and expect it to
  speak up on about one in seven.** Of 144 merged pull requests that closed an
  issue with acceptance criteria, 5 left one unmet and unsaid, and two of those
  five rest on a strict reading of the criterion. Another 17 left one unmet and
  said so in the description, and one of the five did both: a test that commits where the criterion named
  `git checkout`, a version bump the project's own rule had moved to the
  release, work filed elsewhere. The merge went ahead on each. A reviewer handed
  the criteria reported the one such criterion it was measured on in 5 of 5
  runs, and the reviewer without them in none of 5.

## Needs your input

- **Whether a criterion the description says is unmet, with a reason, is a
  finding.** Today the reviewer handed the criteria reports it, as its
  instruction says, and the author answers it as a dispute. Recommended: keep it
  a finding, at least until the 18 such merges are measured. Each one was a
  deliberate change of scope that the issue never recorded, and a thread is the
  only place it gets written down.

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
| `f84ae70`, the declared one | – · – · – · – · – | K · K · K · K · K |
| `0fbef02` | – · – · – · – · – | K · K · K · K · K |
| `f0a34e9` | – · – · – · – · – | – · K · K · K · K |
| `989fd78` | – · – · – · – · – | – · – · – |
| `060403d` | – · – · – · – · – | not run |

Every finished run reviewed and billed `gpt-6-astra` alone. A finding quoting a
criterion matched a known one in every run. No run raised a criterion the change
meets.

## Limits

- **The measurement is unfinished.** The runner was stopped by the machine
  running short of memory after 43 of 110 runs. Not run: two intent runs of
  `989fd78`, all intent runs of `060403d`, every run of the four declared cases
  built (`faaaf76`, `9dccf87`, `e9ff100`, `48c5dcf`), and every run of the six
  cases with no known defect. False findings on cases with no defect were last
  measured under the same charter and model at 0 in 156 baseline runs and 1 in
  156 with the criteria, and were not measured here.
- **Findings beyond the criteria were not judged.** Every run of `f0a34e9`, in
  both arms, reported that a failed round's unposted reason never reaches its
  failure comment, which the description promises. Most runs of `989fd78`
  reported defects in waiting on a failed close. Whether these hold was not
  checked, so neither arm's false findings on the real cases are counted.
- **A finding's wording gives its arm away.** Every finding about a criterion
  quotes it. Runs were judged under shuffled labels, but the arm showed in the
  text, and the first runs of `f84ae70` were seen with their arm before the
  labels were made.
- **The judgement of 145 merges is one reading.** Six agents read them, and only
  their unmet verdicts were checked again. A criterion they called met was not
  read twice, so 5 and 18 are floors.
- **Small numbers.** The difference rests on four cases, 14 of 18 runs against
  0 of 20. On any one case five runs against five is the whole evidence, and two
  of the five cases are unmet only on a strict reading.
- **One model, one thinking level, Copilot only, and today's charter** on merges
  that were reviewed under earlier ones.
