import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fetchCodexOAuthCard, fetchUsageDashboard } from "../src/fetch.ts";

const debug = false;

test("usage-api preserves billable fallback, cache, thinking, compaction, and retry totals without double counting", async (t) => {
  const dir = mkdtempSync(join(import.meta.dirname, ".billing-validation-"));
  const configPath = join(dir, "usage.json");
  writeFileSync(
    configPath,
    JSON.stringify({
      autoDiscoverSubscriptions: false,
      providers: [
        { type: "usage-api", name: "Allowance Pool", url: "https://example.test/usage", apiKey: "key-allowance" },
        { type: "usage-api", name: "Token Pool", url: "https://example.test/usage", apiKey: "key-tokens", plan: "tokens", tokenLimit: 500_000 },
      ],
    })
  );

  let todayAllowanceAttempts = 0;
  let omitAllTimeTokens = false;
  t.mock.method(globalThis, "fetch", async (input: unknown) => {
    const url = new URL(String(input));
    const filter = url.searchParams.get("filter");
    if (debug) console.log("billing-validation fetch:", url.pathname, filter);

    if (url.pathname === "/usage/key-allowance" && filter === "30d") {
      return Response.json({
        credits: {
          planName: "Scale",
          allowance: {
            cadence: "monthly",
            periodCredits: 10_000,
            used: 225,
            remaining: 9_775,
            nextResetAt: "2099-12-31T00:00:00.000Z",
          },
        },
        requestsToday: 4,
        tokens24h: { total: 89_600 },
        modelBreakdown: [
          {
            model: "old-30d-model",
            requests: 50,
            input_tokens: 90_000,
            output_tokens: 10_000,
            cache_read_tokens: 100_000,
            credits_used: 900,
          },
        ],
      });
    }

    if (url.pathname === "/usage/key-allowance" && filter === "today") {
      todayAllowanceAttempts++;
      if (todayAllowanceAttempts === 1) {
        return new Response("Temporary error", { status: 503 });
      }
      return Response.json({
        requestsToday: 4,
        modelBreakdown: [
          {
            model: "claude-opus-4-6",
            requests: 3, // initial + retried attempt + compaction
            input_tokens: 12_000,
            output_tokens: 1_500,
            thinking_tokens: 500,
            cache_read_tokens: 40_000,
            cache_write_tokens: 8_000,
            credits_used: 180,
          },
          {
            model: "claude-sonnet-4-6",
            requests: 1, // fallback model attempt
            input_tokens: 5_000,
            output_tokens: 600,
            cache_read_tokens: 20_000,
            cache_write_tokens: 2_000,
            cost_usd: 0.45,
          },
        ],
      });
    }

    if (url.pathname === "/usage/key-tokens" && filter === "all") {
      const payload: Record<string, unknown> = {
        requestCount: 10,
        requestsToday: 1,
        modelBreakdown: [
          {
            model: "gpt-5",
            requests: 10,
            input_tokens: 50_000,
            output_tokens: 10_000,
            cache_read_tokens: 90_000,
            cost_usd: 1.25,
          },
        ],
      };
      if (!omitAllTimeTokens) payload.allTimeTokens = { total: 150_000 };
      return Response.json(payload);
    }

    if (url.pathname === "/usage/key-tokens" && filter === "today") {
      return Response.json({
        requestsToday: 1,
        modelBreakdown: [
          {
            model: "gpt-5",
            requests: 1,
            input_tokens: 2_000,
            output_tokens: 400,
            cache_read_tokens: 3_000,
            cost_usd: 0.12,
          },
        ],
      });
    }

    throw new Error(`Unexpected fetch URL: ${url.href}`);
  });

  try {
    const dashboard = await fetchUsageDashboard({ configPath, timeframe: "today", forceRefresh: true });
    assert.equal(todayAllowanceAttempts, 2, "client retry should recover after one 503");
    assert.deepEqual(dashboard.modelErrors, []);
    assert.equal(dashboard.models?.length, 3, "timeframe breakdown must replace 30d/all card models rather than concatenating them");
    assert.ok(!dashboard.models?.some((row) => row.model === "old-30d-model"));

    const opus = dashboard.models!.find((row) => row.model === "claude-opus-4-6");
    const sonnet = dashboard.models!.find((row) => row.model === "claude-sonnet-4-6");
    const gpt = dashboard.models!.find((row) => row.model === "gpt-5");
    assert.deepEqual(opus, {
      provider: "Allowance Pool",
      model: "claude-opus-4-6",
      requests: 3,
      inputTokens: 12_000,
      outputTokens: 2_000,
      cacheTokens: 48_000,
      totalTokens: 62_000,
      costLabel: "180 cr",
    });
    assert.deepEqual(sonnet, {
      provider: "Allowance Pool",
      model: "claude-sonnet-4-6",
      requests: 1,
      inputTokens: 5_000,
      outputTokens: 600,
      cacheTokens: 22_000,
      totalTokens: 27_600,
      costLabel: "$0.45",
    });
    assert.deepEqual(gpt, {
      provider: "Token Pool",
      model: "gpt-5",
      requests: 1,
      inputTokens: 2_000,
      outputTokens: 400,
      cacheTokens: 3_000,
      totalTokens: 5_400,
      costLabel: "$0.12",
    });

    const tokenCard = dashboard.cards.find((card) => card.id === "usage-api-token-pool");
    assert.ok(tokenCard);
    assert.equal(tokenCard.usedLabel, "150.0k / 500.0k used", "allTimeTokens.total must not be summed again with modelBreakdown");
    assert.equal(tokenCard.primaryValue, "350.0k");

    omitAllTimeTokens = true;
    const fallbackSum = await fetchUsageDashboard({ configPath, forceRefresh: true });
    const tokenCardFallback = fallbackSum.cards.find((card) => card.id === "usage-api-token-pool");
    assert.equal(tokenCardFallback?.usedLabel, "150.0k / 500.0k used", "omitted allTimeTokens must sum modelBreakdown rows once");
    assert.equal(tokenCardFallback?.pctLeft, 70);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("independent account endpoints report external balances and quotas without session context inputs", async (t) => {
  const dir = mkdtempSync(join(import.meta.dirname, ".billing-endpoints-"));
  const configPath = join(dir, "usage.json");
  const unusedDbPath = join(dir, "unused-opencode.db");
  writeFileSync(
    configPath,
    JSON.stringify({
      autoDiscoverSubscriptions: false,
      providers: [
        { type: "openrouter", name: "OpenRouter", apiKey: "or-test" },
        { type: "deepseek", name: "DeepSeek", apiKey: "ds-test" },
        { type: "claude-oauth", name: "Claude", apiKey: "claude-test" },
        { type: "copilot-oauth", name: "Copilot", apiKey: "copilot-test" },
        {
          type: "custom-json",
          name: "Custom Quota",
          url: "https://example.test/custom-quota",
          apiKey: "custom-test",
          usedPath: "usage.used",
          limitPath: "usage.limit",
        },
      ],
    })
  );

  t.mock.method(globalThis, "fetch", async (input: unknown) => {
    const url = String(input);
    if (debug) console.log("billing-endpoints fetch:", url);
    if (url === "https://openrouter.ai/api/v1/credits") {
      return Response.json({ data: { total_credits: 50, total_usage: 12.5 } });
    }
    if (url === "https://api.deepseek.com/user/balance") {
      return Response.json({ balance_infos: [{ currency: "USD", total_balance: "18.25" }] });
    }
    if (url === "https://api.anthropic.com/api/oauth/usage") {
      return Response.json({
        five_hour: { utilization: 35 },
        seven_day: { utilization: 20 },
        extra_usage: { is_enabled: true, used_credits: 450, monthly_limit: 5000 },
      });
    }
    if (url === "https://api.github.com/copilot_internal/user") {
      return Response.json({
        copilot_plan: "pro",
        quota_snapshots: {
          premium_interactions: {
            unlimited: false,
            entitlement: 300,
            quota_remaining: 210,
            percent_remaining: 70,
          },
        },
      });
    }
    if (url === "https://example.test/custom-quota") {
      return Response.json({ usage: { used: 40, limit: 100 } });
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  });

  try {
    const dashboard = await fetchUsageDashboard({ configPath, dbPath: unusedDbPath, forceRefresh: true });
    assert.equal(dashboard.cards.length, 5);
    assert.equal(dashboard.models, undefined, "non-usage-api endpoints must not fabricate model breakdowns");

    const byName = new Map(dashboard.cards.map((card) => [card.name, card]));
    assert.equal(byName.get("OpenRouter")?.primaryValue, "$37.50");
    assert.equal(byName.get("OpenRouter")?.usedLabel, "$12.50 / $50.00 used");
    assert.equal(byName.get("DeepSeek")?.primaryValue, "USD 18.25");
    assert.equal(byName.get("Claude")?.primaryValue, "65%");
    assert.match(byName.get("Claude")?.extraLabel || "", /Extra: \$4\.50\/\$50/);
    assert.equal(byName.get("Copilot")?.primaryValue, "210");
    assert.equal(byName.get("Copilot")?.usedLabel, "90 / 300 premium requests used");
    assert.equal(byName.get("Custom Quota")?.primaryValue, "60");
    assert.equal(byName.get("Custom Quota")?.usedLabel, "40 / 100 used");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Codex OAuth live endpoint and offline JSONL fallback use only rate-limit snapshots and ignore session tokens", async (t) => {
  const dir = mkdtempSync(join(import.meta.dirname, ".codex-snapshot-"));
  const futureReset = Math.floor(Date.now() / 1000) + 7200;
  writeFileSync(
    join(dir, "rollout-2026-12-05.jsonl"),
    [
      JSON.stringify({
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            total_token_usage: { input_tokens: 10_000, cached_input_tokens: 6_000, output_tokens: 800, total_tokens: 10_800 },
            model_context_window: 200_000,
          },
          rate_limits: {
            primary: { used_percent: 10, resets_at: futureReset },
            secondary: { used_percent: 30, resets_at: futureReset + 86_400 },
            plan_type: "plus",
          },
        },
      }),
      JSON.stringify({
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            total_token_usage: { input_tokens: 22_000, cached_input_tokens: 14_000, output_tokens: 1_200, total_tokens: 23_200 },
            model_context_window: 200_000,
          },
          rate_limits: {
            primary: { used_percent: 18, resets_at: futureReset },
            secondary: { used_percent: 35, resets_at: futureReset + 86_400 },
            plan_type: "plus",
          },
        },
      }),
      JSON.stringify({
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            total_token_usage: { input_tokens: 45_000, cached_input_tokens: 30_000, output_tokens: 2_000, total_tokens: 47_000 },
            last_token_usage: { input_tokens: 4_000, cached_input_tokens: 2_000, output_tokens: 300, total_tokens: 4_300 },
            model_context_window: 200_000,
          },
          rate_limits: {
            primary: { used_percent: 25, resets_at: futureReset },
            secondary: { used_percent: 42, resets_at: futureReset + 86_400 },
            plan_type: "plus",
            credits: { has_credits: true, balance: 12.5 },
          },
        },
      }),
    ].join("\n")
  );

  let live = false;
  t.mock.method(globalThis, "fetch", async (input: unknown) => {
    const url = String(input);
    if (debug) console.log("codex-snapshot fetch:", url, { live });
    assert.equal(url, "https://example.test/backend-api/wham/usage");
    if (!live) throw new Error("Offline");
    return Response.json({
      plan_type: "pro",
      rate_limit: {
        primary_window: { used_percent: 12, reset_after_seconds: 3600 },
        secondary_window: { used_percent: 5, reset_after_seconds: 86_400 },
      },
      credits: { has_credits: false, balance: "0" },
    });
  });

  try {
    const snapshot = await fetchCodexOAuthCard(
      { type: "codex-oauth", name: "Codex", baseUrl: "https://example.test/backend-api", apiKey: "codex-test" },
      undefined,
      dir
    );
    assert.equal(snapshot.primaryValue, "75%", "fallback must use the newest rate_limits snapshot without summing prior events");
    assert.equal(snapshot.pctLeft, 58);
    assert.match(snapshot.usedLabel || "", /^5h: 25% used/);
    assert.match(snapshot.limitLabel || "", /^7d: 42% used/);
    assert.equal(snapshot.extraLabel, "Credits: $12.50");

    live = true;
    const liveCard = await fetchCodexOAuthCard(
      { type: "codex-oauth", name: "Codex", baseUrl: "https://example.test/backend-api", apiKey: "codex-test" },
      undefined,
      dir
    );
    assert.equal(liveCard.primaryValue, "88%");
    assert.equal(liveCard.pctLeft, 88);
    assert.equal(liveCard.plan, "ChatGPT Pro");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
