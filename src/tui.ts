import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { TuiPluginContext } from "@opencode/plugin/tui";
import { RGBA } from "@opentui/core";
import {
  createComponent,
  createElement,
  createTextNode,
  effect,
  insert,
  insertNode,
  setProp,
  use,
} from "@opentui/solid";
import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import {
  BAR_CACHE_TTL_MS,
  fetchUsageDashboard,
  fmtCompact,
  type MetricBar,
  POPUP_CACHE_TTL_MS,
  type ProviderCard,
  readCachedUsageDashboard,
  type UsageDashboardData,
} from "./fetch.ts";
function el(tag: string, props: Record<string, any> | null, ...children: any[]) {
  const node = createElement(tag);
  if (props) {
    for (const k of Object.keys(props)) {
      if (k === "ref") {
        use(props.ref, node);
        continue;
      }
      const desc = Object.getOwnPropertyDescriptor(props, k);
      if (desc?.get) {
        effect(() => setProp(node, k, desc.get!()));
      } else if (typeof props[k] === "function" && !k.startsWith("on") && k !== "renderBefore") {
        effect(() => setProp(node, k, props[k]()));
      } else {
        setProp(node, k, props[k]);
      }
    }
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (typeof child === "function") {
      insert(node, child);
    } else if (typeof child === "string" || typeof child === "number") {
      insertNode(node, createTextNode(String(child)));
    } else {
      insertNode(node, child);
    }
  }
  return node;
}

let activeContext: TuiPluginContext | null = null;

const FALLBACK_C = {
  bg: RGBA.fromInts(16, 20, 28, 255),
  cardBg: RGBA.fromInts(23, 29, 40, 255),
  cardAlt: RGBA.fromInts(20, 25, 35, 255),
  selectedBg: RGBA.fromInts(32, 46, 68, 255),
  border: RGBA.fromInts(46, 58, 78, 255),
  accent: RGBA.fromInts(88, 166, 255, 255),
  good: RGBA.fromInts(63, 185, 80, 255),
  warn: RGBA.fromInts(210, 153, 34, 255),
  bad: RGBA.fromInts(248, 81, 73, 255),
  text: RGBA.fromInts(230, 237, 243, 255),
  muted: RGBA.fromInts(139, 148, 158, 255),
  dim: RGBA.fromInts(88, 96, 105, 255),
};

function dialogSurface(): any {
  try {
    return activeContext?.theme?.surface("dialog");
  } catch {
    return undefined;
  }
}

const C = {
  bg: () => dialogSurface()?.background?.base ?? FALLBACK_C.bg,
  cardBg: () =>
    dialogSurface()?.background?.raised?.base ??
    dialogSurface()?.background?.base ??
    FALLBACK_C.cardBg,
  cardAlt: () =>
    dialogSurface()?.background?.raised?.base ??
    dialogSurface()?.background?.base ??
    FALLBACK_C.cardAlt,
  selectedBg: () =>
    dialogSurface()?.background?.action?.primary?.focused ?? FALLBACK_C.selectedBg,
  selectedText: () =>
    dialogSurface()?.text?.action?.primary?.focused ??
    dialogSurface()?.text?.base ??
    FALLBACK_C.accent,
  border: () => dialogSurface()?.border?.base ?? FALLBACK_C.border,
  accent: () => dialogSurface()?.text?.action?.primary?.base ?? FALLBACK_C.accent,
  cyan: () => dialogSurface()?.text?.action?.primary?.base ?? FALLBACK_C.accent,
  purple: () => dialogSurface()?.text?.action?.primary?.base ?? FALLBACK_C.accent,
  good: () => dialogSurface()?.text?.feedback?.success?.base ?? FALLBACK_C.good,
  warn: () => dialogSurface()?.text?.feedback?.warning?.base ?? FALLBACK_C.warn,
  bad: () => dialogSurface()?.text?.feedback?.error?.base ?? FALLBACK_C.bad,
  text: () => dialogSurface()?.text?.base ?? FALLBACK_C.text,
  muted: () => dialogSurface()?.text?.muted ?? FALLBACK_C.muted,
  dim: () => dialogSurface()?.text?.subtle ?? dialogSurface()?.text?.muted ?? FALLBACK_C.dim,
};

function statusColor(s: "good" | "warn" | "bad" | "neutral") {
  if (s === "good") return C.good;
  if (s === "warn") return C.warn;
  if (s === "bad") return C.bad;
  return C.accent;
}

function renderBar(pct: number, width = 18): { filled: string; empty: string } {
  const clamped = Math.max(0, Math.min(100, pct));
  const fillCount = Math.round((clamped / 100) * width);
  return {
    filled: "█".repeat(fillCount),
    empty: "░".repeat(Math.max(0, width - fillCount)),
  };
}

function stripJsonComments(s: string): string {
  return s.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
}

function hasDevtoolsBarInScene(root: any): boolean | null {
  if (!root || typeof root.getChildren !== "function") return null;
  const stack: any[] = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node) continue;
    try {
      const content = String(node.content ?? "");
      if (content === "DevTools" || content === "Experiments" || content.startsWith("RSS ") || content.startsWith("Heap ")) {
        return true;
      }
      const children = typeof node.getChildren === "function" ? node.getChildren() : node.children;
      if (Array.isArray(children)) {
        for (const ch of children) stack.push(ch);
      }
    } catch {}
  }
  // Nothing matched: undetermined, let the caller fall back to cli.json/kv.json.
  return null;
}

function isDevtoolsEnabled(context?: TuiPluginContext): boolean {
  const root = (context?.renderer as any)?.root;
  const inScene = hasDevtoolsBarInScene(root);
  if (inScene !== null) return inScene;

  try {
    const home = homedir();
    const cliPaths = [
      join(home, ".config", "opencode", "cli.json"),
      join(home, ".config", "opencode", "cli.jsonc"),
    ];
    for (const p of cliPaths) {
      if (!existsSync(p)) continue;
      const parsed = JSON.parse(stripJsonComments(readFileSync(p, "utf8")));
      if (typeof parsed?.debug?.devtools === "boolean") {
        return parsed.debug.devtools;
      }
    }
    const kvPath = join(home, ".local", "state", "opencode", "kv.json");
    if (existsSync(kvPath)) {
      const kv = JSON.parse(readFileSync(kvPath, "utf8"));
      if (typeof kv?.["debug.devtools"] === "boolean") {
        return kv["debug.devtools"];
      }
    }
  } catch {}
  return false;
}

const [homeSlotCount, setHomeSlotCount] = createSignal(0);
const [sharedDashboardData, setSharedDashboardData] = createSignal<UsageDashboardData | null>(
  readCachedUsageDashboard(BAR_CACHE_TTL_MS).data
);
function UsageFooterBar(props: { context: TuiPluginContext; slot: "home" | "prompt" }) {
  activeContext = props.context;
  const [visible, setVisible] = createSignal<boolean>(isDevtoolsEnabled(props.context));

  const load = async (force = false) => {
    try {
      const res = await fetchUsageDashboard({ forceRefresh: force, ttlMs: BAR_CACHE_TTL_MS });
      setSharedDashboardData(res);
    } catch {}
  };

  onMount(() => {
    if (props.slot === "home") {
      setHomeSlotCount((c) => c + 1);
    }

    const checkVisibility = () => {
      setVisible(isDevtoolsEnabled(props.context));
      // Provider refresh visibility is independent of session handoff monitoring.
    };

    const isBarShown = () => {
      return visible();
    };

    checkVisibility();
    if (isBarShown()) load(false);

    const visTimer = setInterval(() => {
      const wasShown = isBarShown();
      checkVisibility();
      if (isBarShown() && (!wasShown || readCachedUsageDashboard(BAR_CACHE_TTL_MS).isStale)) {
        load(false);
      }
    }, 2000);

    const dataTimer = setInterval(() => {
      if (isBarShown()) load(false);
    }, BAR_CACHE_TTL_MS);

    onCleanup(() => {
      if (props.slot === "home") {
        setHomeSlotCount((c) => Math.max(0, c - 1));
      }
      clearInterval(visTimer);
      clearInterval(dataTimer);
    });
  });

  const shouldRender = createMemo(() => {
    if (!visible()) return false;
    if (props.slot === "prompt" && homeSlotCount() > 0) return false;
    return true;
  });

  const summary = createMemo(() => {
    const d = sharedDashboardData();
    if (!d) return null;

    const items = d.cards.map((c) => {
      const shortName = c.name.replace(/\s*\(.*?\)/g, "");

      const detail =
        c.error
          ? "ERR"
          : c.pctLeft !== null && c.pctLeft !== undefined
            ? `${Math.round(c.pctLeft)}% left`
             : c.primaryValue || c.badge;

      return { name: shortName, detail: `${detail}${c.stale ? " (cached)" : ""}`, status: c.stale ? "warn" as const : c.badgeStatus };
    });

    return {
      mode: "cards" as const,
      items,
    };
  });

  return createComponent(Show, {
    get when() {
      return shouldRender();
    },
    get children() {
      return el(
        "box",
        {
          flexDirection: "row",
          justifyContent: "space-between",
          paddingLeft: 1,
          paddingRight: 1,
          width: "100%",
        },
        el(
          "box",
          {
            flexDirection: "row",
            gap: 2,
          },
          el(
            "box",
            {
              flexDirection: "row",
              gap: 2,
            },
            createComponent(Show, {
              get when() {
                return summary();
              },
              get fallback() {
                return el("text", { fg: C.dim }, "loading...");
              },
              children: (s: () => NonNullable<ReturnType<typeof summary>>) =>
                createComponent(Show, {
                  get when() {
                     return s().items.length > 0;
                  },
                   get fallback() { return el("text", { fg: C.muted }, "No provider accounts configured"); },
                  get children() {
                    return createComponent(For, {
                      get each() {
                        const cardsSummary = s() as Extract<
                          NonNullable<ReturnType<typeof summary>>,
                          { mode: "cards" }
                        >;
                        return cardsSummary.items;
                      },
                      children: (item: {
                        name: string;
                        detail: string;
                        status: "good" | "warn" | "bad" | "neutral";
                      }) =>
                        el(
                          "box",
                          {
                            flexDirection: "row",
                            gap: 1,
                          },
                          el("text", { fg: C.muted }, `${item.name}:`),
                          el("text", { fg: statusColor(item.status) }, item.detail)
                        ),
                    });
                  },
                }),
            })
          )
        )
      );
    },
  });
}

function buildRemainingBar(pctLeft: number | null | undefined, width = 18): string {
  if (pctLeft === null || pctLeft === undefined) return "█".repeat(width);
  const clamped = Math.max(0, Math.min(100, pctLeft));
  const filled = Math.round((clamped / 100) * width);
  return "█".repeat(filled) + "░".repeat(Math.max(0, width - filled));
}

function CardView(props: { card: ProviderCard }) {
  const c = props.card;
  const color = statusColor(c.badgeStatus);
  const bar = buildRemainingBar(c.pctLeft, 18);
  const pctLabel =
    c.error
      ? "ERROR"
      : c.pctLeft !== null && c.pctLeft !== undefined
        ? `${c.pctLeft.toFixed(1)}% left`
        : c.badge || "ACTIVE";
  const usedLine =
    c.usedLabel || c.limitLabel
      ? [c.usedLabel, c.limitLabel].filter(Boolean).join("  ·  ")
      : c.metrics[0]
        ? `${c.metrics[0].used} / ${c.metrics[0].total}`
        : "";

  return el(
    "box",
    {
      flexDirection: "column",
      width: "49%",
      backgroundColor: C.cardBg,
      border: true,
      borderColor: C.border,
      paddingLeft: 2,
      paddingRight: 2,
      paddingTop: 1,
      paddingBottom: 1,
    },
    el(
      "box",
      {
        flexDirection: "row",
        justifyContent: "space-between",
        width: "100%",
      },
      el("text", { fg: C.cyan }, `◆ ${c.name}`),
      el("text", { fg: C.muted }, c.plan || c.subtitle)
    ),
    el(
      "box",
      {
        flexDirection: "row",
        gap: 1,
        marginTop: 1,
      },
      el("text", { fg: color }, c.primaryValue || c.badge),
      el("text", { fg: C.muted }, c.primaryLabel || "")
    ),
    el(
      "box",
      {
        flexDirection: "row",
        gap: 1,
        marginTop: 1,
      },
      el("text", { fg: color }, bar),
      el("text", { fg: color }, pctLabel)
    ),
    el(
      "box",
      {
        flexDirection: "column",
        marginTop: 1,
      },
      el("text", { fg: C.text }, usedLine),
      el("text", { fg: C.muted }, c.error || c.extraLabel || c.footer)
    )
  );
}

const EMPTY_DASHBOARD_DATA: UsageDashboardData = {
  updatedAt: "loading...",
  cards: [],
};

function UsageDialog(props: {
  context: TuiPluginContext;
  initialData: UsageDashboardData | null;
  needsBackgroundRefresh?: boolean;
  onClose: () => void;
}) {
  activeContext = props.context;
  const [data, setData] = createSignal<UsageDashboardData>(
    props.initialData || sharedDashboardData() || EMPTY_DASHBOARD_DATA
  );
  const [loading, setLoading] = createSignal(false);
  const refresh = async (force = true) => {
    if (loading()) return;
    setLoading(true);
    try {
      const next = await fetchUsageDashboard({ forceRefresh: force, ttlMs: POPUP_CACHE_TTL_MS });
      setData(next);
      setSharedDashboardData(next);
    } finally {
      setLoading(false);
    }
  };

  onMount(() => {
    if (!props.initialData || props.needsBackgroundRefresh) {
      refresh(false);
    }
    const keyInput = props.context.renderer.keyInput as any;
    const handler = (key: any) => {
      if (key.name === "r" && !key.ctrl && !key.meta) {
        key.preventDefault?.();
        key.stopPropagation?.();
        refresh(true);
      } else if (key.name === "q" && !key.ctrl && !key.meta) {
        key.preventDefault?.();
        key.stopPropagation?.();
        props.onClose();
      }
    };
    if (typeof keyInput.prependListener === "function") {
      keyInput.prependListener("keypress", handler);
    } else {
      keyInput.on?.("keypress", handler);
    }
    onCleanup(() => {
      if (typeof keyInput.removeListener === "function") {
        keyInput.removeListener("keypress", handler);
      } else {
        keyInput.off?.("keypress", handler);
      }
    });
  });

  const cardPairs = () => {
    const c = data().cards;
    const rows: ProviderCard[][] = [];
    for (let i = 0; i < c.length; i += 2) {
      rows.push(c.slice(i, i + 2));
    }
    return rows;
  };

  return el(
    "box",
    {
      flexDirection: "column",
      width: "100%",
      backgroundColor: C.bg,
      paddingLeft: 2,
      paddingRight: 2,
      paddingTop: 1,
      paddingBottom: 1,
      gap: 1,
    },
    el(
      "box",
      {
        flexDirection: "row",
        justifyContent: "space-between",
        border: ["bottom"],
        borderColor: C.border,
        paddingBottom: 1,
      },
      el(
        "box",
        {
          flexDirection: "row",
          gap: 2,
        },
        el("text", { fg: C.accent }, "opencode / usage"),
        el(
          "text",
          {
            get fg() {
              return loading() ? C.warn() : C.muted();
            },
          },
          () => (loading() ? "Refreshing..." : `Updated ${data().updatedAt}`)
        )
      ),
      el(
        "text",
        { fg: C.muted },
        "[r] refresh  [q/esc] close"
      )
    ),
    el(
      "box",
      {
        flexDirection: "column",
        gap: 1,
        width: "100%",
      },
      createComponent(Show, {
        get when() {
          return data().cards.length > 0;
        },
        get fallback() {
          return el(
            "box",
            {
              flexDirection: "row",
              justifyContent: "space-between",
              backgroundColor: C.cardAlt,
              border: true,
              borderColor: C.border,
              paddingLeft: 2,
              paddingRight: 2,
              paddingTop: 1,
              paddingBottom: 1,
            },
            el(
              "text",
              { fg: C.muted },
              "No provider accounts configured. Add accounts in ~/.config/opencode/usage-providers.json."
            ),
            el("text", { fg: C.cyan }, "Provider balances and quotas")
          );
        },
        get children() {
          return createComponent(For, {
            get each() {
              return cardPairs();
            },
            children: (pair: ProviderCard[]) =>
              el(
                "box",
                {
                  flexDirection: "row",
                  gap: 2,
                  width: "100%",
                },
                createComponent(For, {
                  each: pair,
                  children: (card: ProviderCard) => createComponent(CardView, { card }),
                })
              ),
          });
        },
      })
    ),
  );
}
export const tui = {
  id: "opencode-usage-balance",
  async setup(context: TuiPluginContext) {
    activeContext = context;
    const openUsageDialog = () => {
      const cached = readCachedUsageDashboard(POPUP_CACHE_TTL_MS);
      const initialData = cached.data || sharedDashboardData();
      if (initialData) {
        setSharedDashboardData(initialData);
      }
      context.ui.dialog.show(
        () =>
          createComponent(UsageDialog, {
            context,
            initialData,
            needsBackgroundRefresh: !initialData || cached.isStale,
            onClose: () => context.ui.dialog.clear(),
          }),
        () => {}
      );
      context.ui.dialog.set({
        size: "xlarge",
        centered: true,
      });
    };
    context.ui.slot({
      after: "prompt.footer",
      render() {
        return createComponent(UsageFooterBar, { context, slot: "prompt" });
      },
    });

    context.ui.slot({
      after: "home.footer",
      render() {
        return createComponent(UsageFooterBar, { context, slot: "home" });
      },
    });

    context.ui.slot({
      append: "app",
      render() {
        context.keymap.layer(() => ({
          mode: "global",
          priority: 10,
          commands: [
            {
              id: "usage.show",
              title: "Live Provider Quotas Dashboard (/usage)",
              section: "System",
              slash: {
                name: "usage",
              },
              run() {
                openUsageDialog();
              },
            },
          ],
        }));
        return null;
      },
    });
  },
};

export default tui;
