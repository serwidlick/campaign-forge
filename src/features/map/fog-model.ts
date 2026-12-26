/** File coordinates are image pixels, measured from the top left. */
export type Pixel = [number, number];
export interface Region {
  outer: Pixel[];
  holes: Pixel[][];
}
export interface MapFog {
  version: 1;
  imageDigest: string;
  published: boolean;
  revealed: Region[];
}

export function outline({ outer, holes }: Region) {
  return [outer, ...holes]
    .map((ring) => "M" + ring.map(([x, y]) => x + "," + y).join("L") + "Z")
    .join("");
}

function ring(value: unknown): value is Pixel[] {
  return (
    Array.isArray(value) &&
    value.length >= 3 &&
    value.every(
      (p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite),
    )
  );
}

// Only drives the GM's controls. The host verifies the actual image, geometry,
// permission and every reference again before delivering pixels.
export function readFog(
  page: Record<string, unknown>,
): MapFog | null | undefined {
  if (!("fog" in page)) return;
  const data = page.fog as Partial<MapFog> | null;
  if (
    !data ||
    data.version !== 1 ||
    typeof data.published !== "boolean" ||
    typeof data.imageDigest !== "string" ||
    !/^[a-f0-9]{64}$/.test(data.imageDigest) ||
    !Array.isArray(data.revealed) ||
    !data.revealed.every(
      (region) =>
        ring(region?.outer) &&
        (region.holes === undefined ||
          (Array.isArray(region.holes) && region.holes.every(ring))),
    )
  )
    return null;
  return {
    version: 1,
    imageDigest: data.imageDigest,
    published: data.published,
    revealed: data.revealed.map(({ outer, holes }) => ({
      outer,
      holes: holes ?? [],
    })),
  };
}

export function published(page: Record<string, unknown>) {
  // The host never shares a secret this way, whatever its file says.
  if (page.type === "secret" || page.secret !== undefined) return false;
  const mask = readFog(page);
  if (mask === undefined) return page.shared === true;
  return (
    page.type === "map" && page.shared === false && mask?.published === true
  );
}

export interface FogEdit {
  token: string;
  imageDigest: string;
  width: number;
  height: number;
  data: string;
  mime: string;
  needsReset: boolean;
  revealed: Region[];
  baseVersion: string;
}

export interface FogPreview {
  data: string;
  annotations: Record<string, unknown>;
}

export type FogWrite =
  | {
      operation: "apply";
      baseVersion: string;
      token: string;
      imageDigest: string;
      revealed: Region[];
    }
  | {
      operation: "reset" | "disable";
      baseVersion: string;
      token: string;
      imageDigest: string;
    }
  | { operation: "private"; baseVersion?: string }
  | { operation: "publish" | "audience"; audience: string[] }
  | { operation: "replace"; image: string; baseVersion: string };
