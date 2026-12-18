import {
  ArrowLeft,
  ArrowRight,
  MapPin,
  Minus,
  Plus,
  RotateCcw,
  X,
} from "lucide-react";

import { MenuItem, SceneMenu } from "./SceneMenu";
import { zoomMap, type SceneItem } from "./model";
import { choice, icon } from "./scene-style";
import type { MapNavigation } from "./use-scene-map";

type Update = (item: SceneItem, merge?: boolean) => void;

export function SceneMapControls({
  item,
  update,
  navigation,
  zoomTo = (zoom) => update(zoomMap(item, zoom)),
  live = false,
}: {
  item: SceneItem;
  update: Update;
  navigation: MapNavigation;
  zoomTo?: (zoom: number) => void;
  live?: boolean;
}) {
  const zoom = item.view?.zoom ?? 1;
  const selected = item.kind === "map" && navigation.selected;
  const parent = item.kind === "map" && navigation.parent;
  const picture = item.kind === "image" || item.kind === "portrait";
  return (
    <div
      role="group"
      aria-label={
        picture
          ? "Picture view"
          : item.kind === "battle"
            ? "Battle map view"
            : "Map view"
      }
      className={
        "flex w-full min-w-0 items-center gap-1" + (live ? " flex-wrap" : "")
      }
    >
      {live && item.kind === "map" && navigation.marks.length > 0 && (
        <SceneMenu
          label="Map locations"
          align="start"
          className={choice + " text-ink-100"}
          trigger={
            <>
              <MapPin size={14} />
              <span className="hidden @min-[30rem]:inline">Locations</span>
            </>
          }
        >
          {navigation.marks.map((mark) => (
            <MenuItem
              key={mark.key}
              data-map-link={mark.action === "Open map" ? "open" : undefined}
              className="justify-between"
              onClick={() => navigation.open(mark)}
            >
              <span className="truncate">{mark.label}</span>
              <span className="shrink-0 text-ink-300">{mark.action}</span>
            </MenuItem>
          ))}
        </SceneMenu>
      )}
      {parent && (
        <button
          type="button"
          className={choice + " max-w-[35%]"}
          aria-label={"Back to " + parent}
          title={"Back to " + parent}
          data-map-link="back"
          onClick={navigation.back}
        >
          <ArrowLeft className="shrink-0" size={14} />
          <span className={selected ? "hidden" : "truncate"}>{parent}</span>
        </button>
      )}
      {selected ? (
        <div className="flex min-w-0 flex-1 items-center gap-1">
          <span className="truncate text-ink-100" title={selected.label}>
            {selected.label}
          </span>
          <button
            type="button"
            className={choice + " text-ember-300"}
            onClick={() => navigation.open(selected)}
          >
            {selected.action}{" "}
            <ArrowRight size={13} className="hidden @min-[26rem]:block" />
          </button>
          <button
            type="button"
            className={icon}
            aria-label="Clear map selection"
            onClick={() => navigation.select()}
          >
            <X size={13} />
          </button>
        </div>
      ) : (
        !parent && (
          <span
            className={
              "min-w-0 truncate" + (live ? " @max-[23rem]:sr-only" : "")
            }
          >
            {live
              ? "Drag to move the map for players"
              : picture
                ? "Drag to focus · Scroll to zoom"
                : "Drag to pan · Scroll to zoom"}
          </span>
        )
      )}
      <button
        type="button"
        className={icon + " ml-auto"}
        aria-label="Zoom out"
        disabled={zoom <= 1}
        onClick={() => zoomTo(zoom / 1.25)}
      >
        <Minus size={14} />
      </button>
      <span className="w-9 text-center text-ink-200 tabular-nums">
        {zoom.toFixed(1)}×
      </span>
      <button
        type="button"
        className={icon}
        aria-label="Zoom in"
        disabled={zoom >= 8}
        onClick={() => zoomTo(zoom * 1.25)}
      >
        <Plus size={14} />
      </button>
      <button
        type="button"
        className={choice}
        aria-label="Reset view"
        title="Reset view"
        onClick={() => update({ ...item, view: null, fit: "contain" })}
      >
        <RotateCcw size={14} />{" "}
        <span className="hidden @min-[38rem]:inline">Reset view</span>
      </button>
    </div>
  );
}
