interface Channel {
  id: string;
  groupId?: string;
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

// Flat routing and defaults lists need the group context that the main
// mixer already provides in its headings.
export function groupedChannelLabel(
  scene: { tracks?: Channel[]; audioGroups?: { id: string; name: string }[] },
  track: Channel,
) {
  const group = scene.audioGroups?.find((g) => g.id === track.groupId);
  const label = channelLabel(scene, track);
  return group ? group.name + " · " + label : label;
}
