# Compatibility Guide

Legacy behavior and migration notes for `@nandoblanco/opencode-usage-balance`. The main README documents every currently supported integration; this guide is only needed for the items below.

## Migrating from the Previous Package Identity

The package, CLI executable, server, TUI, RPC, and GUI context IDs were renamed from `opencode-local-usage` to `opencode-usage-balance`:

1. Remove the old plugin entry from `opencode.json(c)` and register the new package name once. Loading both names duplicates commands, panels, and header pills.
2. Update saved Desktop panel layout references and custom keybindings that used the old `opencode-local-usage` IDs.
3. `/usage`, the `mod+shift+u` and `mod+alt+u` shortcuts, account configuration, and the cache file are unchanged.
4. The physical installation folder name does not need to match the package name; no directory move is required.

The Desktop display name is configurable through `options.displayName`; blank or non-string values fall back to the default `Usage Balance`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "@nandoblanco/opencode-usage-balance",
      "options": { "displayName": "Balance" }
    }
  ]
}
```

## Model Breakdown Adapter

The `Models Usage Breakdown` section (per-model tokens, cache, requests, cost labels, and per-account error state) is produced only by the `usage-api` adapter documented in the README. Timeframes are `today`, `7d`, `30d`, `all`, and `range` with `start` / `end` as `YYYY-MM-DD`. The UI labels (`Today`, `This Week`, `This Month`, `All Time`, `Date Range`) pass the range to the account API as `start` / `end` query values; period boundaries follow the API, not guaranteed calendar semantics.

The other adapters in the README (OpenRouter, DeepSeek, custom JSON, subscriptions) do not produce model breakdowns, and the package has no universal billing export.

## Billable Usage vs. Session Context

Every card and model breakdown in `@nandoblanco/opencode-usage-balance` reports independent account billing or subscription quota data, never OpenCode session context size:

- Prepaid and quota adapters (`usage-api`, OpenRouter, DeepSeek, `custom-json`/`newapi`, Claude OAuth, Codex OAuth, and GitHub Copilot) read server-reported balances, rate-limit windows, or per-key usage ledgers directly from their external account endpoints.
- In `usage-api` model breakdowns, legitimate repeated provider requests across model fallbacks, cache reads/writes, compaction turns, and upstream retries remain part of account spend as returned by the endpoint. Client HTTP retries and timeframe fetches replace previous payloads rather than summing across attempts.
- When the live Codex endpoint is unavailable, `readLatestCodexRateLimitsFromDisk` reads only the newest `payload.rate_limits` snapshot from local Codex CLI JSONL logs and ignores session token or context fields (`total_token_usage`, `last_token_usage`, `model_context_window`).
- OpenCode session database analytics and context-window tracking belong to `opencode-token-audit`. Upstream OpenCode context-count fixes (including v2.4.4/v2.4.5 fallback and compaction context corrections) do not alter quota or spend formulas here.

## Legacy Path Defaults

Earlier builds resolved configuration through a fixed machine-specific path and stored the cache next to it. That fallback is removed: resolution is explicit path > `OPENCODE_USAGE_CONFIG` > `~/.config/opencode/usage-providers.json`, and the cache always lives at `~/.local/share/opencode/.usage-cache.json`.

## Boundaries

- Subscription adapters depend on local credential file formats and account endpoints that can change at any time.
- Codex snapshot cards are not live data, and their age is not guaranteed.
- Account APIs change independently of this package. Cached cards and error cards are not proof of a successful live refresh.
- Configuration and cache files can contain credentials and balances; keep both private and never commit them.
