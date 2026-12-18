import { useCallback, useEffect, useMemo, useState } from "react";
import type { Scene } from "@/features/scenes/model";
import {
  observeScreen,
  type WatchedScreen,
  type WatchReply,
} from "@/lib/screen-watch";
import { table } from "@/lib/tauri";
import type { ScreenSummary } from "@/lib/types";
import type { DisplayReader } from "./PlayerDisplay";
import type { Controller } from "./use-playback";

interface Observation {
  address: WatchedScreen;
  reply: WatchReply;
  now: () => number;
}

/** The React tree is keyed by the paired display, never by its Show. An
 * ordinary status reply can stop a stale image before the next watch arrives. */
export function useScreenOutput(
  epoch: string,
  screen: ScreenSummary,
  enabled: boolean,
) {
  const { target, pairingRevision } = screen;
  const [observation, setObservation] = useState<Observation | null>();
  const address = useMemo(
    () =>
      enabled && pairingRevision !== undefined
        ? { epoch, target, pairingRevision }
        : undefined,
    [enabled, epoch, target, pairingRevision],
  );
  useEffect(() => {
    if (!address) return;
    const watch = observeScreen(address, table.watchScreen, (reply) => {
      setObservation(reply ? { address, reply, now: watch.now } : null);
    });
    return watch.dispose;
  }, [address]);
  const read: DisplayReader = useCallback(
    (request, signal, revision) => {
      if (!address)
        return Promise.reject(new Error("The display is disconnected."));
      return table.watchAsset({ ...address, revision, ...request }, signal);
    },
    [address],
  );
  // Re-enabling the same TV after a disconnect still starts a fresh watch.
  const snapshot =
    observation?.address === address ? observation?.reply : undefined;
  const current =
    address &&
    snapshot &&
    (snapshot.output.revision >= screen.revision ||
      (screen.display !== "blank" &&
        !!screen.presentationId &&
        screen.presentationId === snapshot.presentationId));
  const blocked =
    screen.display === "clearing" ||
    screen.display === "expired" ||
    screen.display === "offline" ||
    screen.display === "background";
  const reply = !blocked && current ? snapshot : undefined;
  return {
    reply,
    read,
    now: observation?.now,
    disconnected: observation === null,
    stale: !!reply && reply.output.revision < screen.revision,
  };
}

interface Layout {
  key: string;
  scene: Scene;
}

/** The hit layer uses only the approved live layout, even when the open
 * editor has an unrelated draft. The monitor reads approved pixels separately. */
export function useLivePicture(
  controller: Controller,
  screen: ScreenSummary | undefined,
  epoch: string | undefined,
  offline: boolean,
) {
  const { target, sceneId, revision, presentationId } = screen ?? {};
  const eligible =
    !offline &&
    sceneId != null &&
    screen?.display === "showing" &&
    !!presentationId;
  const [attempt, retry] = useState(0);
  const key = eligible
    ? JSON.stringify([
        target,
        sceneId,
        presentationId,
        revision,
        epoch,
        attempt,
        screen?.dimensions,
        screen?.pairingRevision,
      ])
    : "";
  const [layout, setLayout] = useState<Layout>();
  const [failed, setFailed] = useState("");
  useEffect(() => {
    if (!key) return;
    let active = true;
    let retries = 0;
    let timer = window.setTimeout(load, 0);
    async function load() {
      const { status, uncertain } = controller.state.getState();
      const seat = status?.screens?.find((s) => s.target === target);
      if (
        !active ||
        !status ||
        status.epoch !== epoch ||
        !seat ||
        seat.revision !== revision ||
        seat.presentationId !== presentationId ||
        uncertain
      )
        return;
      try {
        const scene = await controller.live(status, seat);
        if (!active) return;
        if (scene.id !== sceneId) throw new Error("Picture changed.");
        setLayout({ key, scene });
        setFailed("");
      } catch {
        if (!active) return;
        if (++retries < 3) timer = window.setTimeout(load, 350 * retries);
        else setFailed(key);
      }
    }
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [controller, key, target, sceneId, revision, presentationId, epoch]);
  return {
    layout: layout?.key === key ? layout : undefined,
    failed: !!key && failed === key,
    retry: () => retry((n) => n + 1),
  };
}
