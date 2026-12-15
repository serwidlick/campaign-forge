import { groupedChannelLabel } from "@/features/scenes/channel-label";
import type { Playback, PlaybackControl } from "@/lib/types";

export type PlaybackTrack = Playback["tracks"][number];

/** What every targeted copy of one playback has in common. */
export function mixState(mixes: Playback[]) {
  const mix = mixes[0]!;
  const speakers = mixes.filter((m) => m.hasAudio !== false);
  const common = mix.tracks.filter((t) =>
    mixes.every((m) => m.tracks.some((v) => v.id === t.id)),
  );
  const video = common.some((t) => t.kind === "video");
  // A silent video still needs transport and trigger controls. A mixer
  // action must reach a real audio channel on every targeted display.
  const channels = common
    .map((track) => ({
      track,
      label: groupedChannelLabel(mix, track),
      copies: speakers.flatMap((m) =>
        m.tracks.filter((t) => t.id === track.id && t.hasAudio !== false),
      ),
    }))
    .filter(({ copies }) => copies.length === mixes.length);
  const grouped = mixes.some((m) => m.audioGroups?.length);
  const cues = common.filter(
    (t) => t.manual || (!t.groupId && t.kind === "effect"),
  );
  const interrupted = mixes.some((m) => m.interrupted);
  // Stop audio leaves a film running. Only an explicit Resume audio can
  // restore its soundtrack, even if the GM pauses or restarts the picture.
  const stopped = speakers.some((m) => m.stopped);
  const paused = mixes.some((m) => m.paused) || (!video && stopped);
  const cueDisabled = (kind: string) =>
    paused || interrupted || (stopped && kind !== "video");
  return {
    mix,
    speakers,
    common,
    video,
    channels,
    grouped,
    cues,
    interrupted,
    stopped,
    paused,
    cueDisabled,
  };
}

/** A grouped cue is active on any targeted screen. */
export function cueActive(mixes: Playback[], track: PlaybackTrack) {
  return (
    !!track.groupId &&
    mixes.some((m) => m.tracks.some((v) => v.id === track.id && v.cueActive))
  );
}

/** Alt+1 to Alt+9 trigger the first nine cues. Returns true when handled. */
export function cueShortcut(
  event: {
    repeat: boolean;
    altKey: boolean;
    ctrlKey: boolean;
    metaKey: boolean;
    key: string;
    preventDefault: () => void;
  },
  cues: PlaybackTrack[],
  disabled: (kind: string) => boolean,
  send: (control: PlaybackControl) => void,
) {
  if (event.repeat || !event.altKey || event.ctrlKey || event.metaKey)
    return false;
  const cue = cues[Number(event.key) - 1];
  if (!cue || disabled(cue.kind)) return false;
  event.preventDefault();
  send({ op: "trigger", trackId: cue.id });
  return true;
}

/** Muted on every targeted screen, or only on some of them. */
export function trackMute(mixes: Playback[], track: PlaybackTrack) {
  const count = mixes.filter((m) =>
    m.tracks.some((v) => v.id === track.id && v.muted),
  ).length;
  const muted = count === mixes.length;
  return { muted, partialMute: count > 0 && !muted };
}

/** Audio groups present with the same mode on every targeted copy. */
export function sharedGroups(mixes: Playback[]) {
  const mix = mixes[0]!;
  return (mix.audioGroups ?? []).flatMap((group) => {
    const copies = mixes.flatMap(
      (m) =>
        m.audioGroups?.filter(
          (g) => g.id === group.id && g.mode === group.mode,
        ) ?? [],
    );
    return copies.length === mixes.length ? [{ group, copies }] : [];
  });
}
