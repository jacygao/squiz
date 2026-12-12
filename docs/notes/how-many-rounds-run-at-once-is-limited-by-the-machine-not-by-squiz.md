---
settles: "§ 3: whether squiz limits how many rounds run at once across pull requests"
issue: 982
recorded: 2026-12-12
versions: { copilot: 1.0.125, copilot-model: gpt-6-astra, node: 24.15.0, macos: 26.6.2, ram: 24 GB, squiz: 73e2413 }
recheck-when: a round fails at its time bound while the machine is short of memory, the reviewer CLI or its model changes, or squiz runs reviewers on machines smaller than 24 GB
---

# How many rounds run at once is limited by the machine, not by squiz

## Intent

- Whether running many reviews at once is what ran the machine short of memory.
- Whether squiz should limit, or schedule by free memory, the rounds it starts.

## Decisions

**Read a machine running short of memory during reviews as the machine's limit,
not a squiz defect.** One Copilot review peaks at about 510 MB and stays flat
for the whole run, so nothing grows. Eight at once take about 4 GB. The one
time a machine ran short, eight reviews were running on a 24 GB Mac where a
Docker VM, an iOS Simulator, a browser, an editor and several Claude Code
sessions already held most of the memory.

**Squiz sets no limit on how many rounds run at once, and accepts running short
as a limitation.** A limit would have to read the machine's free memory and
guess what else is about to start, and every round it held back would be a
review that arrives later. That is a scheduler, built for a case seen once and
caused by other software. What running short costs is small and visible. A
round slows, and at worst it reaches its time bound, which fails the round and
spends one round of the cap. The round keeps what it reported, and its
failure says so.

## Needs your input

Nothing.

## Reference

What one review held at its peak, summed over its process tree:

| Process | Peak resident memory |
|---|---|
| `copilot` | 278 MB |
| `node`, running the review | 181 MB |
| `git`, briefly | 56 MB |
| The whole tree | 512 MB |

How likely and how costly running short is:

- **Rounds at once equal pull requests under review at once.** Each pull
  request's rounds run one at a time in its round host, so rounds overlap only
  when several coding agents stop together.
- **Eight at once is ordinary use, and fits.** Eight rounds for eight pull
  requests started within the same 0.2 seconds on the same 24 GB machine. Each
  finished in 41 to 77 seconds.
- **The margin before the time bound is wide.** The default `timeout` is 900
  seconds, about twelve times the slowest of those eight rounds. Before a round
  reaches it, macOS compresses and swaps memory rather than stopping processes.
- **The one shortage was not a squiz round.** It was a measurement run that
  kept eight reviews running, back to back, for 7 minutes, and finished 43.
  Claude Code stopped that background command because the system was low on
  memory. Every review it had finished had succeeded.

## Limits

- One Copilot review of one small change was measured. A large repository, a
  long review and a `pi` reviewer were not.
- The `node` process measured ran the review outside squiz. A real round host's
  memory was not measured.
- What else held memory at the shortage is inferred from processes that were
  running before it and still are. The system's logs from that time had
  rotated away.
- Whether Claude Code's low-memory stop reaches a round host, which the hook
  starts detached, is not established.
- No machine with less than 24 GB was tried.
