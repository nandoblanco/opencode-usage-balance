# opencode-usage-balance

**Live provider balances and subscription quotas for OpenCode V2**: prepaid credit cards, OAuth quota discovery, a `/usage` dashboard, Desktop panels and header pills, and a standalone CLI, all with zero LLM token cost.

> **Compatibility notice:** The legacy Electron GUI bundle is verified with OpenCode Desktop 2.4.1 through 2.4.6. OpenCode Desktop 2.6.0 and later require the `plugin.toml` Psychoscript GUI contract and do not load this legacy `.cjs` GUI bundle. The server and TUI entrypoints remain available independently.

## Background

Checking provider balances mid-session used to mean leaving the editor:

1. Balances live on separate provider and billing websites, each with its own login.
2. Subscription quotas (Claude, Codex, Copilot) are buried in account dashboards or internal endpoints.
3. Nothing surfaces remaining quota inside OpenCode while a session is running.

`@nandoblanco/opencode-usage-balance` moves that workflow into OpenCode:

1. `src/fetch.ts` resolves account configuration from `resolveUsageConfigPath`, reads locally signed-in subscription credentials, and renders every account as a card with remaining quota, used/total, and reset labels.
2. Cards surface in the `/usage` TUI modal, the Desktop sidebar, panel tab, header pills, and the CLI, backed by a five-minute dashboard cache.
3. `src/server.ts` exposes one RPC (`UsageRpc.dashboard`) for the Desktop GUI and registers zero agent tools.

Session token analytics are a separate package: [opencode-token-audit](https://github.com/nandoblanco/opencode-token-audit) audits per-project and per-tag token consumption from local session records and transcripts. The two packages do not import each other at runtime.

## Features

| Feature | Details |
| :--- | :--- |
| Prepaid API cards | OpenRouter credits and DeepSeek balance adapters, per-key usage APIs (`usage-api`), plus any JSON quota or balance endpoint (`custom-json` / `newapi`) with bearer, one-step, or two-step login auth |
| Subscription quotas | Claude, Codex, and GitHub Copilot OAuth cards discovered from local sign-ins; Codex falls back to the newest local session `rate_limits` snapshot when its usage endpoint is unavailable |
| OpenCode UI | `/usage` modal in the TUI, Desktop sidebar button, persistent panel, session header pills, and a configurable Desktop name through `options.displayName` |
| Standalone CLI | `dashboard`, `check`, and `quotas` with `--refresh`, usable without a running OpenCode session |
| Caching | Five-minute dashboard TTL, one-hour TUI footer TTL; failed refreshes keep the previous card flagged as stale and retry sooner |
| Isolation | No session database reads, no agent tools, no analytics RPC, and no LLM token cost; only account HTTP requests are made |

## Installation

### Option 1: OpenCode Plugin CLI (Recommended)

```sh
opencode plugin add @nandoblanco/opencode-usage-balance
opencode plugin add @nandoblanco/opencode-usage-balance@latest
```

### Option 2: Manual Configuration

Merge this entry into the `plugins` list in your global `~/.config/opencode/opencode.jsonc` instead of replacing the list:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "@nandoblanco/opencode-usage-balance",
      "options": { "displayName": "Usage Balance" }
    }
  ]
}
```

One plugin entry loads the server, TUI, RPC, and Desktop GUI parts. Config changes reload live; run `/reload` if a change does not pick up.

### Option 3: From a Local Directory

```jsonc
{
  "plugins": [
    {
      "package": "file:///absolute/path/to/opencode-usage-balance",
      "options": { "displayName": "Usage Balance" }
    }
  ]
}
```

The Desktop bundle (`dist/gui-experimental.cjs`) must be rebuilt with `npm run build:gui` after GUI source changes.

## Usage

### Provider Setup

Accounts are configured in `~/.config/opencode/usage-providers.json` or the file pointed to by `OPENCODE_USAGE_CONFIG`. The file is plain JSON parsed with `JSON.parse` (no JSONC, env expansion, or secret references), and it can contain credentials, so keep it private. Without configured or discoverable accounts the dashboard shows an empty state, not local token totals.

Subscription cards (Claude, Codex, Copilot) are discovered automatically from locally signed-in credentials. Set `"autoDiscoverSubscriptions": false` to disable automatic cards; explicit provider entries still resolve local credentials for their own use.

#### OpenRouter

Requires a **management API key**. The credits endpoint this package calls (`https://openrouter.ai/api/v1/credits`) rejects regular inference keys with `403`. Create a management key in your OpenRouter account settings; see the [management keys guide](https://openrouter.ai/docs/guides/overview/auth/management-api-keys) and the [remaining credits endpoint](https://openrouter.ai/docs/api/api-reference/credits/get-remaining-credits).

```json
{
  "providers": [
    { "type": "openrouter", "name": "OpenRouter", "subtitle": "Prepaid Credits", "apiKey": "sk-or-mgmt-..." }
  ]
}
```

The card shows remaining dollars (`total_credits` minus `total_usage`). The endpoint and headers are fixed in the adapter; `url` and `headers` overrides are not honored.

#### DeepSeek

```json
{
  "providers": [
    { "type": "deepseek", "name": "DeepSeek", "subtitle": "API Balance", "apiKey": "sk-..." }
  ]
}
```

Create the key in your DeepSeek account and see the [user balance endpoint](https://api-docs.deepseek.com/api/get-user-balance). The card reads `balance_infos[0].total_balance` and the account currency (`USD` or `CNY`). The card's progress indicator is a coarse remaining-balance heuristic, not a real percentage of any quota.

#### Claude (subscription quota)

```json
{
  "providers": [
    { "type": "claude-oauth", "name": "Claude", "subtitle": "Pro" }
  ]
}
```

`anthropic-oauth` is accepted as an alias of this type. Sign in with Claude in OpenCode (`/connect`) or keep Claude CLI credentials on disk; `resolveSubscriptionCredentials` then discovers the card automatically. Alternatively put an OAuth access token in `apiKey` (a metered console API key will not work). The card reads five-hour and optional seven-day utilization from the official OAuth usage endpoint. It does not read a console billing balance; Anthropic API billing is not reported by this adapter.

#### Codex / ChatGPT

```json
{
  "providers": [
    { "type": "codex-oauth", "name": "Codex", "subtitle": "Plus", "accountId": "acc_..." }
  ]
}
```

`openai-oauth` is accepted as an alias of this type. Sign in with Codex in OpenCode or keep `~/.codex/auth.json` from the Codex CLI. The card shows the 5-hour primary and optional 7-day secondary rate-limit windows from the ChatGPT backend usage endpoint, sending `ChatGPT-Account-Id` from `accountId` or the local credentials. When that endpoint is unreachable or its schema changes, the adapter falls back to the newest local Codex session snapshot (`readLatestCodexRateLimitsFromDisk`) and labels the card as a log snapshot. Snapshot data is not live and its age is not guaranteed. ChatGPT platform API billing is not measured.

#### GitHub Copilot

Sign in with GitHub Copilot in OpenCode; the card is discovered from `github-copilot`, `github-copilot-enterprise`, or `copilot` auth entries. There is no standalone Copilot CLI credential discovery. Explicit entries use `copilot-oauth` or `github-copilot`:

```json
{
  "providers": [
    { "type": "copilot-oauth", "name": "Copilot", "subtitle": "Business" }
  ]
}
```

The card reads the premium-requests quota snapshot (`quota_snapshots.premium_interactions`) and the reset date; unlimited plans report `UNLIMITED`. The endpoint (`https://api.github.com/copilot_internal/user`) is an internal GitHub API and can change without notice.

#### NewAPI and other JSON endpoints

`newapi` behaves exactly like `custom-json`: you supply the endpoint, auth, and dot-notation field paths. There is no endpoint or schema detection, no currency conversion, and no refresh scheduling. Four patterns are supported:

1. **Bearer quota (`GET`)**: request `url` with `Authorization: Bearer <apiKey>` plus any `headers`, and read `usedPath` / `limitPath`.
2. **Balance only**: set `balancePath` without `limitPath`; the card shows remaining balance (`unit: "$"` formats currency, otherwise numbers render compact).
3. **One-step login (`POST`)**: set `email`/`password` or `body` without `loginUrl`; the adapter posts to `url` and reads the paths from the response.
4. **Two-step login**: set `loginUrl`; the adapter posts `loginBody` (or `{ email, password }`), extracts the token at `tokenPath` (default `token`, then `data.token`) and the first `Set-Cookie` pair, then requests `url`.

```json
{
  "providers": [
    {
      "type": "newapi",
      "name": "Token Relay",
      "subtitle": "Daily Token Quota",
      "url": "https://relay.example.com/api/v1/usage",
      "apiKey": "sk-relay-...",
      "usedPath": "data.used_tokens",
      "limitPath": "data.daily_limit"
    }
  ]
}
```

Unknown dot-paths silently read as zero, so verify field names against your deployment's actual API response; a missing field is not proof of zero usage.

#### Usage API endpoints

`usage-api` is for dedicated per-key usage/credits APIs where the key is passed in the URL path and the response follows a structured usage schema (allowance windows, all-time tokens, per-model breakdown). It is the only adapter that produces the Models Usage Breakdown section, and it supports two card styles selected by `plan`:

- `plan: "allowance"` (default): rolling 30-day allowance remaining, period credits, amount used, and next reset; older responses without an allowance object fall back to a daily-usage view.
- `plan: "tokens"`: all-time token usage against a fixed total; `tokenLimit` overrides the default 1,000,000,000-token total.

`url` is required and is the base endpoint (without the key); the adapter appends `/<key>?limit=1&filter=<timeframe>`. `filter` is `today`, `7d`, `30d`, `all`, or `range` (with `start`/`end` as `YYYY-MM-DD` for date-range queries in the breakdown tabs). `apiKey` accepts a raw key or a full URL containing `?key=...`; the query value is extracted automatically.

```json
{
  "providers": [
    { "type": "usage-api", "name": "Monthly Sub", "url": "https://usage.example.com/api", "apiKey": "..." },
    { "type": "usage-api", "name": "Token Pool", "url": "https://usage.example.com/api", "apiKey": "...", "plan": "tokens", "tokenLimit": 500000000 }
  ]
}
```

Any number of `usage-api` entries is allowed; named entries get unique card ids. The key is embedded in the request URL, so anyone who can observe those requests can read it; treat it like a password.

### Provider Configuration Fields

| Field | Type | Description |
| :--- | :--- | :--- |
| `type` | `string` | `openrouter`, `deepseek`, `usage-api`, `newapi`, `custom-json`, `claude-oauth` (`anthropic-oauth`), `codex-oauth` (`openai-oauth`), `copilot-oauth` (`github-copilot`) |
| `name` | `string` | Card title in `/usage`, the Desktop UI, and the CLI |
| `subtitle` | `string` | Plan or quota label in the card's top-right corner |
| `apiKey` | `string` | Bearer token; for OAuth types this is an access token, not a metered API key; for `usage-api` the key may be raw or a full URL containing `?key=...` |
| `plan` | `string` | `usage-api` card style: `allowance` (default) or `tokens` |
| `tokenLimit` | `number` | `usage-api` tokens-plan total (default `1000000000`) |
| `url` / `baseUrl` | `string` | Usage or balance endpoint URL |
| `method` | `string` | `GET` or `POST` (defaults to `POST` when `email`/`password` or `body` is set without `loginUrl`) |
| `headers` | `object` | Additional request headers; `headers.Authorization` overrides the `apiKey` bearer token |
| `accountId` | `string` | `ChatGPT-Account-Id` header for Codex cards |
| `email` / `password` | `string` | Credentials sent as `{ "email", "password" }` to login or POST endpoints |
| `body` | `object` | Custom JSON request body for `POST` requests to `url` |
| `loginUrl` | `string` | Step-1 login URL exchanging `email`/`password` (or `loginBody`) for a bearer token or session cookie |
| `loginBody` | `object` | Custom JSON payload for `loginUrl` |
| `tokenPath` | `string` | Dot-path to the token in the `loginUrl` response (default `token`, then `data.token`) |
| `balancePath` | `string` | Dot-path to remaining credit or balance |
| `usedPath` | `string` | Dot-path to used quota (default `used` in quota mode) |
| `limitPath` | `string` | Dot-path to the total quota (default `limit` in quota mode) |
| `unit` | `string` | Set to `"$"` to format values as currency; otherwise values render as compact numbers |
| `footer` | `string` | Custom note at the bottom of the card |

### OpenCode UI

| Surface | Entry | Behavior |
| :--- | :--- | :--- |
| TUI | `/usage` | Centered quota dialog; `r` forces a refresh, `q` closes it |
| TUI footer | Quota bar after the prompt | Rendered only when DevTools are enabled (`debug.devtools` in `~/.config/opencode/cli.json`) |
| Desktop | `Ctrl+Shift+U` (command `usage`) | Opens the balance panel |
| Desktop | `Ctrl+Alt+U` (command `usage-panel`) | Toggles the persistent side panel |
| Desktop header | Balance pills | Click to open the panel; refreshed every 30 seconds, cache-respecting |

`options.displayName` changes all Desktop labels (sidebar button, panel tab, dialog, command palette, tooltips, header title). It does not change `/usage`, the shortcuts, account labels, or the TUI title. Blank or non-string values fall back to the default `Usage Balance`.

### CLI

```sh
node cli.js dashboard            # Render all account cards
node cli.js dashboard --refresh  # Bypass the cache and refetch
node cli.js check
node cli.js quotas
```

All three subcommands produce the same output; they are aliases. There is no `install` subcommand and no `--config` flag; point the CLI at an alternate configuration with `OPENCODE_USAGE_CONFIG`.

## How It Works (Architecture & Internals)

1. **Configuration and cache resolution (`resolveUsageConfigPath` & `getCachePaths`)**: explicit path > `OPENCODE_USAGE_CONFIG` > `~/.config/opencode/usage-providers.json`. The dashboard cache (`.usage-cache.json`) lives under `~/.local/share/opencode`.
2. **Dashboard pipeline (`loadUsageDashboard` & `fetchUsageDashboard`)**: declarative adapters render configured providers, `resolveSubscriptionCredentials` appends discovered Claude, Codex, and Copilot cards, and every account request has an 8-second timeout. A failed card is replaced by the previous good value flagged `stale` with the refresh error.
3. **Subscription discovery (`resolveSubscriptionCredentials`)**: reads OpenCode's `auth.json` first, then Claude and Codex CLI credential fallback files. It reads stored access tokens only; it does not authenticate, refresh tokens, or read keychain-backed stores.
4. **Caching (`readCachedUsageDashboard`)**: memory plus disk cache with a five-minute popup TTL and a one-hour footer TTL; failed or stale results cap the next retry at 30 seconds. Simultaneous refreshes coalesce into one request per cycle.
5. **Codex snapshot fallback (`readLatestCodexRateLimitsFromDisk`)**: scans the newest Codex session files for `payload.rate_limits` when the live endpoint fails or its schema is unrecognized.
6. **OpenCode surfaces**: `src/tui.ts` registers the `usage.show` command (`/usage`) plus footer slots; `src/gui.tsx` registers the Desktop commands (`usage` bound to `mod+shift+u`, `usage-panel` bound to `mod+alt+u`), the sidebar button, panel tab, and 30-second header polling; `src/rpc.ts` serves `UsageRpc.dashboard` to the GUI.
7. **Agent tools**: `src/server.ts` is a minimal entrypoint registering **zero LLM agent tools** and adding **0 schema tokens**.
8. **Token usage breakdown**:

| Operation | Token Cost | Why |
| :--- | :--- | :--- |
| `/usage` modal, Desktop panel, header pills | 0 | Cards come from `UsageRpc.dashboard` over RPC; no model calls |
| CLI `dashboard` / `check` / `quotas` | 0 | `fetchUsageDashboard` + `formatUsageDashboardCli` run locally |
| Refresh and subscription discovery | 0 | Configuration reads and account HTTP requests only; no LLM involvement |

## Directory Structure

```
opencode-usage-balance/
├── cli.js                     # Standalone CLI: dashboard, check, quotas, --refresh
├── src/
│   ├── fetch.ts               # Config resolution, adapters, discovery, caching
│   ├── server.ts              # Server plugin: UsageRpc.dashboard only
│   ├── rpc.ts                 # RPC method shared with the Desktop GUI
│   ├── tui.ts                 # /usage OpenTUI modal and footer bar
│   ├── gui.tsx / gui.css      # Desktop panel, sidebar button, header pills
│   ├── options.ts             # options.displayName resolution
│   └── index.ts               # Package entrypoint
├── dist/gui-experimental.cjs  # Built Desktop bundle (npm run build:gui)
├── docs/compatibility.md      # Legacy account types and renamed-identity migration
└── test/                      # Node test runner fixtures (not published)
```

## Configuration Options

| Option | Env Variable | Default | Description |
| :--- | :--- | :--- | :--- |
| `displayName` | None | `Usage Balance` | Desktop sidebar button, panel tab, dialog, command palette, tooltips, and header title. Does not change `/usage`, shortcuts, account labels, or the TUI title. |
| `autoDiscoverSubscriptions` | None | `true` | Set `false` to stop automatic Claude, Codex, and Copilot cards. Explicit provider entries still resolve local credentials for their own use. |
| `providers` | None | `[]` | Declarative account cards; see Provider Setup and the field table above. |
| Config file location | `OPENCODE_USAGE_CONFIG` | `~/.config/opencode/usage-providers.json` | Plain JSON account configuration. |
| OpenCode auth file | `OPENCODE_AUTH_PATH` | `~/.local/share/opencode/auth.json` | Preferred source of subscription access tokens. |
| Claude credential fallback | `CLAUDE_CREDENTIALS_PATH` | `~/.claude/.credentials.json` | Read only for subscription discovery when OpenCode's `auth.json` has no Claude entry. |
| Codex credential fallback | `CODEX_AUTH_PATH`, `CODEX_HOME` | `~/.codex/auth.json`, `~/.codex/sessions` | Read only for subscription discovery and snapshot fallback. |

## Compatibility and Migration

The [compatibility guide](./docs/compatibility.md) covers legacy account types, the date-filtered model breakdown available to them, and migration from the previous package identity.

## License

MIT © Fernando Blanco
