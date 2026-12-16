// randomUUID is unavailable over LAN HTTP. Generate a UUID v4 on either origin.
export function itemId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 15) | 64;
  bytes[8] = (bytes[8]! & 63) | 128;
  return Array.from(
    bytes,
    (byte, index) =>
      ([4, 6, 8, 10].includes(index) ? "-" : "") +
      byte.toString(16).padStart(2, "0"),
  ).join("");
}
