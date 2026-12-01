import type { JsonSchema } from "@opencode/plugin/rpc";
import type {
  UsageApiModelStatRow,
  MetricBar,
  ProviderCard,
  UsageDashboardData,
  UsageTimeframe,
} from "./fetch.ts";
export type {
  UsageApiModelStatRow,
  MetricBar,
  ProviderCard,
  UsageDashboardData,
  UsageTimeframe,
};
export interface UsageDashboardInput {
  forceRefresh?: boolean;
  timeframe?: UsageTimeframe;
  startDate?: string;
  endDate?: string;
}

const anyObjectSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  additionalProperties: true,
};

const dashboardInputSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  properties: {
    forceRefresh: { type: "boolean" },
    timeframe: { type: "string" },
    startDate: { type: "string" },
    endDate: { type: "string" },
  },
  additionalProperties: false,
} as unknown as JsonSchema.JsonSchema<UsageDashboardInput>;

export const UsageRpc = {
  id: "opencode-usage-balance",
  methods: {
    dashboard: {
      input: dashboardInputSchema,
      output: anyObjectSchema as unknown as JsonSchema.JsonSchema<UsageDashboardData>,
    },
  },
  events: {},
} as const;
