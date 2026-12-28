import {
  encounterSummary,
  readEncounter,
} from "@/features/encounters/encounter-model";
import {
  formatIsoDate,
  readJournal,
  scopeLabel,
} from "@/features/journal/journal-model";
import {
  displayName,
  readArc,
  readSession,
} from "@/features/sessions/session-model";
import { readSheet5e, sheetSummary } from "@/features/templates/dnd5e-model";
import {
  compareDates,
  formatWorldDate,
  readWorldDate,
  type Calendar,
} from "@/features/timeline/calendar-model";
import {
  characterRoleOf,
  roleById,
  type Element,
  type ElementSummary,
  type PlayerName,
} from "@/lib/types";

import {
  noteAuthorLabel,
  ownerLabel,
  ownsCharacter,
  type PlayerSource,
} from "./player-model";
import { kindForPlayers } from "./player-views";

/**
 * The line under a name in the list. A character with a sheet shows what
 * it is ("Level 3 Half-elf Bard (College of Lore)"), so a change the GM
 * makes to the sheet is visible without opening it, and whose it is when
 * another player plays it; anything else shows its kind. Tags follow either.
 */
export function rowSubtitle(e: ElementSummary, source: PlayerSource): string {
  const sheet = e.type === "character" ? readSheet5e(e.sheet) : null;
  const what =
    sheet && (sheet.class || sheet.species)
      ? sheetSummary(sheet)
      : kindForPlayers(e.type).label;
  const parts = [what];
  if (sheet?.owner && characterRoleOf(e) === "pc") {
    parts.push(
      ownsCharacter(e, source.playerName, source.playerId)
        ? "yours"
        : ownerLabel(sheet.owner, source.players ?? []),
    );
  }
  if (e.tags.length > 0) parts.push(e.tags.join(", "));
  return parts.join(" · ");
}

export interface Detail {
  label: string;
  value: string;
  link?: string;
}

/** Kind-specific facts worth a line under the title. */
export function detailsFor(
  element: Element,
  byId: Map<string, ElementSummary>,
  calendar: Calendar,
  players: PlayerName[],
): Detail[] {
  const out: Detail[] = [];
  switch (element.type) {
    case "session": {
      const s = readSession(element);
      if (s.number !== null) {
        out.push({ label: "Session", value: String(s.number) });
      }
      if (s.date) out.push({ label: "Played", value: formatIsoDate(s.date) });
      out.push({ label: "Status", value: s.status });
      const arc = s.arc ? byId.get(s.arc) : undefined;
      if (arc) out.push({ label: "Arc", value: arc.name, link: arc.id });
      const world = readWorldDate(element.worldDate);
      if (world) {
        out.push({
          label: "In-world",
          value: formatWorldDate(calendar, world),
        });
      }
      break;
    }
    case "arc":
      out.push({ label: "Status", value: readArc(element).status });
      break;
    case "secret": {
      const session = byId.get(String(element.learnedIn));
      if (session?.type === "session")
        out.push({
          label: "Learned in",
          value: displayName(session),
          link: session.id,
        });
      break;
    }
    case "note": {
      const by = noteAuthorLabel(element, players);
      if (by) out.push({ label: "By", value: by });
      break;
    }
    case "encounter":
      out.push({
        label: "Status",
        value: encounterSummary(readEncounter(element)),
      });
      break;
    case "character": {
      out.push({
        label: "Role",
        value: roleById(characterRoleOf(element)).label,
      });
      const sheet = readSheet5e(element.sheet);
      if (!sheet) break;
      if (sheet.owner) {
        out.push({
          label: "Played by",
          value: ownerLabel(sheet.owner, players),
        });
      }
      const summary = sheetSummary(sheet);
      if (summary) out.push({ label: "Sheet", value: summary });
      if (sheet.ac !== null) out.push({ label: "AC", value: String(sheet.ac) });
      if (sheet.hp.max !== null) {
        out.push({
          label: "HP",
          value:
            sheet.hp.current !== null
              ? `${sheet.hp.current} / ${sheet.hp.max}`
              : `— / ${sheet.hp.max}`,
        });
      }
      break;
    }
    case "event": {
      const when = readWorldDate(element.when);
      const until = readWorldDate(element.until);
      if (when)
        out.push({ label: "When", value: formatWorldDate(calendar, when) });
      if (when && until && compareDates(calendar, until, when) > 0) {
        out.push({ label: "Until", value: formatWorldDate(calendar, until) });
      }
      break;
    }
    case "journal": {
      const j = readJournal(element);
      if (j.date) out.push({ label: "Written", value: formatIsoDate(j.date) });
      if (j.worldDate) {
        out.push({
          label: "In-world",
          value: formatWorldDate(calendar, j.worldDate),
        });
      }
      if (j.scope.type !== "campaign") {
        out.push({
          label: "About",
          value: scopeLabel(j.scope, Array.from(byId.values())),
          link: byId.has(j.scope.id) ? j.scope.id : undefined,
        });
      }
      break;
    }
    default:
      break;
  }
  return out;
}
