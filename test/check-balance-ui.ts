import assert from "node:assert/strict";
import { readFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

// Local UI-check utility, not part of npm test. Set OPENCODE_USAGE_PLAYWRIGHT_DIR
// to a directory containing a Playwright installation to run it against a local host.
const require = createRequire(
  process.env.OPENCODE_USAGE_PLAYWRIGHT_DIR
    ? join(process.env.OPENCODE_USAGE_PLAYWRIGHT_DIR, "package.json")
    : import.meta.url
);
const { chromium } = require("playwright");
const root = join(import.meta.dirname, "..");
mkdirSync(join(root, ".screenshots"), { recursive: true });
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error: Error) => errors.push(error.message));
  await page.route("http://usage.test/**", async (route: any) => {
    const name = new URL(route.request().url()).pathname;
    if (name === "/solid.js") return route.fulfill({ contentType: "text/javascript", body: readFileSync(join(root, "node_modules/solid-js/dist/solid.js"), "utf8") });
    if (name === "/web.js") return route.fulfill({ contentType: "text/javascript", body: readFileSync(join(root, "node_modules/solid-js/web/dist/web.js"), "utf8") });
    if (name === "/plugin.cjs") return route.fulfill({ body: readFileSync(join(root, "dist/gui-experimental.cjs"), "utf8") });
    return route.fulfill({ contentType: "text/html", body: '<!DOCTYPE html><html><head><title>Usage plugin verification</title><script type="importmap">{"imports":{"solid-js":"/solid.js"}}</script></head><body><header id="header"></header><main id="panel"></main></body></html>' });
  });
  await page.goto("http://usage.test/");
  await page.evaluate(async () => {
    const solid = await import("/solid.js");
    const web = await import("/web.js");
    const registrations: any[] = [];
    const timers: any[] = [];
    const card = (name: string) => ({ id: name, name, subtitle: "Test", primaryValue: "7,500", pctLeft: 75, badge: "75% left", badgeStatus: "good", metrics: [], footer: "" });
    const state = { cards: [card("Usage 1"), card("Usage 2")], updatedAt: "12:00:00" };
    const session = {};
    const api = { dashboard: async () => structuredClone(state) };
     const ctx = { id: "opencode-usage-balance", options: {}, sessions: { current: () => session }, servers: { list: () => [] }, client: { rpc: () => api },
      ui: { Button: (props: any) => { const button = document.createElement("button"); button.textContent = props.children; button.onclick = props.onClick; return button; } },
      layout: { open: () => { (window as any).opens++; } }, toast: { show: () => { throw new Error("Unexpected toast"); } }, t: (key: string) => key,
      add: (kind: string, value: any) => { registrations.push({ kind, value }); if (kind === "Style") { const style = document.createElement("style"); style.textContent = value; document.head.append(style); } }
    };
    (window as any).opens = 0;
    (window as any).state = state;
    (window as any).timers = timers;
    window.setInterval = ((callback: any, delay: number) => { timers.push({ callback, delay }); return timers.length; }) as any;
    const pluginApi = { Plugin: { define: (value: any) => value }, Slot: "Slot", Style: "Style", Command: "Command", MenuItem: "MenuItem", Panel: "Panel" };
    const exports: any = {};
    const code = await (await fetch("/plugin.cjs")).text();
    new Function("exports", "require", code)(exports, (name: string) => name === "solid-js" ? solid : name === "solid-js/web" ? web : pluginApi);
    solid.createRoot(() => {
      exports.default.setup(ctx);
      web.render(() => registrations.find(item => item.kind === "Slot").value.render(), document.querySelector("#header"));
      web.render(() => registrations.find(item => item.kind === "Panel").value.render(), document.querySelector("#panel"));
    });
  });
  await page.getByRole("button", { name: /Usage 1 75%/ }).waitFor();
  for (const width of [1280, 426]) {
    await page.setViewportSize({ width, height: 720 });
    await page.screenshot({ path: join(root, `.screenshots/balance-live-${width}.png`) });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  }
  await page.getByRole("button", { name: /Usage 1 75%/ }).click();
  assert.equal(await page.evaluate(() => (window as any).opens), 1);
  await page.evaluate(async () => {
    const w = window as any;
    w.state.cards = w.state.cards.map((card: any) => ({ ...card, stale: true, refreshError: "Temporary connection failure" }));
    await w.timers.find((timer: any) => timer.delay === 30_000).callback();
  });
  await page.getByRole("button", { name: /Usage 1 75% \(cached\)/ }).waitFor();
  await page.screenshot({ path: join(root, ".screenshots/balance-cached-426.png") });
  await page.evaluate(() => { const w = window as any; w.state.cards = w.state.cards.map(({ stale, refreshError, ...card }: any) => ({ ...card, pctLeft: 64, primaryValue: "6,400" })); });
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await page.getByRole("button", { name: /Usage 1 64%/ }).waitFor();
  assert.equal(await page.getByText("(cached)", { exact: false }).count(), 0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.screenshot({ path: join(root, ".screenshots/balance-recovered-426.png") });
  assert.deepEqual(errors, []);
  await page.addStyleTag({ content: ':root { --v2-text-text-base:#ededed; --v2-text-text-muted:#b0b0b0; --v2-text-text-faint:#999; --v2-background-bg-base:#171717; --v2-background-bg-layer-02:#2c2c2c; --v2-border-border-muted:#333; --v2-border-border-strong:#777; --v2-overlay-simple-overlay-pressed:#333; } body { margin:0; background:#171717; font-family:Segoe UI,sans-serif; } button { color:#ededed; background:#292929; border:1px solid #444; border-radius:6px; padding:6px 10px; }' });
  await page.evaluate(() => {
    const w = window as any;
    w.state.models = [];
    w.state.modelErrors = [{ provider: "Usage 1", message: "HTTP 503" }];
  });
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await page.getByRole("button", { name: "Usage 1", exact: true }).click();
  await page.getByRole("status").waitFor();
  assert.equal(await page.locator(".olu-kpi-value").allTextContents().then((values: string[]) => values.every(value => value === "Unavailable")), true);
  assert.equal(await page.getByText("No model activity recorded for this timeframe.", { exact: true }).count(), 0);
  for (const width of [820, 426]) {
    await page.setViewportSize({ width, height: 900 });
    await page.screenshot({ path: join(root, `.screenshots/breakdown-unavailable-${width}.png`) });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    assert.equal(await page.locator(".olu-kpi-card").evaluateAll((cards: Element[]) => cards.some(card => card.scrollWidth > card.clientWidth)), false);
  }
  await page.getByRole("button", { name: "Usage 2", exact: true }).click();
  assert.equal(await page.getByRole("status").count(), 0);
  assert.equal(await page.locator(".olu-kpi-value").last().textContent(), "0");
  await page.getByText("No model activity recorded for this timeframe.", { exact: true }).waitFor();
  await page.evaluate(() => {
    const w = window as any;
    w.state.models = [{ provider: "Usage 2", model: "test-model", requests: 7, inputTokens: 1000, outputTokens: 200, cacheTokens: 3000, totalTokens: 4200, costLabel: "5 cr" }];
  });
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await page.getByRole("button", { name: "All Accounts", exact: true }).click();
  await page.getByText(/Totals below are partial/).waitFor();
  assert.equal(await page.locator("tbody tr").count(), 1);
  await page.setViewportSize({ width: 820, height: 900 });
  await page.screenshot({ path: join(root, ".screenshots/breakdown-partial-820.png") });
  await page.evaluate(() => {
    const w = window as any;
    w.state.modelErrors = [];
    w.state.models = [{ provider: "Usage 1", model: "gpt-6-1-sol", requests: 177, inputTokens: 1000, outputTokens: 200, cacheTokens: 3000, totalTokens: 4200, costLabel: "285 cr" }];
  });
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await page.getByRole("button", { name: "Usage 1", exact: true }).click();
  await page.getByRole("cell", { name: "gpt-6-1-sol", exact: true }).waitFor();
  assert.equal(await page.getByRole("status").count(), 0);
  assert.equal(await page.locator(".olu-kpi-value").last().textContent(), "177");
  for (const name of ["This Week", "This Month", "All Time", "Date Range", "Today"]) {
    await page.getByRole("tab", { name, exact: true }).click();
    await page.getByText(/^Updated /).waitFor();
    await page.waitForFunction((label: string) => [...document.querySelectorAll('[role="tab"]')].some(tab => tab.textContent?.trim() === label && tab.getAttribute("aria-selected") === "true" && tab.classList.contains("olu-segment--active")), name);
    if (name === "Date Range") {
      await page.getByLabel("From", { exact: true }).fill("2026-11-01");
      await page.getByLabel("To", { exact: true }).fill("2026-11-19");
      await page.getByRole("button", { name: "Apply Range" }).click();
      await page.getByText(/^Updated /).waitFor();
    }
  }
  await page.waitForFunction(() => document.querySelectorAll('input[type="date"]').length === 0 && document.querySelector('.olu-segment--active')?.textContent?.trim() === "Today");
  for (const width of [820, 426]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.screenshot({ path: join(root, `.screenshots/breakdown-recovered-${width}.png`) });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    assert.equal(await page.locator(".olu-kpi-card").evaluateAll((cards: Element[]) => cards.some(card => card.scrollWidth > card.clientWidth)), false);
  }
  assert.deepEqual(errors, []);
  console.log("PASS: breakdown unavailable, partial, valid-empty, recovered, account filters, all timeframe tabs and date-range apply; no page/KPI overflow or page errors at 820/426px.");
  const tui = readFileSync(join(root, "src/tui.ts"), "utf8");
  const tokens = readFileSync(join(root, "../opencode-local-tokens/src/tui.ts"), "utf8");
  assert.ok(!tui.includes('el("text", { fg: C.dim }, "/usage")'));
  assert.ok(!tokens.includes('"/tokens · /handoff"'));
  console.log("PASS: actual desktop bundle renders live/cached/recovered balances, scheduled polling and manual refresh update the header, pill click opens usage, 1280/426px have no overflow or page errors; terminal hint source checks passed.");
} finally {
  await browser.close();
}
