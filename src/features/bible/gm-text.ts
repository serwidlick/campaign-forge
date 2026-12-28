/**
 * Where text the GM did not type goes on a page: a note from the assistant,
 * or a section from a book import. It is the GM's own, so it must never land
 * in the part of the page players can read.
 *
 * The host decides what that part is, in
 * src-tauri/src/table/share/markdown.rs (`section`, and `is_players_heading`
 * for the five headings that open it). `isPlayerHeading` and
 * `playerSectionStatus` in features/player/player-model.ts mirror those
 * rules, and `placeInSource` checks that the text players get is the same
 * before and after. This file adds no reading of its own.
 */
import { published } from "@/features/map/fog-model";
import { playerSectionStatus } from "@/features/player/player-model";

import { placeInSource } from "./insert-block";

/** Why a page cannot take the text:
 *  - `whole`: it is shared without a players' section, so all of it is read;
 *  - `unclear`: it is shared, and which part players read cannot be told;
 *  - `note`: a player wrote it, and reads all of it. */
export type GmTextRefusal = "whole" | "unclear" | "note";

export type GmTextPlace = { body: string } | { refused: GmTextRefusal };

type Page = Record<string, unknown> & { body: string };

/** Whether any player can open this page. A broken audience list or a kind
 *  the host keeps to the GM still counts: asking once too often is safe. */
export function playersCanOpen(page: Record<string, unknown>): boolean {
  return page.shared === true || published(page);
}

function writtenByPlayer(page: Record<string, unknown>): boolean {
  return (
    page.type === "note" &&
    typeof page.author === "string" &&
    page.author.trim() !== ""
  );
}

/**
 * The page's body with the text added outside the players' section: above
 * its heading when that section runs to the end of the page, else at the end.
 * A page nobody else can open takes it at the end whatever it holds.
 */
export function addGmText(page: Page, text: string): GmTextPlace {
  if (writtenByPlayer(page)) return { refused: "note" };
  const block = text.trim();
  const open = playersCanOpen(page);
  const place = placeInSource(page.body, null, block, false);
  if (typeof place === "string") {
    if (open) return { refused: "unclear" };
    return { body: `${page.body.trimEnd()}\n\n${block}\n` };
  }
  if (open && playerSectionStatus(page.body) === "whole")
    return { refused: "whole" };
  return {
    body:
      page.body.slice(0, place.offset) +
      place.typed +
      page.body.slice(place.offset),
  };
}

/** The refusal in the GM's words, ready for a sentence on what to do. */
export function gmTextRefusal(name: string, refused: GmTextRefusal): string {
  switch (refused) {
    case "whole":
      return `Players can read all of “${name}”: it is shared and has no Players know section.`;
    case "unclear":
      return `“${name}” is shared, and its Players know heading does not make clear which part players read.`;
    case "note":
      return `“${name}” is a player’s note, and its writer reads all of it.`;
  }
}
