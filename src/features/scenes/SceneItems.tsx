import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignStartHorizontal,
  AlignStartVertical,
  ArrowDown,
  ArrowUp,
  Eye,
  EyeOff,
  FileText,
  Image,
  Lock,
  LockOpen,
  ListOrdered,
  Map,
  Replace,
  Trash2,
  Type,
  Video,
  UserRound,
  type LucideIcon,
} from "lucide-react";
import { useLayoutEffect, useState, type Ref, type ReactNode } from "react";
import { FrameAppearance, ImageFit, LayerBackground } from "./FrameAppearance";
import { InspectorSection } from "./InspectorSection";
import { MapControls, MapLocations } from "./MapControls";
import { SceneIssues } from "./SceneIssues";
import { MapVisibility } from "./MapVisibility";
import { GmMapControls } from "./GmMapView";
import { emptySlot } from "./placement";

import { Button } from "@/components/Button";

import {
  describe,
  labels,
  moveLayer,
  placeholderAction,
  searchByName,
  transform,
  type Kind,
  type Rect,
  type SceneItem,
  type Sources,
} from "./model";
import { choice, field, icon } from "./scene-style";
import { SceneDialog } from "./SceneDialog";
import type { MapNavigation } from "./use-scene-map";

const kinds: Record<Kind, LucideIcon> = {
  map: Map,
  image: Image,
  portrait: UserRound,
  handout: FileText,
  initiative: ListOrdered,
  text: Type,
};

export function ItemPicker({
  item,
  sources,
  choose,
  close,
  pictures,
  modern,
  problem,
  live,
  video,
  full,
}: {
  modern?: boolean;
  problem?: string;
  live?: boolean;
  item?: SceneItem;
  sources: Sources;
  choose: (kind: Kind, id?: string, text?: string) => void;
  close: () => void;
  pictures: () => void;
  video?: () => void;
  full?: boolean;
}) {
  const [kind, setKind] = useState<Kind>(item?.kind ?? "map");
  const [caption, setCaption] = useState("");
  const [search, setSearch] = useState("");
  const pickerTitle = item
    ? (placeholderAction(item) ?? "Swap item")
    : "Add item";
  const list = kind === "text" ? [] : searchByName(sources[kind], search);
  return (
    <SceneDialog title={pickerTitle} close={close}>
      {problem && (
        <p role="alert" className="text-amber-200">
          {problem}
        </p>
      )}
      <div className="flex flex-wrap gap-1">
        {video && !item && (
          <button className={choice} type="button" onClick={video}>
            <Video size={15} />
            Video
          </button>
        )}
        {(!full || !!item) &&
          (Object.keys(kinds) as Kind[]).map((type) => {
            if (type === "initiative" && !modern) return null;
            const Icon = kinds[type];
            return (
              <button
                className={choice}
                key={type}
                disabled={!!item && emptySlot(item) && type !== item.kind}
                aria-pressed={kind === type}
                onClick={() => {
                  setKind(type);
                  setSearch("");
                }}
              >
                <Icon size={15} />
                {labels[type]}
              </button>
            );
          })}
      </div>
      {full && !item && (
        <p>
          The 16 foreground layers are full. You can still add one video behind
          them.
        </p>
      )}
      {kind === "initiative" && (
        <p className="text-sm text-ink-300">
          In <strong>Encounters → Turn order</strong>, tick{" "}
          <strong>Show on screen</strong> for each combatant. The TV uses their
          name unless you enter a display name. Share the encounter and any
          linked pages with everyone. Seated players can still see the usual
          names, initiative and conditions. Preview each new turn.
        </p>
      )}
      {full && !item ? null : kind === "text" ? (
        <>
          <label className="block space-y-2">
            <span>New caption</span>
            <textarea
              data-scene-focus
              aria-label="New caption"
              className={field}
              rows={4}
              maxLength={4096}
              value={caption}
              placeholder="Write what the players will see"
              onChange={(e) => setCaption(e.target.value)}
            />
          </label>
          <div className="flex items-center justify-end gap-2">
            <Button variant="ghost" onClick={close}>
              Cancel
            </Button>
            <Button
              onClick={() => choose("text", undefined, caption)}
              disabled={!caption.trim()}
            >
              Add
            </Button>
          </div>
        </>
      ) : (
        <>
          <input
            type="search"
            data-scene-focus
            aria-label="Find a source"
            placeholder="Search by name"
            className={field}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <div className="max-h-60 overflow-auto rounded-md border border-ink-700">
            {!list.length && (
              <div className="p-4 text-center text-ink-400">
                {search
                  ? "No matches"
                  : "No " + labels[kind].toLowerCase() + " sources yet"}
              </div>
            )}
            {list.map((source) => (
              <button
                key={source.id}
                disabled={live && !source.available && !item?.hidden}
                className="flex w-full items-center gap-2 border-b border-ink-800 px-3 py-2 text-left last:border-0 hover:bg-ink-800"
                onClick={() => choose(kind, source.id)}
              >
                <span className="min-w-0 flex-1 truncate">{source.name}</span>
                {!source.available && (
                  <span className="text-xs text-amber-300">Private</span>
                )}
                {item?.kind === kind && item.sourceId === source.id && (
                  <span className="text-xs text-ember-300">Current</span>
                )}
              </button>
            ))}
          </div>
          {kind === "image" && (
            <Button
              variant="ghost"
              className="border border-ink-700"
              onClick={pictures}
            >
              <Image size={14} /> Import or review pictures
            </Button>
          )}
          <p className="text-xs text-ink-300">
            Private items can be saved in drafts. Only items available to
            everyone can appear on screen.
          </p>
        </>
      )}
    </SceneDialog>
  );
}

const alignments: [string, LucideIcon, (r: Rect) => Rect][] = [
  ["Align left", AlignStartVertical, ([, y, w, h]) => [0, y, w, h]],
  [
    "Centre horizontally",
    AlignCenterVertical,
    ([, y, w, h]) => [(1 - w) / 2, y, w, h],
  ],
  ["Align right", AlignEndVertical, ([, y, w, h]) => [1 - w, y, w, h]],
  ["Align top", AlignStartHorizontal, ([x, , w, h]) => [x, 0, w, h]],
  [
    "Centre vertically",
    AlignCenterHorizontal,
    ([x, , w, h]) => [x, (1 - h) / 2, w, h],
  ],
  ["Align bottom", AlignEndHorizontal, ([x, , w, h]) => [x, 1 - h, w, h]],
];

export function Position({
  item,
  change,
  invalid,
  endBurst,
}: {
  item: SceneItem;
  invalid?: (value: boolean) => void;
  endBurst?: () => void;
  change: (patch: Partial<SceneItem>, merge?: boolean | string) => void;
}) {
  const rect = item.rect;
  // Keep partial input (e.g. a trailing decimal) local, but commit each valid
  // value before Ctrl/Cmd+S or a live copy request can act on the draft.
  const [typing, setTyping] = useState<{
    index: number;
    text: string;
    error: boolean;
  }>();
  // Undo can keep this field mounted. Keep its validation until the value
  // is corrected, or the inspector actually removes the field.
  useLayoutEffect(() => () => invalid?.(false), [invalid]);
  return (
    <InspectorSection
      label="Position & size"
      initiallyOpen
      notice={typing?.error ? "Check value" : undefined}
      value={`${Math.round(rect[2] * 100)} × ${Math.round(rect[3] * 100)}%`}
    >
      <div className="grid grid-cols-2 gap-x-2 gap-y-1.5">
        {(["Left", "Top", "Width", "Height"] as const).map((name, index) => {
          const value = Number((rect[index]! * 100).toFixed(3));
          const limit = Number(((1 - rect[(index + 2) % 4]!) * 100).toFixed(3));
          const minimum = index < 2 ? 0 : 1;
          const bad = typing?.index === index && typing.error;
          return (
            <label key={name} className="space-y-1 text-xs text-ink-300">
              {name} %
              <input
                type="number"
                className={field + " h-7 py-1!"}
                aria-invalid={!!bad}
                aria-label={name + " %"}
                title={minimum + "–" + limit + "%"}
                min={minimum}
                max={limit}
                step="any"
                value={typing?.index === index ? typing.text : value}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    invalid?.(false);
                    setTyping(undefined);
                    endBurst?.();
                  }
                  if (event.key === "Enter" && !bad) event.currentTarget.blur();
                }}
                onBlur={() => {
                  if (!bad) setTyping(undefined);
                  endBurst?.();
                }}
                onChange={(event) => {
                  const { value: text, valueAsNumber: next } =
                    event.currentTarget;
                  const error =
                    !Number.isFinite(next) || next < minimum || next > limit;
                  invalid?.(error);
                  setTyping({ index, text, error });
                  if (error || value === next) return;
                  const delta = next / 100 - rect[index]!;
                  change(
                    {
                      rect: transform(
                        rect,
                        index < 2 ? "move" : "resize",
                        index % 2 === 0 ? delta : 0,
                        index % 2 === 1 ? delta : 0,
                      ),
                    },
                    "rect-" + item.id + "-" + index,
                  );
                }}
              />
              {bad && (
                <span role="alert" className="block text-amber-300">
                  Enter {minimum}–{limit}%. Escape resets.
                </span>
              )}
            </label>
          );
        })}
      </div>
      <div className="flex justify-between">
        {alignments.map(([name, Icon, align]) => (
          <button
            key={name}
            type="button"
            title={name}
            aria-label={name}
            className={icon}
            onClick={() => change({ rect: align(rect) })}
          >
            <Icon size={15} />
          </button>
        ))}
      </div>
    </InspectorSection>
  );
}

// A select-all followed by Delete is an intermediate editing state.
function Caption({
  item,
  change,
  inputRef,
  endBurst,
}: {
  item: SceneItem;
  change: (s: string) => void;
  inputRef?: Ref<HTMLTextAreaElement>;
  endBurst?: () => void;
}) {
  const [empty, setEmpty] = useState<string>();
  return (
    <>
      <textarea
        ref={inputRef}
        aria-label="Visible text"
        className={field}
        value={empty ?? item.text ?? ""}
        placeholder="Visible on screen"
        rows={3}
        maxLength={4096}
        onBlur={() => {
          setEmpty(undefined);
          endBurst?.();
        }}
        onChange={(event) => {
          const value = event.target.value;
          if (!value.trim()) {
            setEmpty(value);
            return;
          }
          setEmpty(undefined);
          change(value);
        }}
      />
      {empty !== undefined && (
        <p className="text-amber-300">
          The previous caption stays on screen. Hide or remove the layer to
          clear it.
        </p>
      )}
    </>
  );
}

export function Inspector({
  background,
  separateDetails,
  checkingMap,
  cancelCheck,
  group,
  toggle,
  modern,
  camera,
  live,
  items,
  navigation,
  interacting,
  selected,
  sources,
  select,
  update,
  replace,
  arrange,
  inputRef,
  invalid,
  endBurst,
}: {
  background?: ReactNode;
  separateDetails: boolean;
  checkingMap?: SceneItem;
  cancelCheck: () => void;
  group: string[];
  toggle: (id: string) => void;
  modern: boolean;
  camera?: (item: SceneItem) => ReactNode;
  live?: boolean;
  inputRef?: Ref<HTMLTextAreaElement>;
  invalid?: (value: boolean) => void;
  endBurst?: () => void;
  items: SceneItem[];
  navigation: MapNavigation;
  interacting: boolean;
  selected?: string;
  sources: Sources;
  select: (id?: string) => void;
  update: (item: SceneItem, merge?: boolean | string) => void;
  replace: (item: SceneItem) => void;
  arrange: (items: SceneItem[]) => void;
}) {
  const index = items.findIndex((i) => i.id === selected);
  const item = items[index];
  const info = item && describe(item, sources);
  function change(patch: Partial<SceneItem>, merge: boolean | string = false) {
    if (item) update({ ...item, ...patch }, merge);
  }

  return (
    <div className="px-3 py-1.5 text-xs">
      <SceneIssues
        items={items}
        reader={navigation.reader}
        sources={sources}
        update={update}
        replace={replace}
        remove={(layer) => {
          arrange(items.filter((i) => i !== layer));
          if (layer === item) select();
        }}
      />
      <InspectorSection
        label={`Layers · ${items.length + (background ? 1 : 0)}`}
        initiallyOpen
        tools={
          group.length > 1 && (
            <button type="button" className={choice} onClick={() => select()}>
              Clear group
            </button>
          )
        }
      >
        {!items.length && !background && (
          <p className="text-ink-300">
            Add an item or start with a template to arrange your scene.
          </p>
        )}
        <div className="max-h-40 overflow-auto">
          {[...items].reverse().map((layer) => {
            const { label, warning } = describe(layer, sources);
            const Icon = kinds[layer.kind];
            const Visibility = layer.hidden ? EyeOff : Eye;
            const LockIcon = layer.locked ? Lock : LockOpen;
            return (
              <div
                key={layer.id}
                className={
                  "flex items-center gap-0.5 rounded-md " +
                  (layer === item
                    ? "bg-ember-500/15 text-ember-300"
                    : "text-ink-300 hover:bg-ink-800")
                }
              >
                {!interacting && (
                  <input
                    type="checkbox"
                    className="ml-1 size-3.5 shrink-0 accent-ember-400"
                    checked={group.includes(layer.id)}
                    aria-label={"Include " + label + " in selection"}
                    onChange={() => toggle(layer.id)}
                  />
                )}
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left"
                  aria-pressed={layer === item}
                  onClick={(event) =>
                    event.shiftKey ? toggle(layer.id) : select(layer.id)
                  }
                >
                  <Icon
                    size={14}
                    className={
                      "shrink-0 " +
                      (warning && !layer.hidden ? "text-amber-300" : "")
                    }
                  />
                  <span
                    className={"truncate " + (layer.hidden ? "opacity-60" : "")}
                    title={label}
                  >
                    {label}
                  </span>
                </button>
                <button
                  type="button"
                  className={icon}
                  aria-label={
                    (layer.hidden
                      ? live
                        ? "Reveal live "
                        : "Reveal "
                      : "Hide ") + label
                  }
                  title={
                    layer.hidden
                      ? live
                        ? "Reveal on the live screen"
                        : "Reveal in this draft"
                      : "Hide item"
                  }
                  disabled={layer.locked}
                  onClick={() => update({ ...layer, hidden: !layer.hidden })}
                >
                  {layer.hidden ? (
                    <span className="text-[11px]">
                      {live ? "Reveal live" : "Reveal"}
                    </span>
                  ) : (
                    <Visibility size={14} />
                  )}
                </button>
                <button
                  type="button"
                  className={icon}
                  aria-label={(layer.locked ? "Unlock " : "Lock ") + label}
                  title={layer.locked ? "Unlock item" : "Lock item"}
                  onClick={() => update({ ...layer, locked: !layer.locked })}
                >
                  <LockIcon size={13} />
                </button>
              </div>
            );
          })}
          {background}
        </div>
      </InspectorSection>
      {item && info && (
        <div className="border-t border-ink-800 pt-1">
          <InspectorSection
            key={item.id}
            label={
              item.sourceId
                ? labels[item.kind] + " · " + info.label
                : labels[item.kind]
            }
            initiallyOpen
            tools={
              <>
                <button
                  className={icon}
                  title="Bring forward"
                  aria-label="Bring forward"
                  disabled={item.locked || index === items.length - 1}
                  onClick={() => arrange(moveLayer(items, index, 1))}
                >
                  <ArrowUp size={14} />
                </button>
                <button
                  className={icon}
                  title="Send backward"
                  aria-label="Send backward"
                  disabled={item.locked || !index}
                  onClick={() => arrange(moveLayer(items, index, -1))}
                >
                  <ArrowDown size={14} />
                </button>
                <button
                  className={icon + " hover:text-red-300"}
                  title="Remove item"
                  aria-label="Remove item"
                  disabled={item.locked}
                  onClick={() => {
                    arrange(items.filter((i) => i !== item));
                    select();
                  }}
                >
                  <Trash2 size={14} />
                </button>
              </>
            }
          >
            <fieldset
              disabled={item.locked}
              className="min-w-0 space-y-1.5 disabled:opacity-60"
            >
              {item.kind === "text" && (
                <Caption
                  key={"caption-" + item.id}
                  item={item}
                  endBurst={endBurst}
                  inputRef={inputRef}
                  change={(text) => change({ text }, "text-" + item.id)}
                />
              )}
              {info.warning && (
                <p className="text-amber-300">
                  {info.warning}
                  {info.warning === "Private" &&
                    (item.kind === "image"
                      ? " · Review in Pictures"
                      : " · Share with everyone first")}
                </p>
              )}
              <Button
                variant="ghost"
                size="sm"
                className="w-full justify-center border border-ink-700"
                onClick={() => replace(item)}
              >
                <Replace size={14} />
                {placeholderAction(item) ??
                  (info.warning ? "Relink" : "Swap item")}
              </Button>
            </fieldset>
          </InspectorSection>
          {navigation.gmView && <GmMapControls view={navigation.gmView} />}
          <fieldset
            className="min-w-0 disabled:opacity-60"
            disabled={item.locked}
          >
            {modern && <FrameAppearance item={item} change={change} />}
            <LayerBackground
              transparent={item.transparent}
              onChange={(transparent) => change({ transparent })}
            />
            {(item.kind === "map" ||
              item.kind === "image" ||
              item.kind === "portrait") && (
              <ImageFit value={item.fit} onChange={(fit) => change({ fit })} />
            )}
            {item.kind === "map" && (
              <>
                <MapControls
                  item={item}
                  modern={modern}
                  interacting={interacting}
                  endBurst={endBurst}
                  change={change}
                />
                <MapVisibility
                  key={"marks-" + item.id + item.sourceId}
                  value={item.annotations}
                  pending={
                    checkingMap?.id === item.id &&
                    checkingMap.sourceId === item.sourceId
                      ? checkingMap.annotations
                      : undefined
                  }
                  separateDetails={separateDetails}
                  onChange={(annotations) => change({ annotations })}
                  cancelCheck={cancelCheck}
                  hidden={navigation.hiddenMarks}
                />
                {camera?.(item)}
                {interacting && <MapLocations navigation={navigation} />}
              </>
            )}
            {!interacting && !item.frameLocked && (
              <Position
                key={"position-" + item.id}
                item={item}
                change={change}
                invalid={invalid}
                endBurst={endBurst}
              />
            )}
          </fieldset>
        </div>
      )}
    </div>
  );
}
