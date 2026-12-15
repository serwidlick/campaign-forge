import {
  Eye,
  FileText,
  Film,
  Image,
  ListOrdered,
  Lock,
  LockOpen,
  Map,
  Type,
  UserRound,
  type LucideIcon,
} from "lucide-react";
import { useRevealRow } from "./use-reveal-row";
import { InspectorSection } from "./InspectorSection";
import {
  describe,
  type Kind,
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
  text: Type,
  video: Film,
};

export function LayerIcon({ kind }: { kind: Kind }) {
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
  number?: number;
  hidden: boolean;
  locked: boolean;
  change?: (key: Switch) => void;
}

export function SceneLayers({
  items,
  videos,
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
  videos: Video[];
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
  const layers: Layer[] = [...items].reverse().map((item) => {
    const { label, warning } = describe(item, sources);
    return {
      ...item,
      label,
      warning,
      change: (key) => update({ ...item, [key]: !item[key] }),
    };
  });
  for (let i = videos.length - 1; i >= 0; i--) {
    const track = videos[i]!;
    layers.push({
      id: track.id,
      kind: "video",
      label: track.name,
      number: videos.length > 1 ? i + 1 : undefined,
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
    <div className="shrink-0 border-b border-ink-800 px-3 pt-1.5 text-xs">
      <InspectorSection
        label={`Layers · ${layers.length}`}
        initiallyOpen
        tools={
          group.length > 1 && (
            <button type="button" className={choice} onClick={() => select()}>
              Clear group
            </button>
          )
        }
      >
        {!layers.length && (
          <p className="text-ink-300">
            Add an item or start with a template to arrange your scene.
          </p>
        )}
        <div
          ref={list}
          role="group"
          aria-label="Scene layers"
          className="relative max-h-[min(10rem,28cqh)] overflow-auto overscroll-contain"
        >
          {layers.map((layer) => {
            const { id, kind, label, hidden, locked, change } = layer;
            const Icon = icons[kind];
            const active = selected === id;
            const groupable = kind !== "video" && !interacting;
            const name =
              kind === "video"
                ? label +
                  (layer.number ? " Video " + layer.number : " Background")
                : label;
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
                  "flex items-center gap-0.5 rounded-md " +
                  (active
                    ? "bg-ember-500/15 text-ember-300"
                    : "text-ink-300 hover:bg-ink-800")
                }
              >
                {groupable && (
                  <input
                    type="checkbox"
                    className="ml-1 size-3.5 shrink-0 accent-ember-400"
                    checked={group.includes(id)}
                    aria-label={"Include " + label + " in selection"}
                    onChange={() => toggle(id)}
                  />
                )}
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center gap-1.5 px-2 py-1.5 text-left"
                  aria-label={name}
                  aria-pressed={active}
                  title={name}
                  onClick={(event) =>
                    groupable && event.shiftKey ? toggle(id) : select(id)
                  }
                >
                  <Icon
                    size={14}
                    className={
                      "shrink-0 " +
                      (layer.warning && !hidden ? "text-amber-300" : "")
                    }
                  />
                  {layer.number && (
                    <span className="shrink-0 text-[11px] tabular-nums">
                      {layer.number}
                    </span>
                  )}
                  <span className={"truncate " + (hidden ? "opacity-60" : "")}>
                    {label}
                  </span>
                </button>
                <button
                  type="button"
                  className={icon}
                  aria-label={(hidden ? reveal : "Hide") + " " + name}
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
                    <Eye size={14} />
                  )}
                </button>
                <button
                  type="button"
                  className={icon}
                  aria-label={(locked ? "Unlock " : "Lock ") + name}
                  title={readOnly ?? (locked ? "Unlock item" : "Lock item")}
                  disabled={!change}
                  onClick={() => change?.("locked")}
                >
                  {locked ? <Lock size={13} /> : <LockOpen size={13} />}
                </button>
              </div>
            );
          })}
        </div>
      </InspectorSection>
    </div>
  );
}
