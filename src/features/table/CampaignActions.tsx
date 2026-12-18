import { useEffect, useState } from "react";
import { sceneTurn } from "@/features/encounters/scene-turn";
import { SceneDialog } from "@/features/scenes/SceneDialog";
import { choice } from "@/features/scenes/scene-style";
import { SceneAlert } from "@/features/scenes/SceneAlert";
import type { ScreenSummary } from "@/lib/types";
import {
  addDays,
  calendarOf,
  formatWorldDate,
} from "@/features/timeline/calendar-model";
import { useCampaignStore } from "@/stores/campaign-store";
import { errorMessage } from "@/lib/tauri";
import type { SceneTarget } from "./use-scene-target";
import type { RunningScene } from "./use-running-scene";

type Props = { live: SceneTarget; run: RunningScene; disabled: boolean };

function EncounterTurn({
  id,
  run,
  disabled,
  save,
  scope,
}: {
  id: string;
  run: RunningScene;
  disabled: boolean;
  save: (action: () => Promise<void>) => void;
  scope: string;
}) {
  const encounter = useCampaignStore((s) =>
    s.elements.find((e) => e.id === id && e.type === "encounter"),
  );
  const advance = useCampaignStore((s) => s.advanceEncounter);
  if (!encounter) return null;
  // A TV can show anonymous tokens without any public names. The roster
  // travels with the confirmed picture, independently of the authoring picker.
  const board = run.screens[0]?.turnRosters?.[id];
  const current =
    board?.current != null ? board.names[board.current] : undefined;
  const action = encounter.status === "running" ? "next" : "start";
  return (
    <div className="rounded-md bg-ink-950 p-2">
      <p className="truncate font-medium">{encounter.name}</p>
      <p className="text-ink-300">
        {current
          ? "Now · " + current
          : board
            ? "No public turn"
            : "Check the host for the current turn."}
      </p>
      <p className="break-words text-[11px] text-ink-400">
        Saves the encounter for all linked Shows · {scope}
      </p>
      {encounter.status !== "done" && (
        <div className="mt-1 flex flex-wrap gap-1">
          {action === "next" && (
            <button
              type="button"
              className={choice}
              disabled={disabled || !board || !sceneTurn(encounter, "previous")}
              onClick={() => save(() => advance(encounter, "previous"))}
            >
              Previous turn
            </button>
          )}
          <button
            type="button"
            className={choice + " bg-ember-500/15 text-ember-300"}
            disabled={disabled || !board || !sceneTurn(encounter, action)}
            onClick={() => save(() => advance(encounter, action))}
          >
            {action === "next" ? "Next turn" : "Start encounter"}
          </button>
        </div>
      )}
    </div>
  );
}

export function CampaignActions({ live, run, disabled }: Props) {
  const campaign = useCampaignStore((s) => s.campaign);
  const [confirm, setConfirm] = useState<typeof campaign>();
  const linked = (s: ScreenSummary, id?: string) =>
    id
      ? s.encounterIds?.includes(id)
      : Object.keys(s.dateLabels ?? {}).length > 0;
  const affected = (id?: string) =>
    live.playback.scenes
      .filter((s) => s.picture.some((tv) => linked(tv, id)))
      .map((s) => s.label)
      .join(", ") || live.target?.label;
  const { controller } = live.playback;
  const visible = run.map.confirmed?.items.filter((i) => !i.hidden) ?? [];
  const encounters = [
    ...new Set(
      visible.flatMap((i) =>
        (i.kind === "initiative" || i.kind === "battle") && i.sourceId
          ? [i.sourceId]
          : [],
      ),
    ),
  ];
  const cal = calendarOf(campaign);
  const next = cal.today && addDays(cal, cal.today, 1);
  async function save(action: () => Promise<void>, encounterId?: string) {
    const before = controller.state.getState();
    if (
      disabled ||
      run.saving ||
      before.busy ||
      before.uncertain ||
      !before.status
    )
      return;
    const { epoch } = before.status;
    const targets = before.status.screens.filter(
      (s) =>
        s.phase === "connected" && s.presentationId && linked(s, encounterId),
    );
    run.setSaving(true);
    run.setInfo("");
    run.map.release();
    try {
      await action();
      await controller.poll();
      const { status, uncertain } = controller.state.getState();
      if (status?.epoch !== epoch) return;
      const screens = targets.filter(
        (s) => uncertain || needsRefresh(s, status.screens),
      );
      if (screens.length)
        run.setRefresh({
          epoch,
          screens,
          label: encounterId ? "Encounter saved." : "Campaign day saved.",
        });
    } catch (error) {
      run.setInfo(errorMessage(error));
      await controller.poll();
    } finally {
      run.setSaving(false);
    }
  }
  return (
    <>
      {encounters.map((id) => (
        <EncounterTurn
          key={id}
          id={id}
          run={run}
          save={(action) => void save(action, id)}
          disabled={disabled || !!run.refresh}
          scope={affected(id) ?? "All screens using this encounter"}
        />
      ))}
      {visible.some((i) => i.kind === "date") && next && campaign && (
        <button
          type="button"
          className={choice + " self-start border border-ink-700"}
          disabled={disabled || !!run.refresh}
          onClick={() => setConfirm(campaign)}
        >
          Advance day
        </button>
      )}
      {confirm && cal.today && next && (
        <SceneDialog
          title="Advance the campaign calendar?"
          close={() => setConfirm(undefined)}
        >
          <p>
            {formatWorldDate(cal, cal.today)} → {formatWorldDate(cal, next)}
          </p>
          <p>
            This saves the new day for the entire campaign and updates all
            linked Shows. {affected()}
          </p>
          {confirm !== campaign && (
            <p role="alert">Calendar settings changed. Check the date again.</p>
          )}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              className={choice}
              data-scene-focus
              onClick={() => setConfirm(undefined)}
            >
              Cancel
            </button>
            <button
              type="button"
              className={choice + " bg-ember-500/15 text-ember-300"}
              disabled={disabled || confirm !== campaign}
              onClick={() => {
                setConfirm(undefined);
                void save(async () => {
                  const raw = confirm.calendar;
                  if (!raw || typeof raw !== "object")
                    throw Error("Set today in Calendar settings first.");
                  if (
                    !(await useCampaignStore
                      .getState()
                      .updateCampaignSettings(
                        { calendar: { ...raw, today: next } },
                        confirm,
                      ))
                  )
                    throw Error(
                      useCampaignStore.getState().error ||
                        "Check the calendar before advancing again.",
                    );
                });
              }}
            >
              Advance day
            </button>
          </div>
        </SceneDialog>
      )}
    </>
  );
}

function needsRefresh(previous: ScreenSummary, screens: ScreenSummary[]) {
  const current = screens.find((s) => s.target === previous.target);
  if (!current || current.phase !== "connected") return true;
  if (current.pairingRevision !== previous.pairingRevision) return false;
  if (current.failed || current.display === "expired") return true;
  return (
    current.presentationId === previous.presentationId &&
    current.display !== "showing"
  );
}

// Keep the receipt above the selected Show. An unsuccessful repaint can
// withdraw that Show, and a retry must never repeat the campaign write.
export function CampaignRefresh({ live, run }: Omit<Props, "disabled">) {
  const { status, controller, blocked } = live.playback;
  const { refresh, setRefresh } = run;
  const [retrying, setRetrying] = useState(false);
  const [problem, setProblem] = useState("");
  const waiting =
    refresh && status?.epoch === refresh.epoch
      ? refresh.screens.filter(
          (s) => blocked || needsRefresh(s, status.screens),
        )
      : [];
  useEffect(() => {
    if (!waiting.length) setRefresh(undefined);
  }, [waiting.length, setRefresh]);
  if (!refresh || !status || !waiting.length) return null;
  async function check(screen?: ScreenSummary) {
    setRetrying(true);
    setProblem("");
    try {
      if (screen && refresh) await controller.retryPaint(refresh.epoch, screen);
      else await controller.poll();
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setRetrying(false);
    }
  }
  return (
    <SceneAlert
      inline
      tone="warning"
      dismiss={() => setRefresh(undefined)}
      dismissLabel="Dismiss refresh warning"
      message={
        <>
          <strong>{refresh.label}</strong>
          {waiting.map((previous) => {
            const tv = status.screens.find((s) => s.target === previous.target);
            const retry =
              !blocked &&
              tv?.retryPaint &&
              tv.presentationId === previous.presentationId &&
              tv.pairingRevision === previous.pairingRevision &&
              !tv.pendingPlayback;
            return (
              <span className="block" key={previous.target}>
                Screen {previous.target} ·{" "}
                {tv?.failed || tv?.display === "expired"
                  ? "Picture withdrawn. Preview and show the scene again."
                  : "Picture unconfirmed."}
                {retry && (
                  <button
                    type="button"
                    className={choice}
                    aria-label={"Retry refresh on Screen " + previous.target}
                    disabled={retrying}
                    onClick={() => void check(tv)}
                  >
                    Retry refresh
                  </button>
                )}
              </span>
            );
          })}
          {problem && <span className="block">{problem}</span>}
          <button
            type="button"
            className={choice}
            disabled={retrying}
            onClick={() => void check()}
          >
            Check screens
          </button>
        </>
      }
    />
  );
}
