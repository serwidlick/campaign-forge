import { portraitOf } from "@/features/images/portrait-model";
import type { ElementSummary } from "@/lib/types";

const copies = new WeakMap<ElementSummary, number>();
let made = 0;

/** Which copy of a page from the host this is. */
function copyOf(e: ElementSummary): number {
  let n = copies.get(e);
  if (n === undefined) copies.set(e, (n = ++made));
  return n;
}

/**
 * What the pictures a player may load depend on: which pages are shared, the
 * pictures they name, and for a map every change to it, since what its fog
 * hides can change while its picture keeps its path. While this stays the
 * same, pictures already loaded can stay up; a hit point changing hands must
 * not blank the map someone is looking at. Every new list from the host
 * brings new copies of the maps, so a reconnect always loads them again.
 */
export function pictureKey(elements: readonly ElementSummary[]): string {
  return JSON.stringify(
    elements.map((e) => [
      e.id,
      portraitOf(e),
      e.type === "map" || e.type === "document" || e.type === "encounter"
        ? copyOf(e)
        : 0,
    ]),
  );
}
