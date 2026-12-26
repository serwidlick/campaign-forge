/** The pure parts of the GM's party stash. Rust has the last word on all of
 *  it (src-tauri/src/storage/stash.rs). */
import { published } from "@/features/map/fog-model";
import { audienceOf } from "@/features/table/players-model";
import { amountText } from "@/lib/party-stash.js";
import type { ElementSummary } from "@/lib/types";
import type {
  Coins,
  StashClaim,
  StashEntry,
  StashFields,
  StashView,
} from "@/lib/stash-types";

/** An entry as typed into the form. */
export interface EntryDraft {
  coin: boolean;
  item: string;
  name: string;
  qty: string;
  /** By the coin's name, as typed. */
  coins: Record<string, string>;
  weight: string;
  notes: string;
  gmNotes: string;
}

export const NEW_ENTRY: EntryDraft = {
  coin: false,
  item: "",
  name: "",
  qty: "1",
  coins: {},
  weight: "",
  notes: "",
  gmNotes: "",
};

export function draftOf(entry: StashEntry): EntryDraft {
  return {
    coin: entry.coins !== null,
    item: entry.item ?? "",
    name: entry.name ?? "",
    qty: String(entry.qty ?? 1),
    coins: Object.fromEntries(
      Object.entries(entry.coins ?? {}).map(([unit, n]) => [unit, String(n)]),
    ),
    weight: entry.weight,
    notes: entry.notes,
    gmNotes: entry.gmNotes,
  };
}

const whole = (text: string) => {
  const trimmed = text.trim();
  return /^\d+$/.test(trimmed) ? Number(trimmed) : null;
};

/** What the form says, or why it can't be saved. */
export function fieldsOf(draft: EntryDraft): StashFields | string {
  const shared = {
    name: draft.name.trim() || null,
    weight: draft.weight.trim(),
    notes: draft.notes,
    gmNotes: draft.gmNotes,
  };
  if (draft.coin) {
    const coins: Coins = {};
    for (const [unit, text] of Object.entries(draft.coins)) {
      if (!text.trim()) continue;
      const amount = whole(text);
      if (amount === null) return `${unit} has to be a whole number.`;
      if (amount > 0) coins[unit] = amount;
    }
    if (!Object.keys(coins).length) return "Say how many coins there are.";
    return { ...shared, item: null, qty: null, coins };
  }
  const qty = whole(draft.qty);
  if (!qty) return "The quantity has to be a whole number of at least 1.";
  if (!draft.item && !shared.name) return "Choose an Item page or type a name.";
  return { ...shared, item: draft.item || null, qty, coins: null };
}

const alike = (a: unknown, b: unknown) => {
  const plain = (v: unknown) =>
    v && typeof v === "object"
      ? JSON.stringify(Object.entries(v).sort())
      : (v ?? "");
  return plain(a) === plain(b);
};

/** The fields an edit changes, with what each one was when it began. */
export function changesTo(entry: StashEntry, next: StashFields) {
  const expected: StashFields = {};
  const fields: StashFields = {};
  for (const key of Object.keys(next) as (keyof StashFields)[]) {
    if (alike(entry[key], next[key])) continue;
    Object.assign(expected, { [key]: entry[key] });
    Object.assign(fields, { [key]: next[key] });
  }
  return Object.keys(fields).length ? { expected, fields } : null;
}

/** What deleting an entry expects to find: exactly what is on screen. */
export function shownFields(entry: StashEntry): StashFields {
  const { state, item, name, qty, coins, weight, notes, gmNotes } = entry;
  return { state, item, name, qty, coins, weight, notes, gmNotes };
}

/** What players will call an entry, as `public_name` in Rust decides it. */
export function publicName(
  draft: Pick<EntryDraft, "coin" | "item" | "name">,
  pages: readonly ElementSummary[],
): string {
  if (draft.name.trim()) return draft.name.trim();
  if (draft.coin) return "Coins";
  const page = pages.find((p) => p.id === draft.item);
  return page?.type === "item" &&
    published(page) &&
    audienceOf(page)?.length === 0
    ? page.name
    : "Unidentified item";
}

/** What the GM calls an entry: never shown to players. */
export function gmName(
  entry: StashEntry,
  pages: readonly { id: string; name: string }[],
): string {
  const page = pages.find((p) => p.id === entry.item)?.name;
  if (entry.name && page && page !== entry.name)
    return `${entry.name} (${page})`;
  return entry.name ?? page ?? entry.publicName;
}

/** Coins that a D&D 5e sheet has no place for. */
export function foreignCoins(coins: Coins | null): string[] {
  return Object.keys(coins ?? {}).filter(
    (unit) => !["cp", "sp", "ep", "gp", "pp"].includes(unit),
  );
}

/** "crowns, credits" as a list of names. */
export function unitsIn(text: string): string[] {
  const names = text.split(",").map((name) => name.trim());
  return [...new Set(names.filter(Boolean))];
}

/** Who has something, or asked for it, in the GM's words. */
export function claimText(claim: StashClaim, character: string | null) {
  const amount = amountText({ qty: claim.qty, coins: claim.coins });
  const who = claim.byName || "Nobody’s character";
  if (claim.character === null)
    return claim.state === "asked"
      ? `${who} asks for ${amount}`
      : `${amount}, held by ${who}`;
  const place = character ?? "a missing character";
  if (claim.state === "asked") return `${who} asks for ${amount} for ${place}`;
  return claim.given
    ? `${amount}, given to ${place}`
    : `${amount}, taken by ${who} for ${place}`;
}

export function claimsOf(view: StashView) {
  return {
    asked: view.claims.filter((c) => c.state === "asked"),
    interrupted: view.claims.filter(
      (c) => c.state === "writing" || c.state === "returning",
    ),
    done: view.claims.filter((c) => c.state === "done"),
  };
}

/** The Item page a row on a character's sheet came from. */
export function itemOfRow(
  view: Pick<StashView, "claims" | "entries"> | null,
  character: string,
  row: string,
): string | null {
  const claim = view?.claims.find(
    (c) => c.state === "done" && c.character === character && c.row === row,
  );
  return view?.entries.find((e) => e.id === claim?.entry)?.item ?? null;
}
