import type { MemoryEntry } from "./memory.ts";
import { tokenCount, validTokenCount } from "./tokens.ts";

export { tokenCount } from "./tokens.ts";

export type InspectorTab = "rollout" | "memory" | "context";
export type ContextBudget = {
  model: string;
  context_tokens: number;
  sliding_window_tokens: number;
  input_limit: number;
  output_tokens: number;
  safety_tokens: number;
};
export type RequestSnapshot = {
  execution_id: string;
  step: number;
  timestamp_ms: number;
  budget: ContextBudget;
  estimated_input_tokens: number;
  provider_input_tokens: number | null;
  components: { name: string; estimated_tokens: number }[];
  retrieved_memory_keys: string[];
  visible_events: number;
  window_start: number;
};
export type ModelResponseMetrics = { model: string; output_tokens: number; elapsed_ms: number };
export function modelThroughput(metrics: ModelResponseMetrics | null | undefined): number | null {
  if (
    !metrics ||
    !validTokenCount(metrics.output_tokens) ||
    metrics.output_tokens === 0 ||
    !Number.isFinite(metrics.elapsed_ms) ||
    metrics.elapsed_ms <= 0
  )
    return null;
  const rate = (metrics.output_tokens * 1000) / metrics.elapsed_ms;
  return Number.isFinite(rate) ? rate : null;
}
export type ContextInspection = {
  latest_model_response?: ModelResponseMetrics | null;
  session_id: string;
  latest_request: RequestSnapshot | null;
  next_request_budget: ContextBudget | null;
  budget_error: string | null;
  compression_count: number;
  last_compaction: {
    timestamp_ms: number;
    before_tokens: number;
    after_tokens: number;
    window_start: number;
  } | null;
  window_start: number;
  total_events: number;
  cumulative_input_tokens: number;
  cumulative_output_tokens: number;
};
export type RolloutItem = {
  seq: number;
  timestamp_ms: number;
  execution_id: string | null;
  kind: string;
  title: string;
  status: string | null;
};
export type RolloutPage = {
  session_id: string;
  items: RolloutItem[];
  cursor: number;
  next_cursor: number | null;
};
export type RolloutDetail = { item: RolloutItem; data: Record<string, unknown> };
export type MemoryInspection = {
  session_id: string;
  cwd: string | null;
  scope: string;
  summary: string | null;
  summary_timestamp_ms: number | null;
  compression_count: number;
  summarized_events: number;
  retrieved_keys: string[];
  entries: MemoryEntry[];
  activity: {
    timestamp: number;
    call_id: string;
    action: string;
    status: string;
    key: string | null;
    execution_id: string;
  }[];
};

export function contextUsage(snapshot: RequestSnapshot | null | undefined) {
  if (!snapshot) return null;
  const reported = validTokenCount(snapshot.provider_input_tokens);
  const tokens = reported ? snapshot.provider_input_tokens! : snapshot.estimated_input_tokens;
  const capacity = snapshot.budget.context_tokens;
  if (!validTokenCount(tokens) || !validTokenCount(capacity) || capacity === 0) return null;
  return {
    tokens,
    capacity,
    percent: capacity > 0 ? Math.round((tokens / capacity) * 100) : 0,
    estimated: !reported,
  };
}

/** Category weights are estimates; allocate them against the same input shown in the overview. */
export function contextComponents(snapshot: RequestSnapshot) {
  const usage = contextUsage(snapshot);
  const weights = snapshot.components.map((part) =>
    validTokenCount(part.estimated_tokens) ? part.estimated_tokens : 0,
  );
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  if (!usage || !total) return [];
  const quotas = weights.map((weight) => (usage.tokens * weight) / total);
  const allocated = quotas.map(Math.floor);
  const order = quotas
    .map((quota, index) => ({ index, fraction: quota - allocated[index] }))
    .sort((a, b) => b.fraction - a.fraction || a.index - b.index);
  const remainder = usage.tokens - allocated.reduce((sum, value) => sum + value, 0);
  for (let i = 0; i < remainder; i++) allocated[order[i].index]++;
  return snapshot.components.map((part, index) => ({
    ...part,
    estimated_tokens: allocated[index],
  }));
}

/** Format trusted checkpoint metadata, never arbitrary tool arguments, content, or state. */
export function formatCheckpointTokens(data: Record<string, unknown>) {
  const value = structuredClone(data);
  const visited = new WeakSet<object>();
  const tokenFields = new Set([
    "prompt_tokens",
    "completion_tokens",
    "total_tokens",
    "context_tokens",
    "sliding_window_tokens",
    "input_limit",
    "output_tokens",
    "safety_tokens",
    "estimated_input_tokens",
    "provider_input_tokens",
    "estimated_tokens",
    "before_tokens",
    "after_tokens",
    "last_input_tokens",
    "last_provider_input_tokens",
  ]);
  function format(metadata: unknown) {
    if (!metadata || typeof metadata !== "object") return;
    if (visited.has(metadata)) return;
    visited.add(metadata);
    if (Array.isArray(metadata)) {
      metadata.forEach(format);
      return;
    }
    const fields = metadata as Record<string, unknown>;
    for (const [key, entry] of Object.entries(fields)) {
      if (tokenFields.has(key)) fields[key] = tokenCount(entry as number | null | undefined);
      else if (key !== "state" && key !== "arguments" && key !== "content") format(entry);
    }
  }
  const payload = value.payload as Record<string, unknown> | undefined;
  if (!payload) return value;
  if (value.type === "usage_updated") {
    format(payload.usage);
    format(payload.subagent_usage);
  } else if (
    ["execution_started", "execution_updated", "execution_finished", "execution_archived"].includes(
      String(value.type),
    )
  ) {
    const execution = payload.execution as Record<string, unknown> | undefined;
    format(execution?.usage);
    format(execution?.subagent_usage);
  } else if (value.type === "context_updated" || value.type === "context_compacted") {
    format(payload.memory);
  } else if (value.type === "subagent_updated") {
    format((payload.task as Record<string, unknown> | undefined)?.usage);
  }
  return value;
}
export function mergeRollout(previous: RolloutItem[], incoming: RolloutItem[]) {
  return [...new Map([...previous, ...incoming].map((item) => [item.seq, item])).values()].sort(
    (a, b) => a.seq - b.seq,
  );
}
export function inspectionTime(value: number | null | undefined) {
  return value == null ? "Unavailable" : new Date(value).toLocaleString();
}

export type InspectionAnalytics = {
  session_id: string;
  records: number;
  execution_count: number;
  tool_calls: number;
  failed_tool_calls: number;
  last_activity_ms: number | null;
  context_request_count: number;
  context_requests: {
    execution_id: string;
    step: number;
    timestamp_ms: number;
    model: string;
    capacity: number;
    input_tokens: number;
    estimated: boolean;
  }[];
  compactions: NonNullable<ContextInspection["last_compaction"]>[];
  tools: { name: string; calls: number; succeeded: number; failed: number; pending: number }[];
  activity: {
    timestamp_ms: number;
    messages: number;
    tools: number;
    compactions: number;
    subagents: number;
  }[];
  executions: {
    execution_id: string;
    status: string;
    started_at: number;
    finished_at: number | null;
    steps: number;
  }[];
};
export function memoryTagCounts(entries: ReadonlyArray<Pick<MemoryEntry, "tags">>) {
  const tags = new Map<string, number>();
  for (const entry of entries)
    for (const tag of new Set(entry.tags)) tags.set(tag, (tags.get(tag) ?? 0) + 1);
  return [...tags]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, 8);
}
export function memoryActivityBuckets(activity: MemoryInspection["activity"]) {
  const buckets = new Map<
    number,
    { timestamp: number; searches: number; writes: number; deletes: number; other: number }
  >();
  for (const event of activity) {
    const timestamp = Math.floor(event.timestamp / 3600) * 3600000;
    const bucket = buckets.get(timestamp) ?? {
      timestamp,
      searches: 0,
      writes: 0,
      deletes: 0,
      other: 0,
    };
    if (event.action === "search") bucket.searches++;
    else if (["save", "put"].includes(event.action)) bucket.writes++;
    else if (event.action === "delete") bucket.deletes++;
    else bucket.other++;
    buckets.set(timestamp, bucket);
  }
  return [...buckets.values()].sort((a, b) => a.timestamp - b.timestamp);
}

export function windowAllocation(request: RequestSnapshot) {
  const usage = contextUsage(request);
  if (!usage) return null;
  const { input_limit, output_tokens, safety_tokens } = request.budget;
  const remaining = usage.capacity - usage.tokens - output_tokens - safety_tokens;
  const pressure = input_limit > 0 ? usage.tokens / input_limit : null;
  return {
    ...usage,
    free: Math.max(0, remaining),
    overflow: Math.max(0, -remaining),
    health:
      pressure === null
        ? null
        : pressure >= 0.95
          ? "Near limit"
          : pressure >= 0.8
            ? "High"
            : pressure >= 0.6
              ? "Moderate"
              : "Healthy",
  };
}

export function contextTrend(
  analytics: InspectionAnalytics | undefined,
  limit: number,
  percent: boolean,
) {
  const history = analytics?.context_requests ?? [];
  const points = limit > 0 ? history.slice(-limit) : history;
  const offset = Math.max(0, (analytics?.context_request_count ?? history.length) - points.length);
  const markers = new Set(
    (analytics?.compactions ?? []).flatMap((event) => {
      if (!points.length || event.timestamp_ms < points[0].timestamp_ms) return [];
      const index = points.findIndex((p) => p.timestamp_ms >= event.timestamp_ms);
      return index < 0 ? [] : [index];
    }),
  );
  return points.flatMap((point, index) => {
    const prev = points[index - 1];
    const change = !!prev && (point.model !== prev.model || point.capacity !== prev.capacity);
    const row = {
      ...point,
      name: "#" + (offset + index + 1),
      change,
      compression: markers.has(index),
      input: percent
        ? point.capacity > 0
          ? (100 * point.input_tokens) / point.capacity
          : null
        : point.input_tokens,
      ceiling: percent ? 100 : point.capacity,
    };
    return change
      ? [
          {
            ...row,
            name: "gap-" + index,
            input: null,
            ceiling: null,
            change: false,
            compression: false,
          },
          row,
        ]
      : [row];
  });
}

export function rolloutStats(data: InspectionAnalytics) {
  const durations = data.executions.flatMap((e) =>
    e.finished_at != null && e.finished_at >= e.started_at ? [e.finished_at - e.started_at] : [],
  );
  const totals = data.tools.reduce(
    (acc, t) => ({
      succeeded: acc.succeeded + t.succeeded,
      failed: acc.failed + t.failed,
      pending: acc.pending + t.pending,
    }),
    { succeeded: 0, failed: 0, pending: 0 },
  );
  const resolved = totals.succeeded + totals.failed;
  return {
    ...totals,
    durations,
    rate: resolved ? (100 * totals.succeeded) / resolved : null,
    average: durations.length ? durations.reduce((a, b) => a + b, 0) / durations.length : null,
  };
}

export function groupRollout(items: RolloutItem[]) {
  const groups = new Map<string | null, RolloutItem[]>();
  for (const item of items) {
    const group = groups.get(item.execution_id);
    if (group) group.push(item);
    else groups.set(item.execution_id, [item]);
  }
  return Array.from(groups, ([id, records]) => ({ id, records }));
}

export function memoryRange(
  activity: MemoryInspection["activity"],
  range: string,
  now = Date.now(),
) {
  const cutoff = range === "24h" ? now - 86400000 : range === "7d" ? now - 7 * 86400000 : 0;
  const buckets = memoryActivityBuckets(activity.filter((e) => e.timestamp * 1000 >= cutoff));
  if (range === "24h") return buckets;
  const days = new Map<number, (typeof buckets)[number]>();
  for (const b of buckets) {
    const timestamp = new Date(b.timestamp).setHours(0, 0, 0, 0);
    const day = days.get(timestamp);
    if (!day) days.set(timestamp, { ...b, timestamp });
    else {
      day.searches += b.searches;
      day.writes += b.writes;
      day.deletes += b.deletes;
      day.other += b.other;
    }
  }
  return [...days.values()];
}
