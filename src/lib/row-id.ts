// Preserve the eight hex digits used by existing campaign rows. LAN HTTP
// pages have getRandomValues even when randomUUID is unavailable.
export function rowId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(4));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}
