import { useLayoutEffect, useState } from "react";
import {
  cueIndex,
  cuePlace,
  cueUnchanged,
  type QueueEntry,
} from "@/features/scenes/cue-list";
import type { PlayOrder } from "./use-play-order";
import type { RunningScene } from "./use-running-scene";
import type { ShowCue } from "./use-show-cue";

// A running picture command owns its receipt until the host replies. Let the
// GM keep navigating in the meantime. Only the latest choice can be presented,
// through the normal routing, private-content and clock checks.
export function useQueuedShow(
  order: PlayOrder,
  cue: ShowCue,
  run: RunningScene,
  blocked: boolean,
) {
  const [request, setRequest] = useState<{
    entry: QueueEntry;
    scope: string;
  }>();
  const { map } = run;
  const updating =
    !map.foreign &&
    (map.active || map.starting || !!map.queued) &&
    map.unsettled;
  const valid =
    request &&
    request.scope === run.scope &&
    !blocked &&
    !map.problem &&
    !run.failed &&
    !run.restriction &&
    order.queue &&
    cueUnchanged(order.queue, request.entry);
  useLayoutEffect(() => {
    if (!request || (valid && updating)) return;
    // Let the controller adopt the final receipt first. Changing the selection
    // or closing the dialog in the same render cancels the scheduled dispatch.
    let current = true;
    queueMicrotask(() => {
      if (!current) return;
      setRequest(undefined);
      if (valid) void cue.show(request.entry);
    });
    return () => {
      current = false;
    };
  }, [request, valid, updating, cue]);
  const position =
    request && valid && order.queue
      ? cueIndex(order.queue, cuePlace(request.entry))
      : -1;
  return {
    order: position < 0 ? order : { ...order, position, requested: true },
    cue: {
      ...cue,
      showing: request?.entry ?? cue.showing,
      show(entry: QueueEntry) {
        if (!updating) return cue.show(entry);
        setRequest({ entry, scope: run.scope });
        return Promise.resolve();
      },
    },
    disabled: blocked || !!cue.showing || !!cue.outgoing,
  };
}
