/**
 * Every way one page points at another by id. Scenes point at pages too, but
 * they are not in the element list; see `storage.listScenePages`.
 */
import { readRelations } from "@/features/bible/relation-model";
import { readEncounter } from "@/features/encounters/encounter-model";
import { readJournal } from "@/features/journal/journal-model";
import { mapLinks } from "@/features/map/map-model";
import { isSecret, readSecret } from "@/features/secrets/secret-model";
import { readSession } from "@/features/sessions/session-model";
import type { ElementSummary } from "@/lib/types";

/** Ids are UUIDs, and a file edited by hand may hold one in capitals. */
export function idKey(id: string): string {
  return id.toLowerCase();
}

/**
 * The pages one page refers to, as `idKey`s: links in its body, a session's
 * arc and encounters, a journal entry's scope, an encounter's combatants and
 * map, what a map's pins and territories stand for, the pages its relations
 * name, and where a secret can be learned. It may name itself, or pages that
 * are gone.
 */
export function referencesOf(page: ElementSummary): Set<string> {
  const ids: (string | null | undefined)[] = [
    ...page.links,
    ...readRelations(page).rows.map((row) => row.element),
  ];
  if (isSecret(page)) {
    const { sources, learned } = readSecret(page);
    ids.push(
      ...sources.map((s) => s.element),
      ...learned.map((l) => l.session),
    );
  }
  if (page.type === "session") {
    const { arc, beats } = readSession(page);
    ids.push(arc, ...beats.map((b) => b.encounterId));
  } else if (page.type === "journal") {
    const { scope } = readJournal(page);
    if (scope.type !== "campaign") ids.push(scope.id);
  } else if (page.type === "encounter") {
    const { combatants, battle } = readEncounter(page);
    ids.push(battle?.map, ...combatants.map((c) => c.element));
  } else if (page.type === "map") {
    ids.push(...mapLinks(page));
  }
  return new Set(ids.filter((id) => typeof id === "string").map(idKey));
}
