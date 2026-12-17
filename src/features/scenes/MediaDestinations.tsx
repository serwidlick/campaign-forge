import { useState } from "react";
import { Button } from "@/components/Button";
import type { PlaybackRouting, ScreenSummary } from "@/lib/types";
import type { Library, Scene } from "./model";
import { canManageMedia } from "@/lib/tauri";
import { trackCut } from "./media-model";
import { audioPlaylists, trackStart } from "./audio/audition-plan";
import { groupedChannelLabel } from "./channel-label";
import { audible, audioTracks, playbackOptions } from "./playback-routing";
import { SceneDialog } from "./SceneDialog";

type Props = { scene: Scene; targets: ScreenSummary[] };

const triggerLabels = { manual: "· manual", show: "", turn: "· turn change" };

function PlaylistSummary({ scene }: { scene: Scene }) {
  return audioPlaylists(scene).map(({ group, tracks, repeat }) => (
    <p key={group.id} className="text-xs text-ink-300 wrap-anywhere">
      <b>
        {group && group.name + " · "}
        {repeat ? "Repeating playlist" : "Playlist"}
        {group?.shuffle && " · Shuffle"}
      </b>
      {" · "}
      {tracks.map((t) => t.name).join(group?.shuffle ? ", " : " → ")}
    </p>
  ));
}

export function RoutingSummary({
  scene,
  targets,
  route,
}: Props & { route: PlaybackRouting }) {
  const audio = audioTracks(scene, route.poster);
  return (
    <div className="space-y-1 text-xs">
      {route.poster && (
        <p className="text-amber-200">First frame only · video sound off</p>
      )}
      <PlaylistSummary scene={scene} />
      {targets.map((s) => {
        const tracks = audio.filter((t) => audible(route, t.id, s.target));
        return (
          <p key={s.target} className="break-words">
            <b>Screen {s.target}</b> ·{" "}
            {tracks.map((t) => groupedChannelLabel(scene, t)).join(", ") ||
              "No sound"}
          </p>
        );
      })}
    </div>
  );
}

export function MediaDestinations({
  scene,
  targets,
  initial,
  library,
  close,
  review,
  rehearse,
}: Props & {
  initial: PlaybackRouting;
  library: Library;
  close: () => void;
  review: (route: PlaybackRouting) => void;
  rehearse: () => void;
}) {
  const [route, setRoute] = useState(initial);
  const { videos, tracks, unavailable, missingCopy } = playbackOptions(
    scene,
    targets,
    route,
    library,
  );
  function toggle(id: string, target: number) {
    const list = route.tracks[id] ?? targets.map((s) => s.target);
    const next = list.includes(target)
      ? list.filter((n) => n !== target)
      : [...list, target];
    setRoute({ ...route, tracks: { ...route.tracks, [id]: next } });
  }
  return (
    <SceneDialog title="Playback destinations" close={close}>
      <p className="text-xs text-ink-300">
        Check which screens receive each track. These choices stay with this
        selection while you prepare the next scene.
      </p>
      {!!videos.length && (
        <fieldset className="space-y-2">
          <legend className="font-medium break-words">
            {videos.length === 1
              ? "Video · " + videos[0]?.name
              : "All videos · " + videos.length}
          </legend>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={route.poster}
              onChange={(e) => setRoute({ ...route, poster: e.target.checked })}
            />{" "}
            First frame only · video sound off
          </label>
        </fieldset>
      )}
      {!!tracks.length && targets.length > 1 && (
        <label className="flex flex-wrap items-center gap-2">
          Sound
          <select
            aria-label="Sound destinations"
            className="min-w-0 flex-1 rounded border border-ink-700 bg-ink-950 p-2"
            value={route.audioTarget}
            onChange={(e) =>
              setRoute({ ...route, audioTarget: Number(e.target.value) })
            }
          >
            <option value={0}>Follow scene · all selected screens</option>
            <optgroup label="Sound on one screen">
              {targets.map((s) => (
                <option value={s.target} key={s.target}>
                  Screen {s.target} only
                </option>
              ))}
            </optgroup>
          </select>
        </label>
      )}
      {!route.audioTarget && <PlaylistSummary scene={scene} />}
      {!route.audioTarget &&
        tracks.map((t) => (
          <fieldset key={t.id} className="flex flex-wrap gap-x-4 gap-y-1">
            <legend className="mb-1 font-medium break-words">
              {groupedChannelLabel(scene, t)}{" "}
              {triggerLabels[trackStart(scene, t)]}
            </legend>
            {targets.map((s) => (
              <label key={s.target} className="flex items-center gap-1 text-xs">
                <input
                  type="checkbox"
                  checked={audible(route, t.id, s.target)}
                  onChange={() => toggle(t.id, s.target)}
                />{" "}
                Screen {s.target}
              </label>
            ))}
          </fieldset>
        ))}
      {route.audioTarget !== 0 && (
        <RoutingSummary scene={scene} targets={targets} route={route} />
      )}
      {unavailable.map((msg) => (
        <p key={msg} role="alert" className="text-xs text-amber-200">
          {msg}
        </p>
      ))}
      {missingCopy &&
        canManageMedia() &&
        videos.some((track) => {
          const cut = trackCut(track, library);
          return cut?.video && cut.videoTiming;
        }) && (
          <Button variant="ghost" onClick={rehearse}>
            Rehearse available videos privately
          </Button>
        )}
      <footer className="flex justify-end gap-2">
        <Button variant="ghost" onClick={close}>
          Cancel
        </Button>
        <Button
          disabled={!!unavailable.length || !targets.length}
          onClick={() =>
            review({
              ...route,
              tracks: route.audioTarget
                ? {}
                : Object.fromEntries(
                    tracks
                      .filter((t) => route.tracks[t.id])
                      .map((t) => [t.id, route.tracks[t.id]!]),
                  ),
            })
          }
        >
          Review preview
        </Button>
      </footer>
    </SceneDialog>
  );
}
