import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignStartHorizontal,
  AlignStartVertical,
  ArrowDown,
  ArrowUp,
  Replace,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { useLayoutEffect, useState, type Ref, type ReactNode } from "react";
import { FrameAppearance, ImageFit, LayerBackground } from "./FrameAppearance";
import { PictureControls } from "./PictureControls";
import { ReadingControls } from "./ReadingControls";
import { InspectorSection } from "./InspectorSection";
import { MapControls, MapLocations } from "./MapControls";
import { SceneIssues } from "./SceneIssues";
import { MapVisibility } from "./MapVisibility";
import { GmMapControls } from "./GmMapView";

import { Button } from "@/components/Button";

import {
  describe,
  labels,
  moveLayer,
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
  canvas,
  offline,
  live,
  separateDetails,
  checkingMap,
  cancelCheck,
  modern,
  camera,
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
  canvas: Scene["canvas"];
  offline: boolean;
  live: boolean;
  separateDetails: boolean;
  checkingMap?: SceneItem;
  cancelCheck: () => void;
  modern: boolean;
  camera?: (item: SceneItem) => ReactNode;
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
      {item && info && (
        <div>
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
                change={change}
              />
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
            {modern && <FrameAppearance item={item} change={change} />}
            <LayerBackground
              transparent={item.transparent}
              onChange={(transparent) => change({ transparent })}
            />
            {item.kind === "map" && (
              <>
                <ImageFit
                  value={item.fit}
                  onChange={(fit) => change({ fit })}
                />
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
