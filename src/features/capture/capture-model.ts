import { byDateDesc } from "@/features/journal/journal-model";
import { readSession } from "@/features/sessions/session-model";
import { THEORY_KIND } from "@/features/theories/theory-model";
import type {
  Capture,
  CaptureReaders,
  CaptureRef,
  ElementSummary,
} from "@/lib/types";

/** Pure rules for quick capture: what a line is, and how a failure reads. */

export const CAPTURE_LIMIT = 2000;

/** A line the host has not confirmed. It lives in this window's memory only. */
export interface UnsentLine {
  id: string;
  /** When Enter was pressed, RFC 3339 with this device's offset. */
  time: string;
  text: string;
  /** Set when the host refused this line itself, not the connection. */
  refused?: string;
}

/** Everything unsent for one campaign, whether or not it is still open. */
export interface UnsentQueue {
  campaignId: string;
  campaignName: string;
  lines: UnsentLine[];
  /** Typed into the box but not entered yet. */
  draft: string;
}

/** Pasted text on one line. The spaces around a break collapse into one. */
export function oneLine(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[ \t]*[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ");
}

/** Characters as the host counts them, so an emoji is one, not two. */
export function lengthOf(text: string): number {
  return [...text].length;
}

/** This device's clock and offset: 2026-12-24T20:14:32+01:00. */
export function localStamp(at: Date): string {
  const two = (n: number) => String(n).padStart(2, "0");
  const offset = -at.getTimezoneOffset();
  const ahead = Math.abs(offset);
  return (
    `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}` +
    `T${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}` +
    `${offset < 0 ? "-" : "+"}${two(Math.floor(ahead / 60))}:${two(ahead % 60)}`
  );
}

/**
 * What a failed write means for the lines still waiting:
 * - `retry`: nobody can say whether it arrived. Sending it again is safe.
 * - `stopped`: this window may no longer write to that campaign.
 * - `outdated`: the host is too old to know the command.
 * - `taken`: another line has this ID, so this one needs a new one.
 * - `refused`: this line will never be accepted; the next one might be.
 */
export type Failure = "retry" | "stopped" | "outdated" | "taken" | "refused";

export function failureOf(message: string): Failure {
  if (message.includes("no such command over the table")) return "outdated";
  if (message.includes("that capture ID is already used")) return "taken";
  if (
    message.includes("TABLE_UNAUTHORIZED") ||
    message.includes("TABLE_CLOSED") ||
    message.includes("the GM has not made this player a GM") ||
    message.includes("the open campaign changed") ||
    message.includes("no campaign is open")
  )
    return "stopped";
  if (/a captured line (needs|can hold)|a capture ID is/.test(message))
    return "refused";
  return "retry";
}

/** A host's error without the prefix that only helps a developer. */
export function plainError(message: string): string {
  return message.replace(/^invalid input: /, "");
}

/** What would be lost from a queue, one line each, ready to paste. */
export function unsentText(queue: UnsentQueue): string {
  const lines = queue.lines.map(
    (l) => `${l.time.slice(0, 10)} ${l.time.slice(11, 16)} ${l.text}`,
  );
  if (queue.draft.trim()) lines.push(queue.draft.trim());
  return lines.join("\n");
}

export function unsentCount(queue: UnsentQueue | undefined): number {
  if (!queue) return 0;
  return queue.lines.length + (queue.draft.trim() ? 1 : 0);
}

export function plural(count: number, one: string, many = one + "s"): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * Before leaving a campaign with something unsent. Lines are sent when it is
 * open again. A line without its Enter only goes back into the box.
 */
export function leaveText(queue: UnsentQueue, remote: boolean): string {
  const count = queue.lines.length;
  const typing = !!queue.draft.trim();
  const again = remote
    ? "rejoin this campaign as a GM"
    : "open this campaign again";
  if (!count)
    return (
      "The line you were typing is not saved. This window keeps it until it " +
      `closes, and it is back in the box if you ${again}. Leave now?`
    );
  const lines = plural(count, "captured line is", "captured lines are");
  if (typing)
    return (
      `${lines} not saved, and nor is the line you were typing. This window ` +
      `keeps them until it closes. If you ${again}, it saves the captured ` +
      `${count === 1 ? "line" : "lines"} and puts the other back in the box. Leave now?`
    );
  const them = count === 1 ? "it" : "them";
  return (
    `${lines} not saved. This window keeps ${them} until it closes, and saves ` +
    `${them} only if you ${again}. Leave now?`
  );
}

/** What a window still holds for a campaign that is no longer open in it. */
export function leftoverText(queue: UnsentQueue): string {
  const count = queue.lines.length;
  const typing = !!queue.draft.trim();
  const from = queue.campaignName;
  if (!count)
    return `A half-typed line from ${from} is not saved. Open that campaign as a GM to finish it.`;
  return (
    `${plural(count, "captured line")}${typing ? " and one half-typed" : ""} from ${from} not saved. ` +
    `Open that campaign as a GM to save ${count === 1 ? "it" : "them"}${typing ? " and finish the other" : ""}.`
  );
}

export function lineKey(line: { date: string; id: string }): string {
  return `${line.date}/${line.id}`;
}

export function refOf({ date, id, text }: Capture): CaptureRef {
  return { date, id, text };
}

export function byDate(lines: Capture[]): { date: string; lines: Capture[] }[] {
  const out: { date: string; lines: Capture[] }[] = [];
  for (const line of lines) {
    const last = out[out.length - 1];
    if (last?.date === line.date) last.lines.push(line);
    else out.push({ date: line.date, lines: [line] });
  }
  return out;
}

/** The session played on a day, if one says so. */
export function sessionOn(
  elements: ElementSummary[],
  date: string | undefined,
): ElementSummary | undefined {
  return elements.find(
    (e) => e.type === "session" && !!date && readSession(e).date === date,
  );
}

/** Pages to sort into: that day's session first, then the latest edited. */
export function pageChoices(
  elements: ElementSummary[],
  query: string,
  date: string | undefined,
  limit = 8,
): ElementSummary[] {
  const words = query.trim().toLowerCase();
  const first = sessionOn(elements, date);
  return elements
    .filter(
      (e) =>
        // The theory board is the players' own; the GM only reads it.
        e.type !== THEORY_KIND &&
        (!words || e.name.toLowerCase().includes(words)),
    )
    .sort(
      (a, b) =>
        Number(b === first) - Number(a === first) ||
        Number(b.name.toLowerCase().startsWith(words)) -
          Number(a.name.toLowerCase().startsWith(words)) ||
        b.updatedAt.localeCompare(a.updatedAt),
    )
    .slice(0, limit);
}

export function sessionChoices(elements: ElementSummary[]): ElementSummary[] {
  return elements.filter((e) => e.type === "session").sort(byDateDesc);
}

/** Who reads a page, in a sentence the GM can answer. */
export function readersText(readers: CaptureReaders): string {
  const who = readers.everyone
    ? "Every player at the table"
    : readers.players.join(", ");
  return `${who} can read this whole page, so they will see what you add.`;
}
