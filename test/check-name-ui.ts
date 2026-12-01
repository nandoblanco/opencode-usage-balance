import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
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
  for (const custom of [false, true]) {
    const name = custom ? "My Balance" : "Usage Balance";
    for (const width of [375, 1440]) {
      const context = await browser.newContext({ viewport: { width, height: 900 } });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (error: Error) => errors.push(error.message));
      page.on("console", (message: any) => { if (message.type() === "error") errors.push(message.text()); });
      await page.route("http://usage.test/**", async (route: any) => {
        const path = new URL(route.request().url()).pathname;
        if (path === "/solid.js") return route.fulfill({ contentType: "text/javascript", body: readFileSync(join(root, "node_modules/solid-js/dist/solid.js"), "utf8") });
        if (path === "/web.js") return route.fulfill({ contentType: "text/javascript", body: readFileSync(join(root, "node_modules/solid-js/web/dist/web.js"), "utf8") });
        if (path === "/plugin.js") return route.fulfill({ contentType: "text/javascript", body: readFileSync(join(root, "dist/gui-experimental.cjs"), "utf8") });
        return route.fulfill({ contentType: "text/html", body: '<!DOCTYPE html><html lang="en"><head><title>Usage Balance name verification</title><script type="importmap">{"imports":{"solid-js":"/solid.js"}}</script><style>:root { --v2-text-text-base:#ededed; --v2-text-text-muted:#b0b0b0; --v2-text-text-faint:#999; --v2-background-bg-base:#171717; --v2-background-bg-layer-02:#2c2c2c; --v2-border-border-muted:#333; --v2-border-border-strong:#777; --v2-overlay-simple-overlay-pressed:#333; } body { margin:0; background:#171717; color:#ededed; font-family:Segoe UI,sans-serif; } button { color:#ededed; background:#292929; border:1px solid #444; border-radius:6px; padding:6px 10px; } aside { padding:8px; } [role="dialog"] { background:#171717; }</style></head><body><header data-slot="titlebar-v2"><div><button aria-label="Search">Search</button></div></header><aside><button data-action="vertical-tabs-search">Search</button></aside><section id="cards"></section><main id="panel"></main><section id="modal"></section></body></html>' });
      });
      await page.goto("http://usage.test/");
      await page.evaluate(async ({ custom }) => {
        const solid = await import("/solid.js");
        const web = await import("/web.js");
        const w = window as any;
        const registrations: any[] = [];
        const api = { dashboard: async () => ({ updatedAt: "12:00:00", cards: [{ id: "account", name: "Test Account", subtitle: "Test", primaryValue: "7,500", pctLeft: 75, badge: "75% left", badgeStatus: "good", metrics: [], footer: "" }] }) };
        const ctx = { id: "opencode-usage-balance", options: custom ? { displayName: "My Balance" } : {}, sessions: { current: () => w.session }, servers: { list: () => [] }, client: { rpc: () => api },
          ui: {
            Button: (props: any) => { const button = document.createElement("button"); button.textContent = props.children; button.onclick = props.onClick; return button; },
            Dialog: (props: any) => { const dialog = document.createElement("div"); dialog.setAttribute("role", "dialog"); dialog.setAttribute("aria-label", props.title); web.insert(dialog, () => props.children); return dialog; }
          },
          dialogs: { open: (render: any) => { const close = web.render(() => render({ close: () => close() }), document.querySelector("#modal")); return { close }; } },
          layout: { open: () => { w.opens++; }, state: () => "open" }, toast: { show: (toast: any) => { throw new Error(toast.title); } },
          t: (key: string, params: Record<string, string> = {}) => { let text = w.exports.default.i18n.en[key] ?? key; for (const [key, value] of Object.entries(params)) text = text.replaceAll(`{{${key}}}`, value); return text; },
          add: (kind: string, value: any) => { registrations.push({ kind, value }); if (kind === "Style") { const style = document.createElement("style"); style.textContent = value; document.head.append(style); } }
        };
        w.session = {};
        w.opens = 0;
        w.registrations = registrations;
        w.solid = solid;
        w.web = web;
        w.ctx = ctx;
        w.exports = {};
        w.require = (name: string) => name === "solid-js" ? solid : name === "solid-js/web" ? web : { Plugin: { define: (value: any) => value }, Slot: "Slot", Style: "Style", Command: "Command", MenuItem: "MenuItem", Panel: "Panel" };
      }, { custom });
      await page.addScriptTag({ url: "http://usage.test/plugin.js" });
      await page.evaluate(() => {
        const w = window as any;
        w.solid.createRoot(() => {
          w.exports.default.setup(w.ctx);
          w.web.render(() => w.registrations.find((item: any) => item.kind === "Slot").value.render(), document.querySelector("#cards"));
          w.disposePanel = w.web.render(() => w.registrations.find((item: any) => item.kind === "Panel").value.render(), document.querySelector("#panel"));
        });
      });
      await page.getByText("Updated 12:00:00", { exact: true }).waitFor();
      assert.equal(await page.locator(".olu-top-bar strong").textContent(), name);
      assert.equal(await page.locator('[data-action="vertical-tabs-usage"] span').textContent(), name);
      assert.equal(await page.locator('[data-action="titlebar-usage"]').getAttribute("title"), `${name} (Ctrl+Shift+U)`);
      const labels = await page.evaluate(() => {
        const w = window as any;
        return w.registrations.filter((item: any) => item.kind === "Command" || item.kind === "MenuItem").map((item: any) => item.value().title).concat(w.registrations.find((item: any) => item.kind === "Panel").value.list({ open: ["usage"] })[0].title);
      });
      assert.deepEqual(labels, [`${name}...`, `Toggle ${name} Panel`, name, name]);
      assert.ok((await page.locator(".olu-usage-pill").getAttribute("title"))?.endsWith(`Click to open ${name}`));
      await page.locator('[data-action="vertical-tabs-usage"]').click();
      await page.locator('[data-action="titlebar-usage"]').click();
      assert.equal(await page.evaluate(() => (window as any).opens), 2);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await page.screenshot({ path: join(root, `.screenshots/name-${custom ? "custom" : "default"}-${width}.png`) });
      if (width === 1440) {
        await page.evaluate(() => { const w = window as any; w.disposePanel(); w.session = null; });
        await page.locator('[data-action="titlebar-usage"]').click();
        await page.getByRole("dialog", { name, exact: true }).waitFor();
        await page.getByText("Updated 12:00:00", { exact: true }).waitFor();
        assert.equal(await page.locator('[role="dialog"] .olu-top-bar strong').textContent(), name);
        await page.screenshot({ path: join(root, `.screenshots/name-${custom ? "custom" : "default"}-modal-${width}.png`) });
      }
      assert.deepEqual(errors, []);
      await context.close();
      console.log(`PASS: ${name} at ${width}px, labels, sidebar/titlebar actions, tooltip, ${width === 1440 ? "fallback dialog, " : ""}no console errors or overflow`);
    }
  }
} finally {
  await browser.close();
}
