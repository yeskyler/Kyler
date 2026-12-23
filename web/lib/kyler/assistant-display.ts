import type { ExecutionProgress, RunPresentation, Thought, ContextRecord } from "./events.ts";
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

export function progressLabel(progress?: ExecutionProgress) {
  switch (progress?.operation) {
    case "prepare_tools":
      return "Preparing tools";
    case "discover_skills":
      return "Loading skill catalog";
    case "prepare_context":
      return [
        "Preparing context",
        progress.tools + (progress.tools === 1 ? " tool" : " tools"),
        progress.skills == null
          ? null
          : progress.skills + (progress.skills === 1 ? " available skill" : " available skills"),
      ]
        .filter(Boolean)
        .join(" · ");
    case "request_model":
      return "Requesting model";
  }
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

function activeToolLabel(label: string) {
  const [name, ...rest] = label.split(" · ");
  const target = rest.join(" · ");
  switch (name) {
    case "read_file":
      return "Reading " + (target || "file");
    case "list_dir":
      return "Browsing " + (target || "directory");
    case "grep_files":
      return "Searching " + (target || "code");
    case "load_skill":
      return target ? "Loading " + target + " skill" : "Loading skill";
    case "run_command":
      return "Running " + (target || "command");
    case "apply_patch":
      return "Editing files";
    case "view_image":
      return "Viewing " + (target || "image");
    default:
      return "Running " + label;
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
      if (state.history === "unknown") return hasWork ? "History" : undefined;
      if (state.history === "running") return "Working";
      if (state.cancelled) return "Stopped";
      if (state.interrupted) return "Interrupted";
      if (!hasWork) return;
      if (onlyThought) {
        const t = thoughts[0];
        return t.startedAt !== undefined && t.finishedAt !== undefined
          ? "Thought for " + duration(t.finishedAt - t.startedAt)
          : "Reasoning summary";
      }
      return elapsed === undefined ? "Completed" : "Worked for " + duration(elapsed);
    }
    if (tools.approval) return "Waiting for approval";
    if (state.question) return "Waiting for input";
    if (compact) return "Compacting context…";
    if (tools.active.length === 1) return activeToolLabel(tools.active[0].label);
    if (tools.active.length > 1) return "Running " + tools.active.length + " tools";
    if (run.progress?.operation === "thinking") return "Thinking";
    if (run.progress?.operation === "prepare_context") return "Preparing context…";
    if (run.progress) return progressLabel(run.progress);
    if (subagent) return "Running subagent";
    if (!hasWork && answer.length) return;
    const activity = runningActivity(parts, tools);
    return activity === "Writing" || activity === "Thinking" ? activity : activity + "…";
  }
  const label = status();
  const expandable = details.some(
    (row) => row.kind !== "thought" || row.record.summary.trim() || !onlyThought,
  );
  return { body, details, count, errors, label, waiting, elapsed, onlyCompaction, expandable };
}
