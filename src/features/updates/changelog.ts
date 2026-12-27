/** One version of `CHANGELOG.md`, split by who its notes are for. */
export interface Release {
  version: string;
  /** As written in the heading, `2026-12-18`. Absent until it is released. */
  date: string | null;
  /** Markdown for the people who use the app. */
  users: string;
  /** Markdown under "For developers", empty when there is none. */
  developers: string;
}

const DEVELOPERS = /^### For developers[ \t]*$/m;

function release(version: string, date: string | null, text: string): Release {
  const [users = "", developers = ""] = text.split(DEVELOPERS);
  return {
    version,
    date,
    users: users.trim(),
    developers: developers.trim(),
  };
}

/** Every version in the changelog, newest first. "Unreleased" is left out. */
export function parseChangelog(text: string): Release[] {
  const [, ...sections] = text.replace(/\r\n/g, "\n").split(/^## /m);
  return sections.flatMap((section) => {
    const end = section.indexOf("\n");
    const heading = end < 0 ? section : section.slice(0, end);
    const match = /^(\d+\.\d+\.\d+)(?: - (\d{4}-\d{2}-\d{2}))?\s*$/.exec(
      heading,
    );
    if (!match?.[1]) return [];
    return [release(match[1], match[2] ?? null, section.slice(heading.length))];
  });
}

/**
 * The notes that come with an update. They open with a plain line for the
 * strip in older versions, which shows only that, before the first heading.
 */
export function parseUpdateNotes(version: string, notes: string): Release {
  const text = notes.replace(/\r\n/g, "\n");
  const start = text.search(/^### /m);
  return release(version, null, start < 0 ? text : text.slice(start));
}

/** The changelog with an update's notes on top, listing each version once. */
export function withUpdate(
  releases: Release[],
  update: Release | null,
): Release[] {
  if (!update) return releases;
  return [update, ...releases.filter((r) => r.version !== update.version)];
}
