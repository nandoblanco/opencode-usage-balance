#!/usr/bin/env node
"use strict";
import { fetchUsageDashboard, formatUsageDashboardCli } from "./src/fetch.ts";
const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) console.log("opencode-usage-balance [dashboard|check|quotas] [--refresh]\nProvider balances and quotas only.");
else if (args.some(arg => !["dashboard", "check", "quotas", "--refresh", "-r"].includes(arg))) { console.error("Unknown option. Token analytics now belong to opencode-tokens."); process.exitCode = 1; }
else fetchUsageDashboard({ forceRefresh: args.includes("--refresh") || args.includes("-r") }).then(data => console.log(formatUsageDashboardCli(data))).catch(error => { console.error(error.message); process.exitCode = 1; });
