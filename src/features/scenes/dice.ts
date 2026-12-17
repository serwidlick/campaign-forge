// Reject the short final bucket to give every face the same probability.
export function rollDice(count: number, sides: number) {
  if (
    !Number.isInteger(count) ||
    count < 1 ||
    count > 10 ||
    ![4, 6, 8, 10, 12, 20, 100].includes(sides)
  )
    throw new RangeError("Choose 1–10 standard dice.");
  const limit = 256 - (256 % sides);
  const rolls: number[] = [];
  const samples = new Uint8Array(count);
  while (rolls.length < count) {
    crypto.getRandomValues(samples);
    for (const n of samples) {
      if (n < limit) rolls.push(1 + (n % sides));
      if (rolls.length === count) break;
    }
  }
  return rolls;
}
