import { InspectorSection } from "./InspectorSection";
import type { HiddenMarks } from "./editor-layers";
import {
  categories,
  mapDetails,
  sameDetails,
  setDetail,
  type MapAnnotations,
} from "./map-details";

export function MapVisibility({
  value,
  pending,
  separateDetails,
  onChange,
  cancelCheck,
  hidden,
}: {
  value: MapAnnotations;
  pending?: MapAnnotations;
  separateDetails: boolean;
  onChange: (value: MapAnnotations) => void;
  cancelCheck: () => void;
  hidden?: HiddenMarks;
}) {
  const checking = pending !== undefined;
  const details = categories(pending ?? value);
  const enabled = mapDetails.filter(([key]) => details[key]);
  return (
    <>
      <InspectorSection
        label={separateDetails ? "Shared map details" : "Map details"}
        initiallyOpen
        value={
          enabled.length === 0
            ? "None"
            : enabled.length === mapDetails.length
              ? "All"
              : enabled.map(([, label]) => label).join(", ")
        }
        notice={checking ? "Checking…" : undefined}
      >
        {separateDetails ? (
          <div
            aria-busy={checking}
            className="flex flex-wrap justify-between gap-x-1.5"
          >
            {mapDetails.map(([key, label]) => (
              <label
                key={key}
                className="flex cursor-pointer items-center gap-1.5 py-1.5"
              >
                <input
                  type="checkbox"
                  aria-label={"Shared " + key}
                  className="accent-ember-400"
                  checked={details[key]}
                  onChange={(e) => {
                    const annotations = setDetail(
                      details,
                      key,
                      e.target.checked,
                    );
                    if (sameDetails(annotations, value)) cancelCheck();
                    else onChange(annotations);
                  }}
                />
                {label}
              </label>
            ))}
          </div>
        ) : (
          <label
            className="flex items-center gap-2"
            title="Update the host to control map details separately."
          >
            <input
              type="checkbox"
              className="accent-ember-400"
              checked={value === true}
              onChange={(e) => onChange(e.target.checked)}
            />
            Shared pins, routes and territories
          </label>
        )}
      </InspectorSection>
      {hidden && <HiddenDetails hidden={hidden} value={value} />}
    </>
  );
}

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

function HiddenDetails({
  hidden,
  value,
}: {
  hidden: HiddenMarks;
  value: MapAnnotations;
}) {
  const enabled = categories(value);
  const rows = (Object.keys(reasons) as (keyof HiddenMarks)[]).flatMap(
    (reason) => {
      const counts = hidden[reason];
      if (!counts) return [];
      const pin = enabled.pins ? (counts.pin ?? 0) : 0;
      const route = enabled.routes ? (counts.route ?? 0) : 0;
      const territory = enabled.territories ? (counts.territory ?? 0) : 0;
      if (!pin && !route && !territory) return [];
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
    <InspectorSection
      label={`${total} hidden map ${total === 1 ? "detail" : "details"}`}
    >
      <ul className="space-y-2 text-ink-300">
        {rows.map(({ title, hint, details }) => (
          <li key={title}>
            <div className="font-medium text-ink-100">
              {title} · {details}
            </div>
            {hint}
          </li>
        ))}
      </ul>
    </InspectorSection>
  );
}
