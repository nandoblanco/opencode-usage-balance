import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fetchUsageDashboard, formatUsageDashboardCli } from "../src/fetch.ts";

test("usage-api follows the API allowance period and preserves legacy daily responses", async (t) => {
  const dir = mkdtempSync(join(import.meta.dirname, ".usage-api-test-"));
  const configPath = join(dir, "usage.json");
  writeFileSync(configPath, JSON.stringify({ providers: [{ type: "usage-api", url: "https://example.test/usage", apiKey: "test-key" }] }));
  const credits = {
    planName: "Scale", dailyCredits: 15000, quotaUsedToday: 14560,
    quotaRemaining: 90440, bonusRemaining: 8500,
    allowance: {
      cadence: "weekly", periodCredits: 105000, used: 14560, remaining: 90440,
      nextResetAt: "2099-11-17T17:00:00.000Z",
    },
  };
  let body: any = { credits, requestsToday: 2932, tokens24h: { total: 252850000 } };
  t.mock.method(globalThis, "fetch", async () => Response.json(body));
  try {
    const weekly = await fetchUsageDashboard({ configPath, forceRefresh: true });
    const card = weekly.cards[0];
    assert.equal(card.primaryLabel, "WEEKLY CREDITS LEFT");
    assert.equal(card.primaryValue, "90,440");
    assert.equal(card.usedLabel, "14,560 / 105,000 used this period");
    assert.equal(card.metrics[0].total, "105,000");
    assert.equal(card.metrics[0].pct, 14);
    assert.ok(Math.abs(card.pctLeft! - 86.1333333333) < 0.001);
    assert.match(card.extraLabel!, /resets/);
    assert.notEqual(card.metrics[0].reset, "daily");
    assert.match(formatUsageDashboardCli(weekly), /Weekly Cr/);

    body = { credits: { ...credits, allowance: { ...credits.allowance, cadence: "monthly" } } };
    const monthly = await fetchUsageDashboard({ configPath, forceRefresh: true });
    assert.equal(monthly.cards[0].primaryLabel, "MONTHLY CREDITS LEFT");

    body = { credits: { planName: "Pro", dailyCredits: 6500, quotaUsedToday: 1500, quotaRemaining: 5000 } };
    const daily = await fetchUsageDashboard({ configPath, forceRefresh: true });
    assert.equal(daily.cards[0].primaryLabel, "DAILY CREDITS LEFT");
    assert.equal(daily.cards[0].usedLabel, "1,500 / 6,500 used today");
    assert.equal(daily.cards[0].metrics[0].reset, "daily");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("declarative usage-api entries select their adapter by plan and honor tokenLimit", async (t) => {
  const dir = mkdtempSync(join(import.meta.dirname, ".usage-api-test-"));
  const configPath = join(dir, "usage.json");
  writeFileSync(
    configPath,
    JSON.stringify({
      providers: [
        { type: "usage-api", name: "Sub A", apiKey: "key-a", url: "https://example.test/usage", plan: "tokens", tokenLimit: 500000000 },
        { type: "usage-api", name: "Sub B", apiKey: "key-b", url: "https://example.test/usage" },
      ],
    })
  );
  t.mock.method(globalThis, "fetch", async () => Response.json({ allTimeTokens: { total: 250000000 } }));
  try {
    const dashboard = await fetchUsageDashboard({ configPath, forceRefresh: true });
    const tokens = dashboard.cards.find((c) => c.id === "usage-api-sub-a");
    const allowance = dashboard.cards.find((c) => c.id === "usage-api-sub-b");
    assert.ok(tokens, "tokens-plan entry must render a card");
    assert.equal(tokens.plan, "Token Quota");
    assert.ok(Math.abs(tokens.pctLeft! - 50) < 0.001, "tokenLimit must drive the percentage");
    assert.equal(tokens.primaryValue, "250.00M");
    assert.ok(allowance, "unnamed-plan entry must default to the allowance adapter");
    assert.notEqual(allowance.plan, "Token Quota");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
