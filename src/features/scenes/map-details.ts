// Keep the original scene format for layers that show all or no details.
export const mapDetails = [
  ["pins", "Pins"],
  ["routes", "Routes"],
  ["territories", "Territories"],
] as const;
type Category = (typeof mapDetails)[number][0];
type Categories = Readonly<Record<Category, boolean>>;
export type MapAnnotations = boolean | Categories;

const all = { pins: true, routes: true, territories: true };
const none = { pins: false, routes: false, territories: false };

export function categories(value: MapAnnotations): Categories {
  return typeof value === "object" ? value : value ? all : none;
}

export function anyDetails(value: MapAnnotations) {
  return typeof value === "boolean"
    ? value
    : value.pins || value.routes || value.territories;
}

export function setDetail(
  value: MapAnnotations,
  key: Category,
  enabled: boolean,
): MapAnnotations {
  const next = { ...categories(value), [key]: enabled };
  if (next.pins && next.routes && next.territories) return true;
  return anyDetails(next) ? next : false;
}

export function sameDetails(a: MapAnnotations, b: MapAnnotations) {
  if (a === b) return true;
  const before = categories(a);
  const after = categories(b);
  return mapDetails.every(([key]) => before[key] === after[key]);
}

export function addsDetails(a: MapAnnotations, b: MapAnnotations) {
  if (a === b) return false;
  const before = categories(a);
  const after = categories(b);
  return mapDetails.some(([key]) => !before[key] && after[key]);
}
