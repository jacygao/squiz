## Intent

- A project can now choose Copilot as its reviewer: `"reviewer": "copilot"` in `.squiz.json`. With no `reviewer` set, every round runs `pi` as before.
- Closes #464

## What changed

- `.squiz.json` takes `reviewer`, `pi` or `copilot`, defaulting to `pi`. Any other value is refused the way the other settings are refused: `"reviewer" is "claude", but it must be "pi" or "copilot"`.
- `adapterFor` in `src/reviewers/adapters.ts` is the one place a reviewer's name becomes an adapter, and `squiz host` calls it with the loaded setting.
- A test fails on any file outside `src/reviewers/` that imports from `reviewers/pi/` or `reviewers/copilot/`. Today no file does.
- `{"reviewer": "copilot", "depth": "deep"}` is refused with the same message as `deep` alone. The comment on that refusal now says that accepting `deep` for `pi` must still refuse it for `copilot`.

## What did not change

- **The setup check criterion is not met.** `/squiz doctor` is not built: there is no `commands/` directory. Filed as #512 in M9, where the doctor is built.
- Resume lines already come from the adapter, so they follow the setting. `squiz status`'s Session column names the backend and the pane label, never the CLI.

## Risks

- **Low:** a reviewer missing from the machine is named only by what `sh` writes to stderr. That happens with no terminal, as `sh exited 127, and said: sh: copilot: command not found`. In a pane the reason does not name the CLI, which is also true of `pi` today. Not verified against a machine without `copilot`.

## Verification

```
npm run typecheck
npm test
node --test src/config/config.test.ts src/reviewers/adapters.test.ts
```

## Notes

- One full `npm test` run failed a trigger race test that passed alone and in the next full run. Filed as #513, held.
