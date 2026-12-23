import assert from "node:assert/strict";
import test from "node:test";
import {
  modelDiscovery,
  providerConnection,
  needsAttention,
  discoveryHint,
} from "../lib/kyler/provider-status.ts";

test("provider status distinguishes authentication, permissions and transport failures", () => {
  assert.equal(providerConnection("authentication_failed").label, "Authentication failed");
  assert.equal(providerConnection("permission_denied").label, "Permission denied");
  assert.equal(providerConnection("network_error").label, "Network error");
  assert.equal(providerConnection("connected").label, "Connected");
  assert.equal(providerConnection("reachable").label, "Reachable");
});
test("model-list failure and unverified connection remain separate", () => {
  assert.match(modelDiscovery("stale"), /saved models remain available/);
  assert.equal(providerConnection("stale").label, "Not tested");
  assert.match(modelDiscovery("disabled"), /disabled/);
});

test("model list failures alone never flag a provider", () => {
  for (const status of ["connected", "reachable", "untested"]) {
    const provider = {
      status,
      discovery_status: "stale",
      discovery_error: "Model discovery connection failed",
    };
    assert.equal(needsAttention(provider), false);
  }
  assert.equal(needsAttention({ status: "network_error" }), true);
  assert.equal(needsAttention({ status: "authentication_failed" }), true);
  assert.equal(
    discoveryHint("Model discovery DNS lookup failed PRIVATE"),
    "Model list request: DNS lookup failed.",
  );
  assert.equal(discoveryHint("PRIVATE"), null);
});
