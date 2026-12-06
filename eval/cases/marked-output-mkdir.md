## Intent

- `marked -o build/docs/index.html` fails with "No such file or directory" when `build/docs` does not exist yet, so every build script runs `mkdir -p` first. Create the output file's directory before writing it.

## What changed

- `bin/main.js`: with `-o`, the directory the output file goes in is created, with its parents, before the file is written.
- `--no-mkdir` turns that off, and a missing directory fails as it did before.
- The man page documents both.
- Tests for an output file in a directory that does not exist, with and without `--no-mkdir`.
