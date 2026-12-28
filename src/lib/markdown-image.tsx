/**
 * The `img` for Markdown the app shows but did not write: a page from the
 * table, an assistant reply, an update's notes. Fetching a picture tells its
 * host whatever the address carries, so only its description is shown.
 */
export function imageAsText({ alt }: { alt?: string }) {
  return <span>{alt}</span>;
}
