import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { UsageRpc } from "../src/rpc.ts";
import { server } from "../src/server.ts";
import { fetchUsageDashboard, formatUsageDashboardCli } from "../src/fetch.ts";

test("Usage registers only dashboard with no session, tool, or event hooks", async () => {
  const registrations: string[] = [];
  await server.setup({ rpc: { async register(def: unknown, impl: object) {
    assert.equal(def, UsageRpc);
    registrations.push(...Object.keys(impl));
  } } } as any);
  assert.deepEqual(registrations, ["dashboard"]);
  assert.deepEqual(Object.keys(UsageRpc.methods), ["dashboard"]);
});

test("an isolated empty config needs no session database or Tokens package", async () => {
  const dir = mkdtempSync(join(import.meta.dirname, ".separation-test-"));
  const configPath = join(dir, "usage.json");
  writeFileSync(configPath, "{}");
  try {
    const dashboard = await fetchUsageDashboard({ configPath, forceRefresh: true });
    assert.deepEqual(dashboard.cards, []);
    assert.equal("local30d" in dashboard, false);
    assert.equal("localAllTime" in dashboard, false);
    assert.ok(!formatUsageDashboardCli(dashboard).includes("LOCAL OPENCODE USAGE"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
