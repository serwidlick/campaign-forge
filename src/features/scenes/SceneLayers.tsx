import {
  Eye,
  CalendarDays,
  Timer,
  ChartNoAxesColumn,
  Dices,
  FileText,
  Film,
  Image,
  ListOrdered,
  Swords,
  Lock,
  Map,
  TriangleAlert,
  Type,
  UserRound,
  type LucideIcon,
} from "lucide-react";
import { useRevealRow } from "./use-reveal-row";
import { useContext } from "react";
import { SceneChecks } from "./scene-checks";
import type { layerNames } from "./layer-names";
import { canManageMedia } from "@/lib/tauri";
import { trackCut } from "./media-model";
import {
  describe,
  type Kind,
  type Library,
  type SceneItem,
  type SceneTrack,
  type Sources,
  type VideoSettings,
} from "./model";
import { choice, icon } from "./scene-style";

const icons: Record<Kind | "video", LucideIcon> = {
  map: Map,
  image: Image,
  portrait: UserRound,
  handout: FileText,
  initiative: ListOrdered,
  battle: Swords,
  text: Type,
  video: Film,
  progress: ChartNoAxesColumn,
  date: CalendarDays,
  countdown: Timer,
  dice: Dices,
};

export function LayerIcon({ kind }: { kind: Kind | "video" }) {
  const Icon = icons[kind];
  return <Icon size={15} />;
}

type Video = SceneTrack & { video: VideoSettings };
type Switch = "hidden" | "locked";

interface Layer {
  id: string;
  kind: Kind | "video";
  label: string;
  warning?: string | null;
  hidden: boolean;
  locked: boolean;
  change?: (key: Switch) => void;
}

export function SceneLayers({
  identities,
  items,
  videos,
  library,
  sources,
  selected,
  select,
  group,
  toggle,
  interacting,
  live,
  update,
  updateVideo,
}: {
  items: SceneItem[];
  identities: ReturnType<typeof layerNames>;
  videos: Video[];
  library: Library;
  sources: Sources;
  selected?: string;
  select: (id?: string) => void;
  group: string[];
  toggle: (id: string) => void;
  interacting: boolean;
  live: boolean;
  update: (item: SceneItem) => void;
  updateVideo?: (track: Video, key: Switch) => void;
}) {
  // The stack reads front to back. Video layers always sit behind the
  // foreground, and cannot join a foreground selection.
  const checks = useContext(SceneChecks);
  const layers: Layer[] = [...items]
    .reverse()
    .sort(
      (a, b) => Number(b.kind === "countdown") - Number(a.kind === "countdown"),
    )
    .map((item) => {
      const { label, warning } = describe(item, sources);
      return {
        ...item,
        label,
        warning:
          warning || checks.issues.find((i) => i.itemId === item.id)?.message,
        change: (key) => update({ ...item, [key]: !item[key] }),
      };
    });
  for (let i = videos.length - 1; i >= 0; i--) {
    const track = videos[i]!;
    layers.push({
      id: track.id,
      kind: "video",
      label: track.name,
      warning:
        canManageMedia() && !trackCut(track, library)
          ? "Missing or private video. Select to relink."
          : undefined,
      hidden: track.video.hidden,
      locked: track.video.locked,
      change: updateVideo && ((key) => updateVideo(track, key)),
    });
  }

  const list = useRevealRow(
    layers.findIndex((layer) => layer.id === selected),
    selected,
  );

  return (
    <div className="shrink-0 px-3.5 pt-3.5 text-[13px]">
      <div className="flex h-7 items-center gap-2 pb-1.5">
        <h3 className="text-[11px] font-normal tracking-[0.06em] text-ink-300 uppercase">
          Layers
        </h3>
        {group.length > 1 && (
          <button
            type="button"
            className={choice + " ml-auto h-5 py-0!"}
            onClick={() => select()}
          >
            Clear group
          </button>
        )}
      </div>
      {!layers.length && (
        <p className="pb-3 text-xs text-ink-300">
          Add an item or start with a template to arrange your scene.
        </p>
      )}
      <div
        ref={list}
        role="group"
        aria-label="Scene layers"
        className="relative max-h-[min(12rem,30cqh)] space-y-1.5 overflow-auto overscroll-contain pb-3 empty:hidden"
      >
        {layers.map((layer) => {
          const { id, kind, label, hidden, locked, change } = layer;
          const active = selected === id;
          const included = group.includes(id);
          const groupable = kind !== "video" && !interacting;
          const { name, type, title } = identities.get(id)!;
          const reveal = live && change ? "Reveal live" : "Reveal";
          const readOnly = !change
            ? live
              ? "Stop live editing to change video layers"
              : "Reconnect to edit video layers"
            : undefined;
          return (
            <div
              key={id}
              className={
                "group/layer flex min-h-[34px] items-center gap-1 rounded-[7px] border pr-1 " +
                (active
                  ? "border-ember-400 bg-ember-500/10 text-ember-300"
                  : "border-ink-700 text-ink-100 hover:bg-ink-800")
              }
            >
              {groupable && (
                // Shift-click groups by pointer; the box does it by keyboard.
                <input
                  type="checkbox"
                  className={
                    "ml-2 size-3.5 shrink-0 accent-ember-400 " +
                    (group.length > 1
                      ? ""
                      : "opacity-0 group-hover/layer:opacity-100 focus-visible:opacity-100")
                  }
                  checked={included}
                  aria-label={"Include " + name + " in selection"}
                  aria-description={type}
                  onChange={() => toggle(id)}
                />
              )}
              <button
                type="button"
                className={
                  "flex min-w-0 flex-1 items-center gap-1.5 self-stretch py-1.5 text-left " +
                  (groupable ? "pl-1" : "pl-2.5")
                }
                aria-label={name}
                aria-description={
                  layer.warning ? type + " · " + layer.warning : type
                }
                aria-pressed={active}
                title={layer.warning ? title + " · " + layer.warning : title}
                onClick={(event) =>
                  groupable && event.shiftKey ? toggle(id) : select(id)
                }
              >
                <span className="shrink-0" aria-hidden>
                  <LayerIcon kind={kind} />
                </span>
                <span
                  className={
                    "min-w-0 leading-4 " + (hidden ? "opacity-60" : "")
                  }
                >
                  <span className="block truncate">{label}</span>
                  {type !== label && (
                    <span className="block truncate text-[11px] text-ink-300 tabular-nums">
                      {type}
                    </span>
                  )}
                </span>
                {layer.warning && !hidden && (
                  <TriangleAlert
                    size={13}
                    aria-label="Check reference"
                    className="shrink-0 text-amber-300"
                  />
                )}
              </button>
              <button
                type="button"
                className={
                  icon + " h-7 px-0! " + (live && change ? "w-16" : "w-11")
                }
                aria-label={(hidden ? reveal : "Hide") + " " + name}
                aria-description={type}
                title={
                  readOnly ??
                  (hidden
                    ? live
                      ? "Reveal on the live screen"
                      : "Reveal in this draft"
                    : "Hide item")
                }
                disabled={locked || !change}
                onClick={() => change?.("hidden")}
              >
                {hidden ? (
                  <span className="text-[11px]">{reveal}</span>
                ) : (
                  <Eye size={15} />
                )}
              </button>
              <button
                type="button"
                className={icon + " p-1" + (locked ? " text-ember-300" : "")}
                aria-label={(locked ? "Unlock " : "Lock ") + name}
                aria-description={type}
                title={readOnly ?? (locked ? "Unlock item" : "Lock item")}
                disabled={!change}
                onClick={() => change?.("locked")}
              >
                <Lock size={15} />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
