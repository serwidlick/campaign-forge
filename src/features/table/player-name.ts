/** Where this device keeps the name it last sat down with. */
export const NAME_KEY = "cf.playerName";

/** The name this device last sat down with, or "" (no storage is fine). */
export function rememberedName(): string {
  try {
    return localStorage.getItem(NAME_KEY) ?? "";
  } catch {
    return "";
  }
}
