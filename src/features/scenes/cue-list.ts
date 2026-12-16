import type { ElementSummary } from "@/lib/types";
import type { Library, Scene } from "./model";
import { recordsOf, type Cue, type RecordOf } from "./records";

// readSession generates temporary IDs for old notes. Only persisted,
// unambiguous IDs are safe for links in a second file.
export function hasMissingBeatIds(session: ElementSummary) {
  return (
    Array.isArray(session.beats) &&
    session.beats.some(
      (beat) =>
        beat &&
        typeof beat === "object" &&
        !Array.isArray(beat) &&
        (beat.id == null || (typeof beat.id === "string" && !beat.id.trim())),
    )
  );
}

export function stableBeats(session?: ElementSummary) {
  const beats = Array.isArray(session?.beats) ? session.beats : [];
  const stored = beats.flatMap((raw: unknown) => {
    if (
      !raw ||
      typeof raw !== "object" ||
      !("id" in raw) ||
      typeof raw.id !== "string" ||
      !raw.id.trim()
    )
      return [];
    return [
      {
        id: raw.id,
        title:
          ("title" in raw &&
            typeof raw.title === "string" &&
            raw.title.trim()) ||
          "Untitled beat",
      },
    ];
  });
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const { id } of stored) {
    if (seen.has(id)) repeated.add(id);
    seen.add(id);
  }
  return stored.filter((b) => !repeated.has(b.id));
}

function linkedBeat(cue: Cue, sessions: ElementSummary[]) {
  const session = cue.sessionId
    ? sessions.find((s) => s.type === "session" && s.id === cue.sessionId)
    : undefined;
  const beat = cue.beatId
    ? stableBeats(session).find((b) => b.id === cue.beatId)
    : undefined;
  const missing =
    cue.sessionId && !session
      ? "Missing session"
      : cue.beatId && !beat
        ? "Missing beat"
        : undefined;
  return { session: session?.name, beat: beat?.title, missing };
}

export function cueList(
  scenes: Scene[],
  playlist?: RecordOf<"playlist">,
  sessions: ElementSummary[] = [],
) {
  const byId = new Map(scenes.map((s) => [s.id, s]));
  const cues: Cue[] = playlist
    ? playlist.data.cues
    : scenes.map((s) => ({ id: s.id, sceneId: s.id, note: "" }));
  return cues.map((cue) => {
    const scene = byId.get(cue.sceneId);
    const link = linkedBeat(cue, sessions);
    return {
      playlistId: playlist?.id ?? "",
      playlistRevision: playlist?.revision,
      cue,
      scene,
      missing: scene ? link.missing : "Missing scene",
      name: scene?.name ?? "Missing scene",
      session: link.session,
      beat: link.beat,
    };
  });
}

export type QueueEntry = ReturnType<typeof cueList>[number];

// Both opening a draft and quick presentation can wait on another save.
// Recheck the cue against the fresh library before using its destination.
export function cueStillAvailable(
  entry: QueueEntry,
  library: Library,
  elements: ElementSummary[],
) {
  if (!entry.playlistId) return true;
  const saved = recordsOf(library.records, "playlist").find(
    (p) => p.id === entry.playlistId,
  );
  if (!saved || saved.revision !== entry.playlistRevision) return false;
  const cue = saved.data.cues.find((c) => c.id === entry.cue.id);
  return (
    !!cue &&
    cue.sceneId === entry.cue.sceneId &&
    library.scenes.some((s) => s.id === cue.sceneId) &&
    !linkedBeat(cue, elements).missing
  );
}

export function moveCue(cues: Cue[], id: string, next: number) {
  const index = cues.findIndex((c) => c.id === id);
  if (index < 0 || next < 0 || next >= cues.length || index === next)
    return cues;
  const copy = [...cues];
  const [entry] = copy.splice(index, 1);
  copy.splice(next, 0, entry!);
  return copy;
}
