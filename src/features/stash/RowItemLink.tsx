import { useRowItem } from "./stash-links";

/** Opens the Item page a row came from, for someone who can see it. */
export function RowItemLink({
  character,
  row,
  name,
  asGm,
}: {
  character: string;
  row: string;
  name: string;
  asGm: boolean;
}) {
  const open = useRowItem(character, row, asGm);
  if (!open) return null;
  return (
    // Not a button: a sheet that can't be edited switches all of those off.
    <a
      href="#item-page"
      onClick={(e) => {
        e.preventDefault();
        open();
      }}
      aria-label={`Open the page of ${name || "this item"}`}
      className="col-span-full justify-self-start text-xs text-ember-300 hover:underline"
    >
      Open item page
    </a>
  );
}
