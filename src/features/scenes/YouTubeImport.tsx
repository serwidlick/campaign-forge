import { Download } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/Button";
import type { YouTubeImportRequest } from "@/lib/tauri";
import { field } from "./scene-style";

type Quality = YouTubeImportRequest["quality"];

export function YouTubeImport({
  disabled,
  submit,
  back,
}: {
  disabled: boolean;
  submit: (request: YouTubeImportRequest) => Promise<void>;
  back: () => void;
}) {
  const [url, setUrl] = useState("");
  const [mode, setMode] = useState<YouTubeImportRequest["mode"]>("video");
  const [quality, setQuality] = useState<Quality>(720);
  const [authorised, setAuthorised] = useState(false);
  const ready = !disabled && authorised && !!url.trim();

  return (
    <form
      aria-label="Import from YouTube"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) void submit({ url: url.trim(), mode, quality, authorised });
      }}
    >
      <fieldset
        disabled={disabled}
        className="min-w-0 space-y-3 rounded-lg bg-ink-950 p-3"
      >
        <label className="block space-y-1">
          <span className="font-medium text-ink-100">YouTube URL</span>
          <input
            autoFocus
            required
            type="url"
            spellCheck={false}
            autoComplete="off"
            className={field}
            placeholder="Paste a link to one public video"
            value={url}
            onChange={(event) => {
              setUrl(event.target.value);
              setAuthorised(false);
            }}
          />
        </label>
        <div className="flex flex-wrap gap-2">
          <label className="flex-1 basis-40 space-y-1">
            <span>Import as</span>
            <select
              className={field}
              value={mode}
              onChange={(event) =>
                setMode(event.target.value as YouTubeImportRequest["mode"])
              }
            >
              <option value="video">Video with audio</option>
              <option value="silent">Silent video</option>
              <option value="audio">Audio only</option>
            </select>
          </label>
          {mode !== "audio" && (
            <label className="flex-1 basis-28 space-y-1">
              <span>Maximum quality</span>
              <select
                className={field}
                value={quality}
                onChange={(event) =>
                  setQuality(Number(event.target.value) as Quality)
                }
              >
                <option value="360">360p</option>
                <option value="720">720p</option>
                <option value="1080">1080p</option>
              </select>
            </label>
          )}
        </div>
        <p>
          Import saves a private copy. You’ll be asked before downloading 2 GiB
          or more, or if YouTube can’t report the size.
        </p>
        <label className="flex items-start gap-2 text-ink-200">
          <input
            type="checkbox"
            required
            className="mt-0.5 accent-ember-400"
            checked={authorised}
            onChange={(event) => setAuthorised(event.target.checked)}
          />
          I have permission for automated access, download and reuse.
        </label>
        <div className="flex items-center justify-between gap-2">
          <Button size="sm" variant="ghost" onClick={back}>
            Back to files
          </Button>
          <Button size="sm" type="submit" disabled={!ready}>
            <Download size={14} /> Import
          </Button>
        </div>
      </fieldset>
    </form>
  );
}
