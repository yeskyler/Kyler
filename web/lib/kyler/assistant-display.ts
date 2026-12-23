import type { RunPresentation, Thought, ContextRecord } from "./events.ts";
import { isSubagentPart } from "./subagents.ts";
import { isCompactionPart } from "./compaction.ts";
import type { ThreadAssistantMessagePart } from "@assistant-ui/react";

/** Internal generation/queue events must not look like tool execution. */
export function isVisibleMessagePart(part: ThreadAssistantMessagePart): boolean {
  if (part.type !== "tool-call") return true;
  const data = part.providerMetadata?.kyler;
  if (
    ["cancelled", "interrupted"].includes(String(data?.state)) &&
    typeof data?.startedAt !== "number"
  )
    return false;
  return (
    part.result !== undefined || !["preparing", "queued", "approval"].includes(String(data?.state))
  );
}

/** Distinguish the final response for streaming styles. Both segments stay visible. */
export function partitionAssistantParts(parts: readonly ThreadAssistantMessagePart[]) {
  const hasCompaction = parts.some(isCompactionPart);
  const visible = (part: ThreadAssistantMessagePart) =>
    isVisibleMessagePart(part) &&
    !(
      hasCompaction &&
      part.type === "text" &&
      part.text.trim() === "Conversation history compacted."
    );
  let lastActivity = -1;
  let lastText = -1;
  parts.forEach((part, index) => {
    if (!visible(part)) return;
    if (
      part.type === "tool-call" ||
      part.type === "reasoning" ||
      isCompactionPart(part) ||
      isSubagentPart(part)
    )
      lastActivity = index;
    if (part.type === "text" && part.text.trim()) lastText = index;
  });
  const finalStart = lastText > lastActivity ? lastText : parts.length;
  const process: number[] = [];
  const answer: number[] = [];
  parts.forEach((part, index) => {
    if (!visible(part) || (part.type === "text" && !part.text.trim())) return;
    (index < finalStart ? process : answer).push(index);
  });
  return { process, answer };
}

export function contextLabel({ progress, finishedAt }: ContextRecord, live: boolean) {
  return [
    live ? "Reviewing context" : finishedAt === undefined ? "Context review" : "Reviewed context",
    progress.tools + (progress.tools === 1 ? " tool" : " tools"),
    progress.skills == null
      ? null
      : progress.skills + (progress.skills === 1 ? " available skill" : " available skills"),
  ]
    .filter(Boolean)
    .join(" · ");
}

export function formatRunDuration(milliseconds: number) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${seconds % 60}s`;
}

/** Consecutive calls stay together in event order; batch metadata stays on each call. */
export function groupProcessParts(
  parts: readonly ThreadAssistantMessagePart[],
  indices: readonly number[],
) {
  const rows: { kind: "tool" | "content" | "compaction" | "subagent"; indices: number[] }[] = [];
  for (const index of indices) {
    const part = parts[index];
    const row = rows.at(-1);
    if (isCompactionPart(part)) rows.push({ kind: "compaction", indices: [index] });
    else if (isSubagentPart(part)) rows.push({ kind: "subagent", indices: [index] });
    else if (part?.type === "tool-call" && row?.kind === "tool") row.indices.push(index);
    else rows.push({ kind: part?.type === "tool-call" ? "tool" : "content", indices: [index] });
  }
  return rows;
}

export type DisplayPlan = {
  summary: string;
  steps: { id: string; content: string; status: "pending" | "in_progress" | "completed" }[];
};

/** Only committed tool results replace the displayed plan, including history replay. */
export function latestDisplayPlan(
  messages: readonly { role: string; content: readonly unknown[] }[],
): DisplayPlan | undefined {
  for (const message of [...messages].reverse()) {
    if (message.role !== "assistant") continue;
    for (const value of [...message.content].reverse()) {
      if (!value || typeof value !== "object") continue;
      const part = value as Record<string, unknown>;
      if (
        part.type !== "tool-call" ||
        part.toolName !== "update_plan" ||
        part.isError ||
        part.result === undefined
      )
        continue;
      const args = part.args as Partial<DisplayPlan> | undefined;
      if (!args || typeof args.summary !== "string" || !Array.isArray(args.steps)) continue;
      if (
        args.steps.every(
          (step) =>
            step &&
            typeof step.id === "string" &&
            typeof step.content === "string" &&
            ["pending", "in_progress", "completed"].includes(step.status),
        )
      )
        return { summary: args.summary, steps: args.steps };
    }
  }
}

/** Keep composer progress scoped to the active turn, never a previous user request. */
export function activeDisplayPlan(
  messages: readonly { role: string; content: readonly unknown[] }[],
  running: boolean,
): DisplayPlan | undefined {
  if (!running) return undefined;
  const userIndex = messages.findLastIndex((message) => message.role === "user");
  const plan = latestDisplayPlan(messages.slice(userIndex + 1));
  return plan?.steps.some((step) => step.status !== "completed") ? plan : undefined;
}

// Only use projected metadata here. Raw arguments belong in the details panel.
export function toolLabel(name: string, summary: unknown, source: unknown) {
  const safe = (value: unknown) => {
    if (
      typeof value !== "string" ||
      /(?:token|password|secret|api[_-]?key|authorization|bearer|:\/\/.*@)/i.test(value)
    )
      return "";
    return value
      .split(/[?#\r\n]/, 1)[0]
      .trim()
      .slice(0, 160);
  };
  const origin = safe(source);
  if (origin.startsWith("MCP · ")) return origin + " · " + name;
  if (name === "load_skill" && origin.startsWith("Skill · ")) return name + " · " + origin.slice(8);
  if (
    !["read_file", "list_dir", "grep_files", "run_command", "view_image", "load_skill"].includes(
      name,
    )
  )
    return name;
  const target = safe(summary);
  if (!target || target === name || target === "Preparing tool call") return name;
  if (name === "run_command" && /[\s;&|]/.test(target)) return name;
  return name + " · " + target;
}

export function liveTools(parts: readonly ThreadAssistantMessagePart[]) {
  const active: { id: string; label: string }[] = [];
  for (const part of parts) {
    if (part.type !== "tool-call" || part.result !== undefined || part.isError) continue;
    const info = part.providerMetadata?.kyler;
    if (info?.state === "approval") return { approval: true, active: [] };
    if (info?.state === "running")
      active.push({
        id: part.toolCallId,
        label: toolLabel(part.toolName, info.summary, info.sourceLabel),
      });
  }
  return { approval: false, active };
}

export function runningActivity(
  parts: readonly ThreadAssistantMessagePart[],
  tools = liveTools(parts),
) {
  if (tools.approval) return "Waiting for approval";
  if (tools.active.length === 1) return "Running " + tools.active[0].label;
  if (tools.active.length > 1) return "Running " + tools.active.length + " tools";
  const tail = parts.at(-1);
  if (tail?.type === "reasoning") return "Thinking";
  if (tail?.type === "text") return "Writing";
  if (
    tail?.type === "tool-call" &&
    ["preparing", "queued"].includes(String(tail.providerMetadata?.kyler?.state)) &&
    tail.result === undefined
  )
    return "Preparing tools";
  return "Working";
}

type ExecutionDetail =
  | { kind: "context"; record: ContextRecord }
  | { kind: "thought"; record: Thought }
  | { kind: "part"; index: number };

export function toolAction(label: string, done = false) {
  const [name, ...rest] = label.split(" · ");
  const target = rest.join(" · ");
  switch (name) {
    case "read_file":
      return (done ? "Read " : "Reading ") + (target || "file");
    case "list_dir":
      return (done ? "Browsed " : "Browsing ") + (target || "directory");
    case "grep_files":
      return (done ? "Searched " : "Searching ") + (target || "code");
    case "load_skill":
      return (done ? "Loaded " : "Loading ") + (target ? target + " skill" : "skill");
    case "run_command":
      return (done ? "Ran " : "Running ") + (target || "command");
    case "apply_patch":
      return done ? "Edited files" : "Editing files";
    case "view_image":
      return (done ? "Viewed " : "Viewing ") + (target || "image");
    case "web_search":
    case "search_web":
      return done ? "Searched the web" : "Searching the web";
    default:
      return (done ? "Ran " : "Running ") + label;
  }
}

export function executionBar(
  parts: readonly ThreadAssistantMessagePart[],
  run: RunPresentation = {},
  state: {
    running: boolean;
    question?: boolean;
    interrupted?: boolean;
    cancelled?: boolean;
    history?: unknown;
  },
) {
  const tools = liveTools(parts);
  const thoughts = run.thoughts ?? [];
  const { process, answer } = partitionAssistantParts(parts);
  const body: number[] = [];
  const details: ExecutionDetail[] = [];
  const anchors: ExecutionDetail[] = [];
  for (const record of run.contexts ?? []) anchors.push({ kind: "context", record });
  for (const record of thoughts) anchors.push({ kind: "thought", record });
  const position = (entry: ExecutionDetail) =>
    entry.kind === "part" ? entry.index : (entry.record.position ?? 0);
  anchors.sort(
    (a, b) =>
      position(a) - position(b) ||
      (a.kind === "part" || b.kind === "part"
        ? 0
        : (a.record.startedAt ?? 0) - (b.record.startedAt ?? 0)),
  );
  let cursor = 0,
    count = 0,
    errors = 0,
    compact = false,
    subagent = false;
  for (const index of [...process, ...answer]) {
    const part = parts[index];
    if (part.type === "reasoning") continue;
    if (part.type !== "tool-call" && !isCompactionPart(part) && !isSubagentPart(part)) {
      body.push(index);
      continue;
    }
    while (cursor < anchors.length && position(anchors[cursor]) <= index)
      details.push(anchors[cursor++]);
    details.push({ kind: "part", index });
    if (part.type === "tool-call") {
      count++;
      if (part.isError && part.providerMetadata?.kyler?.state !== "cancelled") errors++;
    }
    if (part.type === "data") {
      if (isCompactionPart(part) && part.data.status === "running") compact = true;
      if (isSubagentPart(part) && part.data.status === "running") subagent = true;
    }
  }
  details.push(...anchors.slice(cursor));
  const hasWork = count > 0 || thoughts.length > 0 || details.some((row) => row.kind === "part");
  const waiting = state.running && (tools.approval || state.question);
  const elapsed =
    run.startedAt !== undefined && run.finishedAt !== undefined
      ? run.finishedAt - run.startedAt
      : undefined;
  const onlyThought = thoughts.length === 1 && !details.some((row) => row.kind === "part");
  const onlyCompaction =
    body.length === 0 &&
    details.length > 0 &&
    details.every((row) => row.kind === "part" && isCompactionPart(parts[row.index]));
  const duration = (ms: number) => (ms < 1000 ? "<1s" : formatRunDuration(ms));
  function status() {
    if (!state.running) {
      if (state.cancelled || state.interrupted) {
        const outcome = state.cancelled ? "Stopped" : "Failed";
        return elapsed === undefined ? outcome : outcome + " after " + duration(elapsed);
      }
      if (state.history === "running") return "Working";
      if (!hasWork) return;
      if (!details.some((row) => row.kind === "part")) {
        let total = 0;
        for (const thought of thoughts) {
          if (thought.startedAt === undefined || thought.finishedAt === undefined) return "Thought";
          total += Math.max(0, thought.finishedAt - thought.startedAt);
        }
        return "Thought for " + duration(total);
      }
      return elapsed === undefined ? "Worked" : "Worked for " + duration(elapsed);
    }
    if (tools.approval) return "Waiting for approval";
    if (state.question) return "Waiting for input";
    if (compact) return "Summarizing conversation";
    if (tools.active.length === 1) return toolAction(tools.active[0].label);
    if (tools.active.length > 1) return "Running " + tools.active.length + " tools";
    if (run.progress) return "Thinking";
    if (subagent) return "Running subagent";
    if (!hasWork && answer.length) return;
    const activity = runningActivity(parts, tools);
    return activity === "Working" || activity === "Preparing tools" ? "Thinking" : activity;
  }
  const label = status();
  const expandable = details.some(
    (row) => row.kind !== "thought" || row.record.summary.trim() || !onlyThought,
  );
  return { body, details, count, errors, label, waiting, elapsed, onlyCompaction, expandable };
}

// An activity starts a new stage only after visible assistant prose. A position
// is an insertion point before a part, including the end of a streaming message.
export function executionStages(
  parts: readonly ThreadAssistantMessagePart[],
  run: RunPresentation,
  state: Parameters<typeof executionBar>[2],
) {
  type Stage = { start: number; thoughts: Thought[]; contexts: ContextRecord[] };
  const stages: Stage[] = [{ start: 0, thoughts: [], contexts: [] }];
  let stage = stages[0];
  let hasText = false;
  const thoughts = run.thoughts ?? [];
  const contexts = run.contexts ?? [];
  let t = 0,
    c = 0;
  const compact = parts.some(isCompactionPart);
  for (let index = 0; index <= parts.length; index++) {
    const part = parts[index];
    const tail = index === parts.length;
    const hasThought = t < thoughts.length && (tail || (thoughts[t].position ?? 0) <= index);
    const hasContext = c < contexts.length && (tail || contexts[c].position <= index);
    const pending = tail && state.running && (run.progress || state.question);
    if (
      hasText &&
      (hasThought ||
        hasContext ||
        pending ||
        part?.type === "tool-call" ||
        (part && (isCompactionPart(part) || isSubagentPart(part))))
    ) {
      stage = { start: index, thoughts: [], contexts: [] };
      stages.push(stage);
      hasText = false;
    }
    while (t < thoughts.length && (tail || (thoughts[t].position ?? 0) <= index)) {
      stage.thoughts.push({ ...thoughts[t++], position: index - stage.start });
    }
    while (c < contexts.length && (tail || contexts[c].position <= index)) {
      stage.contexts.push({ ...contexts[c++], position: index - stage.start });
    }
    if (
      part?.type === "text" &&
      part.text.trim() &&
      !(compact && part.text.trim() === "Conversation history compacted.")
    )
      hasText = true;
  }
  return stages.map(({ start, thoughts, contexts }, i) => {
    const last = i === stages.length - 1;
    const local = parts.slice(start, stages[i + 1]?.start);
    const times = [thoughts[0]?.startedAt, contexts[0]?.startedAt];
    const ends = [thoughts.at(-1)?.finishedAt, contexts.at(-1)?.finishedAt];
    for (const part of local) {
      if (part.type !== "tool-call") continue;
      const meta = part.providerMetadata?.kyler;
      if (typeof meta?.startedAt === "number") times.push(meta.startedAt);
      if (typeof meta?.finishedAt === "number") ends.push(meta.finishedAt);
    }
    const starts = times.filter((v): v is number => v !== undefined);
    const finishes = ends.filter((v): v is number => v !== undefined);
    const prose = local.findIndex((p) => p.type === "text" && p.text.trim());
    const interrupted = last && !!state.interrupted;
    const active =
      last && state.running && (prose < 0 || !!state.question || liveTools(local).approval);
    const proseAt = prose < 0 ? undefined : run.proseAt?.[start + prose];
    const stageRun: RunPresentation = {
      thoughts,
      contexts,
      progress: last ? run.progress : undefined,
      startedAt:
        (i === 0 ? run.startedAt : undefined) ?? (starts.length ? Math.min(...starts) : undefined),
      finishedAt: interrupted
        ? run.finishedAt
        : (proseAt ??
          (last && prose < 0 ? run.finishedAt : undefined) ??
          (finishes.length ? Math.max(...finishes) : undefined)),
    };
    const bar = executionBar(local, stageRun, {
      running: active,
      question: last && state.question,
      interrupted,
      cancelled: last && state.cancelled,
      history: last ? state.history : undefined,
    });
    if (last && state.running && !active) bar.label = "Writing";
    bar.body = bar.body.map((index) => index + start);
    bar.details = bar.details.map((d) =>
      d.kind === "part" ? { ...d, index: d.index + start } : d,
    );
    return { start, bar, run: stageRun, running: active, interrupted, last };
  });
}
