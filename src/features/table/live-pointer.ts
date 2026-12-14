import type { ScreenRequest, ScreenStatus } from "@/lib/types";

type Sample = Extract<ScreenRequest, { action: "pointer" }>;
type Link = Omit<Sample, "action" | "point" | "mark">;

// Pointer samples never enter the scene save, preview or paint queues. Keep
// at most one in flight and one replaceable sample, even on a slow remote GM.
export function createLivePointer(
  send: (sample: Sample) => Promise<ScreenStatus>,
) {
  let link: Link | null = null;
  let enabled = false;
  let clearing = false;
  let point: Sample["point"] = null;
  let mark: Sample["mark"];
  let pending: Sample | null = null;
  let busy = false;
  let next = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function pump() {
    clearTimeout(timer);
    if (busy) return;
    if (!pending) {
      // Keep a stationary pointer alive. Both ends expire it on connection loss.
      if (point && !mark) timer = setTimeout(() => move(point), 600);
      return;
    }
    const delay = next - performance.now();
    if (pending.point && delay > 0) {
      timer = setTimeout(pump, Math.ceil(delay));
      return;
    }
    const sample = pending;
    pending = null;
    busy = true;
    next = performance.now() + 1000 / 30;
    try {
      await send(sample);
      if (!sample.point && !pending) clearing = false;
    } catch {
      // A live paint may have advanced the proof. The next sample or bind
      // uses the new one. A pointer can never change the scene's receipt.
    } finally {
      busy = false;
      void pump();
    }
  }

  function queue() {
    if (!link) return;
    pending = { ...link, action: "pointer", point, ...(mark && { mark }) };
    void pump();
  }

  function move(value: Sample["point"], indication?: Sample["mark"]) {
    if (!enabled || (!point && !value)) return;
    mark = value ? indication : undefined;
    point = value;
    clearing = !point;
    queue();
  }

  function bind(current: Link | null, show = true) {
    const changed = current?.proof !== link?.proof;
    if (!current || !show || (changed && mark)) move(null);
    link = current;
    enabled = !!link && show;
    // A hide sent between a frame's publication and its receipt can fail
    // with a stale proof. Replay it once the new frame is confirmed.
    if (!link) clearing = false;
    else if (changed && (point || clearing)) queue();
  }

  return { bind, move };
}
