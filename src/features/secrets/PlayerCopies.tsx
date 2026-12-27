import { PageMarkdown } from "@/features/prep/PageMarkdown";
import type { PlayerRecord, SecretPreview } from "@/lib/types";

/**
 * The page players will get, title and all. Their copies differ when a link
 * in the text leads to a page only some of them can open.
 */
export function PlayerCopies({
  preview,
  players,
}: {
  preview: SecretPreview;
  players: PlayerRecord[];
}) {
  if (!preview.approve) {
    const empty = preview.copies.some((copy) => !copy.body.trim());
    return (
      <p className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-100">
        {preview.title && empty
          ? "Some of them would get an empty page. Nothing is sent until the text says something they can all read."
          : "Nothing is sent until you write a title and text for players."}
      </p>
    );
  }
  const name = (id: string) =>
    id === "party"
      ? "Everyone else"
      : (players.find((p) => p.id === id)?.name ?? "Unknown player");
  return (
    <div className="space-y-2">
      {preview.copies.map((copy) => (
        <section
          key={copy.to.join()}
          aria-label="What players get"
          className="rounded-md border border-ink-700 bg-ink-950 px-3 py-2"
        >
          {preview.copies.length > 1 && (
            <p className="mb-1 text-[11px] text-ink-500">
              {copy.to.map(name).join(", ")}
            </p>
          )}
          <h3 className="font-serif text-lg font-semibold text-ink-100">
            {preview.title}
          </h3>
          <PageMarkdown
            body={copy.body}
            exists={() => false}
            onOpen={() => undefined}
          />
        </section>
      ))}
    </div>
  );
}
