import { formatBytes } from "@/features/documents/document-model";
import { clock, hasUsableCut } from "./media-model";
import type { Clip, Cut, Media } from "./model";

export type Source = Clip | Media;
export type MediaKind = "Pictures" | "Audio" | "Video";
export const mediaKinds: MediaKind[] = ["Pictures", "Audio", "Video"];
const singular = { Pictures: "Picture", Audio: "Audio", Video: "Video" };

export function isClip(source: Source): source is Clip {
  return "extension" in source;
}

export function mediaKind(source: Source): MediaKind {
  if (!isClip(source)) return "Pictures";
  return source.extension === "mp4" ? "Video" : "Audio";
}

/** Whole seconds for reading. Trim fields and copy ranges keep milliseconds. */
export function length(ms: number) {
  return clock(Math.round(ms / 1000) * 1000);
}

/** The second line of a row: "Audio · 0:06 · 96 KB". */
export function mediaDetail(source: Source) {
  const parts: string[] = [singular[mediaKind(source)]];
  if (isClip(source)) {
    parts.push(length(source.durationMs));
    if (source.status !== "missing") parts.push(formatBytes(source.size));
  } else if (source.size !== undefined) parts.push(formatBytes(source.size));
  return parts.join(" · ");
}

/** Ready and available take a filled dot; private and to-do a ring. */
export type Tone = "ready" | "private" | "prepare" | "warning";

export interface MediaState {
  label: string;
  tone: Tone;
}

// `video` is set when a picker needs a recording (false) or a video (true).
export function mediaState(source: Source, video?: boolean): MediaState {
  if (!isClip(source)) {
    if (!source.approved) return { label: "Private", tone: "private" };
    return video == null
      ? { label: "Available", tone: "ready" }
      : { label: "Picture", tone: "private" };
  }
  if (source.status !== "ready")
    return {
      label: source.status === "missing" ? "Missing" : "Changed",
      tone: "warning",
    };
  if (hasUsableCut(source, video)) return { label: "Ready", tone: "ready" };
  if (video != null && hasUsableCut(source))
    return { label: video ? "Audio only" : "No sound", tone: "private" };
  if (!source.cuts?.some((cut) => cut.status === "ready"))
    return { label: "Needs preparing", tone: "prepare" };
  return { label: "Private", tone: "private" };
}

export function copyState(clip: Clip, cut: Cut): MediaState {
  if (clip.status !== "ready")
    return { label: "Original " + clip.status, tone: "warning" };
  if (cut.status === "settingsChanged")
    return { label: "Settings changed", tone: "warning" };
  if (cut.status !== "ready")
    return {
      label: cut.status === "missing" ? "Missing" : "Changed",
      tone: "warning",
    };
  return cut.approved
    ? { label: "Ready for scenes", tone: "ready" }
    : { label: "Private", tone: "private" };
}

export const stateFilters = {
  any: "Any state",
  ready: "Ready or available",
  private: "Private",
  prepare: "Needs preparing",
  warning: "Missing or changed",
} as const;
export type StateFilter = keyof typeof stateFilters;

export function matchesState(state: MediaState, filter: StateFilter) {
  return filter === "any" || state.tone === filter;
}

/** What this campaign's media takes on disk, excluding missing files. */
export function campaignBytes(media: Media[], clips: Clip[]) {
  const present = (n: { status: string; size: number }) =>
    n.status === "missing" ? 0 : n.size;
  return (
    media.reduce((n, m) => n + (m.size ?? 0), 0) +
    clips.reduce(
      (n, c) =>
        n + present(c) + (c.cuts ?? []).reduce((s, cut) => s + present(cut), 0),
      0,
    )
  );
}

export function copiesBytes(clip: Clip) {
  return (clip.cuts ?? []).reduce(
    (n, cut) => n + (cut.status === "missing" ? 0 : cut.size),
    0,
  );
}
