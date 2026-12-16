import { field } from "./scene-style";
import type { useQueueData } from "./use-queue-data";

// Keep an unavailable selection visible. Otherwise the native select displays
// Play order even though the queue is still looking for a missing playlist.
export function PlaylistSelect({
  data: { active, missing, playlist, playlists },
  label,
  disabled,
  onChange,
  className = field,
}: {
  data: Pick<
    ReturnType<typeof useQueueData>,
    "active" | "missing" | "playlist" | "playlists"
  >;
  label: string;
  disabled: boolean;
  onChange: (id: string) => void;
  className?: string;
}) {
  return (
    <select
      aria-label={label}
      title={missing ? "Missing playlist" : (playlist?.name ?? "Play order")}
      className={className}
      disabled={disabled}
      value={active}
      onChange={(event) => onChange(event.target.value)}
    >
      <option value="">Play order</option>
      {missing && (
        <option value={active} disabled>
          Missing playlist
        </option>
      )}
      {playlists.map((item) => (
        <option key={item.id} value={item.id}>
          {item.name}
        </option>
      ))}
    </select>
  );
}
