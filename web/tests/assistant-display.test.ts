import assert from "node:assert/strict";
import test from "node:test";
import type { ThreadAssistantMessagePart } from "@assistant-ui/react";
import {
  executionBar,
  executionStages,
  contextLabel,
  toolAction,
  latestDisplayPlan,
  activeDisplayPlan,
  isVisibleMessagePart,
  partitionAssistantParts,
  formatRunDuration,
  groupProcessParts,
  liveTools,
  toolLabel,
  runningActivity,
} from "../lib/kyler/assistant-display.ts";

const text = (value: string): ThreadAssistantMessagePart => ({ type: "text", text: value });
const tool: ThreadAssistantMessagePart = {
  type: "tool-call",
  toolCallId: "read",
  toolName: "read_file",
  args: {},
  argsText: "{}",
};

test("the final response is distinct from earlier timeline content", () => {
  assert.deepEqual(
    partitionAssistantParts([
      text("Inspecting files"),
      tool,
      text("Checking results"),
      { ...tool, toolCallId: "check" },
      text("Final answer"),
    ]),
    { process: [0, 1, 2, 3], answer: [4] },
  );
});

test("running tools never turn the previous commentary into a final answer", () => {
  assert.deepEqual(partitionAssistantParts([text("Reading"), tool]), {
    process: [0, 1],
    answer: [],
  });
});

test("plain replies stay visible and whitespace does not create an answer", () => {
  assert.deepEqual(partitionAssistantParts([text("Hello")]), { process: [], answer: [0] });
  assert.deepEqual(partitionAssistantParts([tool, text(" \n")]), { process: [0], answer: [] });
  assert.deepEqual(partitionAssistantParts([text("Earlier"), text("Final")]), {
    process: [0],
    answer: [1],
  });
});

test("durations are stable across second and minute boundaries", () => {
  assert.equal(formatRunDuration(-1), "0s");
  assert.equal(formatRunDuration(59000), "59s");
  assert.equal(formatRunDuration(236000), "3m 56s");
});

test("continuous tool trees span model steps without crossing commentary", () => {
  const batchTool = (batch: number): ThreadAssistantMessagePart => ({
    ...tool,
    providerMetadata: { kyler: { batch } },
  });
  const parts = [
    text("Inspecting"),
    batchTool(1),
    batchTool(1),
    batchTool(2),
    text("Checking"),
    batchTool(2),
  ];
  assert.deepEqual(groupProcessParts(parts, [0, 1, 2, 3, 4, 5]), [
    { kind: "content", indices: [0] },
    { kind: "tool", indices: [1, 2, 3] },
    { kind: "content", indices: [4] },
    { kind: "tool", indices: [5] },
  ]);
});

test("missing batch metadata does not duplicate continuous calls", () => {
  assert.deepEqual(
    groupProcessParts([tool, tool], [0, 1]).map((row) => row.indices),
    [[0, 1]],
  );
});

test("parallel tools keep event order and skip finished, queued and cancelled calls", () => {
  const parts = ["running", "queued", "running", "cancelled", "running"].map((state, i) => ({
    ...tool,
    toolCallId: String(i),
    toolName: i === 2 ? "apply_patch" : "read_file",
    providerMetadata: { kyler: { state, summary: "file" + i } },
  }));
  assert.deepEqual(
    liveTools([...parts, { ...parts[0], result: "ok" }, { ...parts[0], isError: true }]).active,
    [
      { id: "0", label: "read_file · file0" },
      { id: "2", label: "apply_patch" },
      { id: "4", label: "read_file · file4" },
    ],
  );
  assert.equal(runningActivity(parts), "Running 3 tools");
});

test("tool labels use projected targets and omit sensitive command arguments", () => {
  assert.equal(toolLabel("load_skill", null, "Skill · pptx"), "load_skill · pptx");
  assert.equal(toolLabel("list_issues", null, "MCP · github"), "MCP · github · list_issues");
  assert.equal(toolLabel("unknown", "private", null), "unknown");
  assert.equal(toolLabel("run_command", "npm", null), "run_command · npm");
  assert.equal(toolLabel("run_command", "curl --token private", null), "run_command");
  assert.equal(toolLabel("read_file", "docs/file.md?key=value", null), "read_file · docs/file.md");
});

test("plan popup uses the latest successful structured plan and ignores pending or failed replacements", () => {
  const args = {
    summary: "Build a report",
    steps: [
      { id: "read", content: "Read sources", status: "completed" },
      { id: "write", content: "Write report", status: "in_progress" },
    ],
  };
  const saved = { type: "tool-call", toolName: "update_plan", args, result: "{}" };
  const messages = [
    {
      role: "assistant",
      content: [
        saved,
        { ...saved, args: { ...args, summary: "Failed" }, isError: true },
        { ...saved, args: { ...args, summary: "Pending" }, result: undefined },
      ],
    },
  ];
  assert.deepEqual(latestDisplayPlan(messages), args);
  assert.equal(latestDisplayPlan([{ role: "user", content: [saved] }]), undefined);
  assert.equal(
    latestDisplayPlan([
      { role: "assistant", content: [{ ...saved, args: { summary: "Broken", steps: [{}] } }] },
    ]),
    undefined,
  );
  assert.deepEqual(
    latestDisplayPlan([
      ...messages,
      { role: "assistant", content: [{ ...saved, args: { summary: "Clear", steps: [] } }] },
    ]),
    { summary: "Clear", steps: [] },
  );
});

test("tool generation, queue and approval are hidden until execution starts", () => {
  const thought: ThreadAssistantMessagePart = { type: "reasoning", text: "Thinking" };
  for (const state of ["preparing", "queued", "approval"]) {
    const pending: ThreadAssistantMessagePart = { ...tool, providerMetadata: { kyler: { state } } };
    assert.equal(isVisibleMessagePart(pending), false);
    assert.deepEqual(partitionAssistantParts([thought, pending]), { process: [0], answer: [] });
    assert.deepEqual(partitionAssistantParts([pending]), { process: [], answer: [] });
  }
  const running: ThreadAssistantMessagePart = {
    ...tool,
    providerMetadata: { kyler: { state: "running", startedAt: 1000 } },
  };
  assert.equal(isVisibleMessagePart(running), true);
  assert.deepEqual(partitionAssistantParts([thought, running]), { process: [0, 1], answer: [] });
});

test("completed errors remain visible even when authorization prevented execution", () => {
  const failed: ThreadAssistantMessagePart = {
    ...tool,
    isError: true,
    result: "Permission denied",
    providerMetadata: { kyler: { state: "finished" } },
  };
  assert.equal(isVisibleMessagePart(failed), true);
  assert.deepEqual(partitionAssistantParts([failed, text("Explanation")]), {
    process: [0],
    answer: [1],
  });
  assert.equal(isVisibleMessagePart(tool), true); // Legacy history has no live state metadata.
});

test("cancelling an unstarted call never reveals a preparation card", () => {
  const cancelled: ThreadAssistantMessagePart = {
    ...tool,
    result: "Cancelled.",
    providerMetadata: { kyler: { state: "cancelled" } },
  };
  assert.equal(isVisibleMessagePart(cancelled), false);
  assert.equal(
    isVisibleMessagePart({
      ...cancelled,
      providerMetadata: { kyler: { state: "cancelled", startedAt: 1000 } },
    }),
    true,
  );
});

test("interrupted parameter generation never becomes an executed tool card", () => {
  const interrupted: ThreadAssistantMessagePart = {
    ...tool,
    result: "Outcome unknown; no tool result was received.",
    isError: true,
    providerMetadata: { kyler: { state: "interrupted" } },
  };
  assert.equal(isVisibleMessagePart(interrupted), false);
  assert.deepEqual(partitionAssistantParts([interrupted]), { process: [], answer: [] });
  assert.equal(
    isVisibleMessagePart({
      ...interrupted,
      providerMetadata: { kyler: { state: "interrupted", startedAt: 1000 } },
    }),
    true,
  );
});

test("composer plan follows only the active turn and disappears on completion or termination", () => {
  const steps = [
    { id: "build", content: "Implement feature", status: "in_progress" },
    { id: "test", content: "Verify result", status: "pending" },
  ];
  const planMessage = (items: typeof steps) => ({
    role: "assistant",
    content: [
      {
        type: "tool-call",
        toolName: "update_plan",
        args: { summary: "Deliver feature", steps: items },
        result: "{}",
      },
    ],
  });
  const messages = [{ role: "user", content: [] }, planMessage(steps)];
  assert.deepEqual(activeDisplayPlan(messages, true)?.steps, steps);
  assert.equal(activeDisplayPlan(messages, false), undefined);
  assert.equal(activeDisplayPlan([...messages, { role: "user", content: [] }], true), undefined);
  assert.equal(
    activeDisplayPlan(
      [...messages, planMessage(steps.map((step) => ({ ...step, status: "completed" })))],
      true,
    ),
    undefined,
  );
  assert.equal(activeDisplayPlan([...messages, planMessage([])], true), undefined);
  const updated = steps.map((step, index) => ({
    ...step,
    status: index === 0 ? "completed" : "in_progress",
  }));
  assert.deepEqual(activeDisplayPlan([...messages, planMessage(updated)], true)?.steps, updated);
});

test("live status reflects active tools, approval, and reasoning", () => {
  const active = { ...tool, providerMetadata: { kyler: { state: "running" } } };
  assert.equal(runningActivity([active]), "Running read_file");
  assert.equal(
    runningActivity([active, { ...tool, providerMetadata: { kyler: { state: "approval" } } }]),
    "Waiting for approval",
  );
  assert.equal(runningActivity([{ type: "reasoning", text: "..." }]), "Thinking");
  assert.equal(runningActivity([text("Hello")]), "Writing");
  assert.equal(runningActivity([{ ...active, result: "Done" }]), "Working");
});

test("one bar follows the actual tool, thinking and writing phases without losing the body", () => {
  const live = { running: true };
  const active = {
    ...tool,
    providerMetadata: { kyler: { state: "running", summary: "README.md" } },
  };
  const done = { ...active, result: "ok" };
  const thinking = {
    progress: { operation: "thinking" as const },
    thoughts: [{ position: 2, startedAt: 2000, summary: "Reviewing" }],
  };
  assert.equal(executionBar([text("First"), active], thinking, live).label, "Reading README.md");
  const bar = executionBar([text("First"), done], thinking, live);
  assert.equal(bar.label, "Thinking");
  assert.equal(bar.count, 1);
  const parts = [text("First"), done, text("Last")];
  assert.equal(executionBar(parts, {}, live).label, "Writing");
  const final = executionBar(
    parts,
    {
      startedAt: 0,
      finishedAt: 8000,
      contexts: [
        {
          position: 0,
          startedAt: 0,
          finishedAt: 500,
          progress: { operation: "prepare_context", tools: 3, skills: 5 },
        },
      ],
      thoughts: [
        { position: 0, startedAt: 600, finishedAt: 1000, summary: "Planning" },
        ...thinking.thoughts,
      ],
    },
    { running: false },
  );
  assert.equal(final.label, "Worked for 8s");
  assert.deepEqual(final.body, [0, 2]);
  assert.deepEqual(
    final.details.map((row) => row.kind),
    ["context", "thought", "part", "thought"],
  );
});

test("approval and questions take precedence without counting pending calls", () => {
  const approval = { ...tool, providerMetadata: { kyler: { state: "approval" } } };
  const state = { running: true, question: true };
  const bar = executionBar([approval], { progress: { operation: "thinking" } }, state);
  assert.equal(bar.label, "Waiting for approval");
  assert.equal(bar.count, 0);
  assert.equal(executionBar([], {}, state).label, "Waiting for input");
});

test("plain answers hide the bar, private thinking only shows a duration, and stops preserve failures", () => {
  const parts = [text("Hello")];
  for (const running of [true, false])
    assert.equal(executionBar(parts, {}, { running }).label, undefined);
  const thought = executionBar(
    parts,
    { thoughts: [{ startedAt: 0, finishedAt: 3000, summary: "" }] },
    { running: false },
  );
  assert.equal(thought.label, "Thought for 3s");
  assert.equal(thought.expandable, false);
  const stopped = executionBar(
    [{ ...tool, result: "error", isError: true }],
    {},
    { running: false, interrupted: true, cancelled: true },
  );
  assert.equal(stopped.label, "Stopped");
  assert.equal(stopped.errors, 1);
});

test("continuous work stays together and subsequent prose keeps original part indices", () => {
  const done = { ...tool, result: "ok" };
  const stages = executionStages(
    [done, done, text("First"), done, text("Answer")],
    {
      thoughts: [
        { position: 0, startedAt: 0, finishedAt: 1000, summary: "Plan" },
        { position: 1, startedAt: 3000, finishedAt: 5000, summary: "Review" },
        { position: 3, startedAt: 6000, finishedAt: 10000, summary: "Verify" },
      ],
      proseAt: { 2: 5500, 4: 13000 },
      contexts: [0, 3].map((position) => ({
        position,
        startedAt: position === 0 ? 0 : 6000,
        progress: { operation: "prepare_context" as const, tools: 3, skills: 1 },
      })),
    },
    { running: false },
  );
  assert.deepEqual(
    stages.map(({ start, bar }) => [start, bar.label, bar.count, bar.body]),
    [
      [0, "Worked for 5s", 2, [2]],
      [3, "Worked for 7s", 1, [4]],
    ],
  );
  assert.deepEqual(
    stages.map(({ bar }) => bar.details.map((d) => (d.kind === "part" ? d.index : d.kind))),
    [
      ["context", "thought", 0, "thought", 1],
      ["context", "thought", 3],
    ],
  );
});

test("a trailing thought starts a live stage without changing earlier text", () => {
  const parts = [text("Checking")];
  const thoughts = [{ position: 1, summary: "Review", startedAt: 100 }];
  const stages = executionStages(
    parts,
    { thoughts, progress: { operation: "thinking" } },
    { running: true },
  );
  assert.deepEqual(
    stages.map(({ bar, running }) => [bar.label, bar.body, running]),
    [
      [undefined, [0], false],
      ["Thinking", [], true],
    ],
  );
  const replay = executionStages(
    [...parts, text("Done")],
    { thoughts: [{ position: 1, summary: "Review" }] },
    { running: false },
  );
  assert.deepEqual(
    replay.map(({ bar }) => [bar.label, bar.body]),
    [
      [undefined, [0]],
      ["Thought", [1]],
    ],
  );
});

test("setup uses one live label and stays out of plain answers", () => {
  const context = {
    position: 0,
    startedAt: 0,
    finishedAt: 300,
    progress: { operation: "prepare_context" as const, tools: 2, skills: 1 },
  };
  for (const operation of [
    "request_model",
    "prepare_tools",
    "discover_skills",
    "thinking",
  ] as const)
    assert.equal(
      executionBar([], { progress: { operation } }, { running: true }).label,
      "Thinking",
    );
  assert.equal(
    executionBar([], { progress: context.progress }, { running: true }).label,
    "Thinking",
  );
  assert.equal(
    executionStages([text("Hello")], { contexts: [context] }, { running: false })[0].bar.label,
    undefined,
  );
  assert.equal(contextLabel(context, false), "Reviewed context · 2 tools · 1 available skill");
  assert.equal(toolAction("read_file · README.md", true), "Read README.md");
  assert.equal(toolAction("web_search"), "Searching the web");
});

test("writing time is excluded from work and terminal errors use the stop time", () => {
  const parts = [{ ...tool, result: "ok" }, text("Answer")];
  const run = { startedAt: 1000, proseAt: { 1: 5000 }, finishedAt: 11000 };
  for (const running of [true, false])
    assert.equal(
      executionStages(parts, run, { running })[0].bar.label,
      running ? "Writing" : "Worked for 4s",
    );
  for (const cancelled of [true, false])
    assert.equal(
      executionStages(parts, run, { running: false, interrupted: true, cancelled })[0].bar.label,
      cancelled ? "Stopped after 10s" : "Failed after 10s",
    );
});
