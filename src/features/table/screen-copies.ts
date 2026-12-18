import { errorMessage, sceneCommand } from "@/lib/tauri";
import { duplicate, sameLayout, type Scene } from "@/features/scenes/model";
import { readSceneLibrary } from "@/features/scenes/library/read-library";
import type { ScreenStatus, ScreenSummary } from "@/lib/types";
import { watchdog, type ScreenSession } from "./screen-session";
import {
  confirmedLiveCopy,
  hasLiveCopy,
  samePaint,
  sameRevision,
  type ScreenReceipt,
} from "./screen-status";

export function createLiveCopies(
  session: ScreenSession,
  invalidate: () => void,
) {
  const { state, send } = session;

  // A cached poll can predate a blank on another GM. Read again without
  // taking over the current selection or cancelling an in-flight command.
  async function recoverable(receipt: ScreenReceipt) {
    const ticket = session.generation;
    function current() {
      const { status, uncertain, busy } = state.getState();
      return (
        ticket === session.generation &&
        !busy &&
        !uncertain &&
        !!status &&
        hasLiveCopy(status, receipt)
      );
    }
    const status = state.getState().status;
    if (!status || !current()) return false;
    const timer = watchdog();
    try {
      const fresh = await timer.wait(
        send({ action: "status", target: status.target }),
      );
      return current() && hasLiveCopy(fresh, receipt);
    } catch {
      return false;
    } finally {
      timer.stop();
    }
  }

  async function live(
    seen: ScreenStatus,
    screen: ScreenSummary,
    saving = false,
  ) {
    const timer = watchdog();
    try {
      const reply = await timer.wait(
        send({
          action: "readLive",
          epoch: seen.epoch,
          target: screen.target,
          revision: screen.revision,
        }),
      );
      const latest = state.getState().status;
      if (
        !reply.live ||
        reply.epoch !== seen.epoch ||
        reply.target !== screen.target ||
        reply.revision !== screen.revision ||
        (saving &&
          !reply.screens?.some(
            (s) =>
              samePaint(s, screen) &&
              confirmedLiveCopy(s) &&
              s.variant === screen.variant &&
              s.presentationId === screen.presentationId,
          )) ||
        latest?.epoch !== seen.epoch ||
        !latest.screens?.some(
          (s) =>
            samePaint(s, screen) &&
            s.phase === "connected" &&
            s.display === "showing",
        )
      )
        throw new Error(
          "The live picture changed. Check the screen and try again.",
        );
      return reply.live;
    } finally {
      timer.stop();
    }
  }

  // The scene editor and screen controls can both replace this frame.
  // Hold their shared command guard through the read AND the disk write.
  async function preserve(
    seen: ScreenStatus,
    screen: ScreenSummary,
    save: (scene: NonNullable<ScreenStatus["live"]>) => Promise<boolean>,
  ) {
    const { status, busy, uncertain } = state.getState();
    const variant = screen.variant;
    if (!status || busy || uncertain || !variant || !sameRevision(seen, status))
      return;
    if (
      !status.screens.some(
        (s) =>
          samePaint(s, screen) &&
          confirmedLiveCopy(s) &&
          s.variant === variant &&
          s.presentationId === screen.presentationId,
      )
    )
      return false;
    invalidate();
    const ticket = session.generation;
    state.setState({ busy: "preserve", error: null });
    let timer: ReturnType<typeof watchdog> | undefined;
    try {
      const copy = await live(seen, screen, true);
      if (ticket !== session.generation) return false;
      timer = watchdog(
        "Save unconfirmed. Check the scene library before trying again or replacing the live copy.",
        20000,
      );
      if (!(await timer.wait(save(copy))))
        throw new Error(
          "Could not save the live copy. Try again before replacing it.",
        );
      if (ticket !== session.generation) return false;
      state.setState(({ preserved }) => ({
        preserved: [...new Set([...preserved, variant])],
      }));
      return true;
    } catch (err) {
      if (ticket === session.generation)
        state.setState({ error: errorMessage(err) });
    } finally {
      timer?.stop();
      if (ticket === session.generation) state.setState({ busy: null });
    }
  }

  // A new copy has fresh IDs, including each layer and track. If a write
  // times out, search the library for those IDs before issuing another.
  type Receipt = Pick<Scene, "id" | "revision">;
  const receipts = new Map<string, Receipt>();
  type Attempt = {
    marker: string;
    scene: Scene;
    rejected: boolean;
    receipt?: Receipt;
  };
  const attempts = new Map<string, Attempt>();

  function isSaved(variant: string, scenes: Scene[]) {
    const saved = receipts.get(variant);
    return (
      !!saved &&
      scenes.some((s) => saved.id === s.id && saved.revision === s.revision)
    );
  }

  async function saveLiveScene(
    seen: ScreenStatus,
    screen: ScreenSummary,
    campaignId: string,
    name: string,
  ) {
    const variant = screen.variant;
    if (!variant || !name.trim()) return false;
    const key = JSON.stringify([campaignId, seen.epoch, variant]);
    let verified: Receipt | undefined;
    const ok = await preserve(seen, screen, async (copy) => {
      const pending = attempts.get(key);
      if (pending) {
        const ticket = session.generation;
        const { scenes } = await readSceneLibrary(campaignId, true);
        if (
          ticket !== session.generation ||
          state.getState().busy !== "preserve"
        )
          return false;
        const found = scenes.find(
          (s) =>
            s.items.some((i) => i.id === pending.marker) ||
            s.tracks?.some((t) => t.id === pending.marker),
        );
        if (found && found.id !== copy.id && found.revision) {
          const { id, revision } = found;
          // The matching layer locates the file. Another GM may have
          // edited it since our missing reply, keeping that same ID.
          const matches = pending.receipt
            ? pending.receipt.id === id && pending.receipt.revision === revision
            : sameLayout(found, { ...pending.scene, id, revision });
          if (!matches) {
            attempts.delete(key);
            throw new Error(
              "The earlier copy changed. Save another copy to keep this version.",
            );
          }
          verified = { id, revision };
          return true;
        }
        if (!pending.rejected && !pending.receipt)
          throw new Error(
            "Save unconfirmed. Check the scene library before trying again.",
          );
      }
      const scene = { ...duplicate(copy, copy.order + 1), name: name.trim() };
      const marker = scene.items[0]?.id ?? scene.tracks?.[0]?.id;
      if (!marker) throw new Error("No layer or track to save.");
      const attempt: Attempt = { marker, scene, rejected: false };
      attempts.set(key, attempt);
      const saved = await sceneCommand<Scene>({
        action: "save",
        campaignId,
        scene,
      }).catch((err) => {
        attempt.rejected = true;
        throw err;
      });
      if (saved?.id && saved.id !== copy.id && saved.revision)
        attempt.receipt = { id: saved.id, revision: saved.revision };
      const { scenes } = await readSceneLibrary(campaignId, true);
      if (
        !saved?.id ||
        saved.id === copy.id ||
        !saved.revision ||
        !scenes.some((s) => s.id === saved.id && s.revision === saved.revision)
      )
        throw new Error(
          "Save unconfirmed. Check the scene library before replacing this copy.",
        );
      verified = { id: saved.id, revision: saved.revision };
      return true;
    });
    // A late storage reply cannot declare a timed-out or blanked copy safe.
    if (!ok || !verified) return false;
    receipts.set(variant, verified);
    attempts.delete(key);
    return true;
  }

  return { recoverable, live, preserve, saveLiveScene, isSaved };
}
