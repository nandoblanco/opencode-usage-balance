import type { Plugin } from "@opencode/plugin";
import {
  fetchUsageDashboard,
  POPUP_CACHE_TTL_MS,
  readCachedUsageDashboard,
  type UsageDashboardData,
} from "./fetch.ts";
import { UsageRpc, type UsageDashboardInput } from "./rpc.ts";
export async function executeUsageDashboard(
  input: UsageDashboardInput = {}
): Promise<UsageDashboardData> {
  const force = Boolean(input.forceRefresh);
  if (!force && !input.timeframe) {
    const cached = readCachedUsageDashboard(POPUP_CACHE_TTL_MS);
    if (cached.data && !cached.isStale) {
      return JSON.parse(JSON.stringify(cached.data)) as UsageDashboardData;
    }
  }
  const data = await fetchUsageDashboard({
    forceRefresh: force,
    ttlMs: POPUP_CACHE_TTL_MS,
    timeframe: input.timeframe,
    startDate: input.startDate,
    endDate: input.endDate,
  });
  return JSON.parse(JSON.stringify(data)) as UsageDashboardData;
}

export const server: Plugin.Definition = {
  id: "opencode-usage-balance",
  async setup(ctx) {
    await ctx.rpc.register(UsageRpc, { dashboard: executeUsageDashboard });
  },
};
export default server;
