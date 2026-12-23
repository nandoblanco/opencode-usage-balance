# Changelog

## 0.1.2 (2026-12-22)

- Wait for asynchronous session-tab registration before reopening a hidden panel, cancel stale recovery, and bound retries with a user-facing error.

- Register a missing session tab without requesting focus and reopen the selected panel when Desktop 2.4.6 cannot open the side region through `review.toggle`.

- Worked around Desktop 2.4.6 preview sessions (where host `ctx.layout.open` selects the panel tab as `"active"` without opening `#review-panel`) by invoking `review.toggle` only when `#review-panel` is still `aria-hidden="true"` (`src/gui.tsx`, `dist/gui-experimental.cjs`).

- Legacy GUI compatibility is verified through OpenCode Desktop 2.4.6. Desktop 2.6.0 and later require the `plugin.toml` Psychoscript GUI contract; the server and TUI entrypoints remain separate.

## 0.1.1 (2026-12-05)

- Validated OpenCode 2.4.5 billing and quota separation with synthetic tests covering `usage-api` fallbacks, cache/thinking tokens, retries, independent account endpoints, and Codex snapshot fallback, and documented the billable-usage versus session-context boundary in `docs/compatibility.md`. No runtime code or dependency changes were required.
- Updated the Token Audit README link for the `opencode-token-audit` repository rename.

## 0.1.0 (2026-12-01)

- Rewrote `README.md` as provider-neutral documentation covering OpenRouter, DeepSeek, Claude, Codex, Copilot, and NewAPI/custom JSON setup, and moved legacy account and migration notes into `docs/compatibility.md`. Added `docs/` to the published file list. Removed the corrupted `repository` field from `package.json` until a public repository URL exists.
- Reworded user-visible Desktop command description and search keywords (`src/gui.tsx`), rebuilt `dist/gui-experimental.cjs`.
- Removed the machine-specific configuration and cache path fallbacks from `resolveUsageConfigPath` and `resolveCacheDir` (`src/fetch.ts`); resolution is now explicit path > `OPENCODE_USAGE_CONFIG` > `~/.config/opencode/usage-providers.json` with the cache under `~/.local/share/opencode`. Local UI-check scripts resolve Playwright through `OPENCODE_USAGE_PLAYWRIGHT_DIR` instead of a fixed path.
- Consolidated the usage-account adapter into a documented `usage-api` provider type (`src/fetch.ts`): `url` is a required per-entry config field, `plan` (`allowance` or `tokens`) selects the card style, `tokenLimit` overrides the fixed token-card total, and any number of named entries with unique card ids is supported. Two-key shorthand configuration was removed; `providers` entries are the only configuration mechanism. Documented in the README with a generic key-in-URL example.
- Renamed the package, CLI executable, server, TUI, and RPC identity to `opencode-usage-balance`. Kept `/usage`, existing shortcuts, and account/cache configuration unchanged.
- Added Desktop `options.displayName`, defaulting to `Usage Balance`, across the sidebar, panel tab, dialog, command palette, tooltips, and header title. Custom names render as plain text; blank or invalid values use the default.
- Fixed failed legacy-account model breakdown requests being displayed and cached as zero activity. The dashboard now marks unavailable or partial data, retries failed results without caching false zeroes, and isolates timeframe caches by account and day. Added API failure, recovery, inconsistent-empty-response, and account-cache regression coverage.
- Changed the OpenCode Desktop sidebar button (`vertical-tabs-usage`), panel tab title, dialog title, and top bar header from `Usage` / `Provider Usage` to the configured display name, replaced the icon with a robot / AI android SVG, and omitted the trailing shortcut badge in the left sidebar (`src/gui.tsx`).
- Added a `Models Usage Breakdown` section (`src/fetch.ts`, `src/rpc.ts`, `src/server.ts`, `src/gui.tsx`, `src/gui.css`) with timeframe tabs (`Today`, `This Week`, `This Month`, `All Time`, and custom `Date Range` with `From` / `To` date inputs), account filter chips (`All Accounts` plus per-account entries), timeframe KPI summary strip, and per-model usage breakdown table.

## 0.1.0 (2026-11-13)

- Initial release of `@nandoblanco/opencode-local-usage` for OpenCode V2.
- Added live account balance and quota reporting (`src/fetch.ts`) for built-in legacy accounts, OpenRouter, DeepSeek, NewAPI, and custom JSON endpoints (`~/.config/opencode/usage-providers.json` or `OPENCODE_USAGE_CONFIG`), plus automatic Claude, Codex, and GitHub Copilot subscription quota discovery.
- Added the `/usage` TUI modal (`src/tui.ts`) with a cached quota footer, OpenCode Desktop Usage panel (`src/gui.tsx`, `src/gui.css`, `Ctrl+Shift+U` / `Ctrl+Alt+U`), and standalone CLI commands (`dashboard`, `check`, `quotas` in `cli.js`).
