## Intent

- Callers that want to know whether a version is a release write `!semver.prerelease(v)`, which is also true for a string that is not a version at all. Add `semver.isStable(v)`.

Closes #812.

## What changed

- `functions/is-stable.js`: true for a valid version with no prerelease identifiers; false for a prerelease and for anything that does not parse. It takes a string or a `SemVer`, and never throws.
- Exported from the package's index, and documented in the README beside `prerelease`.
- Tests for releases, prereleases, `SemVer` objects, a range, an invalid string and `null`.

This meets each of the acceptance criteria in #812.
