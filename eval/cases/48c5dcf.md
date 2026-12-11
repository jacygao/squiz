## Intent

- A woken session had to run `squiz review` before it saw anything to fix. The note now carries the work itself.
- Closes #596

## What changed

- The round host lists the pull request's review threads just before it writes a note that has threads open. It looks up the node id by number, then calls `listReviewThreads`.
- The note prints each thread the round left open that is still open, exactly as `squiz review` prints it. The two share `printedThread()` and the closing paragraph from `src/review/output.ts`.
- At most 10 threads are printed. Where more are open, the note ends: ``N more threads are open. `squiz review <n>` prints them all.``
- A review that closed with threads open keeps its wording ("the episode has closed with N threads open") and prints the threads after it, with no instructions to the agent.
- Where the listing fails, or holds none of the round's open threads, the note falls back to the old pointer text, and `host.log` says why.
- § 3 The report now describes all of this, including how a note encodes a multi-line value.

## What did not change

- The spec's version line. The issue asks for a bump, but AGENTS.md wins: the version changes only in the pull request that sets the release.
- The wording of the other notes: nothing open, failed, not reviewed. #718 rewords the closed-review note, and whichever merges second rebases.

## Risks

- Low: nobody has measured how much text the Claude Code socket post, Copilot's `session.send()`, or the `asyncRewake` stderr will carry. The 10-thread cap is the guard.
- Low: each note with open threads now costs one REST call and one GraphQL listing. A failure there falls back to the pointer and does not stop the note.

## Verification

```
npm run typecheck
node --test src/host/owner-note.test.ts src/host/host.test.ts src/review/output.test.ts src/github/pull-request.test.ts src/review/review.test.ts src/host/trigger.test.ts src/review/review-end-to-end.test.ts src/host/wake.test.ts
```
