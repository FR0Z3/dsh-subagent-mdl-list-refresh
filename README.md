# Subagent model refresh

A DeepSeek Harness plugin that refreshes the subagent LLM allowlist of a
conversation that is already open, so a model added to the setting becomes
selectable without starting a new conversation.

## The problem

DSH records a Session's authorized child LLM routes once, when the Agent is
created, in a durable `subagent/model-selection-policy` event. The shipped
projection that folds those events keeps the **first** policy for the life of
the Session:

```js
apply: (policy, event) => {
  if (policy !== null || event.type !== 'subagent/model-selection-policy') return policy
  return event.data.allowedModels
}
```

Adding a provider or model to **Settings → Subagents** therefore reaches only
Sessions created afterwards. An older conversation keeps offering the list it
was born with — `list_subagent_models` stays narrow, and an explicit
`provider`/`model` on a delegation is still rejected by the delegation
preflight — until it is restarted.

## What this plugin does

It re-points that one projection key at "the latest committed policy wins" and
appends a newer policy event on request. Nothing else about the Harness changes:
the Session log stays the single source of truth, and the shipped settings
service, `list_subagent_models`, and the delegation preflight all read through
the same projection unit, so they agree.

| Surface | What it does |
|---|---|
| `/subagent-models` | Reports the routes this conversation records, the routes the setting authorizes, whether they differ, and which projection mode is active. Writes nothing. |
| `/subagent-models refresh` | Writes a newer policy when the two differ, then reads it back to confirm it took effect. |
| `refresh_subagent_models` tool | The same comparison for the model: it refreshes only when the recorded list is stale, and reports `current` without writing when nothing needed to change. |
| **Settings → Subagent model refresh** | A preview and a refresh button that sweep every conversation open in the window, plus this plugin's own switches. |
| Resume | When a conversation is opened again, its recorded list is compared to the setting and corrected if stale. |

## Usage

1. Add the model or provider in **Settings → Subagents** as usual.
2. In the old conversation, run `/subagent-models` to confirm it is stale.
3. Run `/subagent-models refresh`, or press **Refresh open conversations** in
   **Settings → Subagent model refresh**. The model can also do this itself with
   the `refresh_subagent_models` tool.
4. Ask the model to delegate again; `list_subagent_models` now offers the new
   route.

When querying `list_subagent_models` afterwards, pass `provider` alone to list a
provider's models — omit `model` entirely rather than sending an empty string,
which that tool rejects.

## Limitations

- **Ownership is taken over in place, and it is coupled to the shipped fold.**
  The plugin registers the same projection key at the same `stateVersion` and
  installs its fold onto the shared unit. If a future Harness raises that
  `stateVersion`, registration is rejected and the plugin reports `degraded`
  instead of refreshing; only a conversation that never recorded a policy can
  still be written then. Re-check after each DSH upgrade.
- **A closed conversation is not rewritten.** Only Sessions loaded in the
  process are visited; a closed one is corrected the next time it is opened,
  because a persisted load announces itself as `resume`.
- **Disabling the plugin rolls the affected conversations back.** The shipped
  fold prefers the first policy, so a conversation refreshed by this plugin
  reverts to its original list. Unloading restores the shipped fold on the
  shared unit, which is why this is a revert rather than a crash.
- **The refreshed event is log-only.** `subagent/model-selection-policy` is not a
  surface event, so the write never enters the model-visible message stream and
  does not change the prompt or invalidate the KV prefix.
- **This is not a policy bypass.** It re-reads the same setting the shipped
  feature writes; it cannot authorize a route the setting does not list.

## Configuration

Every field is volatile, so an edit takes effect without a restart. Two fields
are the exception, because they name a registration: `toolName` and
`commandName` are read when the plugin registers those resources, so changing
either one needs a reload.

| Field | Default | Meaning |
|---|---|---|
| `enabled` | `true` | Master switch for every refresh path. |
| `autoRefreshOnAgentStart` | `true` | Compare and correct when a conversation is opened again. |
| `exposeTool` | `true` | Register the model-facing `refresh_subagent_models` tool. |
| `toolName` | `refresh_subagent_models` | Name of that tool; needs a reload to change. |
| `commandName` | `subagent-models` | Name of the slash command; needs a reload to change. |
| `exposeClientRoute` | `true` | Register the browser route behind the settings page. |

## Install

Install the package into the profile as usual (Plugin Manager, or
`pnpm add dsh-subagent-models-refresh`), then add this row to the profile's
`cordis.patch.yml`:

```yaml
- id: subagent-models-refresh
  name: dsh-subagent-models-refresh
  config:
    enabled: true
    autoRefreshOnAgentStart: true
    exposeTool: true
    toolName: refresh_subagent_models
    commandName: subagent-models
    exposeClientRoute: true
```

The row id doubles as the settings namespace the browser half edits, so keep it
identical to the package name. Only a change to the row or to `package.json`
needs a reload.

## Tests

The suite runs against the **real** Harness packages — a live projection
registry, the shipped settings service, and the real `list_subagent_models`
tool — not stubs, so it proves the takeover works on the version you installed:

```powershell
pnpm install   # once, for the devDependencies
pnpm test
```

- `tests/logic.test.mjs` — the pure comparison, including "matching lists are
  never rewritten".
- `tests/host.test.mjs` — the refresh in place, idempotence, the Volatile config
  seam, the browser route, `stateVersion` degradation, and unloading.
- `tests/client.test.mjs` — slot registration, panel rendering, and locale parity
  between `locale/*.json` and the inline dictionaries.

## Compatibility

`@deepseek-ai/dsh-session` and `@deepseek-ai/schemastery` are peer dependencies,
supplied by the Harness that hosts the plugin. The takeover is tied to the
shipped projection's `stateVersion` (currently `1`); the plugin degrades safely
rather than misreporting when that changes.
