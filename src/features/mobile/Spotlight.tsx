import { useMemo } from "react";

import { portraitOf, usePortraitUrl } from "@/features/images/portrait-model";
import { readMap } from "@/features/map/map-model";
import type { ElementSummary } from "@/lib/types";

import { KindIcon } from "./KindIcon";
import { usePhoneApp } from "./phone";
import { PRIMARY, QUIET } from "./styles";

/** The GM shows something while the player is somewhere else: offered, never
 *  forced. */
export function Spotlight({
  element,
  onDone,
}: {
  element: ElementSummary;
  onDone: () => void;
}) {
  const { gm, source, open } = usePhoneApp();
  const map = useMemo(
    () => (element.type === "map" ? readMap(element).image : null),
    [element],
  );
  const url = usePortraitUrl(
    portraitOf(element) ?? map,
    "player",
    source.readAsset,
  );
  return (
    <section
      role="status"
      className="phone-rise absolute inset-x-3 bottom-[calc(var(--phone-nav)+12px)] z-20 overflow-hidden rounded-[28px] bg-ink-700 shadow-[0_16px_48px_rgba(0,0,0,0.55)]"
    >
      <div className="phone-spotlight h-[168px] bg-[#2a2430]">
        {url ? (
          <img
            src={url}
            alt=""
            draggable={false}
            className="h-full w-full object-cover"
          />
        ) : (
          <span
            aria-hidden
            className="grid h-full place-items-center text-[#f6cda6]"
          >
            <KindIcon kind={element.type} size={64} strokeWidth={1.25} />
          </span>
        )}
      </div>
      <div className="px-4 pt-3.5 pb-4">
        <p className="px-1 text-sm text-ink-200">
          {gm.start} is showing everyone
        </p>
        <h2 className="m-0 line-clamp-3 px-1 font-serif text-2xl leading-tight font-semibold [overflow-wrap:anywhere]">
          {element.name}
        </h2>
        <div className="mt-3.5 grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={onDone}
            className={`${QUIET} min-h-[52px] bg-ink-600!`}
          >
            Not now
          </button>
          <button
            type="button"
            onClick={() => {
              onDone();
              open(element.id);
            }}
            className={`${PRIMARY} min-h-[52px]`}
          >
            Look
          </button>
        </div>
      </div>
    </section>
  );
}
