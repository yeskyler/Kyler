import type { KylerEvent } from "./events.ts";

// A deadline also releases the tail when a tab stops receiving animation frames.
function renderTick(reasoning: boolean) {
  let frame: number | undefined;
  let delay: ReturnType<typeof setTimeout> | undefined;
  let deadline: ReturnType<typeof setTimeout>;
  const cancel = () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    clearTimeout(delay);
    clearTimeout(deadline);
  };
  const ready = new Promise<null>((resolve) => {
    const finish = () => {
      cancel();
      resolve(null);
    };
    const hidden = typeof document !== "undefined" && document.hidden;
    deadline = setTimeout(finish, hidden ? 160 : reasoning ? 96 : 40);
    if (hidden) return;
    const schedule = () => {
      if (typeof requestAnimationFrame === "function") frame = requestAnimationFrame(finish);
      else delay = setTimeout(finish, 16);
    };
    if (reasoning) delay = setTimeout(schedule, 48);
    else schedule();
  });
  return { ready, cancel };
}

/** Consume already deduplicated events. Never merge across steps or lifecycle boundaries. */
export async function* bufferedEvents(
  source: AsyncGenerator<KylerEvent>,
): AsyncGenerator<KylerEvent> {
  let previous: KylerEvent | undefined;
  let pending: KylerEvent | undefined;
  let next: ReturnType<typeof source.next> | undefined;
  let tick: ReturnType<typeof renderTick> | undefined;
  try {
    while (true) {
      next ??= source.next();
      const item = await (tick ? Promise.race([next, tick.ready]) : next);
      if (item === null) {
        tick = undefined;
        if (pending) yield pending;
        pending = undefined;
        continue;
      }
      next = undefined;
      if (item.done) break;
      const event = item.value;
      const reasoning =
        event.type === "reasoning_delta" || event.type === "reasoning_summary_delta";
      const delta = event.type === "text_delta" || reasoning;
      if (delta && !event.text) continue;
      if (
        delta &&
        previous?.type === event.type &&
        previous.step === event.step &&
        previous.execution_id === event.execution_id
      ) {
        pending = { ...event, text: (pending?.text ?? "") + event.text };
        tick ??= renderTick(reasoning);
      } else {
        tick?.cancel();
        tick = undefined;
        if (pending) yield pending;
        pending = undefined;
        yield event;
      }
      previous = event;
    }
  } catch (error) {
    if (pending) yield pending;
    throw error;
  } finally {
    tick?.cancel();
    await source.return(undefined);
  }
  if (pending) yield pending;
}
