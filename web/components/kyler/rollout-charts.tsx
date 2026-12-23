"use client";

import { useState } from "react";
import { rolloutStats, type InspectionAnalytics } from "@/lib/kyler/inspection";
import { InspectionCard, InspectionSkeleton, chartColors } from "./inspection-ui";
import { ActivityChart, Distribution, Meter, Switch } from "./inspection-charts";

const [blue, green, amber, purple] = chartColors;
const series = [
  { key: "messages", name: "Messages", color: purple },
  { key: "tools", name: "Tool calls", color: blue },
  { key: "compactions", name: "Compressions", color: amber },
  { key: "subagents", name: "Subagent updates", color: green },
];
function Spark({ values, color }: { values: number[]; color: string }) {
  if (!values.length) return <div className="h-7" />;
  const samples = values.slice(-24);
  const max = Math.max(1, ...samples);
  return (
    <svg aria-hidden viewBox="0 0 144 28" preserveAspectRatio="none" className="h-7 w-full">
      {samples.map((value, i) => (
        <rect
          key={i}
          x={144 - (samples.length - i) * 6}
          y={27 - (26 * value) / max}
          height={1 + (26 * value) / max}
          width={4}
          rx={1}
          fill={color}
          opacity={0.35 + (0.65 * value) / max}
        />
      ))}
    </svg>
  );
}

export function RolloutCharts({
  analytics,
  active,
  onTool,
}: {
  analytics?: InspectionAnalytics;
  active: boolean;
  onTool: (name: string) => void;
}) {
  const [range, setRange] = useState("All");
  const [ranking, setRanking] = useState("Calls");
  const [expanded, setExpanded] = useState(false);
  if (!analytics) return <InspectionSkeleton />;
  const stats = rolloutStats(analytics);
  const activity = analytics.activity.slice(range === "All" ? 0 : -Number(range)).map((bucket) => ({
    ...bucket,
    name: new Date(bucket.timestamp_ms).toLocaleString([], {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }),
  }));
  const sorted = [...analytics.tools].sort((a, b) =>
    ranking === "Calls" ? b.calls - a.calls : b.failed - a.failed,
  );
  const max = Math.max(
    1,
    ...sorted.map((tool) => (ranking === "Calls" ? tool.calls : tool.failed)),
  );
  const startsByDay = new Map<string, number>();
  for (const item of analytics.executions) {
    const day = new Date(item.started_at).toDateString();
    startsByDay.set(day, (startsByDay.get(day) ?? 0) + 1);
  }
  const metrics = [
    {
      label: "Executions",
      value: analytics.execution_count.toLocaleString(),
      chart: <Spark values={[...startsByDay.values()]} color={purple} />,
      hint: "Starts by day · recent executions",
    },
    {
      label: "Tool calls",
      value: analytics.tool_calls.toLocaleString(),
      chart: <Spark values={analytics.activity.map((bucket) => bucket.tools)} color={blue} />,
      hint: "Calls by activity interval",
    },
    {
      label: "Success rate",
      value: stats.rate === null ? "—" : stats.rate.toFixed(1) + "%",
      chart: (
        <div className="flex h-7 flex-col justify-center">
          <Meter value={stats.rate ?? 0} color={green} />
        </div>
      ),
      hint: "Resolved tool calls only",
    },
    {
      label: "Avg duration",
      value: stats.average === null ? "—" : (stats.average / 1000).toFixed(1) + "s",
      chart: <Spark values={stats.durations} color={amber} />,
      hint: stats.durations.length + " recent finished runs",
    },
  ];
  return (
    <>
      <div className="grid grid-cols-2 gap-3 @3xl:grid-cols-4">
        {metrics.map((m) => (
          <div
            key={m.label}
            title={m.hint}
            className="min-w-0 rounded-2xl border border-border/70 bg-card px-4 py-3"
          >
            <div className="text-xs text-muted-foreground">{m.label}</div>
            <div className="my-2 text-2xl font-semibold tracking-tight tabular-nums">{m.value}</div>
            {m.chart}
            <div className="mt-1 truncate text-[10px] text-muted-foreground">{m.hint}</div>
          </div>
        ))}
      </div>
      <ActivityChart
        active={active}
        title="Execution activity"
        series={series}
        data={activity}
        range={range}
        change={setRange}
        options={["6", "12", "All"]}
        description="Recent activity intervals · committed records"
      />
      <div className="grid gap-4 @4xl:grid-cols-2">
        <InspectionCard title="Tool outcomes">
          <Distribution
            label="Tool calls"
            segments={[
              { label: "Succeeded", value: stats.succeeded, color: green },
              { label: "Failed", value: stats.failed, color: "var(--destructive)" },
              { label: "No result", value: stats.pending, color: amber },
            ]}
          />
        </InspectionCard>
        <InspectionCard
          title="Tool ranking"
          action={
            <Switch
              options={["Calls", "Failures"]}
              label="Sort tools by"
              value={ranking}
              onChange={setRanking}
            />
          }
        >
          {!sorted.length && (
            <p className="text-xs text-muted-foreground">No recorded tool calls.</p>
          )}
          <div className="space-y-1">
            {sorted.slice(0, expanded ? undefined : 5).map((t) => (
              <button
                type="button"
                key={t.name}
                disabled={t.name === "Other tools"}
                onClick={() => onTool(t.name)}
                title={
                  t.name +
                  " · " +
                  t.succeeded +
                  " succeeded · " +
                  t.failed +
                  " failed · " +
                  t.pending +
                  " unresolved"
                }
                className="grid w-full grid-cols-[minmax(0,2fr)_3fr_2rem] items-center gap-3 rounded-md px-1 py-1.5 text-left text-xs enabled:hover:bg-muted"
              >
                <span className="truncate">{t.name}</span>
                <span className="flex h-2 overflow-hidden rounded-full bg-muted">
                  {ranking === "Calls" && (
                    <span style={{ width: (t.succeeded / max) * 100 + "%", background: green }} />
                  )}
                  <span
                    style={{
                      width: (t.failed / max) * 100 + "%",
                      background: "var(--destructive)",
                    }}
                  />
                  {ranking === "Calls" && (
                    <span style={{ width: (t.pending / max) * 100 + "%", background: amber }} />
                  )}
                </span>
                <span className="text-right tabular-nums">
                  {ranking === "Calls" ? t.calls : t.failed}
                </span>
              </button>
            ))}
          </div>
          {sorted.length > 5 && (
            <button
              type="button"
              className="mt-2 text-xs text-muted-foreground hover:text-foreground"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? "Show fewer" : "Show all groups"}
            </button>
          )}
        </InspectionCard>
      </div>
    </>
  );
}
