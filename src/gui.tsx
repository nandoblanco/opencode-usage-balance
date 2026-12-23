import {
  Command,
  MenuItem,
  Panel,
  Plugin,
  Slot,
  Style,
  type PanelTab,
  type PluginContext,
} from "@opencode/plugin/gui";
import { For, Show, createComputed, createRoot, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import css from "./gui.css?inline";
import { usageDisplayName } from "./options.ts";
import {
  UsageRpc,
  type UsageApiModelStatRow,
  type ProviderCard,
  type UsageDashboardData,
  type UsageTimeframe,
} from "./rpc.ts";

const ROBOT_ICON_SVG =
  '<svg data-slot="icon-svg" width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" class="shrink-0" aria-hidden="true">' +
  '<path d="M8 1.75v2M6.5 1.75h3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>' +
  '<rect x="2.75" y="3.75" width="10.5" height="8.75" rx="2.25" stroke="currentColor" stroke-width="1.3"/>' +
  '<path d="M1.5 7.25h1.25M13.25 7.25H14.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>' +
  '<circle cx="6" cy="7.5" r="0.95" fill="currentColor"/>' +
  '<circle cx="10" cy="7.5" r="0.95" fill="currentColor"/>' +
  '<path d="M5.75 10.1h4.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>' +
  "</svg>";

function fmtCompact(n: number): string {
  if (!Number.isFinite(n)) return "0";
  const abs = Math.abs(n);
  if (abs >= 1e9) return (n / 1e9).toFixed(2) + "B";
  if (abs >= 1e6) return (n / 1e6).toFixed(2) + "M";
  if (abs >= 1e3) return (n / 1e3).toFixed(1) + "K";
  return Math.round(n).toLocaleString("en-US");
}

function defaultDateRange(): { start: string; end: string } {
  const end = new Date();
  const start = new Date(end.getTime() - 7 * 86_400_000);
  const toIso = (d: Date) => d.toISOString().slice(0, 10);
  return { start: toIso(start), end: toIso(end) };
}

const TIMEFRAME_OPTIONS: { id: UsageTimeframe; label: string }[] = [
  { id: "today", label: "Today" },
  { id: "7d", label: "This Week" },
  { id: "30d", label: "This Month" },
  { id: "all", label: "All Time" },
  { id: "range", label: "Date Range" },
];
function getRpcClient(ctx: PluginContext) {
  const activeSession = ctx.sessions.current();
  if (activeSession?.server?.client) {
    return activeSession.server.client.rpc(UsageRpc);
  }
  const serverIds = ctx.servers?.list?.() ?? [];
  const server =
    serverIds.map((id) => ctx.servers.get(id)).find((s) => s?.builtin) ??
    serverIds.map((id) => ctx.servers.get(id)).find((s) => s?.local) ??
    serverIds.map((id) => ctx.servers.get(id)).find((s) => s !== undefined);
  const client = server?.client ?? ctx.client;
  return client.rpc(UsageRpc);
}
const EMPTY_DASHBOARD: UsageDashboardData = { updatedAt: "loading...", cards: [] };
function ProviderCardView(props: { card: ProviderCard }) {
  const c = () => props.card;
  const pct = () => {
    const val = c().pctLeft;
    if (val === null || val === undefined) return 100;
    return Math.max(0, Math.min(100, val));
  };
  const pctLabel = () => {
    if (c().error) return "ERROR";
    if (c().pctLeft !== null && c().pctLeft !== undefined) {
      return `${c().pctLeft!.toFixed(1)}% left`;
    }
    return c().badge || "ACTIVE";
  };
  const usedLine = () => {
    if (c().usedLabel || c().limitLabel) {
      return [c().usedLabel, c().limitLabel].filter(Boolean).join(" · ");
    }
    if (c().metrics?.[0]) {
      return `${c().metrics[0].used} / ${c().metrics[0].total}`;
    }
    return "";
  };

  return (
    <div class="olu-provider-card">
      <div class="olu-card-head">
        <span class="olu-card-title">{c().name}</span>
        <span class="olu-card-subtitle">{c().plan || c().subtitle}</span>
      </div>
      <div class="olu-card-primary">
        <span class={`olu-card-value olu-status--${c().badgeStatus}`}>
          {c().primaryValue || c().badge}
        </span>
        <Show when={c().primaryLabel}>
          <span class="olu-card-subtitle">{c().primaryLabel}</span>
        </Show>
      </div>
      <div class="olu-progress-wrap">
        <div class="olu-progress-track">
          <div
            class={`olu-progress-fill olu-progress-fill--${c().badgeStatus}`}
            style={{ width: `${pct()}%` }}
          />
        </div>
        <span class={`olu-progress-pct olu-status--${c().badgeStatus}`}>{pctLabel()}</span>
      </div>
      <div class="olu-card-meta">
        <Show when={usedLine()}>
          <span>{usedLine()}</span>
        </Show>
        <Show when={c().error || c().stale || c().extraLabel || c().footer}>
          <span>{c().stale ? `Cached balance; refresh failed: ${c().refreshError}` : c().error || c().extraLabel || c().footer}</span>
        </Show>
      </div>
    </div>
  );
}

interface UsageSurfaceProps {
  ctx: PluginContext;
  variant: "panel" | "modal";
  onClose?: () => void;
}
let usageFallbackDialog: { close(): void } | undefined;

function openUsagePanel(ctx: PluginContext) {
  const session = ctx.sessions.current();
  if (!session) {
    if (usageFallbackDialog) return;
    const ui = ctx.ui;
    usageFallbackDialog = ctx.dialogs.open((dialog) => {
      onCleanup(() => { usageFallbackDialog = undefined; });
      return (
        <ui.Dialog title={usageDisplayName(ctx.options)} size="x-large">
          <UsageSurface ctx={ctx} variant="modal" onClose={dialog.close} />
        </ui.Dialog>
      );
    });
    return;
  }
  usageFallbackDialog?.close();
  const panelKey = `${ctx.id}:usage`;
  try {
    // Always select the tab so it becomes the focused panel even if another
    // panel (search, memory, backups) is already open.
    ctx.layout.open(panelKey, session);
    if (
      typeof document !== "undefined" &&
      !ctx.layout.narrow?.() &&
      !ctx.layout.side?.opened?.(session) &&
      ctx.layout.state?.(panelKey, session) === "active" &&
      document.getElementById("review-panel")?.getAttribute("aria-hidden") === "true"
    ) {
      ctx.commands?.run?.("review.toggle");
      if (!ctx.layout.side?.opened?.(session) && document.getElementById("review-panel")?.getAttribute("aria-hidden") === "true") {
        ctx.tabs.open({ server: session.server.id, id: session.id });
        // Tab registration commits in a Solid transition, not before tabs.open returns.
        let frames = 60;
        const debug = false;
        let cancelled = false;
        const dispose = createRoot((dispose) => {
          createComputed(() => {
            const current = ctx.sessions.current();
            if (current?.id !== session.id || current.server.id !== session.server.id || ctx.layout.narrow() || ctx.layout.state(panelKey, session) !== "active") cancelled = true;
          });
          return dispose;
        });
        const reveal = () => {
          const current = ctx.sessions.current();
          if (cancelled || current?.id !== session.id || current.server.id !== session.server.id || ctx.layout.narrow?.() || ctx.layout.state(panelKey, session) !== "active") { dispose(); return; }
          if (ctx.layout.side.opened(session) || document.getElementById("review-panel")?.getAttribute("aria-hidden") !== "true") { dispose(); return; }
          ctx.layout.open(panelKey, session);
          if (debug) console.log("[panel-recovery]", { remaining: frames, opened: ctx.layout.side.opened(session) });
          if (ctx.layout.side.opened(session)) { dispose(); return; }
          if (--frames) requestAnimationFrame(reveal);
          else { dispose(); ctx.toast.show({ title: "Unable to open panel", description: "The session tab did not become ready. Try opening the panel again.", variant: "error" }); }
        };
        requestAnimationFrame(reveal);
      }
    }
  } catch {
    // Layout not ready; leave the panel closed until the next manual open.
  }
}
function UsageSurface(props: UsageSurfaceProps) {
  const ui = props.ctx.ui;
  const initDates = defaultDateRange();

  const [dashboard, setDashboard] = createSignal<UsageDashboardData>(EMPTY_DASHBOARD);
  const [loadingDash, setLoadingDash] = createSignal(false);
  const [timeframe, setTimeframe] = createSignal<UsageTimeframe>("today");
  const [startDate, setStartDate] = createSignal(initDates.start);
  const [endDate, setEndDate] = createSignal(initDates.end);
  const [accountFilter, setAccountFilter] = createSignal<string>("all");

  async function refreshDashboard(forceRefresh = false, tf: UsageTimeframe = timeframe()) {
    if (loadingDash()) return;
    setLoadingDash(true);
    try {
      const res = await getRpcClient(props.ctx).dashboard({
        forceRefresh,
        timeframe: tf,
        startDate: tf === "range" ? startDate() : undefined,
        endDate: tf === "range" ? endDate() : undefined,
      });
      if (res && Array.isArray(res.cards)) {
        setDashboard(res);
        setGuiHeaderCards(res.cards);
      } else {
        setDashboard((prev) => ({ ...prev, updatedAt: "unavailable" }));
      }
    } catch (err) {
      props.ctx.toast.show({
        title: err instanceof Error ? err.message : `Failed to load ${usageDisplayName(props.ctx.options)}`,
        variant: "error",
      });
    } finally {
      setLoadingDash(false);
    }
  }

  function selectTimeframe(tf: UsageTimeframe) {
    setTimeframe(tf);
    void refreshDashboard(false, tf);
  }

  const accountNames = createMemo(() => {
    const names = new Set<string>();
    for (const c of dashboard().cards) names.add(c.name);
    for (const m of dashboard().models ?? []) names.add(m.provider);
    return [...names];
  });

  const filteredModels = createMemo<UsageApiModelStatRow[]>(() => {
    const rows = dashboard().models ?? [];
    const acct = accountFilter();
    if (acct === "all") return rows;
    return rows.filter((r) => r.provider === acct);
  });

  const modelTotals = createMemo(() => {
    let requests = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheTokens = 0;
    let totalTokens = 0;
    for (const r of filteredModels()) {
      requests += r.requests || 0;
      inputTokens += r.inputTokens || 0;
      outputTokens += r.outputTokens || 0;
      cacheTokens += r.cacheTokens || 0;
      totalTokens += r.totalTokens || 0;
    }
    return { requests, inputTokens, outputTokens, cacheTokens, totalTokens };
  });

  const modelErrors = createMemo(() => (dashboard().modelErrors ?? []).filter(error =>
    accountFilter() === "all" || error.provider === accountFilter()
  ));

  createEffect(() => { if (dashboard().updatedAt === "loading...") void refreshDashboard(); });
  // Panel variant: auto-refresh every 15 minutes (bypasses the fetch TTL cache).
  if (props.variant === "panel") {
    const refreshTimer = setInterval(() => void refreshDashboard(true), 15 * 60 * 1000);
    onCleanup(() => clearInterval(refreshTimer));
  }
  return (
    <div class={`olu-scope olu-root olu-root--${props.variant}`}>
      <div class="olu-top-bar">
        <strong>{usageDisplayName(props.ctx.options)}</strong>
        <span class="olu-updated-label">
          {loadingDash() ? "Refreshing..." : `Updated ${dashboard().updatedAt}`}
        </span>
        <ui.Button onClick={() => void refreshDashboard(true)} disabled={loadingDash()}>
          Refresh
        </ui.Button>
      </div>
      <div class="olu-body-scroll">
        <Show
          when={dashboard().cards.length}
          fallback={
            <div class="olu-info-banner">
              No provider accounts configured. Add accounts in ~/.config/opencode/usage-providers.json.
            </div>
          }
        >
          <div class="olu-cards-grid">
            <For each={dashboard().cards}>{(card) => <ProviderCardView card={card} />}</For>
          </div>

          <div class="olu-section-card">
            <div class="olu-section-header">
              <span class="olu-section-title">Models Usage Breakdown</span>
              <div class="olu-segmented" role="tablist" aria-label="Models usage timeframe">
                <For each={TIMEFRAME_OPTIONS}>
                  {(opt) => (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={timeframe() === opt.id}
                      class={`olu-segment ${timeframe() === opt.id ? "olu-segment--active" : ""}`}
                      onClick={() => selectTimeframe(opt.id)}
                    >
                      {opt.label}
                    </button>
                  )}
                </For>
              </div>
            </div>

            <Show when={timeframe() === "range"}>
              <div class="olu-date-range-bar">
                <label class="olu-date-field">
                  <span>From</span>
                  <input
                    type="date"
                    class="olu-date-input"
                    value={startDate()}
                    max={endDate()}
                    onInput={(e) => setStartDate(e.currentTarget.value)}
                  />
                </label>
                <label class="olu-date-field">
                  <span>To</span>
                  <input
                    type="date"
                    class="olu-date-input"
                    value={endDate()}
                    min={startDate()}
                    onInput={(e) => setEndDate(e.currentTarget.value)}
                  />
                </label>
                <ui.Button
                  size="small"
                  variant="secondary"
                  disabled={loadingDash() || !startDate() || !endDate()}
                  onClick={() => void refreshDashboard(true, "range")}
                >
                  Apply Range
                </ui.Button>
              </div>
            </Show>

            <Show when={accountNames().length > 1}>
              <div class="olu-chips">
                <button
                  type="button"
                  class={`olu-chip ${accountFilter() === "all" ? "olu-chip--active" : ""}`}
                  onClick={() => setAccountFilter("all")}
                >
                  All Accounts
                </button>
                <For each={accountNames()}>
                  {(acct) => (
                    <button
                      type="button"
                      class={`olu-chip ${accountFilter() === acct ? "olu-chip--active" : ""}`}
                      onClick={() => setAccountFilter(acct)}
                    >
                      {acct}
                    </button>
                  )}
                </For>
              </div>
            </Show>

            <Show when={modelErrors().length > 0}>
              <div class="olu-info-banner" role="status">
                Model breakdown unavailable for {modelErrors().map(error => error.provider).join(", ")}. {filteredModels().length > 0 ? "Totals below are partial. " : "Usage is unknown, not zero. "}Click Refresh to retry.
              </div>
            </Show>

            <div class="olu-kpi-row">
              <div class="olu-kpi-card">
                <span class="olu-kpi-label">Total Tokens</span>
                <span class="olu-kpi-value">{modelErrors().length > 0 && filteredModels().length === 0 ? "Unavailable" : fmtCompact(modelTotals().totalTokens)}</span>
              </div>
              <div class="olu-kpi-card">
                <span class="olu-kpi-label">Input / Output</span>
                <span class="olu-kpi-value">
                  {modelErrors().length > 0 && filteredModels().length === 0 ? "Unavailable" : `${fmtCompact(modelTotals().inputTokens)} / ${fmtCompact(modelTotals().outputTokens)}`}
                </span>
              </div>
              <div class="olu-kpi-card">
                <span class="olu-kpi-label">Cache Tokens</span>
                <span class="olu-kpi-value">{modelErrors().length > 0 && filteredModels().length === 0 ? "Unavailable" : fmtCompact(modelTotals().cacheTokens)}</span>
              </div>
              <div class="olu-kpi-card">
                <span class="olu-kpi-label">Requests</span>
                <span class="olu-kpi-value">{modelErrors().length > 0 && filteredModels().length === 0 ? "Unavailable" : modelTotals().requests.toLocaleString("en-US")}</span>
              </div>
            </div>

            <Show
              when={filteredModels().length > 0}
              fallback={
                <div class="olu-empty">
                  {loadingDash()
                    ? "Loading model breakdown..."
                    : modelErrors().length > 0
                    ? "Model activity could not be loaded. Click Refresh to retry."
                    : "No model activity recorded for this timeframe."}
                </div>
              }
            >
              <div class="olu-table-wrap">
                <table class="olu-table">
                  <thead>
                    <tr>
                      <th>Model</th>
                      <th>Account</th>
                      <th>Reqs</th>
                      <th>Input</th>
                      <th>Output</th>
                      <th>Cache</th>
                      <th>Total</th>
                      <th>Cost / Credits</th>
                    </tr>
                  </thead>
                  <tbody>
                    <For each={filteredModels()}>
                      {(row) => (
                        <tr>
                          <td class="olu-model-cell" title={row.model}>
                            {row.model}
                          </td>
                          <td>
                            <span class="olu-badge">{row.provider}</span>
                          </td>
                          <td>{row.requests.toLocaleString("en-US")}</td>
                          <td>{fmtCompact(row.inputTokens)}</td>
                          <td>{fmtCompact(row.outputTokens)}</td>
                          <td>{fmtCompact(row.cacheTokens)}</td>
                          <td>
                            <strong>{fmtCompact(row.totalTokens)}</strong>
                          </td>
                          <td>{row.costLabel || "-"}</td>
                        </tr>
                      )}
                    </For>
                  </tbody>
                </table>
              </div>
            </Show>
          </div>
        </Show>
      </div>
    </div>
  );
}
let guiHeaderCtx: PluginContext | null = null;
let guiHeaderLoading = false;
const [guiHeaderCards, setGuiHeaderCards] = createSignal<ProviderCard[]>([]);

async function pollGuiHeaderUsage() {
  if (!guiHeaderCtx || guiHeaderLoading) return;
  guiHeaderLoading = true;
  try {
    const rpc = getRpcClient(guiHeaderCtx);
    const res = await rpc.dashboard({});
    if (res && Array.isArray(res.cards)) setGuiHeaderCards(res.cards);
  } catch {} finally { guiHeaderLoading = false; }
}
export default Plugin.define({
  i18n: {
    en: {
      "usage.command.title": "{{name}}...",
      "usage.command.description": "Live account balances, quota cards, and model usage breakdowns",
      "usage.panel": "{{name}}",
      "usage.panel.toggle": "Toggle {{name}} Panel",
    },
  },
  setup(ctx) {
    const displayName = usageDisplayName(ctx.options);
    ctx.add(Style, css);

    guiHeaderCtx = ctx;
    void pollGuiHeaderUsage();
    const headerUsageTimer = setInterval(() => void pollGuiHeaderUsage(), 30_000);
    onCleanup(() => {
      clearInterval(headerUsageTimer);
      guiHeaderCtx = null;
    });

    ctx.add(Command, () => ({
      id: "usage",
      title: ctx.t("usage.command.title", { name: displayName }),
      description: ctx.t("usage.command.description"),
      keywords: "balance usage quotas billing limits providers dashboard",
      group: "Session",
      section: "session",
      bind: "mod+shift+u",
      slash: {
        name: "usage",
      },
      featured: true,
      run() {
        openUsagePanel(ctx);
      },
    }));
    const panelTabKey = `${ctx.id}:usage`;
    const usageTab: PanelTab = {
      id: "usage",
      get title() {
        return ctx.t("usage.panel", { name: displayName });
      },
      closable: "compact",
    };

    ctx.add(Slot, {
      at: "session.header",
      order: 16,
      render: () => {
        const ui = ctx.ui;
        return (
          <div class="olu-scope olu-header-slot-group">
            <For each={guiHeaderCards()}>
              {(card) => {
                const pct =
                  card.pctLeft === null || card.pctLeft === undefined
                    ? null
                    : Math.max(0, Math.min(100, card.pctLeft));
                return (
                  <button
                    type="button"
                    class={`olu-step-pill olu-usage-pill olu-step-pill--${card.stale ? "warn" : card.badgeStatus}`}
                    title={`${card.name}${card.plan ? ` (${card.plan})` : ""} — ${card.stale ? `Cached balance; refresh failed: ${card.refreshError}` : card.error || card.badge}${card.usedLabel && card.limitLabel ? ` · ${card.usedLabel} / ${card.limitLabel}` : ""} — Click to open ${displayName}`}
                    onClick={() => openUsagePanel(ctx)}
                  >
                    <span>{card.name}</span>
                    <span class="olu-usage-pill-pct">
                      {card.error ? "ERR" : `${pct !== null ? `${pct.toFixed(0)}%` : card.badge}${card.stale ? " (cached)" : ""}`}
                    </span>
                    {pct !== null && !card.error ? (
                      <span class="olu-usage-pill-bar">
                        <span
                          class={`olu-usage-pill-bar-fill olu-progress-fill--${card.badgeStatus}`}
                          style={{ width: `${pct}%` }}
                        />
                      </span>
                    ) : null}
                  </button>
                );
              }}
            </For>
          </div>
        );
      },
    });
    ctx.add(Command, () => ({
      id: "usage-panel",
      title: ctx.t("usage.panel.toggle", { name: displayName }),
      description: `Toggle the persistent ${displayName} side panel`,
      keywords: "balance usage panel sidebar quotas",
      group: "Session",
      section: "session",
      bind: "mod+alt+u",
      run() {
        openUsagePanel(ctx);
      },
    }));

    ctx.add(MenuItem, () => {
      const session = ctx.sessions.current();
      return {
        menu: "session.panel",
        id: "usage",
        title: ctx.t("usage.panel", { name: displayName }),
        description: ctx.t("usage.command.description"),
        icon: "models",
        keybind: `${ctx.id}.usage-panel`,
        opened: !!session && ctx.layout.state(panelTabKey, session) !== "closed",
        run() {
          openUsagePanel(ctx);
        },
      };
    });

    if (typeof document !== "undefined") {
      const ensureTopLeftUsageButton = () => {
        const searchBtn = document.querySelector<HTMLButtonElement>(
          'header[data-slot="titlebar-v2"] button[aria-label*="Search"]'
        );
        if (searchBtn && searchBtn.parentElement) {
          const container = searchBtn.parentElement;
          if (!container.querySelector('[data-action="titlebar-usage"]')) {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.setAttribute("data-action", "titlebar-usage");
            btn.setAttribute("aria-label", `${displayName} (Ctrl+Shift+U)`);
            btn.setAttribute("title", `${displayName} (Ctrl+Shift+U)`);
            btn.className = "olu-scope olu-titlebar-quick-btn";
            btn.innerHTML = ROBOT_ICON_SVG;
            btn.addEventListener("click", (e) => {
              e.preventDefault();
              e.stopPropagation();
              openUsagePanel(ctx);
            });
            container.appendChild(btn);
          }
        }

        const vertAnchor =
          document.querySelector<HTMLButtonElement>('button[data-action="vertical-tabs-memories"]') ??
          document.querySelector<HTMLButtonElement>('button[data-action="vertical-tabs-search"]');
        if (vertAnchor && vertAnchor.parentElement) {
          const vertContainer = vertAnchor.parentElement;
          if (!vertContainer.querySelector('[data-action="vertical-tabs-usage"]')) {
            const vBtn = document.createElement("button");
            vBtn.type = "button";
            vBtn.setAttribute("data-titlebar-tab-action", "");
            vBtn.setAttribute("data-action", "vertical-tabs-usage");
            vBtn.setAttribute("aria-label", `${displayName} (Ctrl+Shift+U)`);
            vBtn.className =
              "group flex h-7 w-full shrink-0 items-center gap-1.5 rounded-[6px] ps-1.5 pe-2 text-[13px] leading-4 text-v2-text-text-faint hover:text-v2-text-text-base";
            vBtn.innerHTML = ROBOT_ICON_SVG;
            const label = document.createElement("span");
            label.className = "min-w-0 truncate whitespace-nowrap";
            label.textContent = displayName;
            vBtn.appendChild(label);
            vBtn.addEventListener("click", (e) => {
              e.preventDefault();
              e.stopPropagation();
              openUsagePanel(ctx);
            });
            vertAnchor.insertAdjacentElement("afterend", vBtn);
          }
        }
      };

      ensureTopLeftUsageButton();
      const observer = new MutationObserver(() => {
        ensureTopLeftUsageButton();
      });
      if (document.body) {
        observer.observe(document.body, { childList: true, subtree: true });
      }
      onCleanup(() => {
        observer.disconnect();
        document
          .querySelectorAll('[data-action="titlebar-usage"], [data-action="vertical-tabs-usage"]')
          .forEach((el) => el.remove());
      });
    }
    ctx.add(Panel, {
      id: "usage",
      region: "side",
      list: (input) => (input.open.includes("usage") ? [usageTab] : []),
      render: () => <UsageSurface ctx={ctx} variant="panel" />,
    });

  },
});
