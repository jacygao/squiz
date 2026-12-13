---
settles: "§ 7 The setup check: which of Copilot's copies of squiz run a hook, and how `squiz doctor` learns which Copilot has disabled"
issue: 865
recorded: 2026-12-13
versions: { copilot: 1.0.125, macos: 26.6.2 }
recheck-when: Copilot CLI changes where it keeps whether a plugin is enabled, how a project's settings bear on it, or the fields of `copilot plugin list --json`
---

# A disabled Copilot plugin is not loaded, and `copilot plugin list --json` says which are

## Intent

- Whether Copilot runs the hooks of a plugin it lists as `[disabled]`.
- Where Copilot keeps whether an installed plugin is enabled.
- How `squiz doctor` can tell, for each copy under
  `<COPILOT_HOME>/installed-plugins/`, whether Copilot has it disabled.

## Decisions

- **Treat a disabled copy as running no hook.** With the plugin disabled, a
  Copilot run logged `Plugins loaded: []`, and with it enabled
  `Plugins loaded: ["squiz@squiz"]`. A plugin that is not loaded fires none of
  its hooks.
- **Ask `copilot plugin list --json`, in the directory `squiz doctor` runs in,
  rather than reading Copilot's files.** Three places decide whether a plugin is
  enabled, as Reference sets out, and one of them is the project's settings
  in a folder Copilot trusts. The listing is Copilot's own answer for that
  directory, so it is the one place that agrees with what a session there
  loads.
- **Match a marketplace copy by its marketplace, and a direct copy only where it
  is the only one.** The listing names a plugin's marketplace and nothing of
  its directory. A direct install is listed with an empty marketplace, and a
  second direct install of squiz replaces the first's entry while leaving the
  first's directory in place.

## Needs your input

Nothing.

## Reference

`copilot plugin list --json` prints an array, one entry per plugin:

```json
[{ "name": "squiz", "enabled": false, "source": "installed", "marketplace": "squiz", "version": "0.4.1" }]
```

`source` is `installed` for an installed plugin and `builtin` for Copilot's
own. A direct install has `"marketplace": ""`. Where `config.json` fails
Copilot's schema, the command prints `Failed to list plugins: …` and exits 1.

What decides whether a marketplace plugin, such as `squiz@squiz`, is enabled,
first to last:

1. `enabledPlugins` in a project's `.github/copilot/settings.json`,
   `.github/copilot/settings.local.json`, `.claude/settings.json` or
   `.claude/settings.local.json`, in a folder Copilot trusts. In one it does not
   trust, none of them applies. A trusted project's `true` was seen to enable a
   plugin the user had disabled, through `.github/copilot/settings.json` and
   `.claude/settings.json`; the two `.local` files there, and a project's
   `false` over the user's `true`, are (unverified).
2. `enabledPlugins` in `<COPILOT_HOME>/settings.json`, keyed
   `<name>@<marketplace>`. Once the object is there, a plugin it has no key for
   is disabled, though `config.json` says enabled. A value that is not a boolean
   is refused with `Warning: Settings config error`, and the whole object is
   ignored.
3. `enabled` on the plugin's entry in `installedPlugins` of
   `<COPILOT_HOME>/config.json`. Copilot's schema requires the field.

A direct install is decided by `config.json`'s `enabled` alone. No key in
`settings.json`'s `enabledPlugins` was found that bears on it.

`copilot plugin enable` and `copilot plugin disable` write both
`config.json`'s `enabled` and, for a marketplace plugin, the `settings.json`
key. Where a trusted project's settings decide, `copilot plugin enable` refuses:
`'squiz@squiz' is enabled or disabled by the repository settings at '<file>'`.

`copilot plugin list` writes a log file under `<COPILOT_HOME>/logs/`, as any
Copilot command does.

## Limits

- **One machine, Copilot 1.0.125, macOS.** Linux was not run.
- **Loading was observed through the debug log's `Plugins loaded:` line**, not
  through a hook firing. The runs were refused by an organisation policy before
  any model answered, after the plugins had loaded.
- **Only the GitHub-marketplace and local-path install shapes were tried.** A
  local marketplace is loaded from its directory and leaves no copy under
  `installed-plugins/`.
