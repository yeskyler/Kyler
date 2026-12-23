import test from "node:test";
import assert from "node:assert/strict";
import { bufferedEvents } from "../lib/kyler/stream-buffer.ts";
import type { KylerEvent } from "../lib/kyler/events.ts";

const delta = (seq: number, text: string, step = 1): KylerEvent => ({
  type: "text_delta",
  seq,
  step,
  text,
});
async function* events(items: KylerEvent[]) {
  yield* items;
}

test("first delta is immediate and burst updates preserve Unicode and tool boundaries", async () => {
  const burst = Array.from({ length: 1000 }, (_, i) => delta(i + 1, "文本🌏"));
  const tool = { type: "tool_started", seq: 1001, call_id: "read" };
  const result = await Array.fromAsync(
    bufferedEvents(
      events([...burst, tool, delta(1002, "OK", 2), { type: "run_completed", seq: 1003 }]),
    ),
  );
  assert.deepEqual(result, [
    burst[0],
    delta(1000, "文本🌏".repeat(999)),
    tool,
    delta(1002, "OK", 2),
    { type: "run_completed", seq: 1003 },
  ]);
});

test("reasoning, new steps, replay gaps, and cancellations flush pending text", async () => {
  const list = [
    delta(1, "1"),
    delta(2, "2"),
    delta(3, "3"),
    delta(4, "4", 2),
    { ...delta(5, "think"), type: "reasoning_delta" },
    { ...delta(6, " more"), type: "reasoning_delta" },
    { type: "replay_gap", seq: 7 },
    delta(8, "last"),
    delta(9, " bit"),
    { type: "run_cancelled", seq: 10 },
  ];
  assert.deepEqual(await Array.fromAsync(bufferedEvents(events(list))), [
    list[0],
    delta(3, "23"),
    ...list.slice(3),
  ]);
});

test("idle stream releases pending text before the next network read", async () => {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  async function* source() {
    yield delta(1, "A");
    yield delta(2, "B");
    await wait;
  }
  const output = bufferedEvents(source());
  assert.equal((await output.next()).value?.text, "A");
  try {
    assert.equal((await output.next()).value?.text, "B");
  } finally {
    release();
    await output.return(undefined);
  }
});

test("network failures preserve pending output and propagate the error", async () => {
  async function* source() {
    yield delta(1, "A");
    yield delta(2, "B");
    throw new Error("offline");
  }
  const output = bufferedEvents(source());
  assert.equal((await output.next()).value?.text, "A");
  assert.equal((await output.next()).value?.text, "B");
  await assert.rejects(output.next(), /offline/);
});
