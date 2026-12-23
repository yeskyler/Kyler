"use client";

import { useEffect, useId, useRef, useState } from "react";
import {
  ActionBarPrimitive,
  ErrorPrimitive,
  MessagePrimitive,
  useAuiState,
  useScrollLock,
  type ThreadAssistantMessagePart,
  type ToolCallMessagePartProps,
} from "@assistant-ui/react";
import {
  ClockIcon,
  MinusIcon,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  LoaderCircleIcon,
  XCircleIcon,
  ShieldQuestionIcon,
} from "lucide-react";
import { MessageQuestion, QuestionHistory, usePendingQuestion } from "./questions";
import { api } from "@/lib/kyler/client";
import { useChatSettings } from "./chat-settings-context";
import { ArtifactMarkdown, MessageArtifacts } from "./artifacts";
import { Image } from "@/components/assistant-ui/elements/image";
import { File } from "@/components/assistant-ui/elements/file";
import type { RunPresentation } from "@/lib/kyler/events";
import { ToolFallback } from "@/components/assistant-ui/elements/tool-fallback.aui";
import {
  CollapsibleRoot,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/assistant-ui/elements/collapsible-root";
import { TooltipIconButton } from "@/components/assistant-ui/elements/tooltip-icon-button";
import {
  executionBar,
  executionStages,
  contextLabel,
  toolAction,
  formatRunDuration,
  toolLabel,
} from "@/lib/kyler/assistant-display";

import { isCompactionPart, type Compaction } from "@/lib/kyler/compaction";
import { SubagentRow } from "./subagent-row";
import type { SubagentPresentation } from "@/lib/kyler/subagents";
import { CompactionSeparator } from "./compaction-separator";

import { parsePatchResult } from "@/lib/kyler/patch-changes";
import { PatchFiles, PatchSummary } from "./patch-changes";
import { skillProposal } from "@/lib/kyler/plugins";
import { SkillReview } from "./skill-review";

function ActivityTool(props: ToolCallMessagePartProps) {
  if (props.toolName === "ask_question")
    return (
      <QuestionHistory callId={props.toolCallId} fallback={<StandardActivityTool {...props} />} />
    );
  return <StandardActivityTool {...props} />;
}
function StandardActivityTool(props: ToolCallMessagePartProps) {
  const [expanded, setExpanded] = useState(false);
  const panelId = useId();
  const data = props.providerMetadata?.kyler;
  const patch =
    props.toolName === "apply_patch"
      ? parsePatchResult(data?.patch ?? data?.historyOutput ?? props.result)
      : undefined;
  const label = toolLabel(props.toolName, data?.summary, data?.sourceLabel);
  const messageStatus = useAuiState((state) => state.message.status);
  const cancelled =
    data?.state === "cancelled" ||
    (props.result === undefined &&
      messageStatus?.type === "incomplete" &&
      messageStatus.reason === "cancelled");
  const preparing = !cancelled && data?.state === "preparing" && props.result === undefined;
  const queued = !cancelled && data?.state === "queued" && props.result === undefined;
  const failed = !cancelled && (props.isError || props.status.type === "incomplete");
  const waiting =
    !cancelled && (data?.state === "approval" || props.status.type === "requires-action");
  const running =
    !preparing &&
    !queued &&
    !cancelled &&
    !failed &&
    !waiting &&
    (data?.state === "running" || props.status.type === "running");
  const StatusIcon = preparing
    ? LoaderCircleIcon
    : queued
      ? ClockIcon
      : cancelled
        ? MinusIcon
        : failed
          ? XCircleIcon
          : waiting
            ? ShieldQuestionIcon
            : running
              ? LoaderCircleIcon
              : CheckIcon;
  const status = preparing
    ? "Preparing tool call"
    : queued
      ? "Queued"
      : cancelled
        ? "Cancelled"
        : failed
          ? "Failed"
          : waiting
            ? "Approval required"
            : running
              ? "Running"
              : "Completed";

  const now = Date.now();
  const elapsed =
    typeof data?.startedAt === "number" && (running || typeof data.finishedAt === "number")
      ? formatRunDuration(
          (typeof data.finishedAt === "number" ? data.finishedAt : now) - data.startedAt,
        )
      : undefined;
  const error =
    patch?.error ??
    (failed && typeof props.result === "string"
      ? props.result
          .split("\n")
          .find((line) => line.trim())
          ?.slice(0, 180)
      : undefined);
  return (
    <div className="min-w-0">
      <button
        type="button"
        title={`${label} · ${status}`}
        aria-label={`${label}. ${status}. Toggle tool details`}
        aria-expanded={expanded}
        aria-controls={expanded ? panelId : undefined}
        onClick={() => setExpanded((value) => !value)}
        className={`flex min-h-8 w-full min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-left text-xs outline-none transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/50 ${failed ? "text-destructive" : waiting ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground"}`}
      >
        <StatusIcon
          aria-hidden
          className={`size-3.5 shrink-0 ${running || preparing ? "animate-spin motion-reduce:animate-none" : ""}`}
        />
        <span className="min-w-0 flex-1 truncate font-medium">
          {running || status === "Completed" ? toolAction(label, !running) : label}
        </span>
        {patch && <PatchSummary result={patch} />}
        {elapsed && (
          <span className="ml-auto shrink-0 text-[10px] tabular-nums opacity-60">{elapsed}</span>
        )}
        <ChevronDownIcon
          aria-hidden
          className={`size-3 shrink-0 opacity-50 transition-transform ${expanded ? "rotate-180" : ""}`}
        />
      </button>
      {error && !expanded && (
        <p className="mb-1 ml-7 truncate text-xs text-destructive" title={error}>
          {error}
        </p>
      )}
      {expanded && (
        <div
          id={panelId}
          role="region"
          aria-label={`${props.toolName} details`}
          className="mb-2 ml-7 mt-1 rounded-lg border border-border/50 bg-muted/20 p-3"
        >
          {patch && (
            <div className="mb-3">
              <PatchFiles result={patch} />
            </div>
          )}
          <ActivityDetails {...props} />
        </div>
      )}
    </div>
  );
}

function ActivityDetails(props: ToolCallMessagePartProps) {
  const { session } = useChatSettings();
  const [details, setDetails] = useState<{
    arguments: unknown;
    output: string;
    status: string;
    truncated?: boolean;
  }>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    if (
      props.status.type === "requires-action" ||
      ["preparing", "queued", "approval"].includes(String(props.providerMetadata?.kyler?.state))
    ) {
      setLoading(false);
      return;
    }
    const retained = props.providerMetadata?.kyler;
    if (typeof retained?.historyOutput === "string") {
      setDetails({
        arguments: props.args,
        output: retained.historyOutput,
        status: props.isError ? "error" : "success",
        truncated: retained.outputTruncated === true,
      });
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError("");
    api<NonNullable<typeof details>>(
      `sessions/${session.session_id}/tool-calls/${encodeURIComponent(props.toolCallId)}`,
      { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]) },
    )
      .then((value) => {
        if (!controller.signal.aborted) setDetails(value);
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setError("Tool details could not load. Close and reopen this node to retry.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [
    session.session_id,
    props.toolCallId,
    props.result,
    props.status.type,
    props.args,
    props.isError,
    props.providerMetadata,
  ]);
  if (props.status.type === "requires-action") return <ToolFallback {...props} />;
  const output = details?.status === "pending" ? undefined : details?.output;
  const patch = props.toolName === "apply_patch" ? parsePatchResult(output) : undefined;
  return (
    <div className="space-y-3 text-xs leading-5">
      <p className="break-all font-mono font-medium">{props.toolName}</p>
      {loading && (
        <p role="status" className="text-muted-foreground">
          Loading tool details…
        </p>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <div>
        <p className="mb-1 text-muted-foreground">Arguments</p>
        <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono">
          {details ? JSON.stringify(details.arguments, null, 2) : props.argsText || "{}"}
        </pre>
      </div>
      {patch &&
        !parsePatchResult(
          props.providerMetadata?.kyler?.patch ??
            props.providerMetadata?.kyler?.historyOutput ??
            props.result,
        ) && <PatchFiles result={patch} />}
      <div>
        <p className="mb-1 text-muted-foreground">Output</p>
        <pre
          className={`max-h-72 overflow-auto whitespace-pre-wrap break-words font-mono ${props.isError ? "text-destructive" : ""}`}
        >
          {output ||
            (props.status.type === "running" || details?.status === "pending"
              ? "Waiting for output…"
              : details
                ? "No output."
                : "Output not loaded.")}
        </pre>
      </div>
      {details?.truncated && <p className="text-muted-foreground">Output preview truncated.</p>}
    </div>
  );
}

const components = {
  Text: ArtifactMarkdown,

  Image,
  File,
  tools: { Fallback: ActivityTool },
};

function RunClock({ startedAt }: { startedAt: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <span className="shrink-0 tabular-nums text-xs">{formatRunDuration(now - startedAt)}</span>
  );
}

function ExecutionBar({
  bar,
  parts,
  run,
  running,
  interrupted,
}: {
  bar: ReturnType<typeof executionBar>;
  parts: readonly ThreadAssistantMessagePart[];
  run: RunPresentation;
  running: boolean;
  interrupted: boolean;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const lock = useScrollLock(root, 200);
  if (!bar.label) return null;
  const Icon = bar.waiting
    ? ShieldQuestionIcon
    : running
      ? LoaderCircleIcon
      : interrupted || bar.errors
        ? XCircleIcon
        : CheckIcon;
  return (
    <CollapsibleRoot
      ref={root}
      open={open && bar.expandable}
      onOpenChange={(value) => {
        lock();
        setOpen(value);
      }}
      className="min-w-0"
    >
      <CollapsibleTrigger
        disabled={!bar.expandable}
        className="flex min-h-8 w-full min-w-0 items-center gap-1.5 rounded text-left text-sm text-muted-foreground enabled:hover:text-foreground focus-visible:outline-ring sm:gap-2"
      >
        {(running || interrupted || bar.errors > 0) && (
          <Icon
            aria-hidden
            className={`size-3.5 shrink-0 ${bar.waiting ? "text-amber-600" : running ? "motion-safe:animate-spin" : interrupted || bar.errors ? "text-destructive" : ""}`}
          />
        )}
        <span role="status" className="min-w-0 truncate text-left" title={bar.label}>
          <span key={bar.label} className="kyler-activity-label">
            {bar.label}
          </span>
        </span>
        {bar.errors > 0 && (
          <span className="shrink-0 text-xs text-destructive">{bar.errors} failed</span>
        )}
        {running && run.startedAt !== undefined && <RunClock startedAt={run.startedAt} />}
        {bar.expandable && (
          <ChevronDownIcon
            aria-hidden
            className={`size-3.5 shrink-0 motion-safe:transition-transform ${open ? "rotate-180" : ""}`}
          />
        )}
      </CollapsibleTrigger>
      <CollapsibleContent>
        {open && (
          <div className="my-1 ml-1.5 min-w-0 space-y-1 border-l pl-3 text-xs leading-5 text-muted-foreground">
            {bar.count > 0 && (
              <div className="px-1.5 py-1 tabular-nums">
                {bar.count} {bar.count === 1 ? "tool call" : "tool calls"}
              </div>
            )}
            {bar.details.map((item, i) => {
              if (item.kind === "part") {
                const index = item.index;
                const part = parts[index];
                if (part.type === "tool-call")
                  return (
                    <MessagePrimitive.PartByIndex
                      key={part.toolCallId}
                      index={index}
                      components={components}
                    />
                  );
                if (part.type === "data" && isCompactionPart(part))
                  return (
                    <CompactionSeparator
                      key={part.id ?? index}
                      compaction={part.data as Compaction}
                    />
                  );
                if (part.type === "data")
                  return (
                    <SubagentRow key={part.id ?? index} task={part.data as SubagentPresentation} />
                  );
                return null;
              }
              const { startedAt, finishedAt } = item.record;
              const elapsed =
                startedAt !== undefined && finishedAt !== undefined
                  ? finishedAt - startedAt
                  : undefined;
              const live =
                running &&
                finishedAt === undefined &&
                (item.kind === "context"
                  ? run.progress?.operation === "prepare_context"
                  : run.progress?.operation === "thinking");
              const title =
                item.kind === "context"
                  ? contextLabel(item.record, live)
                  : live
                    ? "Thinking"
                    : "Thought";
              const timing =
                elapsed === undefined ? null : (
                  <span className="shrink-0 tabular-nums">
                    {elapsed < 1000 ? "<1s" : formatRunDuration(elapsed)}
                  </span>
                );
              if (item.kind === "thought" && !live && item.record.summary.trim()) {
                return (
                  <details key={item.kind + i} className="group/summary px-1.5 py-1">
                    <summary className="flex cursor-pointer list-none items-center gap-2 hover:text-foreground [&::-webkit-details-marker]:hidden">
                      {title}
                      {timing}
                      <ChevronDownIcon
                        aria-hidden
                        className="size-3.5 group-open/summary:rotate-180"
                      />
                    </summary>
                    <p className="mt-1 max-h-48 overflow-y-auto whitespace-pre-wrap break-words">
                      {item.record.summary}
                    </p>
                  </details>
                );
              }
              return (
                <div key={item.kind + i} className="flex items-center gap-2 px-1.5 py-1">
                  <span>{title}</span>
                  {timing}
                </div>
              );
            })}
          </div>
        )}
      </CollapsibleContent>
    </CollapsibleRoot>
  );
}

export function AssistantMessage() {
  const { session } = useChatSettings();
  const pendingQuestion = usePendingQuestion();
  const message = useAuiState((state) => state.message);
  const running = message.status?.type === "running";
  if (message.role !== "assistant") return null;
  const run = (message.metadata.custom.kylerRun as RunPresentation | undefined) ?? {};
  const interrupted = message.status?.type === "incomplete";
  const stages = executionStages(message.content, run, {
    running,
    question: !!pendingQuestion,
    interrupted,
    cancelled: interrupted && message.status.reason === "cancelled",
    history: message.metadata.custom.historyStatus,
  });
  const onlyCompaction = stages.length === 1 && stages[0].bar.onlyCompaction && !interrupted;
  return (
    <MessagePrimitive.Root
      className="min-w-0 px-2 text-base leading-7 text-foreground"
      data-role="assistant"
    >
      <div className="min-w-0 space-y-3">
        {stages.map((stage) => (
          <div key={stage.start} className="min-w-0 space-y-2">
            {stage.bar.onlyCompaction && !stage.interrupted ? (
              stage.bar.details.map((item) => {
                if (item.kind !== "part") return null;
                const part = message.content[item.index];
                return part.type === "data" && isCompactionPart(part) ? (
                  <CompactionSeparator
                    key={part.id ?? item.index}
                    compaction={part.data as Compaction}
                  />
                ) : null;
              })
            ) : (
              <ExecutionBar
                bar={stage.bar}
                parts={message.content}
                run={stage.run}
                running={stage.running}
                interrupted={stage.interrupted}
              />
            )}
            {stage.bar.body.map((index) => (
              <div
                key={index}
                className="kyler-answer min-w-0 break-words"
                data-streaming={running && stage.last && index === message.content.length - 1}
                aria-label="Assistant response"
              >
                <MessagePrimitive.PartByIndex index={index} components={components} />
              </div>
            ))}
          </div>
        ))}
      </div>
      {!onlyCompaction && (
        <>
          {message.content.map((part) => {
            const proposal = skillProposal(part);
            return proposal && part.type === "tool-call" ? (
              <SkillReview
                key={`${session.session_id}:${part.toolCallId}:${proposal.fingerprint}`}
                proposal={proposal}
                callId={part.toolCallId}
              />
            ) : null;
          })}
          <MessageQuestion />
          <MessagePrimitive.Error>
            <ErrorPrimitive.Root
              role="alert"
              className="mt-4 whitespace-pre-wrap break-words rounded-lg border border-destructive/20 bg-destructive/5 px-3 py-2 text-sm text-destructive"
            >
              <ErrorPrimitive.Message />
            </ErrorPrimitive.Root>
          </MessagePrimitive.Error>
          <MessageArtifacts />
          <ActionBarPrimitive.Root
            hideWhenRunning
            autohide="never"
            className="mt-2 flex text-muted-foreground"
          >
            <ActionBarPrimitive.Copy render={<TooltipIconButton tooltip="Copy response" />}>
              {message.isCopied ? <CheckIcon /> : <CopyIcon />}
            </ActionBarPrimitive.Copy>
          </ActionBarPrimitive.Root>
        </>
      )}
    </MessagePrimitive.Root>
  );
}
