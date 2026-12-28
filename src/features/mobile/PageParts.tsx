import { useMemo } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

import { playerRelations } from "@/features/bible/relation-model";
import { hitPoints, kindForPlayers } from "@/features/player/player-views";
import { ownerLabel, ownsCharacter } from "@/features/player/player-model";
import type { EncounterData } from "@/features/encounters/encounter-model";
import { displayName } from "@/features/sessions/session-model";
import { readSheet5e } from "@/features/templates/dnd5e-model";
import { imageAsText } from "@/lib/markdown-image";
import { pageUrlTransform } from "@/lib/markdown-urls";
import { openExternal } from "@/lib/platform";
import { elementIdFromHref, type ElementSummary } from "@/lib/types";

import { isLow } from "./hit-points";
import { usePhoneApp } from "./phone";
import { QUIET, SECTION } from "./styles";
import { PageRow, Tile } from "./ui";
import type { PageState } from "./use-page";

/** In place of a page: loading, out of reach, or taken back by the GM. */
export function PageWaiting({ state }: { state: PageState }) {
  const { gm } = usePhoneApp();
  return (
    <main className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 px-10 text-center text-ink-300">
      {state.failed ? (
        <>
          <p role="alert">
            Could not open this page. {gm.start} did not answer.
          </p>
          <button type="button" onClick={state.retry} className={QUIET}>
            Try again
          </button>
        </>
      ) : state.page === null ? (
        <p>This is no longer shared.</p>
      ) : (
        <p role="status">Loading…</p>
      )}
    </main>
  );
}

/** What is written on a page, with its links to other shared pages. */
export function PageText({ body }: { body: string }) {
  const { byId, open } = usePhoneApp();
  return (
    <div className="chat-md phone-prose text-ink-200">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        urlTransform={pageUrlTransform}
        components={{
          img: imageAsText,
          a: ({ href, children }) => {
            const id = elementIdFromHref(href);
            if (id)
              return byId.has(id) ? (
                <button
                  type="button"
                  onClick={() => open(id)}
                  className="element-chip"
                >
                  {children}
                </button>
              ) : (
                <span>{children}</span>
              );
            return (
              <a
                href={href}
                onClick={(event) => {
                  event.preventDefault();
                  if (href) openExternal(href);
                }}
              >
                {children}
              </a>
            );
          },
        }}
      >
        {body}
      </ReactMarkdown>
    </div>
  );
}

/** The pages this one is related to, and those that mention it. */
export function Connected({ id }: { id: string }) {
  const { source, byId, open } = usePhoneApp();
  const { elements } = source;
  const rows = useMemo(() => {
    const here = byId.get(id);
    const related = playerRelations(elements, id).map(
      ({ text, otherFirst, page }) => ({
        page,
        // "keeps the key to The Drowned Bell", "is part of Saltmere"
        sub: `${text} ${otherFirst ? (here?.name ?? "this page") : displayName(page)}`,
      }),
    );
    const known = new Set(related.map(({ page }) => page.id));
    const mentions = elements
      .filter((e) => e.links.includes(id) && !known.has(e.id))
      .map((page) => ({
        page,
        sub: `Mentioned in this ${kindForPlayers(page.type).label.toLowerCase()}`,
      }));
    return [...related, ...mentions];
  }, [elements, byId, id]);
  if (rows.length === 0) return null;
  return (
    <section>
      <h2 className={SECTION}>Connected</h2>
      <ul>
        {rows.map(({ page, sub }, i) => (
          <li key={i}>
            <PageRow
              element={page}
              sub={sub.charAt(0).toUpperCase() + sub.slice(1)}
              onOpen={() => open(page.id)}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Everyone in a fight, in turn. Hit points are only ever the party's own. */
export function TurnOrder({
  data,
  onOpen,
}: {
  data: EncounterData;
  onOpen: (id: string) => void;
}) {
  const { byId, me, source } = usePhoneApp();
  if (data.combatants.length === 0) return null;
  const about = (page: ElementSummary | undefined) => {
    if (!page) return [];
    const owner = readSheet5e(page.sheet)?.owner;
    const hp = hitPoints(page);
    return [
      ownsCharacter(page, me.playerName, me.playerId)
        ? "You"
        : owner && ownerLabel(owner, source.players ?? []),
      hp &&
        isLow(hp.current, hp.max) &&
        `${hp.current} of ${hp.max} hit points`,
    ];
  };
  return (
    <ol className="flex flex-col gap-0.5">
      {data.combatants.map((c, i) => {
        const current = data.status === "running" && i === data.turn;
        const page = c.element ? byId.get(c.element) : undefined;
        const sub = [...about(page), c.down && "Down", ...c.conditions]
          .filter(Boolean)
          .join(", ");
        const inside = (
          <>
            <span
              className={`w-8 shrink-0 text-right font-bold ${current ? "text-ember-300" : "text-ink-300"}`}
            >
              {c.initiative ?? "—"}
            </span>
            <Tile
              element={page ?? { type: "creature" }}
              size={44}
              active={current}
            />
            <span className="min-w-0 flex-1">
              <span
                className={`block [overflow-wrap:anywhere] ${current ? "font-bold" : "font-medium"} ${c.down ? "line-through opacity-60" : ""}`}
              >
                {c.name}
              </span>
              {sub && <span className="block text-sm text-ink-300">{sub}</span>}
            </span>
          </>
        );
        const look = `flex min-h-16 w-full items-center gap-3.5 rounded-[20px] py-1.5 pr-4 pl-2 text-left ${current ? "bg-ink-800" : ""}`;
        return (
          <li key={c.id} aria-current={current ? "step" : undefined}>
            {page ? (
              <button
                type="button"
                onClick={() => onOpen(page.id)}
                className={look}
              >
                {inside}
              </button>
            ) : (
              <div className={look}>{inside}</div>
            )}
          </li>
        );
      })}
    </ol>
  );
}
