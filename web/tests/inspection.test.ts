import assert from "node:assert/strict";
import test from "node:test";
import {
  contextUsage,
  windowAllocation,
  contextTrend,
  type InspectionAnalytics,
  memoryTagCounts,
  memoryRange,
  groupRollout,
  rolloutStats,
  memoryActivityBuckets,
  modelThroughput,
  contextComponents,
  formatCheckpointTokens,
  tokenCount,
  mergeRollout,
  type RequestSnapshot,
  type RolloutItem,
} from "../lib/kyler/inspection.ts";
import { watchInspection } from "../lib/kyler/inspection-refresh.ts";
import { permittedPath } from "../lib/kyler/server.ts";

const request: RequestSnapshot = {
  execution_id: "execution",
  step: 2,
  timestamp_ms: 1000,
  budget: {
    model: "fixed-model",
    context_tokens: 1000,
    sliding_window_tokens: 600,
    input_limit: 800,
    output_tokens: 100,
    safety_tokens: 20,
  },
  estimated_input_tokens: 400,
  provider_input_tokens: null,
  components: [],
  retrieved_memory_keys: [],
  visible_events: 4,
  window_start: 0,
};

test("context occupancy uses the captured request budget and distinguishes estimates", () => {
  assert.equal(contextUsage(null), null);
  assert.deepEqual(contextUsage(request), {
    tokens: 400,
    capacity: 1000,
    percent: 40,
    estimated: true,
  });
  assert.deepEqual(contextUsage({ ...request, provider_input_tokens: 250 }), {
    tokens: 250,
    capacity: 1000,
    percent: 25,
    estimated: false,
  });
  assert.equal(contextUsage({ ...request, provider_input_tokens: 0 })?.tokens, 0);
});

test("rollout polling deduplicates sequence IDs and keeps committed order", () => {
  const item = (seq: number, title = "Event"): RolloutItem => ({
    seq,
    title,
    execution_id: "run",
    timestamp_ms: seq,
    kind: "tool",
    status: null,
  });
  assert.deepEqual(
    mergeRollout([item(2), item(1)], [item(2, "Updated"), item(3)]).map((value) => [
      value.seq,
      value.title,
    ]),
    [
      [1, "Event"],
      [2, "Updated"],
      [3, "Event"],
    ],
  );
});

test("inspection proxy exposes only session-scoped read operations", () => {
  for (const path of [
    "sessions/s1/rollout",
    "sessions/s1/rollout/12",
    "sessions/s1/context",
    "sessions/s1/memory/inspect",
  ]) {
    assert.equal(permittedPath(path, "GET"), true);
    assert.equal(permittedPath(path, "POST"), false);
  }
  assert.equal(permittedPath("sessions/s1/rollout/../../config", "GET"), false);
  assert.equal(permittedPath("rollout", "GET"), false);
});

test("token displays use decimal k without grouping, rounding loss, or changing units", () => {
  for (const [raw, display] of [
    [0, "0k"],
    [1, "0.001k"],
    [999, "0.999k"],
    [1000, "1k"],
    [1024, "1.024k"],
    [1248, "1.248k"],
    [8192, "8.192k"],
    [128000, "128k"],
    [131072, "131.072k"],
    [1000000, "1000k"],
    [Number.MAX_SAFE_INTEGER, "9007199254740.991k"],
  ] as const)
    assert.equal(tokenCount(raw), display);
  for (const invalid of [null, undefined, NaN, Infinity, -1, 1.5]) {
    assert.equal(tokenCount(invalid), "—");
  }
});

test("context composition reconciles estimates with actual input without mutating the snapshot", () => {
  const snapshot: RequestSnapshot = {
    ...request,
    provider_input_tokens: 250,
    components: [
      { name: "system", estimated_tokens: 101 },
      { name: "tools", estimated_tokens: 201 },
      { name: "memory", estimated_tokens: 0 },
      { name: "conversation", estimated_tokens: 98 },
    ],
  };
  assert.deepEqual(
    contextComponents(snapshot).map((p) => p.estimated_tokens),
    [63, 126, 0, 61],
  );
  assert.equal(
    snapshot.components.reduce((sum, p) => sum + p.estimated_tokens, 0),
    400,
  );
  const tiny = contextComponents({ ...snapshot, provider_input_tokens: 1 });
  assert.equal(
    tiny.reduce((sum, p) => sum + p.estimated_tokens, 0),
    1,
  );
  assert.deepEqual(
    contextComponents({ ...snapshot, provider_input_tokens: null }),
    snapshot.components,
  );
  assert.equal(contextUsage({ ...request, provider_input_tokens: -1 })?.estimated, true);
  assert.equal(contextUsage({ ...request, estimated_input_tokens: NaN }), null);
  assert.equal(
    contextUsage({ ...request, budget: { ...request.budget, context_tokens: 0 } }),
    null,
  );
});

test("rollout formatting touches only trusted token metadata and preserves raw data", () => {
  const usage = { prompt_tokens: 1000, completion_tokens: 24, total_tokens: 1024 };
  const record = {
    type: "execution_finished",
    payload: {
      execution: {
        usage,
        subagent_usage: usage,
        current_step: 2,
        state: { total_tokens: 9000 },
        events: [{ arguments: { total_tokens: 8000 } }],
      },
    },
  };
  const displayed = formatCheckpointTokens(record);
  const execution = (displayed.payload as typeof record.payload).execution;
  assert.deepEqual(execution.usage, {
    prompt_tokens: "1k",
    completion_tokens: "0.024k",
    total_tokens: "1.024k",
  });
  assert.equal(execution.current_step, 2);
  assert.equal(execution.state.total_tokens, 9000);
  assert.equal(execution.events[0].arguments.total_tokens, 8000);
  assert.equal(record.payload.execution.usage.total_tokens, 1024);
  const context = formatCheckpointTokens({
    type: "context_updated",
    payload: {
      memory: {
        last_input_tokens: 1024,
        window_start: 3,
        last_request: {
          provider_input_tokens: null,
          budget: { context_tokens: 128000 },
          components: [{ name: "system", estimated_tokens: 999 }],
        },
      },
    },
  });
  assert.match(JSON.stringify(context), /128k/);
  assert.match(JSON.stringify(context), /0\.999k/);
  assert.match(JSON.stringify(context), /—/);
  const event = {
    type: "event_recorded",
    payload: { event: { arguments: { total_tokens: 1000 } } },
  };
  assert.deepEqual(formatCheckpointTokens(event), event);
});

test("model throughput uses request output and duration and rejects missing metrics", () => {
  assert.equal(modelThroughput({ model: "fixture", output_tokens: 120, elapsed_ms: 2000 }), 60);
  for (const metrics of [
    undefined,
    null,
    { model: "fixture", output_tokens: 0, elapsed_ms: 2000 },
    { model: "fixture", output_tokens: -1, elapsed_ms: 2000 },
    { model: "fixture", output_tokens: 120, elapsed_ms: 0 },
    { model: "fixture", output_tokens: 120, elapsed_ms: NaN },
  ]) {
    assert.equal(modelThroughput(metrics), null);
  }
});

test("memory tag charts count facts once per tag and recent activity preserves failed attempts", () => {
  const entries = [
    {
      key: "one",
      content: "one",
      tags: ["rust", "rust", "ui"],
      revision: 1,
      updated_at: 1,
      source_session: "s",
    },
    { key: "two", content: "two", tags: ["rust"], revision: 1, updated_at: 1, source_session: "s" },
  ];
  assert.deepEqual(memoryTagCounts(entries), [
    { name: "rust", count: 2 },
    { name: "ui", count: 1 },
  ]);
  const common = { call_id: "call", key: null, execution_id: "e" };
  const activity = memoryActivityBuckets([
    { ...common, timestamp: 4000, action: "search", status: "error" },
    { ...common, timestamp: 4010, action: "save", status: "success" },
    { ...common, timestamp: 8000, action: "delete", status: "pending" },
  ]);
  assert.equal(activity.length, 2);
  assert.equal(activity[0].searches, 1);
  assert.equal(activity[0].writes, 1);
  assert.equal(activity[1].deletes, 1);
  assert.equal(permittedPath("sessions/session-id/analytics", "GET"), true);
  assert.equal(permittedPath("sessions/session-id/analytics", "POST"), false);
});

test("window health uses the input limit and accounts for reservations", () => {
  const allocation = windowAllocation({ ...request, provider_input_tokens: 760 });
  assert.equal(allocation?.percent, 76);
  assert.equal(allocation?.health, "Near limit");
  assert.equal(allocation?.free, 120);
  const full = windowAllocation({ ...request, provider_input_tokens: 950 });
  assert.equal(full?.free, 0);
  assert.equal(full?.overflow, 70);
  assert.equal(
    windowAllocation({ ...request, budget: { ...request.budget, context_tokens: 0 } }),
    null,
  );
});

test("trend ranges preserve request numbers and split changes in model or capacity", () => {
  const data = {
    context_request_count: 80,
    context_requests: [1, 2, 3].map((i) => ({
      execution_id: "e",
      step: i,
      timestamp_ms: i * 100,
      model: "test",
      capacity: i < 3 ? 1000 : 2000,
      input_tokens: 100,
      estimated: false,
    })),
    compactions: [{ timestamp_ms: 240, before_tokens: 800, after_tokens: 100, window_start: 1 }],
  } as InspectionAnalytics;
  const trend = contextTrend(data, 2, true);
  assert.deepEqual(
    trend.map((row) => row.input),
    [10, null, 5],
  );
  assert.equal(trend[0].name, "#79");
  assert.equal(trend[2].change, true);
  assert.equal(trend[2].compression, true);
  assert.equal(contextTrend(data, 0, false)[0].name, "#78");
  assert.deepEqual(contextTrend(undefined, 0, true), []);
});

test("inspection polling retries, pauses when hidden and discards late responses", async (t) => {
  const page = Object.assign(new EventTarget(), { hidden: false });
  Object.defineProperty(globalThis, "document", { value: page, configurable: true });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = Promise.withResolvers<Response>();
  let calls = 0;
  const received: string[] = [];
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    if (calls === 1) throw new Error("offline");
    if (calls === 2) return pending.promise;
    return Response.json({ session_id: "s" });
  });
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
  const stop = watchInspection(
    "s",
    "analytics",
    true,
    (value) => received.push(value.session_id),
    (error) => received.push(error),
  );
  t.after(() => {
    stop();
    Reflect.deleteProperty(globalThis, "document");
  });
  await flush();
  assert.deepEqual(received, ["offline"]);
  t.mock.timers.tick(3000);
  t.mock.timers.tick(9000);
  assert.equal(calls, 2);
  page.hidden = true;
  page.dispatchEvent(new Event("visibilitychange"));
  t.mock.timers.tick(9000);
  assert.equal(calls, 2);
  page.hidden = false;
  page.dispatchEvent(new Event("visibilitychange"));
  pending.resolve(Response.json({ session_id: "s" }));
  await flush();
  assert.deepEqual(received, ["offline", "s"]);
  t.mock.timers.tick(3000);
  await flush();
  assert.equal(calls, 4);
  stop();
  t.mock.timers.tick(9000);
  assert.equal(calls, 4);
});

test("rollout success excludes unresolved calls and durations exclude unfinished runs", () => {
  const data = {
    tools: [{ name: "read", calls: 5, succeeded: 3, failed: 1, pending: 1 }],
    executions: [
      { started_at: 1000, finished_at: 2500 },
      { started_at: 3000, finished_at: null },
    ],
  } as InspectionAnalytics;
  const stats = rolloutStats(data);
  assert.equal(stats.rate, 75);
  assert.equal(stats.average, 1500);
  assert.equal(stats.pending, 1);
  const empty = rolloutStats({ ...data, tools: [], executions: [] });
  assert.equal(empty.rate, null);
  assert.equal(empty.average, null);
});

test("timeline groups interleaved executions and retains session records", () => {
  const items = ["a", null, "b", "a"].map((execution_id, seq) => ({
    execution_id,
    seq,
    kind: "message",
    title: "Hello",
    timestamp_ms: 123,
    status: null,
  }));
  assert.deepEqual(
    groupRollout(items).map((group) => [group.id, group.records.map((r) => r.seq)]),
    [
      ["a", [0, 3]],
      [null, [1]],
      ["b", [2]],
    ],
  );
});

test("memory filters retain only operations inside the requested time range", () => {
  const now = 1800000000000;
  const activity = [0, 2, 9].map((days) => ({
    execution_id: "a",
    timestamp: now / 1000 - days * 86400,
    call_id: "c",
    key: null,
    action: "search",
    status: "success",
  }));
  for (const [range, expected] of [
    ["24h", 1],
    ["7d", 2],
    ["All", 3],
  ] as const) {
    assert.equal(
      memoryRange(activity, range, now).reduce((sum, b) => sum + b.searches, 0),
      expected,
    );
  }
});

test("rollout catches up by cursor and returns to three-second polling", async (t) => {
  const page = Object.assign(new EventTarget(), { hidden: false });
  Object.defineProperty(globalThis, "document", { value: page, configurable: true });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const urls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    urls.push(url);
    return Response.json({ session_id: "s", cursor: urls.length * 200 });
  });
  let cursor = 0;
  const stop = watchInspection<{ session_id: string; cursor: number }>(
    "s",
    () => "rollout?cursor=" + cursor,
    true,
    (page) => {
      cursor = page.cursor;
    },
    assert.fail,
    () => cursor < 400,
  );
  t.after(() => {
    stop();
    Reflect.deleteProperty(globalThis, "document");
  });
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
  await flush();
  t.mock.timers.tick(250);
  await flush();
  t.mock.timers.tick(2999);
  await flush();
  assert.equal(urls.length, 2);
  t.mock.timers.tick(1);
  await flush();
  assert.deepEqual(
    urls.map((url) => url.split("=")[1]),
    ["0", "200", "400"],
  );
});
