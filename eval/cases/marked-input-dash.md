## Intent

- Many command-line tools read standard input where a file name is `-`, and scripts that call `marked` that way get "No such file or directory". Make `-` as the input read standard input.

Closes #3712.

## What changed

- `bin/main.js`: `-i -` and `--input -` read the Markdown from standard input.
- The man page says so under `--input`.
- Unit tests for `-i -` and `--input -`, and a test that runs the binary with input piped in.

All of #3712's acceptance criteria are met.
