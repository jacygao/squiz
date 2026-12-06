## Intent

- A form posted with fields left blank arrives as `name=&email=a%40b.c`, and every caller that wants only the filled-in fields deletes the empty ones itself. Add a `skipEmptyValues` option to `parse`, off by default, which drops a parameter whose value is the empty string.

## What changed

- `skipEmptyValues` in `parse`'s defaults and options, checked to be a boolean as the other boolean options are.
- `parseValues` drops a parameter whose decoded value is `''`. A parameter written with no `=` is empty too, unless `strictNullHandling` parses it to `null`.
- `ignoreEmptyValues` is accepted as another name for the option, to read like `ignoreQueryPrefix`. Where both are given, `skipEmptyValues` is used.
- The README documents the option beside `strictNullHandling`.
- Tests for the option on and off, a repeated key, an array element, `strictNullHandling`, and the other name.
