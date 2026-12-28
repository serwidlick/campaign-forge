/** The tables this phone has been asked for the code of. */
const KEY = "cf.codeAsked";
const MOST = 100;

interface Known {
  name: string;
  system: string | null;
}

/** How to know a table again on another evening: the campaign's name and
 *  system. Its id on the network is new whenever the GM starts the app, and
 *  its code whenever they host. */
const mark = ({ name, system }: Known) =>
  JSON.stringify([name, system || null]);

function marks(): string[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(kept)
      ? kept.filter((m): m is string => typeof m === "string")
      : [];
  } catch {
    return [];
  }
}

export function codeAsked(table: Known): boolean {
  return marks().includes(mark(table));
}

/** Once somebody sat down there, with the code or without. */
export function rememberCodeAsked(table: Known) {
  const now = mark(table);
  const others = marks().filter((m) => m !== now);
  try {
    localStorage.setItem(KEY, JSON.stringify([now, ...others].slice(0, MOST)));
  } catch {
    /* no storage: it asks again */
  }
}
