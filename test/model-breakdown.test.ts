import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { test } from "node:test";
import { fetchUsageDashboard } from "../src/fetch.ts";

test("failed Today breakdowns report unavailable data and recover without caching false zeroes", async (t) => {
  const configPath = "model-breakdown-fixture.json";
  let online = false;
  let empty: boolean | "valid" = false;
  let account = "fixture-one";
  let todayCalls = 0;
  t.mock.method(fs, "existsSync", (path: unknown) => String(path) === configPath);
  t.mock.method(fs, "readFileSync", (path: unknown) => {
    assert.equal(String(path), configPath);
    return JSON.stringify({ providers: [{ type: "usage-api", name: "Usage 1", apiKey: account, url: "https://example.test/usage" }], autoDiscoverSubscriptions: false });
  });
  syncBuiltinESMExports();
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const today = new URL(url).searchParams.get("filter") === "today";
    if (today) todayCalls++;
    if (today && !online) return new Response("Unavailable", { status: 503 });
    return Response.json({
      credits: { dailyCredits: 10000, quotaRemaining: 7500 },
      requestsToday: empty === "valid" ? 0 : 177,
      modelBreakdown: empty && today ? [] : [{
        model: account, requests: 177, input_tokens: 1000, output_tokens: 200, cache_read_tokens: 3000,
      }],
    });
  });
  try {
    const failed = await fetchUsageDashboard({ configPath, timeframe: "today", forceRefresh: true });
    assert.match(failed.cards[0].extraLabel!, /177 reqs today/);
    assert.deepEqual(failed.models, []);
    assert.deepEqual(failed.modelErrors, [{ provider: "Usage 1", message: "HTTP 503" }], "API errors must not be presented as zero model activity");

    online = true;
    const recovered = await fetchUsageDashboard({ configPath, timeframe: "today" });
    assert.equal(recovered.models![0].requests, 177, "recovery must not wait for a cached empty result to expire");
    assert.deepEqual(recovered.modelErrors, []);
    const calls = todayCalls;
    await fetchUsageDashboard({ configPath, timeframe: "today" });
    assert.equal(todayCalls, calls, "successful breakdowns still use the cache");

    account = "fixture-two";
    const other = await fetchUsageDashboard({ configPath, timeframe: "today" });
    assert.equal(other.models![0].model, account, "different accounts must not reuse another account's cached models");

    empty = true;
    const inconsistent = await fetchUsageDashboard({ configPath, timeframe: "today", forceRefresh: true });
    assert.match(inconsistent.modelErrors![0].message, /requests today.*no model breakdown/);

    empty = "valid";
    const inactive = await fetchUsageDashboard({ configPath, timeframe: "today", forceRefresh: true });
    assert.deepEqual(inactive.models, []);
    assert.deepEqual(inactive.modelErrors, [], "genuine zero activity is still a successful result");
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});
