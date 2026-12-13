---
settles: "§ 5: the hosts a Copilot reviewer reaches, and the two flags that keep it to them"
issue: [797, 805, 955]
recorded: 2026-12-13
versions: { copilot: "1.0.107, 1.0.110, 1.0.125", model: gpt-6-astra, node: 24.15.0, macos: 26.6.2 }
recheck-when: Copilot CLI upgrades past 1.0.125, changes its telemetry, update check or experiment host, or stops honouring HTTPS_PROXY
---

# Copilot reaches only its own hosts with `--no-auto-update` and `--disable-client-telemetry`

## Intent

- Which hosts a real Copilot reviewer run reaches with both flags on.
- Whether the flags change that set.
- Whether a round still works with the experiment host blocked.

## Decisions

- **Pass `--no-auto-update` and `--disable-client-telemetry` on every reviewer
  run.** With both, a reviewer reached `api.github.com`,
  `api.enterprise.githubcopilot.com` and, from a fresh `COPILOT_HOME`,
  `exp.enterprise.githubcopilot.com`, and nothing else. Without them, the same
  run also reached `cafe.github.com` and
  `telemetry.enterprise.githubcopilot.com`.
- **Allow `exp.enterprise.githubcopilot.com` wherever a Copilot reviewer's
  network is confined.** Copilot 1.0.110 and 1.0.125 reach it whenever
  `COPILOT_HOME` is empty, and the reviewer always starts from a fresh one
  under its round's `session/`.
- **A confinement that blocks the experiment host still gets a review.** On
  1.0.125 a reviewer whose connection to it was refused, and one whose
  connection to it was left unanswered, each made its tool calls, finished its
  review and exited 0 in under a minute, like the runs that reached it.

## Needs your input

Nothing.

## Reference

| Host, all on port 443 | Reached by the reviewer |
|---|---|
| `api.github.com` | Always |
| `api.enterprise.githubcopilot.com` | Always. The model host for a Copilot Enterprise seat |
| `exp.enterprise.githubcopilot.com` | From an empty `COPILOT_HOME`, on 1.0.110 and 1.0.125, once a run. Not from a `COPILOT_HOME` an earlier run used. 1.0.107 did not reach it |
| `cafe.github.com`, `telemetry.enterprise.githubcopilot.com` | Only without the two flags |

**A plan's hosts are listed by `gh api copilot_internal/user`**, under
`endpoints`. For the Enterprise seat measured (`copilot_plan` `enterprise`,
`access_type_sku` `copilot_enterprise_seat_quota`) it lists `api`, `exp`,
`origin-tracker`, `proxy` and `telemetry`, each at
`https://<name>.enterprise.githubcopilot.com`. A reviewer with both flags
reached `api` and `exp` and never `origin-tracker` or `proxy`.

A coding agent on the same flags reaches `exp.enterprise.githubcopilot.com`
too when its `COPILOT_HOME` is empty, and not from a used `~/.copilot`
(unverified on 1.0.125).

Without a proxy, `api.enterprise.githubcopilot.com`, `cafe.github.com` and
`telemetry.enterprise.githubcopilot.com` all resolve behind the same
`glb-db52c2cf8be544.github.com` (unverified on 1.0.125), so an address-based
allowlist cannot tell the model host from the telemetry host.

## Limits

- **One plan, a Copilot Enterprise seat.** Another plan's model and experiment
  hosts were not seen.
- **Each block was made at the proxy, once, on 1.0.125.** It answered the
  experiment host's `CONNECT` with 403 in one run, and never answered it in
  another. A firewall that drops Copilot's own packets to the host, with no
  proxy in the way, was not tried.
- **A direct connection shorter than one socket sample, about 50 ms, could have
  been missed.** The proxy sees only connections that honour `HTTPS_PROXY`.
- **No auto-update host appeared** in the run without the flags, so the effect
  of `--no-auto-update` on its own was not observed. Copilot may check for an
  update less often than once a run.
- **DNS was not captured.**
- **Detached runs only, on one machine.** A pane runs the same line and was not
  captured.
