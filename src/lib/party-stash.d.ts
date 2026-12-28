import type {
  ClaimState,
  Coins,
  OwnClaim,
  SharedStashEntry,
} from "./stash-types";

type Amount = { qty?: number | null; coins?: Coins | null };

export function coinsText(coins: Coins): string;
export function amountText(amount: Amount): string;
export function leftText(
  entry: Pick<SharedStashEntry, "qty" | "coins" | "claimedBy">,
): string;
export function hasLeft(amount: Amount): boolean;
export function chosenAmount(
  entry: Amount,
  chosen: number | string | Record<string, number | string> | undefined,
): { qty: number } | { coins: Coins } | null;
export function evenShare(coins: Coins, people: number): Coins;
export function newClaimId(): string;
export class Claims {
  make<Details extends { character?: string; player?: string } & Amount>(
    entry: string,
    details: Details,
    send: (
      claim: { id: string; entry: string } & Details,
    ) => Promise<{ state: ClaimState }>,
  ): Promise<ClaimState>;
  note(
    claims: readonly { id: string; state: ClaimState }[],
  ): Map<string, ClaimState>;
}
export function outcomeText(state: ClaimState): string;
export function openClaims(entry: Pick<SharedStashEntry, "mine">): OwnClaim[];
