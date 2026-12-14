# Subagent model refresh

A conversation records the subagent models it may delegate to when it is
created, and keeps that list for its whole life. Adding a model to the setting
afterwards therefore reaches only conversations created later: the old one keeps
offering the list it was born with, `list_subagent_models` stays narrow, and an
explicit model on a delegation is rejected by the preflight.

This plugin refreshes that recorded list in place. It re-points the projection
that folds those policy events at "the latest committed policy wins", and appends
a newer policy when the conversation is behind. The Session log stays the single
source of truth, and the shipped settings service, `list_subagent_models`, and
the delegation preflight all read the same unit, so they agree.

## Use it

1. Add the model or provider in **Settings → Subagents**.
2. In the old conversation, run `/subagent-models` to see what it records and
   whether it differs from the setting. This writes nothing.
3. Run `/subagent-models refresh`, or open **Settings → Subagent model refresh**
   and press **Refresh open conversations** to sweep every conversation loaded
   in the window. Both write only for conversations whose list is stale.
4. Ask the model to delegate again. `list_subagent_models` now offers the new
   route.

The model can do step 3 itself with the `refresh_subagent_models` tool, which
compares first and reports `current` without writing when nothing is missing.
Opening a conversation again also corrects it automatically.

## What it does not do

- It does not rewrite a closed conversation. Only Sessions loaded in the process
  are visited; a closed one is corrected the next time it is opened.
- It does not bypass the setting. It re-reads the same value the shipped feature
  writes, so a route the setting does not list stays unavailable.
- It does not change the prompt. The refreshed event is log-only and never
  enters the model-visible surface.

## Upgrade note

Taking the fold over is coupled to the shipped projection's `stateVersion`. If a
future Harness raises it, the plugin reports `degraded` and refuses to claim a
refresh; only a conversation that never recorded a policy can still be written.
Re-check this page after a DSH upgrade.
