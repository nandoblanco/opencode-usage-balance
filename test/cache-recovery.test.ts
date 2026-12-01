import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { test } from "node:test";
import { BAR_CACHE_TTL_MS, fetchUsageDashboard, readCachedUsageDashboard } from "../src/fetch.ts";

test("failed balance refreshes retry quickly and preserve the last known balance", async (t) => {
  let now = 1_800_000_000_000;
  let disk = "";
  let online = false;
  let calls = 0;
  const configPath = "balance-recovery-fixture.json";
  const previousConfig = process.env.OPENCODE_USAGE_CONFIG;
  process.env.OPENCODE_USAGE_CONFIG = configPath;
  t.mock.method(Date, "now", () => now);
  t.mock.method(fs, "existsSync", (path: unknown) => String(path) === configPath || (String(path).endsWith(".usage-cache.json") && !!disk));
  t.mock.method(fs, "readFileSync", (path: unknown) => {
    if (String(path) === configPath) return JSON.stringify({ providers: [{ type: "usage-api", apiKey: "fixture-key", url: "https://example.test/usage" }], autoDiscoverSubscriptions: false });
    if (String(path).endsWith(".usage-cache.json")) return disk;
    throw new Error("Unexpected file read");
  });
  t.mock.method(fs, "mkdirSync", () => undefined);
  t.mock.method(fs, "writeFileSync", (path: unknown, value: string) => {
    assert.ok(String(path).endsWith(".usage-cache.json"));
    disk = value;
  });
  syncBuiltinESMExports();
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    if (!online) throw new Error("Temporary connection failure");
    return Response.json({ credits: { dailyCredits: 10000, quotaRemaining: 7500 } });
  });
  try {
    const failed = await fetchUsageDashboard();
    assert.ok(failed.cards[0].error);
    const failedCalls = calls;
    now += 10_000;
    await fetchUsageDashboard();
    assert.equal(calls, failedCalls, "error backoff prevents rapid repeat requests");
    now += 21_000;
    assert.equal(readCachedUsageDashboard(BAR_CACHE_TTL_MS).isStale, true, "errors must not stay fresh for an hour");
    online = true;
    const recovered = await fetchUsageDashboard();
    assert.equal(recovered.cards[0].error, undefined);
    assert.equal(recovered.cards[0].primaryValue, "7,500");
    online = false;
    const stale = await fetchUsageDashboard({ forceRefresh: true });
    assert.equal(stale.cards[0].primaryValue, "7,500", "temporary errors must not replace a known balance with ERR");
    assert.equal(stale.cards[0].error, undefined);
    assert.equal(stale.cards[0].stale, true);
    assert.match(stale.cards[0].refreshError!, /Temporary connection failure/);
    now += 31_000;
    online = true;
    const results = await Promise.all([fetchUsageDashboard(), fetchUsageDashboard(), fetchUsageDashboard()]);
    assert.ok(results.every(result => !result.cards[0].stale));
    assert.equal(results[0], results[1], "concurrent clients share one refresh");
  } finally {
    if (previousConfig === undefined) delete process.env.OPENCODE_USAGE_CONFIG;
    else process.env.OPENCODE_USAGE_CONFIG = previousConfig;
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});
