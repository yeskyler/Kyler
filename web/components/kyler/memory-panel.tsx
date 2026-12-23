"use client";

import { useEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import { useIsMobile } from "@/hooks/use-mobile";
import { watchInspection } from "@/lib/kyler/inspection-refresh";
import { Distribution, Meter, Switch, ActivityChart } from "./inspection-charts";
import { BrainIcon, SearchIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { api, KylerApiError } from "@/lib/kyler/client";
import { canActivateMemory, type MemoryStatus, type MemoryDetails } from "@/lib/kyler/memory";
import {
  inspectionTime,
  memoryRange,
  memoryTagCounts,
  type MemoryInspection,
} from "@/lib/kyler/inspection";
import {
  InspectionCard,
  InspectionEmpty,
  InspectionError,
  InspectionSkeleton,
  chartColors,
} from "./inspection-ui";

const statuses = [
  { id: "active", label: "Active", color: chartColors[1] },
  { id: "candidate", label: "Pending", color: chartColors[2] },
  { id: "rejected", label: "Rejected", color: "var(--muted-foreground)" },
  { id: "invalid", label: "Invalid", color: "var(--destructive)" },
] as const;
const operations = [
  { key: "searches", name: "Searches", color: chartColors[0] },
  { key: "writes", name: "Saves", color: chartColors[1] },
  { key: "deletes", name: "Deletes", color: "var(--destructive)" },
  { key: "other", name: "Other", color: chartColors[3] },
];

export function MemoryPanel({ session, active = true }: { session: string; active?: boolean }) {
  const mobile = useIsMobile();
  const list = useRef<HTMLDivElement>(null);
  const [revision, setRevision] = useState(0);
  const [range, setRange] = useState("All");
  const [mode, setMode] = useState("Types");
  const [kind, setKind] = useState("");
  const [copyState, setCopyState] = useState("");
  const [data, setData] = useState<MemoryInspection>();
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [tag, setTag] = useState("");
  const [usedOnly, setUsedOnly] = useState(false);
  const [status, setStatus] = useState<MemoryStatus | "all">("all");
  const [selected, setSelected] = useState<MemoryDetails>();
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reviewError, setReviewError] = useState("");
  const [notice, setNotice] = useState("");
  const generation = useRef(0);
  useEffect(() => {
    generation.current += 1;
    setData(undefined);
    setSelected(undefined);
    setConfirmed(false);
    setReviewError("");
    setNotice("");
    setBusy(false);
  }, [session]);
  async function inspect(key: string) {
    if (busy) return;
    const current = generation.current;
    setBusy(true);
    setSelected(undefined);
    setConfirmed(false);
    setReviewError("");
    try {
      const value = await api<MemoryDetails>(
        `sessions/${session}/memory/entry?${new URLSearchParams({ key })}`,
      );
      if (current === generation.current) setSelected(value);
    } catch (failure) {
      if (current === generation.current) setReviewError((failure as Error).message);
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }
  async function act(next: Exclude<MemoryStatus, "candidate">) {
    if (!selected || busy || !confirmed) return;
    const current = generation.current;
    setBusy(true);
    setReviewError("");
    try {
      await api(`sessions/${session}/memory/review`, {
        method: "POST",
        body: JSON.stringify({
          key: selected.entry.key,
          expected_scope: selected.scope,
          expected_revision: selected.entry.revision,
          status: next,
        }),
      });
      if (current !== generation.current) return;
      setSelected(undefined);
      setConfirmed(false);
      setNotice(`Memory marked ${next}.`);
      setRevision((r) => r + 1);
    } catch (failure) {
      if (current !== generation.current) return;
      if (failure instanceof KylerApiError && failure.status === 409) {
        setRevision((r) => r + 1);
        setSelected(undefined);
        setConfirmed(false);
        setReviewError("Content changed. Reopen the current memory and review it again.");
      } else setReviewError((failure as Error).message);
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }
  useEffect(() => {
    if (!active) return;
    return watchInspection<MemoryInspection>(
      session,
      "memory/inspect",
      true,
      (value) => {
        setData(value);
        setError("");
      },
      setError,
    );
  }, [active, session, revision]);
  useEffect(() => setCopyState(""), [data?.summary]);
  if (!data)
    return (
      <div className="space-y-5">
        <InspectionError>{error}</InspectionError>
        {error ? (
          <InspectionEmpty>Memory is unavailable. Retrying automatically.</InspectionEmpty>
        ) : (
          <InspectionSkeleton />
        )}
      </div>
    );
  const tags = memoryTagCounts(data.entries);
  const activity = memoryRange(data.activity, range).map((bucket) => ({
    ...bucket,
    name: new Date(bucket.timestamp).toLocaleString([], {
      month: "short",
      day: "numeric",
      hour: range === "24h" ? "2-digit" : undefined,
    }),
  }));
  const entries = data.entries.filter(
    (entry) =>
      (status === "all" || entry.status === status) &&
      (!kind || entry.metadata.kind === kind) &&
      (!tag || entry.tags.includes(tag)) &&
      (!usedOnly || data.retrieved_keys.includes(entry.key)) &&
      `${entry.key} ${entry.content} ${entry.tags.join(" ")}`
        .toLocaleLowerCase()
        .includes(query.trim().toLocaleLowerCase()),
  );
  const latestUpdate = Math.max(0, ...data.entries.map((entry) => entry.updated_at));
  const clear = () => {
    setQuery("");
    setTag("");
    setKind("");
    setUsedOnly(false);
    setStatus("all");
  };
  const counts = statuses.map((option) => ({
    ...option,
    value: data.entries.filter((e) => e.status === option.id).length,
  }));
  const pending = counts.find((s) => s.id === "candidate")!.value;
  const types = ["fact", "preference", "lesson", "procedure"]
    .map((name) => ({ name, value: data.entries.filter((e) => e.metadata.kind === name).length }))
    .sort((a, b) => b.value - a.value);
  const distribution =
    mode === "Types" ? types : tags.map((t) => ({ name: t.name, value: t.count }));
  const jump = () => list.current?.scrollIntoView({ block: "start" });
  const filterStatus = (value: MemoryStatus) => {
    clear();
    setStatus(value);
    jump();
  };
  return (
    <div className="@container space-y-4">
      <InspectionError>{error}</InspectionError>
      {pending > 0 && (
        <div className="flex items-center justify-between gap-3 rounded-xl bg-amber-500/10 px-4 py-3 text-xs text-amber-800 dark:text-amber-300">
          <span>
            {pending} {pending === 1 ? "memory" : "memories"} awaiting review
          </span>
          <button
            type="button"
            className="font-medium hover:underline"
            onClick={() => filterStatus("candidate")}
          >
            Review →
          </button>
        </div>
      )}
      <div className="grid gap-4 @4xl:grid-cols-2">
        <InspectionCard title="Memory overview">
          <Distribution
            label="Memories"
            segments={counts.map((s) => ({
              ...s,
              selected: status === s.id,
              onClick: () => filterStatus(s.id),
            }))}
          />
        </InspectionCard>
        <InspectionCard
          title="Memory distribution"
          action={
            <Switch
              options={["Types", "Tags"]}
              label="Memory breakdown"
              value={mode}
              onChange={setMode}
            />
          }
        >
          {!distribution.length ? (
            <p className="text-xs text-muted-foreground">No tags recorded.</p>
          ) : (
            <div className="max-h-48 space-y-2 overflow-y-auto">
              {distribution.map((row, i) => (
                <button
                  key={row.name}
                  type="button"
                  className="block w-full rounded-lg p-1 text-left hover:bg-muted/40"
                  onClick={() => {
                    clear();
                    if (mode === "Types") setKind(row.name);
                    else setTag(row.name);
                    jump();
                  }}
                >
                  <span className="mb-1.5 flex items-center gap-3 text-xs tabular-nums">
                    <span className="mr-auto truncate">
                      {mode === "Types"
                        ? row.name[0].toUpperCase() + row.name.slice(1) + "s"
                        : "#" + row.name}
                    </span>
                    {row.value}
                    {mode === "Types" && data.entries.length > 0 && (
                      <span className="w-10 text-right text-muted-foreground">
                        {Math.round((row.value / data.entries.length) * 100)}%
                      </span>
                    )}
                  </span>
                  <Meter
                    value={
                      (100 * row.value) /
                      Math.max(1, mode === "Types" ? data.entries.length : distribution[0].value)
                    }
                    color={chartColors[i % chartColors.length]}
                  />
                </button>
              ))}
            </div>
          )}
        </InspectionCard>
      </div>
      <ActivityChart
        active={active}
        bars
        title="Memory activity"
        description="Based on up to 30 recent operations"
        series={operations}
        data={activity}
        range={range}
        change={setRange}
        options={["24h", "7d", "All"]}
      />
      <details className="rounded-2xl border border-border/70 bg-card px-5 py-4">
        <summary className="cursor-pointer text-sm font-medium">
          Session summary{" "}
          <span className="ml-2 text-xs font-normal text-muted-foreground">
            {data.compression_count} compressions{" "}
            {data.summary_timestamp_ms ? "· " + inspectionTime(data.summary_timestamp_ms) : ""}
          </span>
        </summary>
        {data.summary ? (
          <>
            <div className="mt-4 max-h-64 space-y-3 overflow-auto break-words text-sm leading-6 [&_ul]:list-inside [&_ul]:list-disc [&_ol]:list-inside [&_ol]:list-decimal [&_pre]:whitespace-pre-wrap [&_a]:underline">
              <Markdown skipHtml components={{ img: () => null }}>
                {data.summary}
              </Markdown>
            </div>
            <div className="mt-4 flex items-center justify-between border-t pt-3 text-xs text-muted-foreground">
              Window starts at event {data.summarized_events}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(data.summary!);
                    setCopyState("Copied");
                  } catch {
                    setCopyState("Copy failed · retry");
                  }
                }}
              >
                {copyState || "Copy summary"}
              </Button>
            </div>
          </>
        ) : (
          <p className="mt-3 text-xs text-muted-foreground">No summary yet.</p>
        )}
      </details>
      <div ref={list} className="scroll-mt-3">
        <InspectionCard
          title="Memories"
          description={latestUpdate ? "Updated " + inspectionTime(latestUpdate) : undefined}
          action={
            <span className="text-xs text-muted-foreground">
              {entries.length} / {data.entries.length}
            </span>
          }
        >
          <InspectionError>{reviewError}</InspectionError>
          {notice && (
            <p role="status" className="mb-3 text-sm">
              {notice}
            </p>
          )}
          <div className="mb-5 flex flex-wrap items-center gap-3">
            <select
              aria-label="Memory status"
              value={status}
              disabled={busy}
              onChange={(event) => setStatus(event.target.value as MemoryStatus | "all")}
              className="h-9 rounded-lg border bg-background px-3 text-xs"
            >
              <option value="candidate">Candidates</option>
              <option value="active">Active</option>
              <option value="rejected">Rejected</option>
              <option value="invalid">Invalid</option>
              <option value="all">All statuses</option>
            </select>
            <div className="relative min-w-0 flex-1 basis-60">
              <SearchIcon
                aria-hidden
                className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                aria-label="Search saved memory"
                placeholder="Search facts, tags, or content…"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                className="h-9 pl-9"
              />
            </div>
            <select
              aria-label="Filter memory by tag"
              value={tag}
              onChange={(event) => setTag(event.target.value)}
              className="h-9 max-w-48 rounded-lg border bg-background px-3 text-xs"
            >
              <option value="">All tags</option>
              {[...new Set(data.entries.flatMap((entry) => entry.tags))].sort().map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
            <Button
              type="button"
              size="sm"
              variant={usedOnly ? "secondary" : "outline"}
              aria-pressed={usedOnly}
              onClick={() => setUsedOnly(!usedOnly)}
            >
              Recently used
            </Button>
            {kind && (
              <button
                type="button"
                className="rounded-lg bg-muted px-2 py-1 text-xs capitalize"
                onClick={() => setKind("")}
              >
                {kind} ×
              </button>
            )}
            {(query || tag || kind || usedOnly || status !== "all") && (
              <Button type="button" size="sm" variant="ghost" onClick={clear}>
                <XIcon />
                Clear
              </Button>
            )}
          </div>
          {!entries.length ? (
            <InspectionEmpty>
              {query || tag || kind || usedOnly || status !== "all"
                ? "No memories match these filters. Try another status or clear the filters."
                : "No long-term facts saved yet. Conversation history is not automatically stored here."}
            </InspectionEmpty>
          ) : (
            <div className="divide-y">
              {entries.map((entry) => (
                <button
                  key={entry.key}
                  type="button"
                  disabled={busy}
                  onClick={() => void inspect(entry.key)}
                  className="flex w-full items-start gap-3 px-4 py-4 text-left outline-none transition-colors hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50"
                >
                  <BrainIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="break-words text-sm font-medium">{entry.key}</span>
                      <span className="rounded-md border px-2 py-0.5 text-[10px] capitalize">
                        {entry.status}
                      </span>
                      {data.retrieved_keys.includes(entry.key) && (
                        <span className="rounded-md bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">
                          Recently used
                        </span>
                      )}
                    </span>
                    <span className="mt-1.5 line-clamp-2 block text-xs leading-5 text-muted-foreground">
                      {entry.content}
                    </span>
                    <span className="mt-2 flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] capitalize text-muted-foreground">
                        {entry.metadata.kind}
                      </span>
                      {entry.tags.map((value, index) => (
                        <span
                          key={`${value}-${index}`}
                          className="rounded-md border px-1.5 py-0.5 text-[10px] text-muted-foreground"
                        >
                          {value}
                        </span>
                      ))}
                    </span>
                  </span>
                  <time className="hidden shrink-0 text-[10px] text-muted-foreground sm:block">
                    {inspectionTime(entry.updated_at)}
                  </time>
                </button>
              ))}
            </div>
          )}
        </InspectionCard>
      </div>
      <details className="rounded-2xl border border-border/70 bg-card px-5 py-4">
        <summary className="cursor-pointer text-sm font-medium">
          Memory operations{" "}
          <span className="ml-2 text-xs font-normal text-muted-foreground">
            {data.activity.length} recent
          </span>
        </summary>
        {!data.activity.length ? (
          <InspectionEmpty>No memory operations recorded.</InspectionEmpty>
        ) : (
          <div className="max-h-80 overflow-y-auto">
            <ol className="divide-y">
              {data.activity.map((event, i) => (
                <li
                  key={`${event.execution_id}-${event.call_id}-${i}`}
                  className="flex items-start justify-between gap-3 py-3"
                >
                  <div className="min-w-0">
                    <p className="break-words text-xs font-medium capitalize">
                      {event.action || "Memory operation"}
                      {event.key ? ` · ${event.key}` : ""}
                    </p>
                    <p className="mt-1 text-[10px] text-muted-foreground">
                      {inspectionTime(event.timestamp * 1000)}
                    </p>
                  </div>
                  <span
                    className={`shrink-0 rounded-md px-2 py-1 text-[10px] ${event.status === "error" ? "bg-destructive/10 text-destructive" : "bg-muted text-muted-foreground"}`}
                  >
                    {event.status}
                  </span>
                </li>
              ))}
            </ol>
          </div>
        )}
      </details>
      <Sheet
        open={!!selected || (busy && !selected)}
        onOpenChange={(open) => {
          if (!open && !busy) {
            setSelected(undefined);
            setConfirmed(false);
          }
        }}
      >
        <SheetContent
          side={mobile ? "bottom" : "right"}
          className="gap-0 data-[side=bottom]:max-h-[90dvh] data-[side=right]:w-full data-[side=right]:sm:max-w-xl"
        >
          <div className="shrink-0 border-b p-6 pr-12">
            <SheetTitle className="break-words text-xl font-semibold">
              {selected?.entry.key ?? "Opening memory…"}
            </SheetTitle>
            <SheetDescription className="mt-2">
              Review content, evidence and applicability before changing its status.
            </SheetDescription>
          </div>
          <div className="min-h-0 flex-1 space-y-6 overflow-y-auto p-6">
            <InspectionError>{reviewError}</InspectionError>
            {selected && (
              <>
                <p className="text-xs text-muted-foreground">
                  {selected.entry.status} · revision {selected.entry.revision} ·{" "}
                  {selected.entry.metadata.kind}
                </p>
                <pre className="whitespace-pre-wrap break-words rounded-xl bg-muted/40 p-4 text-sm">
                  {selected.entry.content}
                </pre>
                <dl className="space-y-3 text-sm">
                  <div>
                    <dt className="font-medium">Updated</dt>
                    <dd className="text-muted-foreground">
                      {inspectionTime(selected.entry.updated_at)}
                    </dd>
                  </div>
                  <div>
                    <dt className="font-medium">Tags</dt>
                    <dd className="text-muted-foreground">
                      {selected.entry.tags.join(", ") || "None"}
                    </dd>
                  </div>
                  <div>
                    <dt className="font-medium">Applies when</dt>
                    <dd className="whitespace-pre-wrap text-muted-foreground">
                      {selected.entry.metadata.conditions || "No conditions recorded"}
                    </dd>
                  </div>
                  <div>
                    <dt className="font-medium">Evidence</dt>
                    <dd className="text-xs text-muted-foreground">
                      Recorded references are claims; verify them before activation.
                    </dd>
                    <dd className="whitespace-pre-wrap text-muted-foreground">
                      {selected.entry.metadata.evidence.join("\n") ||
                        "No evidence recorded; review the claim independently."}
                    </dd>
                  </div>
                  <div>
                    <dt className="font-medium">Source</dt>
                    <dd className="break-all text-xs text-muted-foreground">
                      Session {selected.entry.source_session}
                      <br />
                      Execution {selected.entry.source_execution ?? "not recorded"}
                      <br />
                      Tool call {selected.entry.source_tool_call ?? "not recorded"}
                    </dd>
                  </div>
                  <div>
                    <dt className="font-medium">Expiry</dt>
                    <dd className="text-muted-foreground">
                      {selected.entry.metadata.expires_at === null
                        ? "No expiry set"
                        : new Date(selected.entry.metadata.expires_at).toLocaleString()}
                    </dd>
                  </div>
                </dl>
                {!canActivateMemory(selected.entry) && (
                  <p className="text-sm text-destructive">
                    Expired or sensitive memory cannot be activated.
                  </p>
                )}
                <label className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={confirmed}
                    onChange={(event) => setConfirmed(event.target.checked)}
                    disabled={busy}
                  />
                  I reviewed this content, its evidence and applicability.
                </label>
                <div className="flex flex-wrap gap-2">
                  {selected.entry.status !== "active" && (
                    <Button
                      disabled={busy || !confirmed || !canActivateMemory(selected.entry)}
                      onClick={() => void act("active")}
                    >
                      Activate
                    </Button>
                  )}
                  {selected.entry.status === "candidate" && (
                    <Button
                      variant="outline"
                      disabled={busy || !confirmed}
                      onClick={() => void act("rejected")}
                    >
                      Reject
                    </Button>
                  )}
                  {selected.entry.status === "active" && (
                    <Button
                      variant="outline"
                      disabled={busy || !confirmed}
                      onClick={() => void act("invalid")}
                    >
                      Mark invalid
                    </Button>
                  )}
                </div>
              </>
            )}
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
