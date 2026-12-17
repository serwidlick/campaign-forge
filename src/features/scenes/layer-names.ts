import {
  describe,
  labels,
  type SceneItem,
  type SceneTrack,
  type Sources,
} from "./model";

// Derive names from the entire stack, including hidden layers. Hiding a
// duplicate must not rename the other one while the GM is using it.
export function layerNames(
  items: SceneItem[],
  videos: SceneTrack[],
  sources: Sources,
) {
  const rows = items.map((item) => ({
    id: item.id,
    kind: item.kind,
    label: describe(item, sources).label,
  }));
  const names = new Map<
    string,
    { name: string; type: string; title: string }
  >();
  for (const row of rows) {
    const matches = rows.filter((other) => other.label === row.label);
    const copies = matches.filter((other) => other.kind === row.kind);
    const type =
      labels[row.kind] +
      (copies.length > 1 ? " " + (copies.indexOf(row) + 1) : "");
    const title =
      row.label === labels[row.kind] ? type : type + " · " + row.label;
    const duplicate =
      matches.length > 1 || videos.some((video) => video.name === row.label);
    names.set(row.id, { name: duplicate ? title : row.label, type, title });
  }
  videos.forEach((video, index) => {
    const type = videos.length > 1 ? "Video " + (index + 1) : "Video";
    const title = type + " · " + video.name;
    const duplicate =
      videos.length > 1 || rows.some((row) => row.label === video.name);
    names.set(video.id, { name: duplicate ? title : video.name, type, title });
  });
  return names;
}
