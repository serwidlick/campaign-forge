import { useEffect, useRef, useState, type ComponentProps } from "react";

import { createPlayerSave } from "@/features/player/player-saves";
import { rebaseDraft, sheetPatch } from "@/lib/sheet-edits.js";
import type { Element } from "@/lib/types";
import { registerEditorFlush, useCampaignStore } from "@/stores/campaign-store";

import { EMPTY_SHEET, readSheet5e, type Sheet5e } from "./dnd5e-model";
import type { SheetDraftError, SheetFailure } from "./SheetDraftError";

const AUTOSAVE_MS = 400;
/** How often a save moves onto a newer host copy before it asks the player. */
const REBASES = 5;

export interface SheetDraftOptions {
  element: Element;
  /** Where edits go; the GM's store by default, the table for a player. */
  onSave?: (
    sheet: Sheet5e,
    baseVersion: string,
    base: Sheet5e,
  ) => Promise<Element>;
  /** Obtain the conflicting host copy if the live update is still in transit. */
  onReadLatest?: () => Promise<Element | null>;
  /**
   * A player looking at a character that is not theirs: the whole sheet,
   * scores, saves, skills and what to roll, with nothing to change.
   */
  readOnly?: boolean;
}

/**
 * The sheet being edited and how it is saved: on a short debounce, moved onto
 * a newer host copy where one has landed, and kept with what went wrong when
 * it can't be. The desktop editor and the phone's sheet share it.
 */
export function useSheetDraft({
  element,
  onSave,
  onReadLatest,
  readOnly = false,
}: SheetDraftOptions): {
  sheet: Sheet5e;
  update: (fn: (s: Sheet5e) => Sheet5e) => void;
  /** Set while a save has failed: what `SheetDraftError` shows. */
  failure: ComponentProps<typeof SheetDraftError> | null;
} {
  const saveElement = useCampaignStore((s) => s.saveElement);
  const [draft, setSheet] = useState<Sheet5e>(
    () => readSheet5e(element.sheet) ?? EMPTY_SHEET,
  );
  // A spectator has no draft. Follow host changes even when the same
  // character stays open across several updates.
  const sheet = readOnly ? (readSheet5e(element.sheet) ?? EMPTY_SHEET) : draft;
  // The newest sheet, kept outside React state so a flush can read it at any
  // moment, including while the component unmounts: a state update there is
  // ignored, and a save routed through one would be lost. The editor remounts
  // whenever the file changes outside this window (a player's save at the
  // table, say), so edits made in the 400 ms before that must still land.
  const latest = useRef(sheet);
  const acknowledgedSheet = useRef(sheet);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirty = useRef(false);

  const baseVersion = useRef(element.version ?? "");
  const [playerSave] = useState(() => createPlayerSave(AUTOSAVE_MS));
  const acknowledgedFrom = useRef<string | undefined | null>(null);
  const [saveError, setSaveError] = useState<SheetFailure | null>(null);
  const hostCopy = saveError?.host ?? element;
  const [pending, setPending] = useState(false);
  const [seenVersion, setSeenVersion] = useState(element.version);
  if (onSave && seenVersion !== element.version) {
    setSeenVersion(element.version);
    if (!pending) setSheet(readSheet5e(element.sheet) ?? EMPTY_SHEET);
  }

  /**
   * Moves the draft onto a newer host copy. `sent` is what the host may have
   * saved already without the answer reaching us. Returns whether both sides
   * changed something; then nothing moves, unless `yielding` gives the host
   * the last word on exactly that.
   */
  function rebase(host: Element, sent: Sheet5e, yielding = false) {
    const theirs = readSheet5e(host.sheet);
    if (!theirs || !host.version) return true;
    const ours = rebaseDraft(acknowledgedSheet.current, sent, theirs);
    const later = rebaseDraft(sent, latest.current, ours.sheet);
    if (!yielding && ours.conflicts.length + later.conflicts.length)
      return true;
    acknowledgedSheet.current = ours.base;
    latest.current = later.sheet;
    baseVersion.current = host.version;
    setSheet(later.sheet);
    return false;
  }

  function update(fn: (s: Sheet5e) => Sheet5e) {
    if (onSave && !playerSave.busy()) {
      // The rendered host copy is the base for a new editing session.
      if (acknowledgedFrom.current !== element.version)
        baseVersion.current = element.version ?? "";
      latest.current = sheet;
      acknowledgedSheet.current = sheet;
    }
    latest.current = fn(latest.current);
    setSheet(latest.current);
    if (onSave) {
      setPending(true);
      playerSave.queue(async () => {
        for (let tries = 0; ; tries++) {
          const sent = latest.current;
          try {
            const saved = await onSave(
              sent,
              baseVersion.current,
              acknowledgedSheet.current,
            );
            acknowledgedSheet.current = sent;
            baseVersion.current = saved.version ?? "";
          } catch (err) {
            const message = String(err);
            const read = /conflict:|\b409\b/i.test(message)
              ? await onReadLatest?.().catch(() => null)
              : null;
            const host = read?.id === element.id ? read : undefined;
            // Something landed on the sheet in the meantime, such as an item
            // from the party stash. Only what both sides changed needs the
            // player; the rest goes on top of the host's copy.
            if (host && tries < REBASES && !rebase(host, sent)) {
              if (
                sheetPatch(acknowledgedSheet.current, latest.current).changes
                  .length
              )
                continue;
            } else {
              setSaveError({
                message: /\b405\b/.test(message)
                  ? "Update the GM’s copy of Campaign Forge before retrying."
                  : message,
                base: acknowledgedSheet.current,
                version: baseVersion.current,
                host,
              });
              return false;
            }
          }
          acknowledgedFrom.current = element.version;
          setSaveError(null);
          if (!playerSave.queued()) setPending(false);
          return true;
        }
      });
      return;
    }
    dirty.current = true;
    if (timer.current) clearTimeout(timer.current);
    // Through the ref so the save sees the element as it is at flush time.
    timer.current = setTimeout(() => flushRef.current(), AUTOSAVE_MS);
  }

  function flush() {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    if (!dirty.current) return;
    dirty.current = false;
    // The role has its own control and may have changed since this render.
    void saveElement(element.id, { sheet: latest.current });
  }

  const flushRef = useRef(flush);
  useEffect(() => {
    flushRef.current = flush;
  });
  const owned = !!onSave;
  useEffect(() => {
    if (readOnly) return;
    if (owned) return playerSave.register();
    return registerEditorFlush(() => flushRef.current());
  }, [owned, playerSave, readOnly]);
  useEffect(() => () => flushRef.current(), []);

  return {
    sheet,
    update,
    failure: saveError && {
      failure: saveError,
      draft: sheet,
      host: hostCopy,
      retry: playerSave.retry,
      yieldTo(host) {
        if (!rebase(host, latest.current, true)) void playerSave.retry();
      },
      discard() {
        playerSave.discard();
        latest.current = readSheet5e(hostCopy.sheet) ?? EMPTY_SHEET;
        acknowledgedSheet.current = latest.current;
        setSheet(latest.current);
        baseVersion.current = hostCopy.version ?? "";
        acknowledgedFrom.current = element.version;
        setPending(false);
        setSaveError(null);
      },
    },
  };
}
