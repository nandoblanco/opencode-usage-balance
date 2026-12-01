import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
export interface MetricBar {
  label: string;
  used: string;
  total: string;
  pct: number;
  reset: string;
  status: "good" | "warn" | "bad" | "neutral";
}

export interface ProviderCard {
  id?: string;
  name: string;
  plan?: string;
  subtitle: string;
  primaryValue?: string;
  primaryLabel?: string;
  pctLeft?: number;
  usedLabel?: string;
  limitLabel?: string;
  extraLabel?: string;
  error?: string;
  stale?: boolean;
  refreshError?: string;
  badge: string;
  badgeStatus: "good" | "warn" | "bad" | "neutral";
  metrics: MetricBar[];
  footer: string;
}

export interface UsageApiModelStatRow {
  provider: string;
  model: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  cacheTokens: number;
  totalTokens: number;
  costLabel: string;
}

export type UsageTimeframe = "today" | "7d" | "30d" | "all" | "range";

interface UsageApiModelResult {
  models: UsageApiModelStatRow[];
  modelErrors: { provider: string; message: string }[];
}

export interface UsageDashboardData {
  updatedAt: string;
  cards: ProviderCard[];
  configPath?: string;
  timeframe?: UsageTimeframe;
  startDate?: string;
  endDate?: string;
  models?: UsageApiModelStatRow[];
  modelErrors?: UsageApiModelResult["modelErrors"];
}
export interface DeclarativeProviderConfig {
  type:
    | "usage-api"
    | "openrouter"
    | "deepseek"
    | "newapi"
    | "custom-json"
    | "claude-oauth"
    | "anthropic-oauth"
    | "codex-oauth"
    | "openai-oauth"
    | "copilot-oauth"
    | "github-copilot";
  name: string;
  subtitle?: string;
  apiKey?: string;
  plan?: "allowance" | "tokens";
  tokenLimit?: number;
  accountId?: string;
  email?: string;
  password?: string;
  baseUrl?: string;
  url?: string;
  method?: "GET" | "POST";
  body?: Record<string, unknown>;
  loginUrl?: string;
  loginBody?: Record<string, unknown>;
  tokenPath?: string;
  headers?: Record<string, string>;
  balancePath?: string;
  usedPath?: string;
  limitPath?: string;
  unit?: string;
  footer?: string;
}

export interface UsageConfigFile {
  autoDiscoverSubscriptions?: boolean;
  providers?: DeclarativeProviderConfig[];
}

export const POPUP_CACHE_TTL_MS = 5 * 60 * 1000;
export const BAR_CACHE_TTL_MS = 60 * 60 * 1000;

export function resolveUsageConfigPath(customPath?: string): string {
  if (customPath) return customPath;
  if (process.env.OPENCODE_USAGE_CONFIG) return process.env.OPENCODE_USAGE_CONFIG;
  return join(homedir(), ".config", "opencode", "usage-providers.json");
}

function resolveCacheDir(): string {
  const dir = join(homedir(), ".local", "share", "opencode");
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return dir;
}

function getCachePaths() {
  const dir = resolveCacheDir();
  return {
    dashboardCache: join(dir, ".usage-cache.json"),
  };
}

export function fmtCompact(n: number): string {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}k`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(2)}k`;
  return String(n);
}

function statusFromPct(pct: number): "good" | "warn" | "bad" {
  if (pct >= 85) return "bad";
  if (pct >= 60) return "warn";
  return "good";
}

function fmtSeconds(s: number): string {
  if (!s || s <= 0) return "now";
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function fmtResetIso(iso?: string): string {
  if (!iso) return "";
  const diffSec = Math.max(0, Math.floor((new Date(iso).getTime() - Date.now()) / 1000));
  return fmtSeconds(diffSec);
}

function statusFromPctLeft(pctLeft: number): "good" | "warn" | "bad" {
  if (pctLeft <= 15) return "bad";
  if (pctLeft <= 40) return "warn";
  return "good";
}

function extractUrlKey(val: string): string {
  return val.includes("key=") ? new URL(val).searchParams.get("key") || val.trim() : val.trim();
}

function collectUsageApiModels(provider: string, list: Array<Record<string, unknown>>): UsageApiModelStatRow[] {
  return (list || []).map((m) => {
    const inputTokens = Number(m.input_tokens || 0);
    const outputTokens = Number(m.output_tokens || 0) + Number(m.thinking_tokens || 0);
    const cacheTokens = Number(m.cache_read_tokens || 0) + Number(m.cache_write_tokens || 0);
    const totalTokens = inputTokens + outputTokens + cacheTokens;
    const credits = Number(m.credits_used ?? m.credit_cost ?? 0);
    const estCost = Number(m.cost_usd ?? m.estimated_cost ?? 0);
    return {
      provider,
      model: String(m.model || "unknown"),
      requests: Number(m.requests || 0),
      inputTokens,
      outputTokens,
      cacheTokens,
      totalTokens,
      costLabel: credits > 0 ? `${credits.toLocaleString("en-US")} cr` : `$${estCost.toFixed(2)}`,
    };
  });
}

async function fetchUsageApiJson(
  rawKey: string,
  base: string,
  filter = "30d",
  startDate?: string,
  endDate?: string
): Promise<any> {
  if (!base) throw new Error("usage-api providers require a url");
  const key = extractUrlKey(rawKey);
  const params = new URLSearchParams({ limit: "1", filter });
  if (filter === "range") {
    if (startDate) params.set("start", startDate);
    if (endDate) params.set("end", endDate);
  }
  const url = `${base.replace(/\/+$/, "")}/${encodeURIComponent(key)}?${params.toString()}`;
  // The account API routinely takes 3-5s and spikes past 8s on the bigger key,
  // killing the card with a timeout even though the key is fine. 20s + 1 retry.
  let lastErr: any;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(20000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

async function fetchUsageApiModelsForTimeframe(
  rawKey: string,
  base: string,
  label: string,
  timeframe: UsageTimeframe,
  startDate?: string,
  endDate?: string
): Promise<UsageApiModelResult> {
  try {
    const data = await fetchUsageApiJson(rawKey, base, timeframe, startDate, endDate);
    if (!Array.isArray(data.modelBreakdown)) throw new Error("API did not return a model breakdown");
    const models = collectUsageApiModels(label, data.modelBreakdown);
    if (timeframe === "today" && Number(data.requestsToday) > 0 && models.length === 0) {
      throw new Error("API reports requests today but returned no model breakdown");
    }
    return { models, modelErrors: [] };
  } catch (error) {
    return { models: [], modelErrors: [{ provider: label, message: error instanceof Error ? error.message : "Connection error" }] };
  }
}

async function fetchUsageApiAllowanceCard(
  apiKey: string,
  base: string,
  label = "Usage 1",
  id = "usage-api-1"
): Promise<{ card: ProviderCard; models: UsageApiModelStatRow[] }> {
  try {
    const data = await fetchUsageApiJson(apiKey, base, "30d");
    const c = data.credits || {};
    const allowance = c.allowance;
    const cadence = String(allowance?.cadence ?? "daily");
    const periodLabel = cadence.charAt(0).toUpperCase() + cadence.slice(1);
    const rem = Number(allowance ? allowance.remaining : c.quotaRemaining ?? c.creditsRemaining ?? 0);
    const limit = Number(allowance ? allowance.periodCredits : c.dailyCredits ?? 0);
    const used = Number(allowance ? allowance.used : c.quotaUsedToday ?? c.creditsUsedToday ?? 0);
    const reset = fmtResetIso(allowance?.nextResetAt);
    const pctLeft = limit > 0 ? Math.max(0, Math.min(100, (rem / limit) * 100)) : 0;
    const pctUsed = limit > 0 ? Math.max(0, Math.min(100, Math.round((used / limit) * 100))) : 0;
    const bonus = Number(c.bonusRemaining || 0);
    const reqToday = Number(data.requestsToday || 0);
    const rawTok24h =
      typeof data.tokens24h === "object" && data.tokens24h !== null
        ? data.tokens24h.total
        : data.tokens24h;
    const tok24h = Number(rawTok24h) || 0;
    const plan = String(c.planName || data.plan || "Pro");

    return {
      card: {
        id,
        name: label,
        plan,
        subtitle: plan,
        primaryValue: rem.toLocaleString("en-US"),
        primaryLabel: `${cadence.toUpperCase()} CREDITS LEFT`,
        pctLeft,
        usedLabel: `${used.toLocaleString("en-US")} / ${limit.toLocaleString("en-US")} used ${cadence === "daily" ? "today" : "this period"}`,
        limitLabel: `+${bonus.toLocaleString("en-US")} bonus credits`,
        extraLabel: `${reset ? `${periodLabel} resets in ${reset} · ` : ""}${reqToday.toLocaleString("en-US")} reqs today · ${fmtCompact(tok24h)} 24h tokens`,
        badge: `${pctLeft.toFixed(1)}% left`,
        badgeStatus: statusFromPctLeft(pctLeft),
        metrics: [
          {
            label: `${periodLabel} Cr`,
            used: used.toLocaleString("en-US"),
            total: limit.toLocaleString("en-US"),
            pct: pctUsed,
            reset: reset || cadence,
            status: statusFromPctLeft(pctLeft),
          },
        ],
        footer: `${reset ? `${periodLabel} resets in ${reset} · ` : ""}+${bonus.toLocaleString("en-US")} bonus · ${reqToday.toLocaleString("en-US")} reqs today · ${fmtCompact(tok24h)} 24h tokens`,
      },
      models: collectUsageApiModels(label, data.modelBreakdown || []),
    };
  } catch (e: any) {
    const err = e?.message || "Connection error";
    return {
      card: {
        id,
        name: label,
        plan: "Offline",
        subtitle: "Offline",
        primaryValue: "ERR",
        primaryLabel: "UNAVAILABLE",
        pctLeft: 0,
        usedLabel: err,
        limitLabel: "",
        extraLabel: "",
        error: err,
        badge: "Offline",
        badgeStatus: "bad",
        metrics: [],
        footer: err,
      },
      models: [],
    };
  }
}

async function fetchUsageApiTokenCard(
  apiKey: string,
  base: string,
  label = "Usage 2",
  tokenLimit = 1_000_000_000,
  id = "usage-api-2"
): Promise<{ card: ProviderCard; models: UsageApiModelStatRow[] }> {
  try {
    const data = await fetchUsageApiJson(apiKey, base, "all");
    const models = collectUsageApiModels(label, data.modelBreakdown || []);
    const usedAll = Number(
      data.allTimeTokens?.total ?? models.reduce((sum, m) => sum + m.totalTokens, 0)
    );
    const limit = tokenLimit;
    const rem = Math.max(0, limit - usedAll);
    const pctLeft = Math.max(0, Math.min(100, (rem / limit) * 100));
    const pctUsed = Math.max(0, Math.min(100, Math.round((usedAll / limit) * 100)));
    const root = data.rootUsage;
    const exp = root?.expiresAt ? String(root.expiresAt).slice(0, 10) : "";
    const reqAll = Number(data.requestCount ?? data.windowStats?.requests ?? 0);
    const reqToday = Number(data.requestsToday || 0);

    return {
      card: {
        id,
        name: label,
        plan: "Token Quota",
        subtitle: "Token Quota",
        primaryValue: fmtCompact(rem),
        primaryLabel: "TOKENS LEFT",
        pctLeft,
        usedLabel: `${fmtCompact(usedAll)} / ${fmtCompact(limit)} used`,
        limitLabel: `${fmtCompact(usedAll)} used (all-time)`,
        extraLabel: `${exp ? `exp ${exp} · ` : ""}${reqAll.toLocaleString("en-US")} total reqs (${reqToday.toLocaleString("en-US")} today)`,
        badge: `${pctLeft.toFixed(1)}% left`,
        badgeStatus: statusFromPctLeft(pctLeft),
        metrics: [
          {
            label: "All-Time",
            used: fmtCompact(usedAll),
            total: fmtCompact(limit),
            pct: pctUsed,
            reset: exp ? `exp ${exp}` : "quota",
            status: statusFromPctLeft(pctLeft),
          },
        ],
        footer: `${exp ? `exp ${exp} · ` : ""}${reqAll.toLocaleString("en-US")} total reqs (${reqToday.toLocaleString("en-US")} today)`,
      },
      models,
    };
  } catch (e: any) {
    const err = e?.message || "Connection error";
    return {
      card: {
        id,
        name: label,
        plan: "Offline",
        subtitle: "Offline",
        primaryValue: "ERR",
        primaryLabel: "UNAVAILABLE",
        pctLeft: 0,
        usedLabel: err,
        limitLabel: "",
        extraLabel: "",
        error: err,
        badge: "Offline",
        badgeStatus: "bad",
        metrics: [],
        footer: err,
      },
      models: [],
    };
  }
}

async function fetchOpenRouterCard(cfg: DeclarativeProviderConfig): Promise<ProviderCard> {
  const label = cfg.name || "OpenRouter";
  const subtitle = cfg.subtitle || "OpenRouter API";
  try {
    const res = await fetch("https://openrouter.ai/api/v1/credits", {
      headers: { Authorization: `Bearer ${cfg.apiKey || ""}` },
      signal: AbortSignal.timeout(8000),
    });
    const body = (await res.json()) as any;
    if (!res.ok || !body?.data) {
      const err = body?.error?.message || `HTTP ${res.status}`;
      return {
        name: label,
        plan: "Offline",
        subtitle,
        primaryValue: "ERR",
        primaryLabel: "UNAVAILABLE",
        pctLeft: 0,
        usedLabel: err,
        limitLabel: "",
        extraLabel: "",
        error: err,
        badge: `HTTP ${res.status}`,
        badgeStatus: "bad",
        metrics: [],
        footer: err,
      };
    }
    const totalCredits = Number(body.data.total_credits || 0);
    const totalUsage = Number(body.data.total_usage || 0);
    const remaining = Math.max(0, totalCredits - totalUsage);
    const pctUsed = totalCredits > 0 ? Math.min(100, Math.round((totalUsage / totalCredits) * 100)) : 0;
    const pctLeft = totalCredits > 0 ? Math.max(0, Math.min(100, (remaining / totalCredits) * 100)) : 100;

    return {
      name: label,
      plan: subtitle,
      subtitle,
      primaryValue: `$${remaining.toFixed(2)}`,
      primaryLabel: "CREDITS LEFT",
      pctLeft,
      usedLabel: `$${totalUsage.toFixed(2)} / $${totalCredits.toFixed(2)} used`,
      limitLabel: "Prepaid Credits",
      extraLabel: cfg.footer || `Remaining balance: $${remaining.toFixed(2)}`,
      badge: `$${remaining.toFixed(2)} left`,
      badgeStatus: statusFromPctLeft(pctLeft),
      metrics: [
        {
          label: "Credits",
          used: `$${totalUsage.toFixed(2)}`,
          total: `$${totalCredits.toFixed(2)}`,
          pct: pctUsed,
          reset: "prepaid",
          status: statusFromPctLeft(pctLeft),
        },
      ],
      footer: cfg.footer || `Remaining balance: $${remaining.toFixed(2)}`,
    };
  } catch (e: any) {
    const err = e?.message || "Connection error";
    return {
      name: label,
      plan: "Offline",
      subtitle,
      primaryValue: "ERR",
      primaryLabel: "UNAVAILABLE",
      pctLeft: 0,
      usedLabel: err,
      limitLabel: "",
      extraLabel: "",
      error: err,
      badge: "Offline",
      badgeStatus: "bad",
      metrics: [],
      footer: err,
    };
  }
}

async function fetchDeepSeekCard(cfg: DeclarativeProviderConfig): Promise<ProviderCard> {
  const label = cfg.name || "DeepSeek";
  const subtitle = cfg.subtitle || "DeepSeek API";
  try {
    const res = await fetch("https://api.deepseek.com/user/balance", {
      headers: { Authorization: `Bearer ${cfg.apiKey || ""}` },
      signal: AbortSignal.timeout(8000),
    });
    const body = (await res.json()) as any;
    if (!res.ok) {
      const err = `HTTP ${res.status}`;
      return {
        name: label,
        plan: "Offline",
        subtitle,
        primaryValue: "ERR",
        primaryLabel: "UNAVAILABLE",
        pctLeft: 0,
        usedLabel: err,
        limitLabel: "",
        extraLabel: "",
        error: err,
        badge: err,
        badgeStatus: "bad",
        metrics: [],
        footer: "Failed to fetch DeepSeek balance",
      };
    }
    const info = body?.balance_infos?.[0] || {};
    const bal = Number.parseFloat(info.total_balance || "0");
    const currency = info.currency || "USD";
    const pctLeft = bal > 5 ? 100 : bal > 1 ? 40 : 10;
    const status = bal > 1 ? "good" : bal > 0 ? "warn" : "bad";
    return {
      name: label,
      plan: subtitle,
      subtitle,
      primaryValue: `${currency} ${bal.toFixed(2)}`,
      primaryLabel: "AVAILABLE BALANCE",
      pctLeft,
      usedLabel: `${currency} ${bal.toFixed(2)} balance remaining`,
      limitLabel: "Pay-As-You-Go",
      extraLabel: cfg.footer || `Available balance: ${currency} ${bal.toFixed(2)}`,
      badge: `${currency} ${bal.toFixed(2)}`,
      badgeStatus: status,
      metrics: [],
      footer: cfg.footer || `Available balance: ${currency} ${bal.toFixed(2)}`,
    };
  } catch (e: any) {
    const err = e?.message || "Connection error";
    return {
      name: label,
      plan: "Offline",
      subtitle,
      primaryValue: "ERR",
      primaryLabel: "UNAVAILABLE",
      pctLeft: 0,
      usedLabel: err,
      limitLabel: "",
      extraLabel: "",
      error: err,
      badge: "Offline",
      badgeStatus: "bad",
      metrics: [],
      footer: err,
    };
  }
}

function getByDotPath(obj: any, path?: string): any {
  if (!obj || !path) return undefined;
  return path.split(".").reduce((acc, part) => (acc != null ? acc[part] : undefined), obj);
}

async function fetchCustomJsonCard(cfg: DeclarativeProviderConfig): Promise<ProviderCard> {
  const label = cfg.name || "Custom Provider";
  const subtitle = cfg.subtitle || cfg.url || "";
  try {
    const headers: Record<string, string> = {
      Accept: "application/json",
      ...(cfg.headers || {}),
    };
    if (cfg.apiKey && !headers.Authorization) {
      headers.Authorization = `Bearer ${cfg.apiKey}`;
    }

    // Optional Step 1: Login endpoint (exchanges email/password for a bearer token or session cookie)
    if (cfg.loginUrl) {
      const loginPayload = cfg.loginBody || { email: cfg.email, password: cfg.password };
      const loginRes = await fetch(cfg.loginUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(loginPayload),
        signal: AbortSignal.timeout(8000),
      });
      const loginData = await loginRes.json().catch(() => ({}));
      if (!loginRes.ok) {
        throw new Error((loginData as any)?.error || `Login HTTP ${loginRes.status}`);
      }
      const token = getByDotPath(loginData, cfg.tokenPath || "token") ?? getByDotPath(loginData, "data.token");
      if (token && !headers.Authorization) {
        headers.Authorization = `Bearer ${String(token)}`;
      }
      const cookie = loginRes.headers.get("set-cookie");
      if (cookie && !headers.Cookie) {
        headers.Cookie = cookie.split(";")[0];
      }
    }

    // Step 2: Fetch usage/balance endpoint (supports GET or POST with email/password or custom body)
    const hasCredentialsBody = Boolean(!cfg.loginUrl && (cfg.body || (cfg.email && cfg.password)));
    const method = cfg.method || (hasCredentialsBody ? "POST" : "GET");
    const reqInit: RequestInit = {
      method,
      headers,
      signal: AbortSignal.timeout(8000),
    };
    if (method === "POST") {
      headers["Content-Type"] = headers["Content-Type"] || "application/json";
      reqInit.body = JSON.stringify(cfg.body || { email: cfg.email, password: cfg.password });
    }

    const res = await fetch(cfg.url || cfg.baseUrl || "", reqInit);
    const body = await res.json();
    if (!res.ok) {
      const err = (body as any)?.error || `HTTP ${res.status}`;
      return {
        name: label,
        plan: "Offline",
        subtitle,
        primaryValue: "ERR",
        primaryLabel: "UNAVAILABLE",
        pctLeft: 0,
        usedLabel: err,
        limitLabel: "",
        extraLabel: "",
        error: err,
        badge: err,
        badgeStatus: "bad",
        metrics: [],
        footer: "Custom provider request failed",
      };
    }

    const unit = cfg.unit || "";
    const fmtVal = (v: number) => (unit === "$" ? `$${v.toFixed(2)}` : fmtCompact(v));

    // Balance-only mode (like AnnexAPI's user.credit) when balancePath is set and no limitPath is given
    if (cfg.balancePath && !cfg.limitPath) {
      const bal = Number(getByDotPath(body, cfg.balancePath) || 0);
      const pctLeft = bal > 5 ? 100 : bal > 1 ? 40 : 10;
      const status = bal > 5 ? "good" : bal > 1 ? "warn" : "bad";
      return {
        name: label,
        plan: subtitle || "Pay-As-You-Go",
        subtitle,
        primaryValue: fmtVal(bal),
        primaryLabel: unit === "$" ? "AVAILABLE CREDIT" : "AVAILABLE BALANCE",
        pctLeft,
        usedLabel: `${fmtVal(bal)} balance remaining`,
        limitLabel: subtitle || "Pre-paid Balance",
        extraLabel: cfg.footer || cfg.email || `${fmtVal(bal)} remaining`,
        badge: fmtVal(bal),
        badgeStatus: status,
        metrics: [
          {
            label: "Balance",
            used: fmtVal(bal),
            total: "Pre-paid",
            pct: pctLeft,
            reset: "ACTIVE",
            status,
          },
        ],
        footer: cfg.footer || `${fmtVal(bal)} balance remaining`,
      };
    }

    const used = Number(getByDotPath(body, cfg.usedPath || "used") || 0);
    const limit = Number(getByDotPath(body, cfg.limitPath || "limit") || 0);
    const rem = cfg.balancePath
      ? Number(getByDotPath(body, cfg.balancePath) || 0)
      : Math.max(0, limit - used);
    const pct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
    const pctLeft = limit > 0 ? Math.max(0, Math.min(100, (rem / limit) * 100)) : 100;

    return {
      name: label,
      plan: subtitle || "Custom Quota",
      subtitle,
      primaryValue: fmtVal(rem),
      primaryLabel: unit === "$" ? "BALANCE LEFT" : "QUOTA LEFT",
      pctLeft,
      usedLabel: `${fmtVal(used)} / ${fmtVal(limit)} used`,
      limitLabel: `${pctLeft.toFixed(1)}% remaining`,
      extraLabel: cfg.footer || `${pct}% of quota used`,
      badge: `${pctLeft.toFixed(1)}% left`,
      badgeStatus: statusFromPctLeft(pctLeft),
      metrics: [
        {
          label: "Quota",
          used: fmtVal(used),
          total: fmtVal(limit),
          pct,
          reset: "",
          status: statusFromPctLeft(pctLeft),
        },
      ],
      footer: cfg.footer || `${pct}% of quota used`,
    };
  } catch (e: any) {
    const err = e?.message || "Connection error";
    return {
      name: label,
      plan: "Offline",
      subtitle,
      primaryValue: "ERR",
      primaryLabel: "UNAVAILABLE",
      pctLeft: 0,
      usedLabel: err,
      limitLabel: "",
      extraLabel: "",
      error: err,
      badge: "Offline",
      badgeStatus: "bad",
      metrics: [],
      footer: err,
    };
  }
}

export interface SubscriptionCredentials {
  claude?: {
    accessToken: string;
    plan?: string;
    source: string;
  };
  codex?: {
    accessToken: string;
    accountId?: string;
    plan?: string;
    source: string;
  };
  copilot?: {
    accessToken: string;
    source: string;
  };
}

function decodeJwtPayload(token?: string): any {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length < 2) return null;
  try {
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const json = Buffer.from(b64, "base64").toString("utf8");
    return JSON.parse(json);
  } catch {
    return null;
  }
}

export function resolveSubscriptionCredentials(options?: {
  authPath?: string;
  claudeCredentialsPath?: string;
  codexAuthPath?: string;
}): SubscriptionCredentials {
  const result: SubscriptionCredentials = {};

  // 1. OpenCode ~/.local/share/opencode/auth.json
  const authPath =
    options?.authPath ??
    process.env.OPENCODE_AUTH_PATH ??
    join(homedir(), ".local", "share", "opencode", "auth.json");
  if (authPath && existsSync(authPath)) {
    try {
      const auth = JSON.parse(readFileSync(authPath, "utf8")) as Record<string, any>;
      const anth = auth.anthropic || auth.claude || auth["claude-pro"] || auth["claude-max"];
      if (anth && anth.type === "oauth" && typeof anth.access === "string" && anth.access) {
        result.claude = {
          accessToken: anth.access,
          plan: anth.plan || anth.subscriptionType || undefined,
          source: "OpenCode OAuth",
        };
      }
      const oai = auth.openai || auth.codex || auth.chatgpt;
      if (oai && oai.type === "oauth" && typeof oai.access === "string" && oai.access) {
        const jwt = decodeJwtPayload(oai.idToken || oai.access);
        const jwtPlan = jwt?.["https://api.openai.com/auth"]?.chatgpt_plan_type;
        const jwtAcc = jwt?.["https://api.openai.com/auth"]?.chatgpt_account_id;
        result.codex = {
          accessToken: oai.access,
          accountId: oai.accountId || oai.account_id || jwtAcc || undefined,
          plan: oai.plan || jwtPlan || undefined,
          source: "OpenCode OAuth",
        };
      }
      const cop = auth["github-copilot"] || auth["github-copilot-enterprise"] || auth.copilot;
      if (cop && cop.type === "oauth" && typeof cop.access === "string" && cop.access) {
        result.copilot = {
          accessToken: cop.access,
          source: "OpenCode OAuth",
        };
      }
    } catch {}
  }

  // 2. Claude Code CLI ~/.claude/.credentials.json
  if (!result.claude) {
    const claudeCredPath =
      options?.claudeCredentialsPath ??
      process.env.CLAUDE_CREDENTIALS_PATH ??
      join(homedir(), ".claude", ".credentials.json");
    if (claudeCredPath && existsSync(claudeCredPath)) {
      try {
        const raw = JSON.parse(readFileSync(claudeCredPath, "utf8")) as any;
        const oauth = raw?.claudeAiOauth || raw?.oauth || raw;
        const token = oauth?.accessToken || oauth?.access_token || oauth?.access;
        if (typeof token === "string" && token) {
          result.claude = {
            accessToken: token,
            plan: oauth?.subscriptionType || oauth?.plan || undefined,
            source: "Claude Code CLI",
          };
        }
      } catch {}
    }
  }

  // 3. Codex CLI ~/.codex/auth.json
  if (!result.codex) {
    const codexHome = process.env.CODEX_HOME || join(homedir(), ".codex");
    const codexAuthPath =
      options?.codexAuthPath ?? process.env.CODEX_AUTH_PATH ?? join(codexHome, "auth.json");
    if (codexAuthPath && existsSync(codexAuthPath)) {
      try {
        const raw = JSON.parse(readFileSync(codexAuthPath, "utf8")) as any;
        const tokens = raw?.tokens || raw;
        const token = tokens?.access_token || tokens?.accessToken || tokens?.access;
        if (typeof token === "string" && token) {
          const jwt = decodeJwtPayload(tokens?.id_token || token);
          const jwtPlan = jwt?.["https://api.openai.com/auth"]?.chatgpt_plan_type;
          const jwtAcc = jwt?.["https://api.openai.com/auth"]?.chatgpt_account_id;
          result.codex = {
            accessToken: token,
            accountId: tokens?.account_id || tokens?.accountId || jwtAcc || undefined,
            plan: jwtPlan || undefined,
            source: "Codex CLI",
          };
        }
      } catch {}
    }
  }

  return result;
}

function formatPlanName(kind: "claude" | "codex", rawPlan?: string): string {
  const clean = (rawPlan || "").trim().toLowerCase();
  if (kind === "claude") {
    if (clean.includes("max")) return "Claude Max";
    if (clean.includes("pro")) return "Claude Pro";
    if (clean.includes("team")) return "Claude Team";
    if (clean.includes("enterprise")) return "Claude Enterprise";
    return rawPlan ? `Claude (${rawPlan})` : "Claude Pro/Max";
  }
  if (clean === "pro") return "ChatGPT Pro";
  if (clean === "prolite") return "ChatGPT Pro Lite";
  if (clean === "plus") return "ChatGPT Plus";
  if (clean === "team") return "ChatGPT Team";
  if (clean === "business" || clean === "enterprise") return "ChatGPT Business";
  if (clean === "edu") return "ChatGPT Edu";
  if (clean === "go") return "ChatGPT Go";
  if (clean === "free") return "ChatGPT Free";
  return rawPlan ? `ChatGPT (${rawPlan})` : "ChatGPT Plus/Pro";
}

function fmtResetUnixSec(unixSec?: number | null, afterSec?: number | null): string {
  if (typeof afterSec === "number" && afterSec > 0) {
    return fmtResetIso(new Date(Date.now() + afterSec * 1000).toISOString());
  }
  if (typeof unixSec === "number" && unixSec > 0) {
    const ms = unixSec > 10_000_000_000 ? unixSec : unixSec * 1000;
    return fmtResetIso(new Date(ms).toISOString());
  }
  return "";
}

function readLatestCodexRateLimitsFromDisk(codexDir?: string): any | null {
  try {
    const dir = codexDir ?? (process.env.CODEX_HOME ? join(process.env.CODEX_HOME, "sessions") : undefined) ?? join(homedir(), ".codex", "sessions");
    const refs: { filePath: string; time_updated: number }[] = [];
    const dirs = [dir];
    while (dirs.length) {
      const current = dirs.pop()!;
      if (!existsSync(current)) continue;
      for (const entry of readdirSync(current, { withFileTypes: true })) {
        const filePath = join(current, entry.name);
        if (entry.isDirectory()) dirs.push(filePath);
        else if (entry.name.endsWith(".jsonl")) refs.push({ filePath, time_updated: statSync(filePath).mtimeMs });
      }
    }
    if (refs.length === 0) return null;
    refs.sort((a, b) => b.time_updated - a.time_updated);
    for (const ref of refs.slice(0, 5)) {
      const raw = readFileSync(ref.filePath, "utf8");
      const lines = raw.split(/\r?\n/);
      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i].trim();
        if (!line || !line.includes("rate_limits")) continue;
        try {
          const obj = JSON.parse(line);
          const rl = obj?.payload?.rate_limits;
          if (rl && (rl.primary || rl.secondary)) {
            return rl;
          }
        } catch {}
      }
    }
  } catch {}
  return null;
}

export async function fetchClaudeOAuthCard(
  cfg: DeclarativeProviderConfig,
  cred?: { accessToken: string; plan?: string; source?: string }
): Promise<ProviderCard> {
  const token = cfg.apiKey || cred?.accessToken || "";
  const label = cfg.name || "Claude";
  const planTitle = cfg.subtitle || formatPlanName("claude", cred?.plan);
  const baseUrl = (
    cfg.baseUrl ||
    cfg.url ||
    process.env.CLAUDE_CODE_CUSTOM_OAUTH_URL ||
    "https://api.anthropic.com"
  ).replace(/\/+$/, "");
  const endpoint = baseUrl.endsWith("/api/oauth/usage")
    ? baseUrl
    : `${baseUrl}/api/oauth/usage`;

  try {
    const res = await fetch(endpoint, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        "anthropic-beta": "oauth-2025-04-20",
        Accept: "application/json",
        "Content-Type": "application/json",
        "User-Agent": "claude-cli/2.1.0 (external, cli)",
        ...(cfg.headers || {}),
      },
      signal: AbortSignal.timeout(8000),
    });
    const data = (await res.json().catch(() => ({}))) as any;
    if (!res.ok) {
      const err = data?.error?.message || data?.message || `HTTP ${res.status}`;
      return {
        id: "claude-oauth",
        name: label,
        plan: planTitle,
        subtitle: planTitle,
        primaryValue: "ERR",
        primaryLabel: "UNAVAILABLE",
        pctLeft: 0,
        usedLabel: err,
        limitLabel: cred?.source || "OAuth",
        extraLabel: "",
        error: err,
        badge: err,
        badgeStatus: "warn",
        metrics: [],
        footer: `${planTitle} (${err})`,
      };
    }

    const fiveUsed = Math.max(0, Math.min(100, Number(data?.five_hour?.utilization ?? 0)));
    const fiveLeft = Math.max(0, 100 - fiveUsed);
    const fiveReset = fmtResetIso(data?.five_hour?.resets_at);

    const sevenUsed = Math.max(0, Math.min(100, Number(data?.seven_day?.utilization ?? 0)));
    const sevenLeft = Math.max(0, 100 - sevenUsed);
    const sevenReset = fmtResetIso(data?.seven_day?.resets_at);

    const hasSeven = data?.seven_day != null && typeof data.seven_day.utilization === "number";
    const pctLeft = hasSeven ? Math.min(fiveLeft, sevenLeft) : fiveLeft;

    const metrics: MetricBar[] = [
      {
        label: "5h Window",
        used: `${Math.round(fiveUsed)}%`,
        total: "100%",
        pct: Math.round(fiveUsed),
        reset: fiveReset || "5h",
        status: statusFromPctLeft(fiveLeft),
      },
    ];
    if (hasSeven) {
      metrics.push({
        label: "7d Weekly",
        used: `${Math.round(sevenUsed)}%`,
        total: "100%",
        pct: Math.round(sevenUsed),
        reset: sevenReset || "7d",
        status: statusFromPctLeft(sevenLeft),
      });
    }

    const extraParts: string[] = [];
    if (data?.seven_day_sonnet && typeof data.seven_day_sonnet.utilization === "number") {
      const sUsed = Math.round(Number(data.seven_day_sonnet.utilization));
      extraParts.push(`Sonnet 7d: ${sUsed}%`);
      metrics.push({
        label: "Sonnet 7d",
        used: `${sUsed}%`,
        total: "100%",
        pct: sUsed,
        reset: fmtResetIso(data.seven_day_sonnet.resets_at) || "7d",
        status: statusFromPctLeft(100 - sUsed),
      });
    }
    if (data?.seven_day_opus && typeof data.seven_day_opus.utilization === "number") {
      const oUsed = Math.round(Number(data.seven_day_opus.utilization));
      extraParts.push(`Opus 7d: ${oUsed}%`);
      metrics.push({
        label: "Opus 7d",
        used: `${oUsed}%`,
        total: "100%",
        pct: oUsed,
        reset: fmtResetIso(data.seven_day_opus.resets_at) || "7d",
        status: statusFromPctLeft(100 - oUsed),
      });
    }
    if (data?.extra_usage?.is_enabled && typeof data.extra_usage.used_credits === "number") {
      const usedUsd = Number(data.extra_usage.used_credits) / 100;
      const limUsd = Number(data.extra_usage.monthly_limit || 0) / 100;
      extraParts.push(
        limUsd > 0
          ? `Extra: $${usedUsd.toFixed(2)}/$${limUsd.toFixed(0)}`
          : `Extra: $${usedUsd.toFixed(2)}`
      );
    }

    const usedLabel = `5h: ${Math.round(fiveUsed)}% used${fiveReset ? ` (rst ${fiveReset})` : ""}`;
    const limitLabel = hasSeven
      ? `7d: ${Math.round(sevenUsed)}% used${sevenReset ? ` (rst ${sevenReset})` : ""}`
      : cred?.source || "OAuth Subscription";
    const extraLabel =
      cfg.footer ||
      (extraParts.length > 0
        ? extraParts.join("  ·  ")
        : `${planTitle} (${cred?.source || "OAuth"})`);

    return {
      id: "claude-oauth",
      name: label,
      plan: planTitle,
      subtitle: planTitle,
      primaryValue: `${Math.round(fiveLeft)}%`,
      primaryLabel: `5H WINDOW LEFT${fiveReset ? ` (RST ${fiveReset.toUpperCase()})` : ""}`,
      pctLeft,
      usedLabel,
      limitLabel,
      extraLabel,
      badge: `${Math.round(fiveLeft)}% 5h · ${Math.round(sevenLeft)}% 7d left`,
      badgeStatus: statusFromPctLeft(pctLeft),
      metrics,
      footer: `${usedLabel} · ${limitLabel}${extraParts.length > 0 ? ` · ${extraParts.join(" · ")}` : ""}`,
    };
  } catch (e: any) {
    const err = e?.message || "Connection error";
    return {
      id: "claude-oauth",
      name: label,
      plan: planTitle,
      subtitle: planTitle,
      primaryValue: "ERR",
      primaryLabel: "UNAVAILABLE",
      pctLeft: 0,
      usedLabel: err,
      limitLabel: "",
      extraLabel: "",
      error: err,
      badge: "Offline",
      badgeStatus: "warn",
      metrics: [],
      footer: err,
    };
  }
}

export async function fetchCodexOAuthCard(
  cfg: DeclarativeProviderConfig,
  cred?: { accessToken: string; accountId?: string; plan?: string; source?: string },
  codexDir?: string
): Promise<ProviderCard> {
  const token = cfg.apiKey || cred?.accessToken || "";
  const accountId = cfg.accountId || cred?.accountId;
  const label = cfg.name || "Codex";
  const baseUrl = (cfg.baseUrl || cfg.url || "https://chatgpt.com/backend-api").replace(/\/+$/, "");
  const endpoint = baseUrl.endsWith("/wham/usage")
    ? baseUrl
    : baseUrl.endsWith("/codex/usage")
      ? baseUrl
      : `${baseUrl}/wham/usage`;

  const buildFromWindows = (
    primary: { used_percent: number; reset_at?: number | null; reset_after_seconds?: number | null },
    secondary: { used_percent: number; reset_at?: number | null; reset_after_seconds?: number | null } | null | undefined,
    rawPlan?: string,
    creditsInfo?: { has_credits?: boolean; balance?: string | number | null },
    sourceLabel?: string
  ): ProviderCard => {
    const planTitle = cfg.subtitle || formatPlanName("codex", rawPlan || cred?.plan);
    const fiveUsed = Math.max(0, Math.min(100, Number(primary?.used_percent ?? 0)));
    const fiveLeft = Math.max(0, 100 - fiveUsed);
    const fiveReset = fmtResetUnixSec(primary?.reset_at, primary?.reset_after_seconds);

    const hasSeven = secondary != null && typeof secondary.used_percent === "number";
    const sevenUsed = hasSeven ? Math.max(0, Math.min(100, Number(secondary!.used_percent ?? 0))) : 0;
    const sevenLeft = Math.max(0, 100 - sevenUsed);
    const sevenReset = hasSeven
      ? fmtResetUnixSec(secondary!.reset_at, secondary!.reset_after_seconds)
      : "";

    const pctLeft = hasSeven ? Math.min(fiveLeft, sevenLeft) : fiveLeft;
    const metrics: MetricBar[] = [
      {
        label: "5h Window",
        used: `${Math.round(fiveUsed)}%`,
        total: "100%",
        pct: Math.round(fiveUsed),
        reset: fiveReset || "5h",
        status: statusFromPctLeft(fiveLeft),
      },
    ];
    if (hasSeven) {
      metrics.push({
        label: "7d Weekly",
        used: `${Math.round(sevenUsed)}%`,
        total: "100%",
        pct: Math.round(sevenUsed),
        reset: sevenReset || "7d",
        status: statusFromPctLeft(sevenLeft),
      });
    }

    const usedLabel = `5h: ${Math.round(fiveUsed)}% used${fiveReset ? ` (rst ${fiveReset})` : ""}`;
    const limitLabel = hasSeven
      ? `7d: ${Math.round(sevenUsed)}% used${sevenReset ? ` (rst ${sevenReset})` : ""}`
      : sourceLabel || cred?.source || "OAuth";
    const creditBal =
      creditsInfo?.balance != null && Number(creditsInfo.balance) > 0
        ? `Credits: $${Number(creditsInfo.balance).toFixed(2)}`
        : "";
    const extraLabel =
      cfg.footer || creditBal || `${planTitle} (${sourceLabel || cred?.source || "OAuth"})`;

    return {
      id: "codex-oauth",
      name: label,
      plan: planTitle,
      subtitle: planTitle,
      primaryValue: `${Math.round(fiveLeft)}%`,
      primaryLabel: `5H WINDOW LEFT${fiveReset ? ` (RST ${fiveReset.toUpperCase()})` : ""}`,
      pctLeft,
      usedLabel,
      limitLabel,
      extraLabel,
      badge: hasSeven
        ? `${Math.round(fiveLeft)}% 5h · ${Math.round(sevenLeft)}% 7d left`
        : `${Math.round(fiveLeft)}% 5h left`,
      badgeStatus: statusFromPctLeft(pctLeft),
      metrics,
      footer: `${usedLabel} · ${limitLabel}`,
    };
  };

  try {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      "User-Agent": "codex-cli",
      ...(cfg.headers || {}),
    };
    if (accountId && !headers["ChatGPT-Account-Id"]) {
      headers["ChatGPT-Account-Id"] = accountId;
    }

    const res = await fetch(endpoint, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(8000),
    });
    const data = (await res.json().catch(() => ({}))) as any;
    if (res.ok && data?.rate_limit?.primary_window) {
      return buildFromWindows(
        data.rate_limit.primary_window,
        data.rate_limit.secondary_window,
        data.plan_type,
        data.credits,
        cred?.source
      );
    }

    // Fallback to latest local Codex session rate_limits snapshot if offline or token expired
    const diskRl = readLatestCodexRateLimitsFromDisk(codexDir);
    if (diskRl?.primary) {
      return buildFromWindows(
        {
          used_percent: diskRl.primary.used_percent,
          reset_at: diskRl.primary.resets_at,
        },
        diskRl.secondary
          ? {
              used_percent: diskRl.secondary.used_percent,
              reset_at: diskRl.secondary.resets_at,
            }
          : null,
        diskRl.plan_type,
        diskRl.credits,
        "Codex Log Snapshot"
      );
    }

    const err = data?.detail || data?.error?.message || `HTTP ${res.status}`;
    const planTitle = cfg.subtitle || formatPlanName("codex", cred?.plan);
    return {
      id: "codex-oauth",
      name: label,
      plan: planTitle,
      subtitle: planTitle,
      primaryValue: "ERR",
      primaryLabel: "UNAVAILABLE",
      pctLeft: 0,
      usedLabel: err,
      limitLabel: cred?.source || "OAuth",
      extraLabel: "",
      error: err,
      badge: err,
      badgeStatus: "warn",
      metrics: [],
      footer: `${planTitle} (${err})`,
    };
  } catch (e: any) {
    const diskRl = readLatestCodexRateLimitsFromDisk(codexDir);
    if (diskRl?.primary) {
      return buildFromWindows(
        {
          used_percent: diskRl.primary.used_percent,
          reset_at: diskRl.primary.resets_at,
        },
        diskRl.secondary
          ? {
              used_percent: diskRl.secondary.used_percent,
              reset_at: diskRl.secondary.resets_at,
            }
          : null,
        diskRl.plan_type,
        diskRl.credits,
        "Codex Log Snapshot"
      );
    }
    const err = e?.message || "Connection error";
    const planTitle = cfg.subtitle || formatPlanName("codex", cred?.plan);
    return {
      id: "codex-oauth",
      name: label,
      plan: planTitle,
      subtitle: planTitle,
      primaryValue: "ERR",
      primaryLabel: "UNAVAILABLE",
      pctLeft: 0,
      usedLabel: err,
      limitLabel: "",
      extraLabel: "",
      error: err,
      badge: "Offline",
      badgeStatus: "warn",
      metrics: [],
      footer: err,
    };
  }
}

export async function fetchCopilotOAuthCard(
  cfg: DeclarativeProviderConfig,
  cred?: { accessToken: string; source?: string }
): Promise<ProviderCard> {
  const token = cfg.apiKey || cred?.accessToken || "";
  const label = cfg.name || "Copilot";
  const endpoint = (cfg.baseUrl || cfg.url || "https://api.github.com/copilot_internal/user").replace(
    /\/+$/,
    ""
  );

  try {
    const res = await fetch(endpoint, {
      method: "GET",
      headers: {
        Authorization: `token ${token}`,
        Accept: "application/vnd.github+json",
        "Editor-Version": "vscode/1.99.0",
        "Editor-Plugin-Version": "copilot-chat/0.26.7",
        "User-Agent": "GitHubCopilotChat/0.26.7",
        ...(cfg.headers || {}),
      },
      signal: AbortSignal.timeout(8000),
    });
    const data = (await res.json().catch(() => ({}))) as any;
    const planTitle = cfg.subtitle || (data?.copilot_plan ? `Copilot ${data.copilot_plan}` : "GitHub Copilot");
    if (!res.ok) {
      const err = data?.message || `HTTP ${res.status}`;
      return {
        id: "copilot-oauth",
        name: label,
        plan: planTitle,
        subtitle: planTitle,
        primaryValue: "ERR",
        primaryLabel: "UNAVAILABLE",
        pctLeft: 0,
        usedLabel: err,
        limitLabel: "",
        extraLabel: "",
        error: err,
        badge: err,
        badgeStatus: "warn",
        metrics: [],
        footer: err,
      };
    }

    const prem = data?.quota_snapshots?.premium_interactions;
    const resetStr = fmtResetIso(data?.quota_reset_date_utc || data?.quota_reset_date);
    if (prem && !prem.unlimited && Number(prem.entitlement) > 0) {
      const ent = Number(prem.entitlement);
      const rem = Math.max(0, Number(prem.quota_remaining ?? 0));
      const used = Math.max(0, ent - rem);
      const pctLeft = Math.max(0, Math.min(100, Number(prem.percent_remaining ?? (rem / ent) * 100)));
      const pctUsed = Math.max(0, Math.min(100, Math.round(100 - pctLeft)));

      return {
        id: "copilot-oauth",
        name: label,
        plan: planTitle,
        subtitle: planTitle,
        primaryValue: `${rem}`,
        primaryLabel: `PREMIUM REQS LEFT${resetStr ? ` (RST ${resetStr.toUpperCase()})` : ""}`,
        pctLeft,
        usedLabel: `${used} / ${ent} premium requests used`,
        limitLabel: resetStr ? `rst ${resetStr}` : "Monthly Quota",
        extraLabel: cfg.footer || `${planTitle} (${cred?.source || "OAuth"})`,
        badge: `${rem}/${ent} left`,
        badgeStatus: statusFromPctLeft(pctLeft),
        metrics: [
          {
            label: "Premium",
            used: String(used),
            total: String(ent),
            pct: pctUsed,
            reset: resetStr || "monthly",
            status: statusFromPctLeft(pctLeft),
          },
        ],
        footer: `${used}/${ent} premium requests used${resetStr ? ` · resets ${resetStr}` : ""}`,
      };
    }

    return {
      id: "copilot-oauth",
      name: label,
      plan: planTitle,
      subtitle: planTitle,
      primaryValue: "UNLIMITED",
      primaryLabel: "INCLUDED QUOTA",
      pctLeft: 100,
      usedLabel: "Unlimited completions & chat",
      limitLabel: resetStr ? `rst ${resetStr}` : "Active",
      extraLabel: cfg.footer || planTitle,
      badge: "Unlimited",
      badgeStatus: "good",
      metrics: [
        {
          label: "Copilot",
          used: "Active",
          total: "Unlimited",
          pct: 0,
          reset: resetStr || "active",
          status: "good",
        },
      ],
      footer: `${planTitle} active`,
    };
  } catch (e: any) {
    const err = e?.message || "Connection error";
    return {
      id: "copilot-oauth",
      name: label,
      plan: "GitHub Copilot",
      subtitle: "GitHub Copilot",
      primaryValue: "ERR",
      primaryLabel: "UNAVAILABLE",
      pctLeft: 0,
      usedLabel: err,
      limitLabel: "",
      extraLabel: "",
      error: err,
      badge: "Offline",
      badgeStatus: "warn",
      metrics: [],
      footer: err,
    };
  }
}

let lastDashboardMemoryCache: { ts: number; data: UsageDashboardData } | null = null;
let dashboardRefresh: Promise<UsageDashboardData> | null = null;
const timeframeModelsCache = new Map<string, { ts: number; data: UsageApiModelResult }>();

function dashboardCacheTtl(data: UsageDashboardData, ttlMs: number): number {
  return data.cards.some(card => card.error || card.stale) ? Math.min(ttlMs, 30_000) : ttlMs;
}

export function readCachedUsageDashboard(ttlMs = POPUP_CACHE_TTL_MS): {
  data: UsageDashboardData | null;
  isStale: boolean;
} {
  const now = Date.now();
  if (lastDashboardMemoryCache) {
    return {
      data: lastDashboardMemoryCache.data,
      isStale: now - lastDashboardMemoryCache.ts >= dashboardCacheTtl(lastDashboardMemoryCache.data, ttlMs),
    };
  }
  const { dashboardCache } = getCachePaths();
  if (!existsSync(dashboardCache)) {
    return { data: null, isStale: true };
  }
  try {
    const cached = JSON.parse(readFileSync(dashboardCache, "utf8")) as {
      ts: number;
      data: UsageDashboardData;
    };
    const hasValidCards =
      Array.isArray(cached?.data?.cards) &&
      cached.data.cards.every((c) => typeof c.primaryValue === "string");
    if (cached?.data && hasValidCards) {
      cached.data = {
        updatedAt: cached.data.updatedAt,
        configPath: cached.data.configPath,
        cards: cached.data.cards.filter(
          (c) => c.id !== "annex" && c.name !== "AnnexAPI" && c.name !== "Annex"
        ),
        models: Array.isArray(cached.data.models) ? cached.data.models : undefined,
      };
      const ts = Number(cached.ts || 0);
      lastDashboardMemoryCache = { ts, data: cached.data };
      return {
        data: cached.data,
        isStale: !ts || now - ts >= dashboardCacheTtl(cached.data, ttlMs),
      };
    }
  } catch {}
  return { data: null, isStale: true };
}

export async function fetchUsageDashboard(options?: Parameters<typeof loadUsageDashboard>[0]): Promise<UsageDashboardData> {
  const isolated = options && Object.keys(options).some(key => key !== "forceRefresh" && key !== "ttlMs");
  if (isolated) return loadUsageDashboard(options);
  if (dashboardRefresh) return dashboardRefresh;
  dashboardRefresh = loadUsageDashboard(options);
  try {
    return await dashboardRefresh;
  } finally {
    dashboardRefresh = null;
  }
}

async function loadTimeframeUsageApiModels(
  cfg: UsageConfigFile,
  timeframe: UsageTimeframe,
  startDate?: string,
  endDate?: string,
  forceRefresh = false,
  ttlMs = POPUP_CACHE_TTL_MS
): Promise<UsageApiModelResult> {
  const accounts: { key: string; label: string }[] = [];
  for (const p of cfg.providers ?? []) {
    if (p.type === "usage-api" && p.apiKey) accounts.push({ key: p.apiKey, label: p.name || "Usage API" });
  }
  const cacheKey = JSON.stringify([accounts, timeframe, startDate, endDate, new Date().toDateString()]);
  const now = Date.now();
  if (!forceRefresh) {
    const hit = timeframeModelsCache.get(cacheKey);
    if (hit && now - hit.ts < ttlMs) {
      return hit.data;
    }
  }
  const tasks: Promise<UsageApiModelResult>[] = [];
  if (Array.isArray(cfg.providers)) {
    for (const p of cfg.providers) {
      if (p.type === "usage-api" && p.apiKey) {
        tasks.push(
          fetchUsageApiModelsForTimeframe(p.apiKey, p.url, p.name || "Usage API", timeframe, startDate, endDate)
        );
      }
    }
  }
  const groups = await Promise.all(tasks);
  const models = groups.flatMap(group => group.models).sort((a, b) => b.totalTokens - a.totalTokens);
  const modelErrors = groups.flatMap(group => group.modelErrors);
  const data = { models, modelErrors };
  if (modelErrors.length === 0) timeframeModelsCache.set(cacheKey, { ts: now, data });
  else timeframeModelsCache.delete(cacheKey);
  return data;
}

async function loadUsageDashboard(options?: {
  forceRefresh?: boolean;
  ttlMs?: number;
  timeframe?: UsageTimeframe;
  startDate?: string;
  endDate?: string;
  configPath?: string;
  dbPath?: string;
  authPath?: string;
  claudeCredentialsPath?: string;
  codexAuthPath?: string;
  claudeDir?: string;
  codexDir?: string;
  includeSubscriptions?: boolean;
  includeExternalCli?: boolean;
}): Promise<UsageDashboardData> {
  const forceRefresh = options?.forceRefresh ?? false;
  const ttlMs = options?.ttlMs ?? POPUP_CACHE_TTL_MS;
  const timeframe = options?.timeframe;
  const startDate = options?.startDate;
  const endDate = options?.endDate;
  const { dashboardCache } = getCachePaths();
  const isCustomTestInvocation = Boolean(
    options?.configPath ||
      options?.dbPath ||
      options?.authPath ||
      options?.claudeCredentialsPath ||
      options?.codexAuthPath ||
      options?.claudeDir ||
      options?.codexDir
  );

  const configPath = resolveUsageConfigPath(options?.configPath);
  let cfg: UsageConfigFile = {};
  if (existsSync(configPath)) {
    try {
      cfg = JSON.parse(readFileSync(configPath, "utf8")) as UsageConfigFile;
    } catch {}
  }

  if (!forceRefresh && !isCustomTestInvocation) {
    const cached = readCachedUsageDashboard(ttlMs);
    if (cached.data && !cached.isStale) {
      if (!timeframe) return cached.data;
      const breakdown = await loadTimeframeUsageApiModels(
        cfg,
        timeframe,
        startDate,
        endDate,
        false,
        ttlMs
      );
      return {
        ...cached.data,
        timeframe,
        startDate,
        endDate,
        ...breakdown,
      };
    }
  }

  const hasExplicitSubPaths = Boolean(
    options?.authPath || options?.claudeCredentialsPath || options?.codexAuthPath
  );
  const autoDiscoverSubs =
    options?.includeSubscriptions ??
    cfg.autoDiscoverSubscriptions ??
    (!options?.configPath || hasExplicitSubPaths);

  const subCreds = resolveSubscriptionCredentials({
    authPath: options?.authPath ?? (options?.configPath ? "" : undefined),
    claudeCredentialsPath:
      options?.claudeCredentialsPath ?? (options?.configPath ? "" : undefined),
    codexAuthPath: options?.codexAuthPath ?? (options?.configPath ? "" : undefined),
  });

  const cardPromises: Promise<ProviderCard>[] = [];
  const usageApiModels: UsageApiModelStatRow[] = [];
  let hasExplicitClaudeOAuth = false;
  let hasExplicitCodexOAuth = false;
  let hasExplicitCopilotOAuth = false;

  // 1. Declarative providers array for custom/public user setups
  if (Array.isArray(cfg.providers)) {
    for (const p of cfg.providers) {
      if (p.type === "usage-api" && p.apiKey) {
        const label = p.name || "Usage API";
        const id = p.name
          ? `usage-api-${p.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")}`
          : undefined;
        const task =
          p.plan === "tokens"
            ? fetchUsageApiTokenCard(p.apiKey, p.url, label, p.tokenLimit ?? 1_000_000_000, id)
            : fetchUsageApiAllowanceCard(p.apiKey, p.url, label, id);
        cardPromises.push(
          task.then((r) => {
            usageApiModels.push(...r.models);
            return r.card;
          })
        );
      } else if (p.type === "openrouter" && p.apiKey) {
        cardPromises.push(fetchOpenRouterCard(p));
      } else if (p.type === "deepseek" && p.apiKey) {
        cardPromises.push(fetchDeepSeekCard(p));
      } else if (p.type === "claude-oauth" || p.type === "anthropic-oauth") {
        hasExplicitClaudeOAuth = true;
        if (p.apiKey || subCreds.claude?.accessToken) {
          cardPromises.push(fetchClaudeOAuthCard(p, subCreds.claude));
        }
      } else if (p.type === "codex-oauth" || p.type === "openai-oauth") {
        hasExplicitCodexOAuth = true;
        if (p.apiKey || subCreds.codex?.accessToken) {
          cardPromises.push(fetchCodexOAuthCard(p, subCreds.codex, options?.codexDir));
        }
      } else if (p.type === "copilot-oauth" || p.type === "github-copilot") {
        hasExplicitCopilotOAuth = true;
        if (p.apiKey || subCreds.copilot?.accessToken) {
          cardPromises.push(fetchCopilotOAuthCard(p, subCreds.copilot));
        }
      } else if (p.type === "custom-json" || p.type === "newapi") {
        cardPromises.push(fetchCustomJsonCard(p));
      }
    }
  }

  // 3. Auto-discovered OAuth monthly subscriptions (Claude Pro/Max, ChatGPT Plus/Pro Codex, GitHub Copilot)
  if (autoDiscoverSubs) {
    if (!hasExplicitClaudeOAuth && subCreds.claude?.accessToken) {
      cardPromises.push(
        fetchClaudeOAuthCard({ type: "claude-oauth", name: "Claude" }, subCreds.claude)
      );
    }
    if (!hasExplicitCodexOAuth && subCreds.codex?.accessToken) {
      cardPromises.push(
        fetchCodexOAuthCard(
          { type: "codex-oauth", name: "Codex" },
          subCreds.codex,
          options?.codexDir
        )
      );
    }
    if (!hasExplicitCopilotOAuth && subCreds.copilot?.accessToken) {
      cardPromises.push(
        fetchCopilotOAuthCard({ type: "copilot-oauth", name: "Copilot" }, subCreds.copilot)
      );
    }
  }

  const fetchedCards = await Promise.all(cardPromises);
  const previousCards = !isCustomTestInvocation ? readCachedUsageDashboard(ttlMs).data?.cards ?? [] : [];
  const cards = fetchedCards.map(card => {
    if (!card.error) return card;
    const previous = previousCards.find(saved => saved.id === card.id && saved.name === card.name && !saved.error);
    if (!previous) return card;
    return { ...previous, stale: true, refreshError: card.error };
  });
  usageApiModels.sort((a, b) => b.totalTokens - a.totalTokens);

  let finalModels = usageApiModels;
  let modelErrors: UsageApiModelResult["modelErrors"] = [];
  if (timeframe) {
    const breakdown = await loadTimeframeUsageApiModels(
      cfg,
      timeframe,
      startDate,
      endDate,
      forceRefresh,
      ttlMs
    );
    finalModels = breakdown.models;
    modelErrors = breakdown.modelErrors;
  }

  const now = new Date();
  const data: UsageDashboardData = {
    updatedAt: now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
    cards,
    configPath: existsSync(configPath) ? configPath : undefined,
    timeframe,
    startDate,
    endDate,
    models: finalModels.length > 0 || timeframe ? finalModels : undefined,
    modelErrors,
  };

  if (!isCustomTestInvocation) {
    const ts = Date.now();
    const baseData: UsageDashboardData = {
      updatedAt: data.updatedAt,
      cards,
      configPath: data.configPath,
      models: usageApiModels.length > 0 ? usageApiModels : undefined,
    };
    lastDashboardMemoryCache = { ts, data: baseData };
    try {
      const dir = dirname(dashboardCache);
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
      writeFileSync(dashboardCache, JSON.stringify({ ts, data: baseData }, null, 2), "utf8");
    } catch {}
  }

  return data;
}

export function formatUsageDashboardCli(data: UsageDashboardData): string {
  const lines: string[] = [];
  lines.push("==========================================================================================");
  lines.push(`  OPENCODE LIVE QUOTAS & USAGE DASHBOARD  (Updated ${data.updatedAt})`);
  lines.push("==========================================================================================");

  if (data.cards.length > 0) {
    for (const card of data.cards) {
      lines.push(`  [${card.name}] (${card.subtitle})  -->  ${card.badge}`);
      for (const m of card.metrics) {
        const barW = 20;
        const filled = Math.max(0, Math.min(barW, Math.round((m.pct / 100) * barW)));
        const bar = `${"#".repeat(filled)}${"-".repeat(barW - filled)}`;
        const rst = m.reset ? ` (rst ${m.reset})` : "";
        lines.push(
          `    ${m.label.padEnd(10)} [${bar}] ${String(m.pct).padStart(3)}%  ${m.used}/${m.total}${rst}`
        );
      }
      if (card.footer) lines.push(`    ${card.footer}`);
      lines.push("------------------------------------------------------------------------------------------");
    }
  } else {
    lines.push("  No live provider accounts configured.");
    lines.push("  Optional: add ~/.config/opencode/usage-providers.json to track live provider balances.");
    lines.push("------------------------------------------------------------------------------------------");
  }

  lines.push("==========================================================================================");
  return lines.join("\n");
}
