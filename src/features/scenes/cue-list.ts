import type { ElementSummary } from "@/lib/types";
import type { Scene } from "./model";
import type { Cue, RecordOf } from "./records";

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
    const session = sessions.find(
      (s) => s.type === "session" && s.id === cue.sessionId,
    );
    const beat = stableBeats(session).find((b) => b.id === cue.beatId);
    const missing = !scene
      ? "Missing scene"
      : cue.sessionId && !session
        ? "Missing session"
        : cue.beatId && !beat
          ? "Missing beat"
          : undefined;
    return {
      cue,
      scene,
      missing,
      name: scene?.name ?? "Missing scene",
      session: session?.name,
      beat: beat?.title,
    };
  });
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
