import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { useStore } from "zustand";
import type { createScreenController } from "@/features/table/screen-controller";
import {
  hasLiveCopy,
  samePaint,
  screenAudience,
  type ScreenReceipt,
} from "@/features/table/screen-status";
import type { ScreenSummary, ScreenStatus } from "@/lib/types";
import type { Scene } from "./model";

export type LiveDraft = {
  liveOnly: boolean;
  liveBase?: Scene | null;
  liveOrigin?: Scene | null;
  onConfirmed: (scene: Scene | null, proof?: ScreenReceipt) => void;
  onLost: (scene: Scene) => void;
};

type Receipt = ScreenReceipt & {
  scene: Scene;
  editing?: boolean;
};

function isCurrent(screen: ScreenSummary, base: Receipt) {
  return base.targets.some((s) => samePaint(s, screen));
}

// Show acknowledges dispatch, but only a matching paint can make a local
// draft recoverable. A new opening, target or pairing cannot inherit it.
export function useScreenReceipts(
  controller: ReturnType<typeof createScreenController>,
  scene: Scene,
  { liveOnly, liveBase, liveOrigin, onConfirmed, onLost }: LiveDraft,
) {
  const state = useStore(controller.state);
  const { status, liveEdit, uncertain } = state;
  const [pending, setPending] = useState<Receipt | null>(null);
  const [base, setBase] = useState<Receipt | null>(null);

  const { screens, targets } = useMemo(() => screenAudience(status), [status]);
  const editing =
    base && liveBase === base.scene && base.epoch === status?.epoch;
  const stale =
    !liveEdit &&
    editing &&
    base.editing &&
    targets.some(
      (s) =>
        !s.failed &&
        base.targets.some((t) => t.target === s.target) &&
        !isCurrent(s, base),
    );
  // Only revisions actually painted on the requested TV(s) count as a live
  // copy. Keep typing into the current draft while earlier paints complete.
  useLayoutEffect(() => {
    if (!liveOrigin) return;
    const unsubscribe = controller.state.subscribe(
      ({ liveEdit, status }, previous) => {
        const prior = previous.status;
        if (
          prior &&
          status?.cancelledRevision === prior.revision &&
          prior.epoch === status.epoch &&
          prior.target === status.target
        ) {
          setBase((receipt) => {
            if (
              !receipt ||
              receipt.epoch !== prior.epoch ||
              !receipt.targets.every((t) =>
                prior.screens?.some(
                  (s) => s.target === t.target && s.revision === t.revision,
                ),
              )
            )
              return receipt;
            return {
              ...receipt,
              targets: receipt.targets.map(
                (t) => status.screens?.find((s) => s.target === t.target) ?? t,
              ),
            };
          });
        }
        if (
          !status ||
          !liveEdit ||
          liveEdit.origin !== liveOrigin ||
          (previous.liveEdit?.confirmed === liveEdit.confirmed &&
            prior?.revision === status.revision)
        )
          return;
        const painted = screenAudience(status).targets;
        setBase({
          epoch: status.epoch,
          targets: painted,
          scene: liveEdit.confirmed,
          editing: true,
        });
        onConfirmed(liveEdit.confirmed, {
          epoch: status.epoch,
          targets: painted,
        });
      },
    );
    return () => {
      unsubscribe();
      controller.stopLive(liveOrigin);
    };
  }, [controller, liveOrigin, onConfirmed]);

  // Show usually returns before paint. Check the current status too, since
  // a fast receipt can arrive before the subscription is installed.
  useEffect(() => {
    if (!pending) return;
    const check = ({
      status,
      uncertain,
    }: ReturnType<typeof controller.state.getState>) => {
      if (!status?.screens || uncertain) return;
      // A coordinated media Show returns before the switch. The old paint
      // remains on screen while buffering and must never confirm this draft.
      const proposal = pending.targets[0]?.pendingPlayback?.id;
      if (proposal && status.epoch === pending.epoch) {
        if (status.screens.some((s) => s.pendingPlayback?.id === proposal))
          return;
        const committed = status.screens.filter(
          (s) =>
            s.mediaShow === proposal &&
            pending.targets.some(
              (t) =>
                s.target === t.target &&
                s.pairingRevision === t.pairingRevision &&
                s.revision === t.revision + 1,
            ),
        );
        setPending(
          committed.length
            ? {
                ...pending,
                targets: committed.map((s) => ({
                  ...s,
                  pendingPlayback: undefined,
                })),
              }
            : null,
        );
        return;
      }
      const remaining = status.screens.filter(
        (s) => status.epoch === pending.epoch && isCurrent(s, pending),
      );
      const painted = remaining.find(
        (s) => s.phase === "connected" && s.display === "showing",
      );
      if (!painted && remaining.length) return;
      if (painted && scene === pending.scene) {
        setBase(painted.variant ? pending : null);
        onConfirmed(
          painted.variant ? pending.scene : null,
          painted.variant ? pending : undefined,
        );
      }
      setPending(null);
    };
    const unsubscribe = controller.state.subscribe(check);
    check(controller.state.getState());
    return unsubscribe;
  }, [controller, pending, scene, onConfirmed]);

  useEffect(() => {
    if (!status || uncertain || pending || liveEdit) return;
    if (
      base &&
      liveOnly &&
      base.scene === liveBase &&
      !hasLiveCopy(status, base)
    ) {
      onLost(base.scene);
    }
  }, [status, pending, uncertain, liveOnly, liveBase, liveEdit, base, onLost]);

  function presented(next: ScreenStatus | undefined, pages: boolean) {
    if (!next?.screens) return;
    if (pages) {
      // We deliberately replaced this picture. Retain the edit guard only
      // for other displays that still own a copy of the original scene.
      if (base && editing) {
        const remaining = next.screens.filter(
          (s) =>
            !targets.some((t) => t.target === s.target) &&
            (isCurrent(s, base) ||
              (s.variant && base.targets.some((t) => t.variant === s.variant))),
        );
        setBase(remaining.length ? { ...base, targets: remaining } : null);
        if (!remaining.length) onConfirmed(null);
      }
      return;
    }
    setPending({
      epoch: next.epoch,
      scene,
      editing:
        !!editing && !!base.editing && targets.some((s) => isCurrent(s, base)),
      targets: next.screens.filter((s) =>
        targets.some((t) => t.target === s.target),
      ),
    });
  }

  function opened(copy: Scene) {
    if (status)
      setBase({ epoch: status.epoch, targets, scene: copy, editing: true });
  }

  return {
    state,
    screens,
    targets,
    protection: liveOnly && base && base.scene === liveBase ? base : undefined,
    updating: !!editing && targets.every((s) => isCurrent(s, base)),
    stale,
    presented,
    opened,
  };
}
