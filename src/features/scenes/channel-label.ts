interface Channel {
  id: string;
  kind: string;
  name: string;
  videoNumber?: number;
}

// The same recording can appear in several layers. Match the video numbers
// in the layer list without ever changing the GM's saved track names.
export function channelLabel(
  { tracks = [] }: { tracks?: Channel[] },
  track: Channel,
) {
  if (track.kind !== "video") return track.name;
  let number = track.videoNumber;
  if (number == null) {
    if (!tracks.some((t) => t.id !== track.id && t.name === track.name))
      return track.name;
    const videos = tracks.filter((t) => t.kind === "video");
    number = videos.findIndex((t) => t.id === track.id) + 1;
  }
  return `Video ${number} · ${track.name}`;
}
