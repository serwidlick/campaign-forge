export const mapDetails = [
  ["pins", "Pins"],
  ["routes", "Routes"],
  ["territories", "Territories"],
] as const;
type Category = (typeof mapDetails)[number][0];
type Categories = Readonly<Record<Category, boolean>>;
export type MapAnnotations = Categories;

export function mapAnnotations(enabled = false): MapAnnotations {
  return { pins: enabled, routes: enabled, territories: enabled };
}

export function anyDetails(value: MapAnnotations) {
  return value.pins || value.routes || value.territories;
}

export function setDetail(
  value: MapAnnotations,
  key: Category,
  enabled: boolean,
): MapAnnotations {
  return { ...value, [key]: enabled };
}

export function sameDetails(a: MapAnnotations, b: MapAnnotations) {
  if (a === b) return true;
  return mapDetails.every(([key]) => a[key] === b[key]);
}

export function addsDetails(a: MapAnnotations, b: MapAnnotations) {
  if (a === b) return false;
  return mapDetails.some(([key]) => !a[key] && b[key]);
}
