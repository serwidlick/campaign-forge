import { ArrowLeft, Hand } from "lucide-react";
import { useEffect, useMemo, useRef } from "react";

import {
  readEncounter,
  type EncounterData,
} from "@/features/encounters/encounter-model";
import { hitPoints, ownCharacter } from "@/features/player/player-views";
import { useRemoteBack } from "@/features/table/use-remote-back";
import type { TurnAlert } from "@/lib/turn-alert.js";

import { isLow } from "./hit-points";
import { TurnOrder } from "./PageParts";
import { usePhoneApp } from "./phone";
import { ICON_BUTTON, PRIMARY } from "./styles";

/** Who acts after the current one, leaving out those out of the fight. */
function nextUp(data: EncounterData): string | null {
  const count = data.combatants.length;
  for (let step = 1; step < count; step++) {
    const next = data.combatants[(data.turn + step) % count];
    if (next && !next.down) return next.name;
  }
  return null;
}

/** "You're up", big enough to see on a phone lying on the table. */
export function YourTurn({
  alert,
  onClose,
}: {
  alert: TurnAlert;
  onClose: () => void;
}) {
  const { source, byId, me, safety, go, open } = usePhoneApp();
  const page = byId.get(alert.encounter);
  const data = useMemo(() => (page ? readEncounter(page) : null), [page]);
  const mine = ownCharacter(source.elements, me);
  const hp = mine && hitPoints(mine);
  const low = !!hp && isLow(hp.current, hp.max);
  const next = data && nextUp(data);
  // "You're up, Bram": the words, then who.
  const comma = alert.text.indexOf(",");
  const words = comma < 0 ? alert.text : alert.text.slice(0, comma);
  const who = comma < 0 ? "" : alert.text.slice(comma + 1).trim();
  const heading = useRef<HTMLHeadingElement>(null);
  useRemoteBack(onClose);
  useEffect(() => heading.current?.focus({ preventScroll: true }), []);

  return (
    <section
      aria-label={alert.text}
      className="phone-rise absolute inset-0 z-30 flex flex-col bg-ink-950"
    >
      <div className="shrink-0 bg-ember-500 px-3 pt-[var(--phone-top)] pb-[58px] text-ink-950">
        <div className="flex items-center">
          <button
            type="button"
            aria-label="Back"
            onClick={onClose}
            className={ICON_BUTTON}
          >
            <ArrowLeft size={24} />
          </button>
          <span className="min-w-0 flex-1 truncate text-[15px] font-medium">
            {page?.name}
          </span>
          {safety?.pausable && (
            <button
              type="button"
              onClick={safety.press}
              className="flex h-12 shrink-0 items-center gap-1.5 px-3 text-sm font-bold"
            >
              <Hand size={19} aria-hidden />
              {safety.paused ? "Paused" : "Pause"}
            </button>
          )}
        </div>
        <h1
          ref={heading}
          tabIndex={-1}
          className="mx-3 mt-6 mb-0 font-serif text-[60px] leading-none font-semibold tracking-[-0.02em]"
        >
          {words}
        </h1>
        <p className="mx-3 mt-3 text-lg font-medium [overflow-wrap:anywhere]">
          {[
            [who, data && `round ${data.round}`].filter(Boolean).join(", "),
            next && `${next} goes after you`,
          ]
            .filter(Boolean)
            .join(". ")}
          .
        </p>
      </div>
      <main className="-mt-[30px] min-h-0 flex-1 overflow-y-auto rounded-t-[30px] bg-ink-950 px-3 py-[18px]">
        {data && (
          <TurnOrder
            data={data}
            onOpen={(id) => {
              onClose();
              open(id);
            }}
          />
        )}
      </main>
      <div className="flex shrink-0 items-center gap-4 bg-ink-900 px-4 pt-3 pb-[calc(var(--phone-bottom)+8px)]">
        {hp && (
          <span
            className="pl-2 whitespace-nowrap"
            style={low ? { color: "var(--phone-low)" } : undefined}
          >
            <span className="sr-only">Hit points </span>
            <span className="font-serif text-[30px] font-semibold">
              {hp.current ?? "—"}
            </span>
            <span className="text-[15px] text-ink-300"> / {hp.max}</span>
          </span>
        )}
        <button
          type="button"
          onClick={() => {
            onClose();
            if (mine) go("character");
            else open(alert.encounter);
          }}
          className={`${PRIMARY} flex-1`}
        >
          {mine ? "Open sheet" : "Open the fight"}
        </button>
      </div>
    </section>
  );
}
