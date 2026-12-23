"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowDownIcon, ListTreeIcon, ChevronRightIcon, SearchIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/kyler/client";
import {
  formatCheckpointTokens,
  inspectionTime,
  mergeRollout,
  groupRollout,
  type RolloutDetail,
  type RolloutItem,
  type RolloutPage,
  type InspectionAnalytics,
} from "@/lib/kyler/inspection";

import { Sheet, SheetContent, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { watchInspection } from "@/lib/kyler/inspection-refresh";
import { RolloutCharts } from "./rollout-charts";

function Empty({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-xl border border-dashed border-border/70 bg-muted/20 px-4 py-5 text-sm leading-6 text-muted-foreground">
      {children}
    </p>
  );
}
function ErrorNotice({ text }: { text: string }) {
  return text ? (
    <p
      role="alert"
      className="rounded-xl border border-destructive/15 bg-destructive/5 p-4 text-sm leading-6 text-destructive"
    >
      {text}
    </p>
  ) : null;
}
function RecordRow({ session, item }: { session: string; item: RolloutItem }) {
  const [data, setData] = useState<RolloutDetail>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [view, setView] = useState("original");
  const [open, setOpen] = useState(false);
  const operation = useRef<AbortController | null>(null);
  useEffect(() => () => operation.current?.abort(), []);
  async function load() {
    if (loading || data) return;
    const controller = new AbortController();
    operation.current = controller;
    setLoading(true);
    setError("");
    try {
      const value = await api<RolloutDetail>(`sessions/${session}/rollout/${item.seq}`, {
        signal: controller.signal,
      });
      if (!controller.signal.aborted) setData(value);
    } catch (error) {
      if (!controller.signal.aborted) setError((error as Error).message);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }
  const payload = data?.data.payload as
    | { event?: { content?: { type: string; content?: string; model_content?: string | null }[] } }
    | undefined;
  const outputs = payload?.event?.content?.filter((part) => part.type === "tool_result") ?? [];
  function downloadRaw() {
    if (!data) return;
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(data.data, null, 2)], { type: "application/json" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = `rollout-${item.seq}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setOpen(true);
          void load();
        }}
        className="flex w-full items-start gap-3 border-b border-border/50 py-4 text-left outline-none transition-colors last:border-0 hover:bg-muted/20 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50"
      >
        <span
          className={`mt-1 flex size-7 shrink-0 items-center justify-center rounded-lg ${item.status === "failed" ? "bg-destructive/10 text-destructive" : "bg-muted text-muted-foreground"}`}
        >
          <ListTreeIcon className="size-3.5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block break-words text-xs font-medium">{item.title}</span>
          <span className="mt-1.5 flex flex-wrap items-center gap-2 text-[10px] text-muted-foreground">
            <span className="rounded bg-muted px-1.5 py-0.5 capitalize">{item.kind}</span>
            <span>#{item.seq}</span>
            <time>{new Date(item.timestamp_ms).toLocaleTimeString()}</time>
          </span>
        </span>
        {item.status && (
          <span
            className={`mt-1 shrink-0 rounded-md px-2 py-1 text-[10px] ${item.status === "failed" ? "bg-destructive/10 text-destructive" : "bg-muted text-muted-foreground"}`}
          >
            {item.status}
          </span>
        )}
      </button>
      <Sheet
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) {
            operation.current?.abort();
            setLoading(false);
          }
        }}
      >
        <SheetContent className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-2xl">
          <div className="shrink-0 border-b p-6 pr-12">
            <SheetTitle className="break-words text-lg">{item.title}</SheetTitle>
            <SheetDescription className="mt-2">
              {item.kind} · #{item.seq} · {inspectionTime(item.timestamp_ms)}
              {item.status ? ` · ${item.status}` : ""}
            </SheetDescription>
          </div>
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-6">
            <ErrorNotice text={error} />
            {loading && (
              <p role="status" className="text-xs text-muted-foreground">
                Loading event…
              </p>
            )}
            {error && (
              <Button variant="ghost" size="xs" onClick={load}>
                Retry
              </Button>
            )}
            {data && (
              <>
                {payload?.event?.content
                  ?.filter((part) => part.type === "message" || part.type === "reasoning")
                  .map((part, index) => (
                    <p
                      key={`message-${index}`}
                      className="whitespace-pre-wrap break-words text-sm leading-7"
                    >
                      {part.content || (part as { text?: string }).text}
                    </p>
                  ))}
                {outputs.length > 0 && (
                  <>
                    <div className="flex gap-1" role="group" aria-label="Tool output view">
                      {["original", "model"].map((value) => (
                        <button
                          key={value}
                          type="button"
                          aria-pressed={view === value}
                          onClick={() => setView(value)}
                          className={`rounded-md px-2 py-1 text-[11px] ${view === value ? "bg-muted" : "text-muted-foreground"}`}
                        >
                          {value === "original" ? "Original output" : "Model input"}
                        </button>
                      ))}
                    </div>
                    {outputs.map((output, index) => (
                      <pre
                        key={index}
                        className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted/40 p-3 text-[11px] leading-5"
                      >
                        {view === "model"
                          ? (output.model_content ?? output.content)
                          : output.content}
                      </pre>
                    ))}
                  </>
                )}
                <details>
                  <summary className="cursor-pointer text-[11px] text-muted-foreground">
                    Checkpoint details · k tokens
                  </summary>
                  <pre className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted/40 p-3 text-[10px] leading-5">
                    {JSON.stringify(formatCheckpointTokens(data.data), null, 2)}
                  </pre>
                </details>
                <Button variant="ghost" size="xs" onClick={downloadRaw}>
                  Download event JSON
                </Button>
              </>
            )}
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}

export function RolloutPanel({
  session,
  active = true,
  analytics,
}: {
  session: string;
  active?: boolean;
  analytics?: InspectionAnalytics;
}) {
  const [items, setItems] = useState<RolloutItem[]>([]);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("activity");
  const [query, setQuery] = useState("");
  const [follow, setFollow] = useState(false);
  const cursor = useRef(0);
  const [tool, setTool] = useState("");
  const hasMore = useRef(false);
  const log = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!active) return;
    const element = log.current?.closest<HTMLElement>("[data-inspector-scroll]");
    if (!element) return;
    scroller.current = element;
    const update = () =>
      setFollow(element.scrollHeight - element.scrollTop - element.clientHeight < 32);
    element.addEventListener("scroll", update, { passive: true });
    return () => element.removeEventListener("scroll", update);
  }, [active]);
  useEffect(() => {
    if (!active) return;
    return watchInspection<RolloutPage>(
      session,
      () => `rollout?cursor=${cursor.current}&limit=200`,
      true,
      (page) => {
        if (page.items.length) setItems((previous) => mergeRollout(previous, page.items));
        hasMore.current = page.next_cursor != null && page.cursor > cursor.current;
        cursor.current = page.cursor;
        setMore(hasMore.current);
        setError("");
        setBusy(false);
      },
      (message) => {
        setBusy(false);
        setError(message + " Retrying automatically.");
      },
      () => hasMore.current,
    );
  }, [active, session]);
  useEffect(() => {
    const element = scroller.current;
    if (active && follow && element) element.scrollTop = element.scrollHeight;
  }, [items.length, follow, filter, active]);
  const visible = items
    .filter((item) => !tool || (item.kind === "tool" && item.title.split(", ").includes(tool)))
    .filter((item) =>
      filter === "all"
        ? true
        : filter === "errors"
          ? item.status === "failed"
          : filter === "activity"
            ? !["state", "usage", "checkpoint", "session", "environment"].includes(item.kind) &&
              item.title !== "Context checkpoint"
            : item.kind === filter,
    )
    .filter((item) =>
      `${item.title} ${item.kind} ${item.execution_id ?? ""} ${item.seq}`
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
    );
  const groups = groupRollout(visible);
  const errors = items.filter((item) => item.status === "failed").length;
  const executions = new Map(analytics?.executions.map((e) => [e.execution_id, e]));
  return (
    <div className="@container space-y-4">
      <ErrorNotice text={error} />
      {analytics ? (
        <RolloutCharts
          analytics={analytics}
          active={active}
          onTool={(name) => {
            setTool(name);
            setFilter("tool");
            setQuery("");
            setFollow(false);
            log.current?.scrollIntoView({ block: "start" });
          }}
        />
      ) : (
        <p className="text-sm text-muted-foreground">Waiting for session statistics…</p>
      )}
      <div
        ref={log}
        aria-label="Committed rollout timeline"
        className="scroll-mt-3 rounded-2xl border border-border/70 bg-card p-4 sm:p-6"
      >
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">Execution timeline</h2>
          <span className="text-xs text-muted-foreground">
            {visible.length} of {items.length} records {more ? "· Loading history…" : ""}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-0 flex-1 basis-48">
            <SearchIcon
              aria-hidden
              className="absolute left-3 top-2.5 size-4 text-muted-foreground"
            />
            <Input
              aria-label="Search rollout events"
              placeholder="Search tools, events or executions…"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setFollow(false);
              }}
              className="h-9 pl-9 text-xs"
            />
          </div>
          <Button
            type="button"
            size="sm"
            variant={follow ? "secondary" : "outline"}
            aria-pressed={follow}
            onClick={() => setFollow(!follow)}
          >
            <ArrowDownIcon />
            {follow ? "Following" : "Follow latest"}
          </Button>
        </div>
        <div className="my-3 flex flex-wrap gap-1" role="group" aria-label="Filter rollout events">
          {[
            ["activity", "Activity"],
            ["all", "All"],
            ["message", "Messages"],
            ["tool", "Tools"],
            ["errors", errors ? "Errors · " + errors : "Errors"],
          ].map(([id, label]) => (
            <button
              type="button"
              key={id}
              aria-pressed={filter === id}
              onClick={() => {
                setFilter(id);
                setTool("");
                setFollow(false);
              }}
              className="rounded-lg px-2.5 py-1.5 text-xs text-muted-foreground hover:bg-muted aria-pressed:bg-muted aria-pressed:text-foreground"
            >
              {label}
            </button>
          ))}
          <select
            aria-label="More event filters"
            value={["execution", "context", "subagent"].includes(filter) ? filter : ""}
            onChange={(e) => {
              setFilter(e.target.value || "activity");
              setTool("");
              setFollow(false);
            }}
            className="max-w-32 rounded-lg bg-background px-2 text-xs text-muted-foreground"
          >
            <option value="">More</option>
            <option value="execution">Executions</option>
            <option value="context">Context</option>
            <option value="subagent">Subagents</option>
          </select>
          {tool && (
            <button
              type="button"
              className="max-w-full truncate rounded-lg bg-muted px-2 text-xs"
              onClick={() => setTool("")}
              aria-label={"Clear tool filter " + tool}
            >
              {tool} ×
            </button>
          )}
        </div>
        {!groups.length ? (
          <Empty>
            {busy || more
              ? "Loading rollout…"
              : query || tool || filter !== "activity"
                ? "No matching events."
                : "No activity recorded yet."}
          </Empty>
        ) : (
          groups.map(({ id, records }) => (
            <ExecutionGroup
              key={id ?? "session-events"}
              session={session}
              records={records}
              execution={id ? executions.get(id) : undefined}
              initialOpen={!!tool || !!query || filter === "errors"}
            />
          ))
        )}
        <p className="mt-4 text-[11px] text-muted-foreground">
          Committed records only · Sensitive argument keys are redacted. Large outputs are
          truncated.
        </p>
      </div>
    </div>
  );
}

function ExecutionGroup({
  session,
  records,
  execution,
  initialOpen,
}: {
  session: string;
  records: RolloutItem[];
  execution?: InspectionAnalytics["executions"][number];
  initialOpen: boolean;
}) {
  const [expanded, setExpanded] = useState<boolean>();
  const open = expanded ?? initialOpen;
  const id = records[0].execution_id;
  const failed = records.filter((r) => r.status === "failed").length;
  return (
    <div className="border-t border-border/60">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setExpanded(!open)}
        className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-lg py-3 text-left text-xs text-muted-foreground hover:bg-muted/40"
      >
        <ChevronRightIcon
          className={`size-3.5 motion-safe:transition-transform ${open ? "rotate-90" : ""}`}
        />
        <time
          title={inspectionTime(execution?.started_at ?? records[0].timestamp_ms)}
          className="tabular-nums"
        >
          {new Date(execution?.started_at ?? records[0].timestamp_ms).toLocaleTimeString()}
        </time>
        <span title={id ?? undefined} className="mr-auto font-medium text-foreground">
          {id ? "Execution " + id.slice(0, 8) : "Session records"}
        </span>
        <span>
          {records.length} {records.length === 1 ? "event" : "events"}
        </span>
        {execution && (
          <>
            <span>{execution.steps} steps</span>
            {execution.finished_at != null && (
              <span className="tabular-nums">
                {((execution.finished_at - execution.started_at) / 1000).toFixed(1)}s
              </span>
            )}
            <span
              className={
                execution.status === "completed" ? "text-emerald-700 dark:text-emerald-400" : ""
              }
            >
              {execution.status}
            </span>
          </>
        )}
        {failed > 0 && <span className="text-destructive">{failed} failed</span>}
      </button>
      {open && (
        <div className="mb-3 ml-2 border-l pl-4">
          {records.map((item) => (
            <RecordRow key={item.seq} session={session} item={item} />
          ))}
        </div>
      )}
    </div>
  );
}
