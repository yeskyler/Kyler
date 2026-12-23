"use client";

import { useId, useState } from "react";
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  Tooltip,
  Treemap,
  XAxis,
  YAxis,
} from "recharts";
import {
  contextComponents,
  contextTrend,
  inspectionTime,
  modelThroughput,
  tokenCount,
  windowAllocation,
  type ContextInspection,
  type InspectionAnalytics,
  type RequestSnapshot,
} from "@/lib/kyler/inspection";
import {
  ChartFrame,
  ChartKey,
  InspectionCard,
  InspectionEmpty,
  InspectionError,
  InspectionSkeleton,
  axisStyle,
  chartColors,
} from "./inspection-ui";

import { Switch, Meter } from "./inspection-charts";

const [blue, teal, amber, purple] = chartColors;
const numberStyle = "text-2xl font-semibold tracking-tight tabular-nums";
const note = "text-xs leading-5 text-muted-foreground";
const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const short = (value: number) => compact.format(value);
const percentage = (part: number, total: number) =>
  total > 0 ? Math.round((part / total) * 100) + "%" : "—";

function WindowCard({ request }: { request: RequestSnapshot | null }) {
  const usage = request && windowAllocation(request);
  if (!request || !usage)
    return (
      <InspectionCard title="Context window">
        <InspectionEmpty>Send a message to capture the first request.</InspectionEmpty>
      </InspectionCard>
    );
  const { tokens, capacity, percent, free, overflow, health, estimated } = usage;
  const budget = request.budget;
  const rows = [
    { name: estimated ? "Input · est." : "Input", value: tokens, color: blue },
    { name: "Reserved output", value: budget.output_tokens, color: purple },
    { name: "Safety", value: budget.safety_tokens, color: amber },
    { name: "Available", value: free, color: "var(--border)" },
  ];
  let end = 0;
  const stops = rows.map(({ value, color }) => {
    const start = end;
    end = Math.min(100, end + (100 * value) / capacity);
    return color + " " + start + "% " + end + "%";
  });
  return (
    <InspectionCard
      title="Context window"
      action={
        health && (
          <span
            title={"Relative to input limit of " + tokenCount(budget.input_limit)}
            className={`rounded-full px-2 py-1 text-xs font-medium ${health === "Healthy" ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" : health === "Near limit" ? "bg-destructive/10 text-destructive" : "bg-amber-500/10 text-amber-700 dark:text-amber-400"}`}
          >
            {health}
          </span>
        )
      }
    >
      <div className="flex flex-wrap items-center justify-center gap-x-7 gap-y-5">
        <div
          role="img"
          aria-label={percent + "% input window utilization"}
          className="size-40 shrink-0 rounded-full p-[15px]"
          style={{ background: "conic-gradient(" + stops.join(",") + ")" }}
        >
          <div className="flex size-full flex-col items-center justify-center rounded-full bg-card">
            <strong className="text-3xl font-semibold tracking-tight tabular-nums">
              {estimated ? "~" : ""}
              {percent}%
            </strong>
            <span className={note}>of {short(capacity)}</span>
          </div>
        </div>
        <dl className="min-w-40 flex-1 space-y-3.5 text-xs">
          {rows.map((row) => (
            <div
              key={row.name}
              className="flex items-center justify-between gap-3"
              title={row.value.toLocaleString() + " tokens"}
            >
              <dt className="flex items-center gap-2 text-muted-foreground">
                <span className="size-2.5 rounded-[3px]" style={{ backgroundColor: row.color }} />
                {row.name}
              </dt>
              <dd className="font-medium tabular-nums">{short(row.value)}</dd>
            </div>
          ))}
        </dl>
      </div>
      {overflow > 0 && (
        <p className="mt-3 text-xs text-destructive">
          Input and reservations exceed capacity by {tokenCount(overflow)} tokens.
        </p>
      )}
    </InspectionCard>
  );
}

const categories: Record<string, [string, string]> = {
  conversation: ["Conversation", blue],
  tools: ["Tools", purple],
  system: ["System", teal],
  memory: ["Memory", amber],
};
function Composition({ request, active }: { request: RequestSnapshot | null; active: boolean }) {
  const [mode, setMode] = useState("List");
  const parts = (request ? contextComponents(request) : [])
    .filter((p) => p.estimated_tokens > 0)
    .map((p) => {
      const [name, color] = Object.hasOwn(categories, p.name)
        ? categories[p.name]
        : [p.name, chartColors[4]];
      return { name, color, tokens: p.estimated_tokens };
    })
    .sort((a, b) => b.tokens - a.tokens);
  const total = parts.reduce((sum, p) => sum + p.tokens, 0);
  const description = (p: (typeof parts)[number]) =>
    p.name +
    " · " +
    p.tokens.toLocaleString() +
    " estimated tokens · " +
    percentage(p.tokens, total);
  return (
    <InspectionCard
      title="Input composition"
      action={
        <Switch
          options={["List", "Map"]}
          label="Composition view"
          value={mode}
          onChange={setMode}
        />
      }
    >
      {!total ? (
        <InspectionEmpty>No input breakdown yet.</InspectionEmpty>
      ) : (
        <>
          {mode === "List" ? (
            <div className="space-y-3">
              {parts.map((p) => (
                <div key={p.name} title={description(p)}>
                  <div className="mb-1.5 flex gap-3 text-xs tabular-nums">
                    <span className="mr-auto truncate">{p.name}</span>
                    <span>{short(p.tokens)}</span>
                    <span className="w-9 text-right text-muted-foreground">
                      {percentage(p.tokens, total)}
                    </span>
                  </div>
                  <Meter color={p.color} value={(100 * p.tokens) / total} />
                </div>
              ))}
            </div>
          ) : (
            active && (
              <ChartFrame height={150} label={parts.map(description).join(", ")}>
                <Treemap
                  data={parts}
                  dataKey="tokens"
                  nameKey="name"
                  isAnimationActive={false}
                  content={({ x, y, width, height, depth, index }) => {
                    const p = parts[index];
                    if (!depth || !p) return <g />;
                    return (
                      <g>
                        <title>{description(p)}</title>
                        <rect
                          x={x + 1}
                          y={y + 1}
                          width={Math.max(0, width - 2)}
                          height={Math.max(0, height - 2)}
                          rx={6}
                          fill={p.color}
                          fillOpacity={0.2}
                        />
                        {width > 40 && height > 20 && (
                          <text
                            x={x + width / 2}
                            y={y + height / 2}
                            textAnchor="middle"
                            dominantBaseline="central"
                            fontSize={12}
                            fill="var(--foreground)"
                          >
                            {width > p.name.length * 7 + 12 && height > 45 && (
                              <tspan x={x + width / 2} dy={-10}>
                                {p.name}
                              </tspan>
                            )}
                            <tspan
                              x={x + width / 2}
                              dy={width > p.name.length * 7 + 12 && height > 45 ? 20 : 0}
                              fontWeight={600}
                            >
                              {percentage(p.tokens, total)}
                            </tspan>
                          </text>
                        )}
                      </g>
                    );
                  }}
                />
              </ChartFrame>
            )
          )}
          <p className="mt-3 text-[11px] text-muted-foreground">
            Estimated shares of {short(total)} input tokens
          </p>
        </>
      )}
    </InspectionCard>
  );
}

function UsageTrend({
  analytics,
  request,
  active,
}: {
  analytics?: InspectionAnalytics;
  request: RequestSnapshot | null;
  active: boolean;
}) {
  const id = useId();
  const [range, setRange] = useState("50");
  const [unit, setUnit] = useState("Tokens");
  const percent = unit === "%";
  const data = contextTrend(analytics, range === "All" ? 0 : Number(range), percent);
  const points = data.filter((p) => p.input !== null);
  const budget = request?.budget;
  const limit =
    budget &&
    budget.context_tokens > 0 &&
    budget.input_limit > 0 &&
    points.every((p) => p.model === budget.model && p.capacity === budget.context_tokens)
      ? percent
        ? (100 * budget.input_limit) / budget.context_tokens
        : budget.input_limit
      : undefined;
  const markers = data.filter((p) => p.compression || p.change);
  return (
    <section className="min-w-0 rounded-2xl border border-border/70 bg-card p-5 sm:p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-semibold tracking-tight">Context usage</h2>
        <div className="flex flex-wrap gap-2">
          <Switch label="Trend units" options={["Tokens", "%"]} value={unit} onChange={setUnit} />
          <Switch
            label="Recent requests"
            options={["20", "50", "All"]}
            value={range}
            onChange={setRange}
          />
        </div>
      </div>
      {!points.length ? (
        <InspectionEmpty>
          {analytics
            ? "Usage appears after the first recorded request."
            : "Waiting for request history…"}
        </InspectionEmpty>
      ) : (
        <>
          {active && (
            <ChartFrame height={205} label="Input usage and window capacity by model request">
              <ComposedChart data={data} margin={{ left: 0, right: 16, top: 10 }}>
                <defs>
                  <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={blue} stopOpacity={0.26} />
                    <stop offset="100%" stopColor={blue} stopOpacity={0.01} />
                  </linearGradient>
                </defs>
                <CartesianGrid vertical={false} strokeDasharray="3 4" />
                <XAxis
                  dataKey="name"
                  tick={axisStyle}
                  tickLine={false}
                  axisLine={false}
                  minTickGap={24}
                  tickFormatter={(s: string) => (s.startsWith("gap-") ? "" : s)}
                />
                <YAxis
                  domain={[0, "auto"]}
                  tickFormatter={percent ? (v: number) => v + "%" : short}
                  tick={axisStyle}
                  tickLine={false}
                  axisLine={false}
                  width={46}
                />
                <Tooltip
                  content={({ active: show, payload }) => {
                    const p = payload?.[0]?.payload as (typeof data)[number] | undefined;
                    return show && p && p.input !== null ? (
                      <div className="max-w-60 rounded-xl border bg-popover p-3 text-xs leading-5 text-popover-foreground shadow-md">
                        <p className="break-words font-semibold">
                          {p.name} · {p.model}
                        </p>
                        <p>
                          {p.input_tokens.toLocaleString()} / {p.capacity.toLocaleString()} ·{" "}
                          {percentage(p.input_tokens, p.capacity)}
                        </p>
                        <p>
                          {p.estimated ? "Estimated" : "Provider reported"}
                          {p.compression ? " · Compression" : ""}
                          {p.change ? " · Model or window change" : ""}
                        </p>
                        <p className="text-muted-foreground">{inspectionTime(p.timestamp_ms)}</p>
                      </div>
                    ) : null;
                  }}
                />
                <Line
                  dataKey="ceiling"
                  stroke="var(--muted-foreground)"
                  strokeDasharray="4 4"
                  dot={false}
                  activeDot={false}
                  isAnimationActive={false}
                />
                {limit !== undefined && (
                  <ReferenceLine y={limit} stroke={amber} strokeDasharray="5 4" />
                )}
                {markers.map((p) => (
                  <ReferenceLine
                    key={p.name}
                    x={p.name}
                    stroke={p.compression ? teal : purple}
                    strokeDasharray="3 3"
                  />
                ))}
                <Area
                  dataKey="input"
                  type="linear"
                  stroke={blue}
                  strokeWidth={2}
                  fill={`url(#${id})`}
                  dot={points.length <= 20 || markers.some((p) => p.change) ? { r: 2 } : false}
                  isAnimationActive={false}
                />
              </ComposedChart>
            </ChartFrame>
          )}
          <ChartKey
            items={[
              { label: "Input", color: blue },
              { label: "Capacity", color: "var(--muted-foreground)" },
              ...(limit !== undefined ? [{ label: "Current input limit", color: amber }] : []),
              ...(markers.some((p) => p.compression)
                ? [{ label: "Compression", color: teal }]
                : []),
              ...(markers.some((p) => p.change)
                ? [{ label: "Model / window change", color: purple }]
                : []),
            ]}
          />
        </>
      )}
    </section>
  );
}

function SessionStats({ data }: { data: ContextInspection }) {
  const input = data.cumulative_input_tokens,
    output = data.cumulative_output_tokens;
  const total = input + output;
  const last = data.last_compaction;
  const saved = last ? last.before_tokens - last.after_tokens : 0;
  const max = last ? Math.max(last.before_tokens, last.after_tokens, 1) : 1;
  const speed = modelThroughput(data.latest_model_response);
  const response = data.latest_model_response;
  return (
    <div className="grid gap-4 @3xl:grid-cols-3">
      <InspectionCard title="Session tokens">
        <p className={numberStyle} title={total.toLocaleString() + " reported tokens"}>
          {short(total)}
        </p>
        <div className="my-3 flex h-2 overflow-hidden rounded-full bg-muted">
          {total > 0 && (
            <>
              <span style={{ backgroundColor: blue, width: (input / total) * 100 + "%" }} />
              <span style={{ backgroundColor: teal, width: (output / total) * 100 + "%" }} />
            </>
          )}
        </div>
        {[
          ["Input", input, blue],
          ["Output", output, teal],
        ].map(([label, value, color]) => (
          <div key={label} className="flex items-center gap-2 text-xs leading-6 tabular-nums">
            <span className="size-2 rounded-full" style={{ backgroundColor: String(color) }} />
            {label}
            <span className="ml-auto">{short(Number(value))}</span>
            <span className="w-10 text-right text-muted-foreground">
              {percentage(Number(value), total)}
            </span>
          </div>
        ))}
        <p className="mt-2 text-[11px] text-muted-foreground">Reported across all requests</p>
      </InspectionCard>
      <InspectionCard
        title="Compression"
        action={<span className={note}>{data.compression_count} total</span>}
      >
        {last ? (
          <div className="space-y-3">
            <p className={numberStyle}>
              {last.before_tokens ? percentage(Math.abs(saved), last.before_tokens) : "—"}{" "}
              <span className={note}>{saved >= 0 ? "saved" : "increase"}</span>
            </p>
            {[
              { label: "Before", value: last.before_tokens, color: "var(--muted-foreground)" },
              { label: "After", value: last.after_tokens, color: teal },
            ].map((row) => (
              <div key={row.label} className="flex items-center gap-2 text-xs tabular-nums">
                <span className="w-10">{row.label}</span>
                <div className="flex-1">
                  <Meter value={(row.value / max) * 100} color={row.color} />
                </div>
                <span className="w-12 text-right">{short(row.value)}</span>
              </div>
            ))}
            <p
              title={inspectionTime(last.timestamp_ms)}
              className="text-[11px] text-muted-foreground"
            >
              Last compression · {short(Math.abs(saved))} tokens {saved >= 0 ? "released" : "added"}
            </p>
          </div>
        ) : (
          <p className={note}>
            {data.compression_count ? "Latest compression unavailable." : "No compression yet."}
          </p>
        )}
      </InspectionCard>
      <InspectionCard title="Generation speed">
        {speed !== null && response ? (
          <div className="space-y-3">
            <p className={numberStyle}>
              {speed.toFixed(1)} <span className={note}>tokens/s</span>
            </p>
            <dl className="space-y-2 text-xs tabular-nums">
              <div className="flex justify-between">
                <dt className="text-muted-foreground">Output tokens</dt>
                <dd>{response.output_tokens.toLocaleString()}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-muted-foreground">Response time</dt>
                <dd>
                  {response.elapsed_ms < 1000
                    ? response.elapsed_ms + " ms"
                    : (response.elapsed_ms / 1000).toFixed(1) + " s"}
                </dd>
              </div>
            </dl>
            <p className="truncate text-[11px] text-muted-foreground" title={response.model}>
              Latest response · {response.model}
            </p>
          </div>
        ) : (
          <p className={note}>No response timing available.</p>
        )}
      </InspectionCard>
    </div>
  );
}

export function ContextPanel({
  data,
  loading,
  error,
  analytics,
  active = true,
}: {
  data?: ContextInspection;
  loading: boolean;
  error: string;
  analytics?: InspectionAnalytics;
  active?: boolean;
}) {
  if (!data)
    return (
      <div className="space-y-4">
        <InspectionError>{error}</InspectionError>
        {loading ? (
          <InspectionSkeleton />
        ) : (
          <InspectionEmpty>Context unavailable. Retrying automatically.</InspectionEmpty>
        )}
      </div>
    );
  const request = data.latest_request;
  const budget = request?.budget ?? data.next_request_budget;
  return (
    <div className="@container space-y-4">
      <InspectionError>
        {error
          ? "Showing the last available context. Retrying automatically. " + error
          : data.budget_error}
      </InspectionError>
      <div className="grid gap-4 @4xl:grid-cols-2">
        <WindowCard request={request} />
        <Composition request={request} active={active} />
      </div>
      <UsageTrend analytics={analytics} request={request} active={active} />
      <SessionStats data={data} />
      {budget && (
        <details className="rounded-2xl border border-border/70 bg-card px-5 py-4">
          <summary className="cursor-pointer text-sm font-medium">
            Model &amp; context details
          </summary>
          <dl className="mt-4 grid gap-x-8 gap-y-3 text-xs @xl:grid-cols-2">
            {[
              ["Captured model", request?.budget.model ?? "No captured request"],
              ["Next selected model", data.next_request_budget?.model ?? "Unavailable"],
              ["Window capacity", tokenCount(budget.context_tokens)],
              ["Input / compaction limit", tokenCount(budget.input_limit)],
              ["Sliding window target", tokenCount(budget.sliding_window_tokens)],
              ["Recorded events", data.total_events],
              ["Window starts at event", data.window_start],
              ["Last request", inspectionTime(request?.timestamp_ms)],
            ].map(([label, value]) => (
              <div key={label} className="flex justify-between gap-3 border-b pb-2">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="min-w-0 break-words text-right font-medium">{value}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </div>
  );
}
