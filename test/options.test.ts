import assert from "node:assert/strict";
import { test } from "node:test";
import { usageDisplayName } from "../src/options.ts";
import { UsageRpc } from "../src/rpc.ts";
import { server } from "../src/server.ts";

test("Desktop name defaults to Usage Balance for missing, blank, or invalid options", () => {
  for (const options of [{}, { displayName: "  " }, { displayName: 12 }, { displayName: null }]) {
    assert.equal(usageDisplayName(options), "Usage Balance");
  }
});

test("Desktop name preserves a custom account label as plain text", () => {
  assert.equal(usageDisplayName({ displayName: " My Balance " }), "My Balance");
  assert.equal(usageDisplayName({ displayName: '<img src=x onerror="alert(1)">' }), '<img src=x onerror="alert(1)">');
});

test("server and RPC use the renamed plugin identity", () => {
  assert.equal(server.id, "opencode-usage-balance");
  assert.equal(UsageRpc.id, server.id);
});
