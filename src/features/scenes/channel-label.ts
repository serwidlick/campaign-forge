interface Channel {
  id: string;
  kind: string;
  name: string;
}

// The same recording can appear in several layers. Match the video numbers
// in the layer list without ever changing the GM's saved track names.
export function channelLabel(
  { tracks = [] }: { tracks?: Channel[] },
  track: Channel,
) {
  if (
    track.kind !== "video" ||
    !tracks.some((t) => t.id !== track.id && t.name === track.name)
  )
    return track.name;
  const videos = tracks.filter((t) => t.kind === "video");
  return (
    "Video " +
    (videos.findIndex((t) => t.id === track.id) + 1) +
    " · " +
    track.name
  );
}
