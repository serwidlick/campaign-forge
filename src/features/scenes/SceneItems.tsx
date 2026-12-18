import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignStartHorizontal,
  AlignStartVertical,
  ArrowDown,
  ArrowUp,
  MoreHorizontal,
  Replace,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { useLayoutEffect, useState, type Ref, type ReactNode } from "react";
import { FrameAppearance, ImageFit, LayerBackground } from "./FrameAppearance";
import { PictureControls } from "./PictureControls";
import { LayoutChoice, ReadingControls } from "./ReadingControls";
import { MenuItem, SceneMenu } from "./SceneMenu";
import { InspectorSection } from "./InspectorSection";
import { MapControls, MapLocations } from "./MapControls";
import type { layerNames } from "./layer-names";
import { SceneIssues } from "./SceneIssues";
import { CountdownControls } from "./CountdownControls";
import { CounterControls } from "./CounterControls";
import { useContext } from "react";
import { SceneChecks } from "./scene-checks";
import { MapVisibility } from "./MapVisibility";
import { GmMapControls } from "./GmMapView";

import {
  describe,
  labels,
  moveLayer,
  removeLayer,
  isWidget,
  layerNeighbour,
  placeholderAction,
  transform,
  type Rect,
  type Scene,
  type SceneItem,
  type Sources,
} from "./model";
import { field, icon } from "./scene-style";
import type { MapNavigation } from "./use-scene-map";

export { ItemPicker } from "./ItemPicker";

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
  // Keep partial entries through undo. Locking the frame disables the
  // inputs in place, so discard any unfinished entry as on unmount.
  if (item.frameLocked && typing) setTyping(undefined);
  useLayoutEffect(() => () => invalid?.(false), [invalid, item.frameLocked]);
  return (
    <InspectorSection
      label="Position and size"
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
            <label
              key={name}
              className="flex min-w-0 flex-col gap-1 text-xs text-ink-300"
            >
              {bad ? (
                <span
                  role="alert"
                  className="truncate text-[11px] leading-4 text-amber-300"
                >
                  {name} {minimum}–{limit}%
                  <span className="sr-only">. Escape resets.</span>
                </span>
              ) : (
                <span>{name} %</span>
              )}
              <input
                type="number"
                className={field + " h-7 py-1! aria-invalid:border-amber-300!"}
                aria-invalid={!!bad}
                aria-label={name + " %"}
                title={
                  minimum + "–" + limit + "%" + (bad ? ". Escape resets." : "")
                }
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
  live,
  restore,
  change,
  inputRef,
  endBurst,
}: {
  item: SceneItem;
  change: (s: string) => void;
  restore?: string;
  live: boolean;
  inputRef?: Ref<HTMLTextAreaElement>;
  endBurst?: () => void;
}) {
  const [empty, setEmpty] = useState<string>();
  const checks = useContext(SceneChecks);
  const issue = checks.issues.find((i) => i.itemId === item.id);
  const canRevert = restore !== undefined && restore !== item.text;
  function revert() {
    setEmpty(undefined);
    // Deleting a private caption only clears the local input. Its previous
    // text can include valid edits that have not been saved yet.
    if (empty === undefined && canRevert) change(restore);
    endBurst?.();
  }
  return (
    <div className="relative">
      <textarea
        ref={inputRef}
        aria-label="Visible text"
        aria-invalid={!!issue}
        onKeyDown={(e) => {
          if (
            e.key === "Escape" &&
            !e.nativeEvent.isComposing &&
            (empty !== undefined ||
              (canRevert && (issue || !item.text?.trim())))
          ) {
            e.preventDefault();
            e.stopPropagation();
            revert();
          }
        }}
        className={field + " block"}
        value={empty ?? item.text ?? ""}
        placeholder={empty === undefined ? "Visible on screen" : undefined}
        rows={3}
        maxLength={4096}
        onBlur={() => {
          setEmpty(undefined);
          endBurst?.();
        }}
        onChange={(event) => {
          const value = event.target.value;
          if (!value.trim() && !live) {
            setEmpty(value);
            return;
          }
          setEmpty(undefined);
          change(value);
        }}
      />
      {empty !== undefined && (
        <p
          role="status"
          className="pointer-events-none absolute inset-2 overflow-hidden text-amber-300"
        >
          Previous caption kept. Hide or remove this layer to clear it.
        </p>
      )}
      {(issue || checks.problem) && canRevert && (
        <button type="button" className="mt-1 text-ember-300" onClick={revert}>
          Discard caption edit
        </button>
      )}
    </div>
  );
}

export function Inspector({
  identities,
  canvas,
  offline,
  live,
  checkingMap,
  cancelCheck,
  camera,
  items,
  navigation,
  interacting,
  selected,
  hasVideo,
  pageReason,
  restoreText,
  sources,
  select,
  update,
  replace,
  arrange,
  inputRef,
  invalid,
  endBurst,
}: {
  canvas: Scene["canvas"];
  offline: boolean;
  live: boolean;
  checkingMap?: SceneItem;
  cancelCheck: () => void;
  camera?: (item: SceneItem) => ReactNode;
  inputRef?: Ref<HTMLTextAreaElement>;
  invalid?: (value: boolean) => void;
  endBurst?: () => void;
  items: SceneItem[];
  identities: ReturnType<typeof layerNames>;
  navigation: MapNavigation;
  interacting: boolean;
  selected?: string;
  /** A video layer is selected: its own inspector follows. */
  hasVideo: boolean;
  pageReason?: string;
  restoreText?: (id: string) => string | undefined;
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
    <div className="space-y-3 px-3.5 pb-4 text-xs">
      <SceneIssues
        items={items}
        identities={identities}
        reader={navigation.reader}
        sources={sources}
        update={update}
        replace={replace}
        remove={(layer) => {
          arrange(removeLayer(items, layer));
          if (layer === item) select();
        }}
      />
      {!item && !hasVideo && items.length > 0 && (
        <p className="border-t border-ink-800 pt-3 text-ink-400">
          Select a layer to edit it.
        </p>
      )}
      {item && info && (
        <div key={item.id} className="space-y-3 border-t border-ink-800 pt-3">
          <div className="flex min-h-6 items-center gap-2 text-[13px]">
            <h3
              className="min-w-0 flex-1 truncate"
              title={identities.get(item.id)?.title}
            >
              <span className="font-semibold text-ink-100">
                {identities.get(item.id)?.type}
              </span>
              {item.sourceId && (
                <span className="text-ink-300"> · {info.label}</span>
              )}
            </h3>
            <SceneMenu
              label="Layer options"
              className={icon + " p-1"}
              trigger={<MoreHorizontal size={17} aria-hidden />}
            >
              <MenuItem
                disabled={layerNeighbour(items, index, 1) < 0}
                onClick={() => arrange(moveLayer(items, index, 1))}
              >
                <ArrowUp size={14} aria-hidden /> Bring forward
              </MenuItem>
              <MenuItem
                disabled={layerNeighbour(items, index, -1) < 0}
                onClick={() => arrange(moveLayer(items, index, -1))}
              >
                <ArrowDown size={14} aria-hidden /> Send backward
              </MenuItem>
              {(item.kind === "text" || isWidget(item.kind)) && (
                <MenuItem disabled={item.locked} onClick={() => replace(item)}>
                  <Replace size={14} aria-hidden /> Swap item
                </MenuItem>
              )}
              <MenuItem
                className="text-red-300"
                disabled={item.locked}
                onClick={() => {
                  arrange(removeLayer(items, item));
                  select();
                }}
              >
                <Trash2 size={14} aria-hidden /> Remove item
              </MenuItem>
            </SceneMenu>
          </div>
          {/* The main choice first: the source, then its frame. */}
          <fieldset
            disabled={item.locked}
            className="min-w-0 space-y-2 disabled:opacity-60"
          >
            {info.warning && (
              <p className="text-amber-300">
                {info.warning}
                {info.warning === "Private" && " · Review in Pictures"}
                {info.warning === "Protected" &&
                  (item.kind === "map"
                    ? " · Publish the fog reveal for everyone first"
                    : " · Choose another source")}
              </p>
            )}
            {item.kind === "countdown" ? (
              <CountdownControls
                item={item}
                change={change}
                endBurst={endBurst}
              />
            ) : isWidget(item.kind) ? (
              <CounterControls
                item={item}
                change={change}
                endBurst={endBurst}
                live={live && !item.hidden}
              />
            ) : item.kind === "text" ? (
              <Caption
                key={"caption-" + item.id}
                live={live}
                restore={restoreText?.(item.id)}
                item={item}
                endBurst={endBurst}
                inputRef={inputRef}
                change={(text) => change({ text }, "text-" + item.id)}
              />
            ) : (
              <button
                type="button"
                className="w-full truncate rounded-[7px] border border-ink-700 px-2 py-[7px] text-[13px] text-ink-100 hover:bg-ink-800"
                onClick={() => replace(item)}
              >
                {placeholderAction(item) ??
                  (info.warning
                    ? "Relink"
                    : "Choose " + labels[item.kind].toLowerCase())}
              </button>
            )}
            {item.kind === "initiative" && (
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={!!item.compact}
                  onChange={(e) => change({ compact: e.target.checked })}
                />
                Compact · current and next public turn
              </label>
            )}
            {item.kind !== "map" && (
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={!!item.frameLocked}
                  onChange={(e) => change({ frameLocked: e.target.checked })}
                />
                Lock frame · keep content editable
              </label>
            )}
            {!interacting && (
              <fieldset
                disabled={item.frameLocked}
                className="min-w-0 disabled:opacity-60"
              >
                <LayoutChoice item={item} change={change} />
              </fieldset>
            )}
          </fieldset>
          {navigation.gmView && <GmMapControls view={navigation.gmView} />}
          <fieldset
            className="min-w-0 disabled:opacity-60"
            disabled={item.locked}
          >
            {(item.kind === "initiative" ||
              item.kind === "handout" ||
              item.kind === "text") && (
              <ReadingControls
                key={item.id + "-" + (item.sourceId ?? "")}
                item={item}
                canvas={canvas}
                source={info.source}
                reader={navigation.reader}
                offline={offline}
                live={live}
              />
            )}
            {(item.kind === "handout" || item.kind === "text") &&
              !item.hidden && (
                <p className="text-xs text-ink-400">
                  {pageReason ??
                    (live
                      ? "Stop live to preview pages."
                      : "Choose More ways to preview → Preview as pages.")}
                </p>
              )}
            <LayerBackground
              transparent={item.transparent}
              onChange={(transparent) => change({ transparent })}
            />
            <FrameAppearance item={item} change={change} />
            {item.kind === "map" && (
              <MapVisibility
                key={"marks-" + item.id + item.sourceId}
                value={item.annotations}
                pending={
                  checkingMap?.id === item.id &&
                  checkingMap.sourceId === item.sourceId
                    ? checkingMap.annotations
                    : undefined
                }
                onChange={(annotations) => change({ annotations })}
                cancelCheck={cancelCheck}
                hidden={navigation.hiddenMarks}
              />
            )}
            {(item.kind === "map" || item.kind === "battle") && (
              <>
                <ImageFit
                  value={item.fit}
                  onChange={(fit) => change({ fit })}
                />
                <MapControls
                  item={item}
                  interacting={interacting}
                  endBurst={endBurst}
                  change={change}
                />
                {item.kind === "map" && camera?.(item)}
                {item.kind === "map" && interacting && (
                  <MapLocations navigation={navigation} />
                )}
              </>
            )}
            {(item.kind === "image" || item.kind === "portrait") && (
              <PictureControls
                item={item}
                source={info.source}
                reader={navigation.reader}
                canvas={canvas}
                endBurst={endBurst}
                change={change}
              />
            )}
            {!interacting && (
              <fieldset
                disabled={item.frameLocked}
                className="min-w-0 disabled:opacity-60"
              >
                <Position
                  key={"position-" + item.id}
                  item={item}
                  change={change}
                  invalid={invalid}
                  endBurst={endBurst}
                />
              </fieldset>
            )}
          </fieldset>
        </div>
      )}
    </div>
  );
}
