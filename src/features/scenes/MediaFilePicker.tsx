import { FileImage, Film, Music2, Search } from "lucide-react";
import { useRef, useState } from "react";
import { hasUsableCut } from "./media-model";
import { searchByName, type Clip, type Media } from "./model";
import { choice, field } from "./scene-style";

type Source = Clip | Media;
const types = { Pictures: FileImage, Audio: Music2, Video: Film };

function fileType(source: Source) {
  if (!("extension" in source)) return "Pictures";
  return source.extension === "mp4" ? "Video" : "Audio";
}

function status(source: Source, video?: boolean) {
  if (!("extension" in source))
    return source.approved
      ? video == null
        ? "Available"
        : "Picture"
      : "Private";
  if (source.status !== "ready")
    return source.status === "missing" ? "Missing" : "Changed";
  if (hasUsableCut(source, video)) return "Ready for scenes";
  if (video != null && hasUsableCut(source))
    return video ? "Audio only" : "No sound";
  return "Private";
}

export function MediaFilePicker({
  files,
  selected,
  manage,
  video,
  select,
}: {
  files: Source[];
  selected?: string;
  manage: boolean;
  video?: boolean;
  select: (id: string) => void;
}) {
  const [browsing, setBrowsing] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"All" | keyof typeof types>("All");
  const find = useRef<HTMLButtonElement>(null);
  const categories = new Set(files.map(fileType));
  // A delete or refresh can remove the last file of the selected type.
  // Never filter by an option the GM can no longer see.
  const kind = filter !== "All" && categories.has(filter) ? filter : "All";
  const matches = browsing
    ? searchByName(files, query).filter(
        (file) => kind === "All" || fileType(file) === kind,
      )
    : [];

  function close() {
    setBrowsing(false);
    setQuery("");
    setFilter("All");
    find.current?.focus();
  }

  function choose(id: string) {
    if (browsing) close();
    if (id !== selected) select(id);
  }

  return (
    <div className="min-w-0 space-y-2">
      <div className="flex gap-2">
        <select
          aria-label={manage ? "Media file" : "Picture"}
          value={selected ?? ""}
          className={field}
          onChange={(event) => choose(event.target.value)}
        >
          {!selected && (
            <option value="">
              {manage ? "Choose a file" : "Choose a picture"}
            </option>
          )}
          {files.map((file) => (
            <option key={file.id} value={file.id}>
              {file.name} · {status(file, video)}
            </option>
          ))}
        </select>
        {(browsing || files.length > 1) && (
          <button
            ref={find}
            type="button"
            className={choice + " border border-ink-700"}
            aria-expanded={browsing}
            onClick={() => (browsing ? close() : setBrowsing(true))}
          >
            <Search size={14} /> Find
          </button>
        )}
      </div>
      {browsing && (
        <div
          className="space-y-2 rounded-md border border-ink-700 p-2"
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              close();
            }
          }}
        >
          <input
            autoFocus
            type="search"
            className={field}
            value={query}
            aria-label="Search by filename"
            placeholder="Search by filename"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                matches.length === 1 &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault();
                choose(matches[0]!.id);
              }
            }}
          />
          {categories.size > 1 && (
            <div className="flex flex-wrap gap-1">
              {(["All", ...categories] as const).map((category) => (
                <button
                  type="button"
                  key={category}
                  aria-pressed={kind === category}
                  className={choice}
                  onClick={() => setFilter(category)}
                >
                  {category}
                </button>
              ))}
            </div>
          )}
          <div className="max-h-36 overflow-auto text-xs">
            {matches.map((file) => {
              const Icon = types[fileType(file)];
              return (
                <button
                  type="button"
                  key={file.id}
                  className={choice + " w-full text-left"}
                  aria-pressed={selected === file.id}
                  onClick={() => choose(file.id)}
                >
                  <Icon size={14} className="shrink-0" />
                  <span className="truncate" title={file.name}>
                    {file.name}
                  </span>
                  <span className="ml-auto shrink-0 text-ink-300">
                    {status(file, video)}
                  </span>
                </button>
              );
            })}
            {!matches.length && (
              <p role="status" className="p-2 text-ink-300">
                No matching files
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
