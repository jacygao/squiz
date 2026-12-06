## Intent

- A server that checks one copy of a parameter and acts on another can be fooled by a query string that repeats it. `duplicates` can keep the first or the last copy, but cannot refuse the request. Add `duplicates: 'error'`, which makes `parse` throw on a repeated key.

Closes #4127.

## What changed

- `parseValues` throws when a key it has already seen comes again and `duplicates` is `'error'`. A key with `[]` still combines, as it does under `first` and `last`.
- `duplicates` accepts `'error'`, and the `TypeError` for an unknown value lists it.
- The README documents the new value beside the others.
- Tests for a repeated key, a query string with none, and bracket notation.

Every acceptance criterion in #4127 is met.
