import { api } from "./client.ts";

export function watchInspection<T extends { session_id: string }>(
  session: string,
  endpoint: "analytics" | "context" | "memory/inspect" | (() => string),
  poll: boolean,
  success: (data: T) => void,
  failure: (message: string) => void,
  catchUp?: () => boolean,
) {
  let request: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    clearTimeout(timer);
    request?.abort();
    request = undefined;
  };
  const refresh = async () => {
    if (document.hidden || request) return;
    clearTimeout(timer);
    const controller = new AbortController();
    request = controller;
    let delay = 3000;
    try {
      const value = await api<T>(
        `sessions/${session}/${typeof endpoint === "function" ? endpoint() : endpoint}`,
        { signal: controller.signal },
      );
      if (value.session_id !== session) throw new Error("Session inspection mismatch.");
      if (!controller.signal.aborted) {
        success(value);
        if (catchUp?.()) delay = 250;
      }
    } catch (error) {
      if (!controller.signal.aborted) failure((error as Error).message);
    } finally {
      if (request === controller) {
        request = undefined;
        if (poll) timer = setTimeout(refresh, delay);
      }
    }
  };
  const visibility = () => (document.hidden ? stop() : void refresh());
  document.addEventListener("visibilitychange", visibility);
  void refresh();
  return () => {
    stop();
    document.removeEventListener("visibilitychange", visibility);
  };
}
