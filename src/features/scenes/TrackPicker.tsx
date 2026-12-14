import { Film, Music2 } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/Button";
import {
  availableTakes,
  cutLabel,
  kinds,
  newTrack,
  replaceTake,
} from "./media-model";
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
  media: () => void;
}) {
  const [kind, setKind] = useState<SceneTrack["kind"]>(
    replace?.kind ?? (video ? "video" : "music"),
  );
  const [query, setQuery] = useState("");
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
            : "Choose an approved copy. Only the sound from a video is used."}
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
            onClick={() => {
              choose(
                replace
                  ? replaceTake(replace, take)
                  : newTrack(take, kind, video),
              );
            }}
          >
            {video ? <Film size={16} /> : <Music2 size={16} />}
            <span className="min-w-0 flex-1">
              <span className="block truncate">{take.clip.name}</span>
              <span className="block text-xs text-ink-300">
                {cutLabel(take.cut)}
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
              : "Prepare and approve a " +
                (video ? "video" : "sound") +
                " copy in Media first."}
          </div>
        )}
      </div>
      <Button
        variant="ghost"
        size="sm"
        className="border border-ink-700"
        onClick={media}
      >
        Open Media
      </Button>
    </SceneDialog>
  );
}
