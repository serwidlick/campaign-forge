import { Plus } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/Button";
import { errorMessage } from "@/lib/tauri";
import type { VisualCue } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";
import type { Library } from "../model";
import { SceneDialog } from "../SceneDialog";
import { visualPreset } from "../visual-presets";
import {
  builtIns,
  campaignTile,
  currentTile,
  instantiate,
  sceneTiles,
  swatchesFor,
  type EffectTile,
  type SavedEffect,
} from "./catalogue";
import {
  EffectDetails,
  type Destination,
  type Selection,
} from "./EffectDetails";
import { EffectResults } from "./EffectResults";
import { PackExchange } from "./PackExchange";
import { useEffectLibrary, useEffectBackdrop } from "./use-effect-library";

const template = visualPreset("atmosphere")!;
const create: EffectTile = {
  origin: "create",
  key: "new",
  kind: "atmosphere",
  color: template.color,
  name: "New atmosphere",
  tags: [],
  subtitle: "Custom effect",
};

export function EffectBrowser({
  destination,
  library,
  close,
  intent,
  initial,
}: {
  destination: Destination;
  library: Library;
  close: () => void;
  intent?: "edit" | "save" | "create";
  initial?: Selection;
}) {
  const { scene, current, artVersion } = destination;
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const store = useEffectLibrary(
    campaignId,
    !!campaignId && !destination.conflict,
  );
  const backdrop = useEffectBackdrop(scene, campaignId, artVersion);
  const [picked, setPicked] = useState<Selection>(() => {
    if (initial) return initial;
    const tile = current
      ? currentTile(current)
      : intent === "create"
        ? create
        : builtIns[0]!;
    return {
      tile,
      initial: instantiate(tile, scene, current),
      saveOpen: intent === "save",
    };
  });
  const [detail, showDetail] = useState(!!intent || !!initial);
  const [message, notify] = useState("");
  const [failure, setFailure] = useState("");
  const [pending, setPending] = useState(false);
  const [reading, setReading] = useState<string>();
  const [exchange, setExchange] = useState<"import" | "export">();
  const [packs, setPacks] = useState(0);
  const [narrow, setNarrow] = useState(
    () => window.matchMedia("(max-width: 819px)").matches,
  );
  const selection = useRef(0);
  const pane = useRef<HTMLDivElement>(null);
  const [pickedKey, resetDetails] = useState(0);
  const origin = useRef<HTMLElement | null>(null);
  const { index } = store;
  const stars = new Set(index?.favourites);
  const tiles = useMemo(
    () => [
      ...builtIns,
      ...(index?.effects ?? [])
        .map(campaignTile)
        .sort((a, b) => a.name.localeCompare(b.name)),
      ...sceneTiles(library.scenes, scene),
    ],
    [index, library.scenes, scene],
  );
  const visible = !exchange && (detail || !narrow);
  useEffect(() => {
    const width = window.matchMedia("(max-width: 819px)");
    const update = () => setNarrow(width.matches);
    width.addEventListener("change", update);
    return () => width.removeEventListener("change", update);
  }, []);
  useLayoutEffect(() => {
    if (narrow && visible)
      pane.current
        ?.querySelector<HTMLButtonElement>("[data-effect-back]")
        ?.focus({ preventScroll: true });
    else if (!visible && !exchange && origin.current)
      origin.current.focus({ preventScroll: true });
  }, [visible, narrow, exchange]);
  function back() {
    selection.current++;
    setReading(undefined);
    showDetail(false);
    notify("");
    setFailure("");
  }
  async function pick(tile: EffectTile, reload = false) {
    const request = ++selection.current;
    if (pending) return;
    if (!reload && !(narrow && detail))
      origin.current = document.activeElement as HTMLElement;
    if (!reload && tile.key === picked.tile.key && tile.origin !== "create") {
      setReading(undefined);
      showDetail(true);
      return;
    }
    notify("");
    setFailure("");
    setReading(undefined);
    try {
      let saved: SavedEffect | undefined;
      if (tile.origin === "campaign") {
        setReading(tile.key);
        saved = await store.read(tile.summary);
      }
      if (request !== selection.current) return;
      const initial = instantiate(tile, scene, current, saved);
      resetDetails(request);
      setPicked({ tile, initial, saved });
      showDetail(true);
    } catch (error) {
      if (request !== selection.current) return;
      setFailure(errorMessage(error));
      void store.reload();
    } finally {
      if (request === selection.current) setReading(undefined);
    }
  }
  function saved(file: SavedEffect, cue: VisualCue) {
    const { effect, revision } = file;
    const tile = campaignTile({
      id: effect.id,
      revision,
      kind: effect.data.kind,
      color: effect.data.color,
      swatches: swatchesFor(effect.data),
      name: effect.name,
      tags: effect.tags,
      archived: effect.archived,
      artwork: !!effect.artworkId,
      pack: store.index?.effects.find((e) => e.id === effect.id)?.pack ?? false,
    });
    setPicked({
      tile,
      initial: current
        ? cue
        : { ...cue, name: instantiate(tile, scene, undefined, file).name },
      saved: file,
    });
    notify(effect.archived ? "Effect archived." : "Saved to My effects.");
    setFailure("");
  }
  async function star(id: string) {
    if (pending) return;
    setFailure("");
    notify("");
    setPending(true);
    try {
      await store.favourite(id, !stars.has(id));
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setPending(false);
    }
  }
  const source = picked.tile.origin === "scene" ? picked.tile.scene : undefined;
  const sourceChanged =
    !!source &&
    !library.scenes.some(
      (s) => s.id === source.id && s.revision === source.revision,
    );
  const goBack = exchange
    ? () => setExchange(undefined)
    : detail && narrow
      ? back
      : undefined;
  return (
    <SceneDialog
      title="Effect library"
      close={close}
      onDismiss={goBack}
      onKeyDown={(event) => {
        // Repeated native dialog cancellations can become non-cancelable.
        // Use Escape for the internal back step before the browser closes it.
        if (
          event.key !== "Escape" ||
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          !goBack
        )
          return;
        event.preventDefault();
        goBack();
      }}
      tall
      flush
      width="w-[min(96vw,72rem)] max-sm:max-w-[calc(100vw-1rem)]"
      headerClassName="min-h-14 gap-2 px-4 py-2"
      lead={
        <div className="mr-auto flex flex-1 items-center justify-end gap-2">
          {!exchange && store.enabled && (
            <Button
              aria-label="Create effect"
              size="sm"
              variant="ghost"
              disabled={pending}
              className="min-h-9 border border-ember-500/40 whitespace-nowrap text-ember-300!"
              onClick={() => void pick(create)}
            >
              <Plus size={14} />
              <span>
                Create<span className="max-sm:hidden"> effect</span>
              </span>
            </Button>
          )}
        </div>
      }
    >
      <div className="flex h-[min(81dvh,49rem)] min-h-0 flex-col max-sm:h-[85dvh]">
        {(failure || message || reading) && (
          <p
            role="status"
            className={
              "border-b border-ink-800 px-4 py-2 text-xs " +
              (failure ? "text-amber-200" : "text-ink-200")
            }
          >
            {failure || message || "Loading effect…"}
          </p>
        )}
        {exchange && (
          <PackExchange
            mode={exchange}
            library={store}
            close={(count) => {
              setExchange(undefined);
              if (count !== undefined) {
                setPacks((prev) => prev + 1);
                notify(
                  count
                    ? "Imported " +
                        count +
                        (count === 1 ? " effect." : " effects.")
                    : "Pack exported.",
                );
              }
            }}
          />
        )}
        <div
          className={
            "relative min-h-0 flex-1 grid-cols-[minmax(0,1fr)_minmax(22rem,37%)] min-[820px]:grid " +
            (exchange ? "hidden!" : "")
          }
        >
          <div
            inert={narrow && detail}
            className={
              "flex h-full min-h-0 min-w-0 flex-col " +
              (narrow && detail ? "invisible" : "")
            }
          >
            <EffectResults
              key={packs}
              tiles={tiles}
              library={store}
              stars={stars}
              pick={(tile) => void pick(tile)}
              selected={picked.tile.key}
              star={(id) => void star(id)}
              disabled={pending}
              initial={packs ? "Packs" : "All"}
              exchange={(mode) => {
                notify("");
                setFailure("");
                setExchange(mode);
              }}
            />
          </div>
          <div
            ref={pane}
            className={
              "min-h-0 min-w-0 flex-col border-l border-ink-800 bg-ink-900 max-[820px]:absolute max-[820px]:inset-0 " +
              (visible && !reading ? "flex" : "hidden")
            }
          >
            <EffectDetails
              key={
                pickedKey +
                "-" +
                picked.tile.key +
                "-" +
                (picked.saved?.revision ?? "")
              }
              selection={picked}
              library={store}
              destination={{
                ...destination,
                conflict: destination.conflict || sourceChanged,
              }}
              backdrop={backdrop}
              cancel={close}
              back={back}
              star={(id) => void star(id)}
              refresh={(tile) => void pick(tile, true)}
              saved={saved}
              active={visible && !reading}
              lock={setPending}
              busy={pending}
            />
          </div>
        </div>
      </div>
    </SceneDialog>
  );
}
