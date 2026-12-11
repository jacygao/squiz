## Intent

- #273 was closed on a code path no test ran end to end: a reviewer killed at its bound after moving `HEAD`. This test runs it.

Closes #475

## What changed

- A round test in `src/loop/round.test.ts`, named for #273. Its reviewer commits in its snapshot, then hangs past a 1-second bound. The test asserts:
  - the round ends `failed` with failure `timed-out`;
  - the failure comment lists "`HEAD` moved while the reviewer ran: from a detached HEAD at <head> to a detached HEAD at <another commit>";
  - the failed record's lines, as `composeReview` prints them on stderr, carry the same line.

## What did not change

- The acceptance criteria name `git checkout --quiet --detach` as the move. The snapshot already starts detached at the head commit, so that command moves nothing there. The stand-in commits instead, as the existing "a reviewer that committed in its snapshot" test does.

## Verification

Each assertion was seen failing first:

- `salvage` with `confinement` removed from both returns: the comment assertion fails, with no items listed.
- `salvage` passed `{ trackedFiles: { outcome: "unchanged" } }`: the comment assertion fails the same way.
- `failureLinesOf` without `failureReport(conclusion).established`: the stderr assertion fails, printing only the reason and the posted line.
- The stand-in committing in `$AGENT_WORKTREE` rather than its snapshot: the comment assertion fails. A move in the wrong tree cannot pass.

```
npm run typecheck
npm test
```
