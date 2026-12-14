import { Film, Music2 } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/Button";
import {
  availableTakes,
  cutLabel,
  kinds,
  newTrack,
  replaceTake,
  type Take,
} from "./media-model";
import type { RenderMedia } from "./MediaLibrary";
import { type Library, type SceneTrack } from "./model";
import { SceneDialog } from "./SceneDialog";
import { choice, field } from "./scene-style";

export function TrackPicker({
  library,
  video,
  replace,
  choose,
  media,
  close,
}: {
  library: Library;
  video: boolean;
  replace?: SceneTrack;
  choose: (track: SceneTrack) => void;
  close: () => void;
  media: RenderMedia;
}) {
  const [kind, setKind] = useState<SceneTrack["kind"]>(
    replace?.kind ?? (video ? "video" : "music"),
  );
  const [query, setQuery] = useState("");
  const [mediaOpen, setMediaOpen] = useState(false);
  function chooseTake(take: Take) {
    choose(replace ? replaceTake(replace, take) : newTrack(take, kind, video));
  }
  if (mediaOpen)
    return media({
      close: () => setMediaOpen(false),
      picker: {
        video,
        label: replace
          ? "Replace track"
          : video
            ? "Add video"
            : "Add " + kinds[kind].toLowerCase(),
        choose: chooseTake,
      },
    });
  const takes = availableTakes(library, video).filter(({ clip }) =>
    clip.name.toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <SceneDialog
      title={
        replace
          ? "Replace playback copy"
          : video
            ? "Video background"
            : "Add audio track"
      }
      close={close}
    >
      {!replace && !video && (
        <div className="flex flex-wrap gap-1">
          {(["music", "ambience", "dialogue", "effect"] as const).map((k) => (
            <button
              key={k}
              className={choice}
              aria-pressed={kind === k}
              onClick={() => setKind(k)}
            >
              {kinds[k]}
            </button>
          ))}
        </div>
      )}
      <p className="text-xs text-ink-300">
        {video
          ? "The video sits behind the other layers. Make sure the entire clip is safe to see without anything covering it. Sound starts off."
          : kind === "effect"
            ? "Trigger this effect from the live soundboard."
            : "Choose a recording or use the sound from a video."}
      </p>
      <input
        type="search"
        data-scene-focus
        placeholder="Find a recording"
        aria-label="Find a recording"
        className={field}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className="max-h-60 overflow-auto rounded-md border border-ink-700">
        {takes.map((take) => (
          <button
            key={take.cut.id}
            className="flex w-full items-center gap-2 border-b border-ink-800 px-3 py-2 text-left last:border-0 hover:bg-ink-800"
            onClick={() => chooseTake(take)}
          >
            {video ? <Film size={16} /> : <Music2 size={16} />}
            <span className="min-w-0 flex-1">
              <span className="block truncate">{take.clip.name}</span>
              <span className="block text-xs text-ink-300">
                {cutLabel(take.cut, take.clip.durationMs)}
              </span>
            </span>
            {replace?.cutId === take.cut.id && (
              <span className="text-xs text-ember-300">Current</span>
            )}
          </button>
        ))}
        {!takes.length && (
          <div className="p-4 text-center text-xs text-ink-300">
            {query
              ? "No matches"
              : video
                ? "Prepare a video in Media to use it here."
                : "Prepare a recording in Media to use it here."}
          </div>
        )}
      </div>
      <Button
        variant="ghost"
        size="sm"
        className="border border-ink-700"
        onClick={() => setMediaOpen(true)}
      >
        Open Media
      </Button>
    </SceneDialog>
  );
}
