## Intent

- Scripts that want the newest version of a list that matches a range pipe `semver`'s output through `tail -n 1`. Let `semver` print only the highest of the versions it would print, with `--max`.

## What changed

- `bin/semver.js` takes `--max`, which prints only the highest of the versions left after `-r` and the other filters, and `--min`, which prints only the lowest.
- The help text, the README's copy of it and the help snapshots name both options.
- Tests for `--max`, `--min`, `--max` with a range, with `-rv`, and with no version left.
