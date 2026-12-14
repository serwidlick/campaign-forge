import type { HiddenMarks } from "./editor-layers";

const reasons = {
  unshared: [
    "Not shared",
    "Open the source map, select the detail and tick Shared.",
  ],
  restricted: [
    "Limited audience",
    "Scenes only show details shared with everyone.",
  ],
  link: [
    "Unavailable link",
    "Check that the linked page exists and is shared with everyone.",
  ],
  fog: ["Covered by fog", "The entire detail must be inside the saved reveal."],
  invalid: [
    "Incomplete shape",
    "Check the saved coordinates or redraw the shape on the source map.",
  ],
  outside: [
    "Outside the image",
    "Move the pin or redraw the shape on the source map.",
  ],
} satisfies Record<keyof HiddenMarks, [string, string]>;

export function MapVisibility({ hidden }: { hidden: HiddenMarks }) {
  const rows = (Object.keys(reasons) as (keyof HiddenMarks)[]).flatMap(
    (reason) => {
      const counts = hidden[reason];
      if (!counts) return [];
      const { pin = 0, route = 0, territory = 0 } = counts;
      const details = [
        pin && (pin === 1 ? "1 pin" : pin + " pins"),
        route && (route === 1 ? "1 route" : route + " routes"),
        territory &&
          (territory === 1 ? "1 territory" : territory + " territories"),
      ]
        .filter(Boolean)
        .join(", ");
      const [title, hint] = reasons[reason];
      return [{ title, hint, details, count: pin + route + territory }];
    },
  );
  const total = rows.reduce((sum, row) => sum + row.count, 0);
  if (!total) return null;
  return (
    <details className="text-xs text-ink-300">
      <summary className="cursor-pointer text-ember-300">
        {total} hidden map {total === 1 ? "detail" : "details"}
      </summary>
      <ul className="mt-2 space-y-2">
        {rows.map(({ title, hint, details }) => (
          <li key={title}>
            <div className="font-medium text-ink-100">
              {title} · {details}
            </div>
            {hint}
          </li>
        ))}
      </ul>
    </details>
  );
}
