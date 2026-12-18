import {
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useStore } from "zustand";
import { SceneScreens } from "@/features/scenes/screen-context";
import type { ScreenSummary } from "@/lib/types";
import type { SceneItem } from "@/features/scenes/model";
import { useCampaignStore } from "@/stores/campaign-store";
import { useLiveMap } from "./use-live-map";
import { useLivePicture } from "./use-live-picture";
import type { SceneTarget } from "./use-scene-target";
import { destinationFor } from "./now-playing-screens";
import { commandStatus, liveRestriction } from "./screen-status";

type Roll = { token: string; dice: NonNullable<SceneItem["dice"]> };
type Rolls = Record<string, Roll>;
const empty: Rolls = {};

type Draft = {
  campaign?: string;
  epoch?: string;
  controller: SceneTarget["playback"]["controller"];
  presentation: string;
  key: string;
  single?: ScreenSummary;
  rolls: Rolls;
};

export function usePrivateRolls(live: SceneTarget) {
  const campaign = useCampaignStore((s) => s.campaign?.id);
  const { controller, status, blocked, scenes } = live.playback;
  const edit = useStore(controller.state, (s) => s.liveEdit);
  const offline = !!useContext(SceneScreens)?.offline;
  const [draft, setDraft] = useState<Draft>();
  const [leaving, setLeaving] = useState<() => void>();
  const epoch = status?.epoch;
  const sameSession =
    draft &&
    draft.campaign === campaign &&
    draft.epoch === epoch &&
    draft.controller === controller;
  const available = !offline && !blocked;
  const selected = sameSession && draft.key === live.target?.key;
  // Connection uncertainty suspends publishing. Only a confirmed replacement,
  // loss of authority, or disappearance of the dice layer retires the roll.
  if (
    draft &&
    (!sameSession || (available && !scenes.some((s) => s.key === draft.key)))
  ) {
    const single = draft.single;
    const successor =
      sameSession &&
      single &&
      edit?.splitFrom === draft.presentation &&
      edit.destination === single.target &&
      scenes.find(
        (s) =>
          s.picture.length === 1 &&
          s.picture[0]?.target === single.target &&
          s.picture[0].pairingRevision === single.pairingRevision &&
          s.presentationId !== draft.presentation,
      );
    // The first one-screen change creates a new Show. Retain unpublished
    // rolls for that TV only, until the GM explicitly selects its new Show.
    if (successor && edit) {
      const remaining = Object.fromEntries(
        Object.entries(draft.rolls).filter(([id, roll]) =>
          edit.confirmed.items.some(
            (item) =>
              item.kind === "dice" &&
              item.id === id &&
              !item.hidden &&
              item.dice !== roll.dice,
          ),
        ),
      );
      setDraft(
        Object.keys(remaining).length
          ? {
              ...draft,
              key: successor.key,
              presentation: successor.presentationId,
              single: undefined,
              rolls: remaining,
            }
          : undefined,
      );
    } else setDraft(undefined);
    setLeaving(undefined);
  }
  const rolls = available && selected ? draft.rolls : empty;
  const tokens =
    draft &&
    Object.values(draft.rolls)
      .map((roll) => roll.token)
      .join(",");
  const identity = useRef(tokens);
  const pending = useCallback(() => identity.current, []);
  useLayoutEffect(() => {
    identity.current = tokens;
  }, [tokens]);
  return {
    rolls,
    pending,
    discard(id: string, token: string) {
      setDraft((d) => {
        if (!d || d.rolls[id]?.token !== token) return d;
        const next = { ...d.rolls };
        delete next[id];
        return Object.keys(next).length ? { ...d, rolls: next } : undefined;
      });
    },
    keep(id: string, dice: Roll["dice"], single?: ScreenSummary) {
      if (!live.target || !available) return;
      const { key, presentationId: presentation } = live.target;
      const token = crypto.randomUUID();
      setDraft({
        campaign,
        controller,
        epoch,
        key,
        presentation,
        single,
        rolls: { ...rolls, [id]: { token, dice } },
      });
    },
    protect(action: () => void, nextKey?: string) {
      if (draft && draft.key !== nextKey) setLeaving(() => action);
      else action();
    },
    leaving,
    stay: () => setLeaving(undefined),
    leave() {
      setDraft(undefined);
      setLeaving(undefined);
      leaving?.();
    },
  };
}
export type PrivateRolls = ReturnType<typeof usePrivateRolls>;

export function useRunningScene(live: SceneTarget, switching: boolean) {
  const { controller, status, blocked } = live.playback;
  const target = live.target;
  const offline = !!useContext(SceneScreens)?.offline || blocked;
  const busy = useStore(controller.state, (s) => s.busy);
  const [individual, setIndividual] = useState<{
    key: string;
    target: number;
  }>();
  const split =
    individual && individual.key === target?.key
      ? individual.target
      : undefined;
  if (individual && !split) setIndividual(undefined);
  const screens =
    target?.picture.filter((s) => !split || split === s.target) ?? [];
  const targets = screens.map((s) => s.target);
  const scope = JSON.stringify([
    status?.epoch,
    target?.key,
    screens.map((s) => [s.target, s.dimensions]),
  ]);
  const destination = status && destinationFor(status, targets);
  const addressed =
    status && destination != null && commandStatus(status, destination);
  const restriction = !addressed
    ? "This picture can only change on one screen or all screens. Choose one screen below."
    : !status?.sceneControls
      ? "Update the host to use scene controls."
      : (liveRestriction(addressed) ??
        (screens.some((s) => s.display !== "showing" || s.failed)
          ? "Check the screens before changing this picture."
          : undefined));
  const { layout, failed, retry } = useLivePicture(
    controller,
    screens[0],
    status?.epoch,
    offline || busy === "updateLive",
  );
  const map = useLiveMap({
    controller,
    targets,
    base: layout?.scene,
    offline: offline || switching || !!restriction,
    scope,
  });
  const [saving, setSaving] = useState(false);
  const [info, setInfo] = useState("");
  const [refresh, setRefresh] = useState<{
    epoch: string;
    screens: ScreenSummary[];
    label: string;
  }>();
  const disabled =
    offline || switching || saving || !!(busy && busy !== "updateLive");
  return {
    scope,
    screens,
    targets,
    map,
    failed,
    retry,
    split,
    disabled,
    saving,
    setSaving,
    info,
    setInfo,
    refresh,
    setRefresh,
    chooseScreen: (number?: number) =>
      setIndividual(
        number && target ? { key: target.key, target: number } : undefined,
      ),
    restriction,
    editable:
      !disabled && !restriction && !!status?.sceneControls && !!map.confirmed,
  };
}
export type RunningScene = ReturnType<typeof useRunningScene>;
