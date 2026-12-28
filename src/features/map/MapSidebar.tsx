import { CornerLeftUp, Eye, EyeOff, Layers, Ruler, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "@/components/Button";
import { kindById, type ElementSummary } from "@/lib/types";
import { ArrivalForm } from "./ArrivalForm";
import {
  GRID_COLORS,
  MIN_GRID_SIZE,
  PIN_LINK_KIND_ORDER,
  PIN_COLORS,
  ROUTE_COLORS,
  TERRITORY_COLORS,
  TERRITORY_LINK_KIND_ORDER,
  formatArea,
  formatDistance,
  pathPixelLength,
  polygonPixelArea,
  territoryName,
  toArea,
  toDistance,
  type MapGrid,
  type MapPin as Pin,
  type MapRoute,
  type MapScale,
  type MapTerritory,
  type SubMapRef,
} from "./map-model";
import { PIN_ICONS } from "./pin-icons";
import {
  formatTravelTime,
  shortPaceLabel,
  type TravelSettings,
} from "./travel-model";

export function RoutesList({
  routes,
  scale,
  travel,
  selectedId,
  onSelect,
  onMeasure,
  onDelete,
}: {
  routes: MapRoute[];
  scale: MapScale | null;
  travel: TravelSettings;
  selectedId: string | null;
  onSelect: (route: MapRoute) => void;
  onMeasure: (route: MapRoute) => void;
  onDelete: (route: MapRoute) => void;
}) {
  return (
    <div className="border-t border-ink-800 px-3 py-2">
      <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-ink-500">
        Routes
        <span className="ml-2 font-normal normal-case tracking-normal text-ink-600">
          {routes.length}
        </span>
      </div>
      <ul className="divide-y divide-ink-800 rounded-md border border-ink-800 bg-ink-900">
        {routes.map((route) => {
          const px = pathPixelLength(route.points);
          const distance = scale ? toDistance(px, scale) : null;
          const active = route.id === selectedId;
          return (
            <li
              key={route.id}
              className={`flex items-center gap-3 px-3 py-1.5 text-xs ${
                active ? "bg-ink-800/70" : "hover:bg-ink-850"
              }`}
            >
              <button
                type="button"
                onClick={() => onSelect(route)}
                className="flex flex-1 items-center gap-3 text-left"
                title="Select and zoom to this route"
              >
                <span
                  className="h-3 w-3 shrink-0 rounded-full"
                  style={{ background: route.color }}
                />
                <span className="truncate text-sm text-ink-100">
                  {route.name}
                </span>
                {route.shared && (
                  <Eye size={12} className="shrink-0 text-ember-400/80" />
                )}
                <span className="shrink-0 text-ink-300">
                  {distance !== null && scale
                    ? formatDistance(distance, scale.unit)
                    : `${Math.round(px)} px`}
                </span>
                {distance !== null && travel.paces.length > 0 && (
                  <span className="hidden shrink-0 gap-3 text-ink-500 md:flex">
                    {travel.paces.map((m) => (
                      <span key={m.id}>
                        {shortPaceLabel(m.label)}{" "}
                        <span className="text-ink-300">
                          {formatTravelTime(
                            distance,
                            m.perDay,
                            travel.hoursPerDay,
                          )}
                        </span>
                      </span>
                    ))}
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => onMeasure(route)}
                title="Measure along this route"
                aria-label={`Measure along ${route.name}`}
                className="rounded p-1 text-ink-500 hover:bg-ink-800 hover:text-ink-200"
              >
                <Ruler size={13} />
              </button>
              <button
                type="button"
                onClick={() => onDelete(route)}
                title="Delete route"
                aria-label={`Delete ${route.name}`}
                className="rounded p-1 text-ink-600 hover:bg-ink-800 hover:text-red-300"
              >
                <Trash2 size={13} />
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function RouteEditor({
  map,
  route,
  scale,
  travel,
  onChange,
  onDelete,
  onMeasure,
}: {
  map: ElementSummary;
  route: MapRoute;
  scale: MapScale | null;
  travel: TravelSettings;
  onChange: (patch: Partial<MapRoute>) => void;
  onDelete: () => void;
  onMeasure: () => void;
}) {
  const [name, setName] = useState(route.name);
  const px = pathPixelLength(route.points);
  const distance = scale ? toDistance(px, scale) : null;

  return (
    <div className="flex flex-wrap items-end gap-3 border-t border-ink-800 px-3 py-2">
      <label className="text-[11px] text-ink-400">
        Route
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() =>
            name.trim() && name !== route.name && onChange({ name })
          }
          className="mt-1 block w-48 rounded-md border border-ink-700 bg-ink-900 px-2 py-1 text-sm outline-none focus:border-ember-500"
        />
      </label>
      <div className="text-[11px] text-ink-400">
        Colour
        <div className="mt-1.5 flex gap-1">
          {ROUTE_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => onChange({ color: c })}
              aria-label={`Use colour ${c}`}
              className={`h-5 w-5 rounded-full border-2 ${
                c === route.color ? "border-ink-100" : "border-transparent"
              }`}
              style={{ background: c }}
            />
          ))}
        </div>
      </div>
      <div className="text-xs text-ink-400">
        <div className="text-[11px]">Length</div>
        <div className="mt-1 text-ink-200">
          {distance !== null && scale
            ? formatDistance(distance, scale.unit)
            : `${Math.round(px)} px`}
          <span className="ml-2 text-ink-500">
            {route.points.length} points
          </span>
        </div>
      </div>
      {distance !== null && travel.paces.length > 0 && (
        <div className="text-xs text-ink-400">
          <div className="text-[11px]">Travel</div>
          <div className="mt-1 flex gap-3">
            {travel.paces.map((m) => (
              <span key={m.id}>
                {shortPaceLabel(m.label)}:{" "}
                <span className="text-ink-200">
                  {formatTravelTime(distance, m.perDay, travel.hoursPerDay)}
                </span>
              </span>
            ))}
          </div>
        </div>
      )}
      <SharedCheck
        checked={route.shared}
        onChange={(shared) => onChange({ shared })}
        what="route"
      />
      <span className="flex-1" />
      <Button size="sm" variant="ghost" onClick={onMeasure}>
        <Ruler size={14} /> Measure along
      </Button>
      <Button
        size="sm"
        variant="danger"
        onClick={onDelete}
        aria-label="Delete route"
      >
        <Trash2 size={14} />
      </Button>
      {distance !== null && travel.paces.length > 0 && (
        <ArrivalForm
          map={map}
          route={route.name}
          distance={distance}
          paces={travel.paces}
        />
      )}
    </div>
  );
}

export function PinEditor({
  pin,
  elements,
  currentMapId,
  onChange,
  onDelete,
  onOpen,
  onCreateSubMap,
}: {
  pin: Pin;
  elements: ElementSummary[];
  currentMapId: string;
  onChange: (patch: Partial<Pin>) => void;
  onDelete: () => void;
  onOpen: (id: string, pane: boolean) => void;
  onCreateSubMap: () => void;
}) {
  const [label, setLabel] = useState(pin.label);
  const linked = pin.element
    ? elements.find((e) => e.id === pin.element)
    : undefined;

  return (
    <div className="flex flex-wrap items-end gap-3 border-t border-ink-800 px-3 py-2">
      <label className="text-[11px] text-ink-400">
        Pin label
        <input
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          onBlur={() => label !== pin.label && onChange({ label })}
          placeholder={linked ? linked.name : "Name this place"}
          className="mt-1 block w-48 rounded-md border border-ink-700 bg-ink-900 px-2 py-1 text-sm outline-none placeholder:text-ink-600 focus:border-ember-500"
        />
      </label>
      <label className="text-[11px] text-ink-400">
        Linked element
        <LinkSelect
          value={pin.element}
          onChange={(id) => onChange({ element: id })}
          elements={elements}
          excludeId={currentMapId}
          order={PIN_LINK_KIND_ORDER}
          className="mt-1 block w-56"
        />
      </label>
      <div className="text-[11px] text-ink-400">
        Colour
        <div className="mt-1.5 flex gap-1">
          {PIN_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => onChange({ color: c })}
              aria-label={`Use colour ${c}`}
              className={`h-5 w-5 rounded-full border-2 ${
                c === pin.color ? "border-ink-100" : "border-transparent"
              }`}
              style={{ background: c }}
            />
          ))}
        </div>
      </div>
      <div className="text-[11px] text-ink-400">
        Icon
        <div className="mt-1.5 flex max-w-72 flex-wrap gap-1">
          {PIN_ICONS.map((i) => (
            <button
              key={i.id}
              type="button"
              onClick={() => onChange({ icon: i.id })}
              title={i.label}
              aria-label={i.label}
              aria-pressed={pin.icon === i.id}
              className={`flex h-6 w-6 items-center justify-center rounded-md border ${
                pin.icon === i.id
                  ? "border-ink-100 bg-ink-700"
                  : "border-ink-700 bg-ink-900 hover:bg-ink-800"
              }`}
              style={{ color: pin.color }}
            >
              {i.Icon ? (
                <i.Icon size={13} />
              ) : (
                <span
                  className="h-2.5 w-2.5 rounded-full"
                  style={{ background: pin.color }}
                />
              )}
            </button>
          ))}
        </div>
      </div>
      <SharedCheck
        checked={pin.shared}
        onChange={(shared) => onChange({ shared })}
        what="pin"
      />
      {linked ? (
        <Button
          size="sm"
          variant="ghost"
          onClick={(e) => onOpen(linked.id, e.ctrlKey || e.metaKey)}
          title="Click to open here · Ctrl+click to open beside · or double-click the pin"
        >
          {linked.type === "map" ? <Layers size={14} /> : null}
          Open {linked.name}
        </Button>
      ) : (
        <Button
          size="sm"
          variant="ghost"
          onClick={onCreateSubMap}
          title="Create a new map for this place and link the pin to it"
        >
          <Layers size={14} /> New sub-map
        </Button>
      )}
      <span className="font-mono text-[11px] text-ink-600">
        {pin.x}, {pin.y}
      </span>
      <span className="flex-1" />
      <Button
        size="sm"
        variant="danger"
        onClick={onDelete}
        aria-label="Delete pin"
      >
        <Trash2 size={14} />
      </Button>
    </div>
  );
}

export function TerritoriesList({
  territories,
  pages,
  scale,
  selectedId,
  onSelect,
  onDelete,
}: {
  territories: MapTerritory[];
  pages: ReadonlyMap<string, ElementSummary>;
  scale: MapScale | null;
  selectedId: string | null;
  onSelect: (territory: MapTerritory) => void;
  onDelete: (territory: MapTerritory) => void;
}) {
  return (
    <div className="border-t border-ink-800 px-3 py-2">
      <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-ink-500">
        Territories
        <span className="ml-2 font-normal normal-case tracking-normal text-ink-600">
          {territories.length}
        </span>
      </div>
      <ul className="divide-y divide-ink-800 rounded-md border border-ink-800 bg-ink-900">
        {territories.map((t) => {
          const linked = t.element ? pages.get(t.element) : undefined;
          const label = territoryName(t, linked);
          const px = polygonPixelArea(t.points);
          const area = scale ? toArea(px, scale) : null;
          const active = t.id === selectedId;
          return (
            <li
              key={t.id}
              className={`flex items-center gap-3 px-3 py-1.5 text-xs ${
                active ? "bg-ink-800/70" : "hover:bg-ink-850"
              }`}
            >
              <button
                type="button"
                onClick={() => onSelect(t)}
                className="flex flex-1 items-center gap-3 text-left"
                title="Select and zoom to this territory"
              >
                <span
                  className="h-3 w-3 shrink-0 rounded-sm"
                  style={{ background: t.color }}
                />
                <span className="truncate text-sm text-ink-100">{label}</span>
                {t.shared && (
                  <Eye size={12} className="shrink-0 text-ember-400/80" />
                )}
                {linked && (
                  <span className="truncate text-ink-500">
                    {kindById(linked.type).label} · {linked.name}
                  </span>
                )}
                <span className="ml-auto shrink-0 text-ink-300">
                  {area !== null && scale
                    ? formatArea(area, scale.unit)
                    : `${t.points.length} points`}
                </span>
              </button>
              <button
                type="button"
                onClick={() => onDelete(t)}
                title="Delete territory"
                aria-label={`Delete ${label}`}
                className="rounded p-1 text-ink-600 hover:bg-ink-800 hover:text-red-300"
              >
                <Trash2 size={13} />
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function TerritoryEditor({
  territory,
  elements,
  currentMapId,
  scale,
  onChange,
  onDelete,
  onOpen,
}: {
  territory: MapTerritory;
  elements: ElementSummary[];
  currentMapId: string;
  scale: MapScale | null;
  onChange: (patch: Partial<MapTerritory>) => void;
  onDelete: () => void;
  onOpen: (id: string, pane: boolean) => void;
}) {
  const [name, setName] = useState(territory.name);
  const linked = territory.element
    ? elements.find((e) => e.id === territory.element)
    : undefined;
  const px = polygonPixelArea(territory.points);
  const area = scale ? toArea(px, scale) : null;

  return (
    <div className="flex flex-wrap items-end gap-3 border-t border-ink-800 px-3 py-2">
      <label className="text-[11px] text-ink-400">
        Territory
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => name !== territory.name && onChange({ name })}
          placeholder={linked ? linked.name : "Name this area"}
          className="mt-1 block w-48 rounded-md border border-ink-700 bg-ink-900 px-2 py-1 text-sm outline-none placeholder:text-ink-600 focus:border-ember-500"
        />
      </label>
      <label className="text-[11px] text-ink-400">
        Belongs to
        <LinkSelect
          value={territory.element}
          onChange={(id) => onChange({ element: id })}
          elements={elements}
          excludeId={currentMapId}
          order={TERRITORY_LINK_KIND_ORDER}
          className="mt-1 block w-56"
        />
      </label>
      <SharedCheck
        checked={territory.shared}
        onChange={(shared) => onChange({ shared })}
        what="territory"
      />
      <div className="text-[11px] text-ink-400">
        Colour
        <div className="mt-1.5 flex gap-1">
          {TERRITORY_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => onChange({ color: c })}
              aria-label={`Use colour ${c}`}
              className={`h-5 w-5 rounded-sm border-2 ${
                c === territory.color ? "border-ink-100" : "border-transparent"
              }`}
              style={{ background: c }}
            />
          ))}
        </div>
      </div>
      <div className="text-xs text-ink-400">
        <div className="text-[11px]">Area</div>
        <div className="mt-1 text-ink-200">
          {area !== null && scale
            ? formatArea(area, scale.unit)
            : `${Math.round(px).toLocaleString()} px²`}
          <span className="ml-2 text-ink-500">
            {territory.points.length} points
          </span>
        </div>
      </div>
      {linked && (
        <Button
          size="sm"
          variant="ghost"
          onClick={(e) => onOpen(linked.id, e.ctrlKey || e.metaKey)}
          title="Click to open here · Ctrl+click to open beside · or double-click the area"
        >
          {linked.type === "map" ? <Layers size={14} /> : null}
          Open {linked.name}
        </Button>
      )}
      <span className="flex-1" />
      <Button
        size="sm"
        variant="danger"
        onClick={onDelete}
        aria-label="Delete territory"
      >
        <Trash2 size={14} />
      </Button>
    </div>
  );
}

/**
 * Cell size, offset and colour of the grid drawn over a battle map. The map
 * shows every valid change at once; nothing is written until Save.
 */
export function GridEditor({
  grid,
  saved,
  onPreview,
  onSave,
  onCancel,
}: {
  grid: MapGrid;
  /** The map already has a grid on disk, so it can be removed. */
  saved: boolean;
  onPreview: (grid: MapGrid) => void;
  onSave: (grid: MapGrid | null) => void;
  onCancel: () => void;
}) {
  // Text, so a field can be empty while it is being retyped.
  const [text, setText] = useState({
    size: String(grid.size),
    offsetX: String(grid.offsetX),
    offsetY: String(grid.offsetY),
  });
  const valid = (next: typeof text): MapGrid | null => {
    const size = Number(next.size);
    const offsetX = Number(next.offsetX || 0);
    const offsetY = Number(next.offsetY || 0);
    return Number.isFinite(size) &&
      size >= MIN_GRID_SIZE &&
      Number.isFinite(offsetX) &&
      Number.isFinite(offsetY)
      ? { size, offsetX, offsetY, color: grid.color }
      : null;
  };
  const edit = (patch: Partial<typeof text>) => {
    const next = { ...text, ...patch };
    setText(next);
    const draft = valid(next);
    if (draft) onPreview(draft);
  };
  const ready = valid(text);
  const field =
    "mt-1 block w-24 rounded-md border border-ink-700 bg-ink-900 px-2 py-1 text-sm outline-none focus:border-ember-500";

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) onSave(ready);
      }}
      className="flex flex-wrap items-end gap-3 border-t border-ink-800 px-3 py-2"
    >
      <label className="text-[11px] text-ink-400">
        Cell size (px)
        <input
          autoFocus
          type="number"
          min={MIN_GRID_SIZE}
          step="any"
          value={text.size}
          onChange={(e) => edit({ size: e.target.value })}
          className={field}
        />
      </label>
      <label className="text-[11px] text-ink-400">
        Offset right (px)
        <input
          type="number"
          step="any"
          value={text.offsetX}
          onChange={(e) => edit({ offsetX: e.target.value })}
          className={field}
        />
      </label>
      <label className="text-[11px] text-ink-400">
        Offset down (px)
        <input
          type="number"
          step="any"
          value={text.offsetY}
          onChange={(e) => edit({ offsetY: e.target.value })}
          className={field}
        />
      </label>
      <div className="text-[11px] text-ink-400">
        Line colour
        <div className="mt-1.5 flex gap-1 pb-1">
          {GRID_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => onPreview({ ...(ready ?? grid), color: c })}
              aria-label={`Use colour ${c}`}
              aria-pressed={c === grid.color}
              className={`h-5 w-5 rounded-full border-2 ${
                c === grid.color ? "border-ember-400" : "border-ink-600"
              }`}
              style={{ background: c }}
            />
          ))}
        </div>
      </div>
      {!ready && (
        <span className="pb-1.5 text-[11px] text-red-300">
          Cells must be at least {MIN_GRID_SIZE} px.
        </span>
      )}
      <span className="flex-1" />
      <Button size="sm" type="submit" disabled={!ready}>
        Save grid
      </Button>
      {saved && (
        <Button size="sm" variant="ghost" onClick={() => onSave(null)}>
          Remove grid
        </Button>
      )}
      <Button size="sm" variant="ghost" onClick={onCancel}>
        Cancel
      </Button>
    </form>
  );
}

/** Element picker grouped by kind, in the order the caller finds likeliest. */
export function LinkSelect({
  value,
  onChange,
  elements,
  excludeId,
  order,
  className = "",
  autoFocus,
}: {
  value: string | null;
  onChange: (id: string | null) => void;
  elements: ElementSummary[];
  excludeId: string;
  order: string[];
  className?: string;
  autoFocus?: boolean;
}) {
  const groups = useMemo(() => {
    const byKind = new Map<string, ElementSummary[]>();
    for (const e of elements) {
      if (e.id === excludeId) continue;
      const list = byKind.get(e.type) ?? [];
      list.push(e);
      byKind.set(e.type, list);
    }
    const ordered = [
      ...order,
      ...Array.from(byKind.keys()).filter((k) => !order.includes(k)),
    ];
    return ordered
      .filter((k) => byKind.has(k))
      .map((k) => ({
        kind: kindById(k),
        items: (byKind.get(k) ?? []).sort((a, b) =>
          a.name.localeCompare(b.name),
        ),
      }));
  }, [elements, excludeId, order]);

  return (
    <select
      autoFocus={autoFocus}
      value={value ?? ""}
      onChange={(e) => onChange(e.target.value || null)}
      className={`rounded-md border border-ink-700 bg-ink-900 px-2 py-1 text-sm text-ink-100 outline-none focus:border-ember-500 ${className}`}
    >
      <option value="">None</option>
      {groups.map((g) => (
        <optgroup key={g.kind.id} label={g.kind.plural}>
          {g.items.map((e) => (
            <option key={e.id} value={e.id}>
              {e.name}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}

/** Where this map sits: the maps it is pinned on, and the maps nested in it. */
export function MapNesting({
  parents,
  subMaps,
  onOpen,
}: {
  parents: ElementSummary[];
  subMaps: SubMapRef[];
  onOpen: (id: string, pane: boolean) => void;
}) {
  if (parents.length === 0 && subMaps.length === 0) return null;
  const chip =
    "inline-flex items-center gap-1 rounded-full border border-ink-700 bg-ink-900 px-2 py-0.5 text-[11px] text-ink-200 hover:border-ember-500 hover:text-ember-200";
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-ink-800 px-3 py-1.5 text-[11px] text-ink-500">
      {parents.length > 0 && (
        <span className="flex flex-wrap items-center gap-1.5">
          <CornerLeftUp size={12} />
          Within
          {parents.map((m) => (
            <button
              key={m.id}
              type="button"
              className={chip}
              onClick={(e) => onOpen(m.id, e.ctrlKey || e.metaKey)}
              title="Open the parent map · Ctrl+click opens beside"
            >
              {m.name}
            </button>
          ))}
        </span>
      )}
      {subMaps.length > 0 && (
        <span className="flex flex-wrap items-center gap-1.5">
          <Layers size={12} />
          Maps inside
          {subMaps.map((s) => (
            <button
              key={s.map.id}
              type="button"
              className={chip}
              onClick={(e) => onOpen(s.map.id, e.ctrlKey || e.metaKey)}
              title={`Reached through the ${s.via} "${s.label}" · Ctrl+click opens beside`}
            >
              {s.map.name}
            </button>
          ))}
        </span>
      )}
    </div>
  );
}

/** Whether players see this item when the map is shared with them. */
function SharedCheck({
  checked,
  onChange,
  what,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  what: string;
}) {
  return (
    <label
      className={`flex cursor-pointer items-center gap-1.5 self-center pb-1 text-[11px] ${
        checked ? "text-ember-300" : "text-ink-400"
      }`}
      title={`Share this ${what} with players who can see the map. Scenes require the detail and any linked page to be shared with everyone. Fog can still hide it.`}
    >
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="accent-ember-500"
      />
      {checked ? <Eye size={12} /> : <EyeOff size={12} />}
      Shared
    </label>
  );
}
