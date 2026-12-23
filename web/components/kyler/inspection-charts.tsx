"use client";
import { useId, useState } from "react";
import { Area, Bar, CartesianGrid, ComposedChart, Tooltip, XAxis, YAxis } from "recharts";
import { ChartFrame, ChartTooltip, InspectionCard, axisStyle } from "./inspection-ui";
export function Switch({
  options,
  value,
  onChange,
  label,
}: {
  options: string[];
  value: string;
  onChange: (value: string) => void;
  label: string;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex shrink-0 rounded-lg bg-muted p-0.5">
      {options.map((option) => (
        <button
          type="button"
          key={option}
          aria-pressed={value === option}
          onClick={() => onChange(option)}
          className="rounded-md px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm"
        >
          {option}
        </button>
      ))}
    </div>
  );
}

export function Meter({ value, color }: { value: number; color: string }) {
  return (
    <div className="h-2 overflow-hidden rounded-full bg-muted">
      <div
        className="h-full rounded-full motion-safe:transition-[width] motion-safe:duration-300"
        style={{ width: Math.min(100, Math.max(0, value)) + "%", backgroundColor: color }}
      />
    </div>
  );
}

export type Segment = {
  label: string;
  value: number;
  color: string;
  onClick?: () => void;
  selected?: boolean;
};
export function Distribution({ segments, label }: { segments: Segment[]; label: string }) {
  const total = segments.reduce((sum, s) => sum + s.value, 0);
  let offset = 0;
  return (
    <div className="flex flex-wrap items-center justify-center gap-x-7 gap-y-5">
      <div className="relative size-36 shrink-0">
        <svg className="size-full -rotate-90" viewBox="0 0 100 100" aria-hidden>
          <circle cx="50" cy="50" r="43" fill="none" stroke="var(--muted)" strokeWidth="11" />
          {segments.map((s) => {
            if (!s.value) return null;
            const share = (100 * s.value) / total;
            const start = offset;
            offset += share;
            return (
              <circle
                key={s.label}
                cx="50"
                cy="50"
                r="43"
                pathLength="100"
                fill="none"
                stroke={s.color}
                strokeWidth={s.selected ? 13 : 11}
                strokeDasharray={share + " 100"}
                strokeDashoffset={-start}
                className={s.onClick ? "cursor-pointer hover:opacity-80" : ""}
                onClick={s.onClick}
              >
                <title>{`${s.label} · ${s.value} (${Math.round(share)}%)`}</title>
              </circle>
            );
          })}
        </svg>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
          <strong className="text-2xl font-semibold tracking-tight tabular-nums">
            {total.toLocaleString()}
          </strong>
          <span className="text-xs text-muted-foreground">{label}</span>
        </div>
      </div>
      <div className="min-w-36 flex-1 space-y-1">
        {segments.map((s) => {
          const inner = (
            <>
              <span className="size-2.5 rounded-[3px]" style={{ background: s.color }} />
              <span className="mr-auto">{s.label}</span>
              <span className="font-medium tabular-nums text-foreground">
                {s.value.toLocaleString()}
              </span>
            </>
          );
          const style =
            "flex w-full items-center gap-2 rounded-lg p-2 text-xs text-muted-foreground";
          return s.onClick ? (
            <button
              type="button"
              key={s.label}
              aria-pressed={s.selected}
              onClick={s.onClick}
              className={
                style + " hover:bg-muted aria-pressed:bg-muted aria-pressed:text-foreground"
              }
            >
              {inner}
            </button>
          ) : (
            <div key={s.label} className={style}>
              {inner}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function ActivityChart({
  title,
  series,
  data,
  active,
  options,
  range,
  change,
  description,
  bars = false,
}: {
  title: string;
  series: { key: string; name: string; color: string }[];
  data: ({ name: string } & Record<string, string | number>)[];
  active: boolean;
  options: string[];
  range: string;
  change: (value: string) => void;
  description: string;
  bars?: boolean;
}) {
  const [hidden, setHidden] = useState<string[]>([]);
  const id = useId();
  const shown = series.filter((s) => !hidden.includes(s.key));
  return (
    <InspectionCard
      title={title}
      description={description}
      action={<Switch options={options} value={range} onChange={change} label={title + " range"} />}
    >
      {!data.length || !shown.length ? (
        <p className="py-3 text-center text-sm text-muted-foreground">
          {!data.length ? "No activity in this range." : "Select a series below."}
        </p>
      ) : (
        active && (
          <ChartFrame label={title} height={180}>
            <ComposedChart data={data} margin={{ top: 8, right: 12, left: 0 }}>
              <defs>
                {shown.map((s) => (
                  <linearGradient key={s.key} id={id + s.key} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={s.color} stopOpacity={0.25} />
                    <stop offset="100%" stopColor={s.color} stopOpacity={0.02} />
                  </linearGradient>
                ))}
              </defs>
              <CartesianGrid vertical={false} strokeDasharray="3 4" />
              <XAxis
                dataKey="name"
                tick={axisStyle}
                axisLine={false}
                tickLine={false}
                minTickGap={28}
              />
              <YAxis
                tick={axisStyle}
                axisLine={false}
                tickLine={false}
                width={36}
                allowDecimals={false}
              />
              <Tooltip content={<ChartTooltip />} />
              {shown.map((s) =>
                bars ? (
                  <Bar
                    key={s.key}
                    dataKey={s.key}
                    name={s.name}
                    fill={s.color}
                    stackId="activity"
                    maxBarSize={30}
                    isAnimationActive={false}
                  />
                ) : (
                  <Area
                    key={s.key}
                    dataKey={s.key}
                    name={s.name}
                    stroke={s.color}
                    strokeWidth={2}
                    fill={`url(#${id + s.key})`}
                    dot={data.length < 12 ? { r: 2 } : false}
                    isAnimationActive={false}
                  />
                ),
              )}
            </ComposedChart>
          </ChartFrame>
        )
      )}
      <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2">
        {series.map((s) => (
          <button
            type="button"
            key={s.key}
            aria-pressed={!hidden.includes(s.key)}
            onClick={() =>
              setHidden((old) =>
                old.includes(s.key) ? old.filter((k) => k !== s.key) : [...old, s.key],
              )
            }
            className="flex items-center gap-2 text-xs text-muted-foreground hover:text-foreground aria-[pressed=false]:opacity-50 aria-[pressed=false]:line-through"
          >
            <span className="size-2.5 rounded-[3px]" style={{ background: s.color }} />
            {s.name}
          </button>
        ))}
      </div>
    </InspectionCard>
  );
}
