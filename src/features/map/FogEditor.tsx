import {
  Brush,
  Check,
  CloudFog,
  Eye,
  EyeOff,
  Hand,
  Pentagon,
  Redo2,
  Undo2,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/Button";
import { PlayerMap } from "@/features/player/PlayerMap";
import { EmergencyBlank } from "@/features/scenes/EmergencyBlank";
import { registerSceneGuard } from "@/features/scenes/leave";
import { storage } from "@/lib/tauri";
import type { Element } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";
import { FogCanvas } from "./FogCanvas";
import {
  change,
  clamp,
  editRegions,
  redo,
  undo,
  type Operation,
  type Tool,
} from "./fog-drawing";
import {
  published,
  type FogEdit,
  type FogPreview,
  type Pixel,
} from "./fog-model";
import { readMap } from "./map-model";
import { useFogSession } from "./use-fog-session";

function DraftPreview({
  edit,
  preview,
}: {
  edit: FogEdit;
  preview: FogPreview;
}) {
  const data = useMemo(
    () =>
      readMap({
        ...preview.annotations,
        image: "draft",
        width: edit.width,
        height: edit.height,
      }),
    [edit, preview],
  );
  const pages = useCampaignStore((s) => s.elements);
  const elements = useMemo(() => {
    const linked = new Set(
      [...data.pins, ...data.territories].map((mark) => mark.element),
    );
    return pages.filter((page) => linked.has(page.id));
  }, [data, pages]);
  const load = useCallback(
    async (path: string) => {
      if (path !== "draft") return storage.readSharedAsset(path);
      return Uint8Array.from(atob(preview.data), (letter) =>
        letter.charCodeAt(0),
      ).buffer;
    },
    [preview],
  );
  return (
    <PlayerMap
      fill
      data={data}
      readAsset={load}
      elements={elements}
      onOpen={() => {}}
    />
  );
}

type Choice = "disable" | "discard" | "reset";
const questions: Record<Choice, [string, string]> = {
  disable: [
    "Turn off fog? The map will be private to players. Showing it in a scene or sharing it again can reveal the entire image.",
    "Turn off and make private",
  ],
  discard: ["Discard all unapplied changes to this reveal?", "Discard changes"],
  reset: [
    "Bind this image to a fully covered map? No previous reveal will carry over.",
    "Reset and cover all",
  ],
};

export default function FogEditor({
  element,
  done,
}: {
  element: Element;
  done: (updated?: number) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const {
    edit,
    history,
    setHistory,
    error,
    setError,
    busy,
    invalid,
    disconnected,
    preview,
    previewDraft,
    save,
    reopen,
  } = useFogSession(element, done);
  const [operation, setOperation] = useState<Operation>("reveal");
  const [tool, setTool] = useState<Tool>("brush");
  const [stroke, sketch] = useState<Pixel[]>([]);
  const [brush, setBrush] = useState<number>();
  const [choice, ask] = useState<Choice>();
  const dirty =
    !!edit && (history.current !== edit.revealed || stroke.length > 0);
  const blocked = busy || invalid || disconnected || !!choice;
  const longSide = Math.max(edit?.width ?? 0, edit?.height ?? 0);
  const max = Math.max(5, Math.round(longSide / 4));
  const radius = brush ?? Math.max(2, Math.round(longSide / 32));
  const adjust = (r: number) => setBrush(clamp(Math.round(r), 1, max));
  const isPublic = published(element);
  const reset = edit?.needsReset;
  const drawing = stroke.length > 0;

  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  useLayoutEffect(() =>
    registerSceneGuard(async () => {
      if (busy) return false;
      if (dirty) {
        ask("discard");
        return false;
      }
      done();
      return true;
    }),
  );
  useEffect(() => {
    if (!dirty && !busy) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, busy]);

  function close() {
    if (busy) return;
    if (dirty) ask("discard");
    else done();
  }
  function cancel() {
    if (choice) ask(undefined);
    else if (drawing) sketch([]);
    else if (preview) void previewDraft();
    else close();
  }
  function finish(points: Pixel[]) {
    if (!edit || blocked) return;
    try {
      const next = editRegions(
        history.current,
        points,
        operation,
        tool === "polygon" ? null : radius,
        edit.width,
        edit.height,
      );
      setHistory(change(history, next));
      setError("");
    } catch {
      setError(
        "This outline could not be saved. Try a shorter stroke, larger brush or simpler polygon.",
      );
    }
    sketch([]);
  }
  function confirm() {
    if (choice === "discard") done();
    else if (choice) void save(choice);
    ask(undefined);
  }
  return (
    <dialog
      ref={dialog}
      aria-labelledby="fog-title"
      onCancel={(event) => {
        event.preventDefault();
        cancel();
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape") {
          event.preventDefault();
          cancel();
        }
        if (blocked || preview || reset) return;
        if (
          event.key === "Enter" &&
          tool === "polygon" &&
          stroke.length >= 3 &&
          event.target instanceof SVGSVGElement
        ) {
          event.preventDefault();
          finish(stroke);
        }
        if (
          (event.ctrlKey || event.metaKey) &&
          event.key.toLowerCase() === "z"
        ) {
          event.preventDefault();
          sketch([]);
          setHistory(event.shiftKey ? redo : undo);
        }
      }}
      className="m-auto h-[94dvh] w-[min(96vw,98rem)] max-w-none overflow-auto overscroll-contain rounded-xl border border-ink-700 bg-ink-900 text-sm text-ink-200 shadow-2xl backdrop:bg-black/70"
    >
      <div className="flex h-full min-h-[31rem] flex-col gap-3 p-3 sm:p-5">
        <header className="flex flex-wrap items-center gap-2">
          <CloudFog className="text-ember-300" size={19} />
          <h2 id="fog-title" className="text-base font-semibold text-ink-100">
            Fog of war
          </h2>
          <span className="min-w-0 flex-1 truncate text-ink-400">
            {element.name}
          </span>
          <EmergencyBlank />
          {isPublic && (
            <Button
              variant="ghost"
              size="sm"
              disabled={!edit || busy || disconnected}
              onClick={() => void save("private")}
            >
              <EyeOff size={15} />
              Make private
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            aria-label="Close fog editor"
            disabled={busy}
            onClick={close}
          >
            <X size={17} />
          </Button>
        </header>
        <div role="status" className="text-xs text-ink-300">
          {"fog" in element
            ? isPublic
              ? "Players keep the last saved view until you apply. Make private withdraws the reveal from players and TVs."
              : "This map is private. Applying fog leaves it private."
            : isPublic
              ? "Make private stops player access. Use Blank to clear the TV before applying fog."
              : "This map is private to players. Until you apply fog, a scene can show the entire image."}
        </div>
        {edit && !reset && (
          <div className="flex flex-wrap items-center gap-2">
            <fieldset
              disabled={blocked || !!preview || drawing}
              className="flex items-center rounded-lg border border-ink-700 bg-ink-950 p-1"
            >
              {(["reveal", "cover"] as const).map((op) => (
                <Button
                  key={op}
                  variant={operation === op ? "primary" : "ghost"}
                  size="sm"
                  aria-pressed={op === operation}
                  onClick={() => setOperation(op)}
                >
                  {op === "reveal" ? "Reveal" : "Cover"}
                </Button>
              ))}
            </fieldset>
            <fieldset
              disabled={blocked || !!preview || drawing}
              className="flex items-center gap-0.5"
            >
              {(
                [
                  ["brush", "Brush", Brush],
                  ["polygon", "Polygon", Pentagon],
                  ["pan", "Pan", Hand],
                ] as const
              ).map(([mode, label, Icon]) => (
                <Button
                  key={mode}
                  size="sm"
                  variant="ghost"
                  aria-pressed={mode === tool}
                  className="aria-pressed:bg-ember-500/20 aria-pressed:text-ember-200"
                  onClick={() => setTool(mode)}
                >
                  <Icon size={15} />
                  {label}
                </Button>
              ))}
            </fieldset>
            <label className="flex items-center gap-2 text-xs text-ink-300">
              Radius
              <input
                type="range"
                min={1}
                max={max}
                value={radius}
                disabled={blocked || !!preview || tool !== "brush" || drawing}
                onChange={(event) => adjust(+event.target.value)}
                className="w-24 accent-ember-400"
              />
              <span className="w-14 tabular-nums">{radius} px</span>
            </label>
            <div className="ml-auto flex items-center">
              <Button
                variant="ghost"
                size="sm"
                aria-label="Undo"
                disabled={
                  blocked || !!preview || drawing || !history.past.length
                }
                onClick={() => setHistory(undo)}
              >
                <Undo2 size={16} />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                aria-label="Redo"
                disabled={
                  blocked || !!preview || drawing || !history.future.length
                }
                onClick={() => setHistory(redo)}
              >
                <Redo2 size={16} />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={
                  blocked || !!preview || drawing || !history.current.length
                }
                onClick={() => setHistory(change(history, []))}
              >
                Cover all
              </Button>
            </div>
          </div>
        )}
        <div className="min-h-44 flex-1">
          {edit && !reset && !invalid && !disconnected ? (
            <>
              <div className={preview ? "hidden" : "h-full"}>
                <FogCanvas
                  edit={edit}
                  regions={history.current}
                  tool={tool}
                  operation={operation}
                  radius={radius}
                  stroke={stroke}
                  sketch={sketch}
                  adjust={adjust}
                  finish={finish}
                  disabled={blocked || !!preview}
                />
              </div>
              {preview && <DraftPreview edit={edit} preview={preview} />}
            </>
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-3 rounded-lg bg-ink-950 p-6 text-center text-ink-300">
              <CloudFog size={32} />
              {busy
                ? "Checking the saved map…"
                : disconnected
                  ? "Reconnect to the host to continue."
                  : invalid
                    ? "The draft is paused. Recheck the saved map or discard it."
                    : reset
                      ? "The artwork or reveal has changed. Restore the original image or start again fully covered."
                      : "The map could not be opened."}
              {!busy &&
                !disconnected &&
                (invalid ? (
                  <Button onClick={reopen}>Recheck map</Button>
                ) : reset ? (
                  <Button onClick={() => ask("reset")}>
                    Reset and cover all
                  </Button>
                ) : (
                  <Button onClick={reopen}>Retry</Button>
                ))}
            </div>
          )}
        </div>
        <div
          id="fog-instructions"
          className="flex min-h-7 flex-wrap items-center gap-2 text-xs text-ink-400"
        >
          {preview ? (
            "Player preview for everyone. Nothing has been sent."
          ) : drawing && tool === "polygon" ? (
            <>
              <Button
                size="sm"
                disabled={blocked || stroke.length < 3}
                onClick={() => finish(stroke)}
              >
                Finish polygon
              </Button>
              <Button size="sm" variant="ghost" onClick={() => sketch([])}>
                Cancel polygon
              </Button>
              {stroke.length} corners · Enter to finish · Esc to cancel
            </>
          ) : edit && !reset ? (
            "Drag to paint or pan. Focus the map and use arrows to move, Space to draw, [ and ] for size, Enter to finish a polygon."
          ) : null}
        </div>
        {error && (
          <div role="alert" className="text-sm text-red-300">
            {error}
          </div>
        )}
        {choice ? (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-2 rounded-lg bg-ink-950 p-3"
          >
            <p className="min-w-36 flex-1">{questions[choice][0]}</p>
            <Button size="sm" variant="ghost" onClick={() => ask(undefined)}>
              Cancel
            </Button>
            <Button size="sm" variant="danger" onClick={confirm}>
              {questions[choice][1]}
            </Button>
          </div>
        ) : (
          <footer className="flex flex-wrap items-center gap-2 border-t border-ink-800 pt-3">
            {"fog" in element && (
              <Button
                size="sm"
                variant="danger"
                disabled={blocked || !edit}
                onClick={() => ask("disable")}
              >
                Turn off fog
              </Button>
            )}
            <span className="flex-1" />
            <Button variant="ghost" size="sm" disabled={busy} onClick={close}>
              Discard
            </Button>
            {edit && !reset && (
              <>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={blocked || drawing}
                  onClick={() => void previewDraft()}
                >
                  <Eye size={15} />
                  {preview ? "Back to edit" : "Preview draft"}
                </Button>
                <Button
                  size="sm"
                  disabled={blocked || drawing}
                  onClick={() => void save("apply")}
                >
                  <Check size={15} />
                  Apply to map
                </Button>
              </>
            )}
          </footer>
        )}
      </div>
    </dialog>
  );
}
