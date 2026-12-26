// The party stash as a player uses it, shared by the app and the phone page.
// Pure: what to show for an entry and what to send. The host decides the rest.

const COINS = ["pp", "gp", "ep", "sp", "cp"];

/** "20 gp, 5 sp": the known coins from high to low, then any others. */
export function coinsText(coins) {
  const names = [
    ...COINS.filter((unit) => coins?.[unit]),
    ...Object.keys(coins ?? {}).filter((unit) => !COINS.includes(unit)),
  ];
  return names
    .filter((unit) => coins[unit] > 0)
    .map((unit) => `${coins[unit]} ${unit}`)
    .join(", ");
}

export function amountText({ qty, coins }) {
  return coins ? coinsText(coins) || "no coins" : String(qty ?? 0);
}

/** What is left of an entry, in words. */
export function leftText(entry) {
  if (!hasLeft(entry))
    return entry.claimedBy?.length ? "Already claimed" : "None left";
  return entry.coins ? coinsText(entry.coins) : `${entry.qty} left`;
}

export function hasLeft({ qty, coins }) {
  return coins ? Object.values(coins).some((n) => n > 0) : (qty ?? 0) > 0;
}

/**
 * A chosen amount within what is left, or null when it is nothing. `chosen`
 * is a number, or numbers by coin.
 */
export function chosenAmount(entry, chosen) {
  const whole = (value, most) =>
    Math.max(0, Math.min(most, Math.floor(Number(value)) || 0));
  if (!entry.coins) {
    const qty = whole(chosen, entry.qty ?? 0);
    return qty > 0 ? { qty } : null;
  }
  const coins = {};
  for (const [unit, most] of Object.entries(entry.coins)) {
    const amount = whole(chosen?.[unit], most);
    if (amount > 0) coins[unit] = amount;
  }
  return Object.keys(coins).length ? { coins } : null;
}

/** What each of `people` gets of the coins. The rest stays where it is. */
export function evenShare(coins, people) {
  const share = {};
  if (people < 1) return share;
  for (const [unit, amount] of Object.entries(coins)) {
    const each = Math.floor(amount / people);
    if (each > 0) share[unit] = each;
  }
  return share;
}

/** A UUID. `randomUUID` is missing on a plain http page, as at a LAN table. */
export function newClaimId() {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0"));
  return [4, 2, 2, 2, 6]
    .map((length) => hex.splice(0, length).join(""))
    .join("-");
}

/**
 * Sends claims so that a lost answer never counts twice.
 *
 * Without an answer nobody knows whether the host has a claim. Asking for the
 * same thing again therefore sends the same ID, which the host carries out
 * only once. A claim that shows up in a later copy of the stash is answered
 * too, so that the next one is a new claim.
 */
export class Claims {
  #open = new Map();

  /** Resolves to the claim's state. `send` gets the whole request. */
  async make(entry, details, send) {
    const { coins, ...rest } = details;
    const key = JSON.stringify([
      entry,
      Object.entries(rest).sort(),
      Object.entries(coins ?? {}).sort(),
    ]);
    if (!this.#open.has(key)) this.#open.set(key, { id: newClaimId(), entry });
    const claim = this.#open.get(key);
    const settled = () => {
      if (this.#open.get(key) === claim) this.#open.delete(key);
    };
    try {
      const { state } = await send({ id: claim.id, entry, ...details });
      settled();
      return state;
    } catch (error) {
      if (!claim.state) throw error;
      settled();
      return claim.state;
    }
  }

  /**
   * Takes the claims the host lists (`{id, state}`). Returns the state of each
   * one still waiting for its answer, by entry.
   */
  note(claims) {
    const found = new Map();
    for (const [key, claim] of this.#open) {
      const state = claims.find(({ id }) => id === claim.id)?.state;
      // Being written: how it ends is not known yet.
      if (!state || state === "writing") continue;
      claim.state = state;
      found.set(claim.entry, state);
      this.#open.delete(key);
    }
    return found;
  }
}

/** What became of a claim, for the player who made it. */
export function outcomeText(state) {
  switch (state) {
    case "done":
      return "Yours";
    case "asked":
      return "Waiting for the GM";
    case "refused":
      return "The GM said no";
    case "returned":
      return "Put back";
    default:
      return "The GM needs to look at this";
  }
}

/** The player's own claims worth listing: what they have or asked for, and
 *  a refusal until they claim again. */
export function openClaims(entry) {
  const mine = entry.mine ?? [];
  return mine.filter(
    ({ state }, i) =>
      state !== "returned" && (state !== "refused" || i === mine.length - 1),
  );
}
