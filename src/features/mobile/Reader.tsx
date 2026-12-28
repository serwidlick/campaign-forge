import { ArrowLeft } from "lucide-react";
import { useMemo, useState } from "react";

import { PlayerBoard } from "@/features/battle/PlayerBoard";
import { documentFileOf } from "@/features/documents/document-model";
import { PdfViewer } from "@/features/documents/PdfViewer";
import { readEncounter } from "@/features/encounters/encounter-model";
import { portraitOf, usePortraitUrl } from "@/features/images/portrait-model";
import { detailsFor } from "@/features/player/page-details";
import { ownsNote } from "@/features/player/player-model";
import { inView, kindForPlayers } from "@/features/player/player-views";
import { readStatBlock5e } from "@/features/templates/dnd5e-statblock";
import { StatBlockView } from "@/features/templates/StatBlockView";
import { PinToTheories } from "@/features/theories/PlayerTheories";
import { hiddenTurn } from "@/lib/turn-alert.js";
import type { Element } from "@/lib/types";

import { CharacterScreen } from "./Character";
import { MapScreen } from "./MapScreen";
import { NoteEditor } from "./NoteEditor";
import { Connected, PageText, PageWaiting, TurnOrder } from "./PageParts";
import { usePhoneApp } from "./phone";
import { ICON_BUTTON, MUTED, OVER_PICTURE, SECTION } from "./styles";
import { OverHeader, TabHeader, Tools } from "./ui";
import { usePage } from "./use-page";

/** A page over the tabs, in the shape its kind asks for. */
export function PageScreen({
  id,
  made,
  active,
}: {
  id: string;
  /** Written here a moment ago; the host's list may not have it yet. */
  made?: Element;
  active: boolean;
}) {
  const page = usePhoneApp().byId.get(id);
  if (page?.type === "map") return <MapScreen id={id} active={active} />;
  if (page && inView("character", page))
    return <CharacterScreen id={id} active={active} />;
  return <OtherPage id={id} made={made} active={active} />;
}

function OtherPage({
  id,
  made,
  active,
}: {
  id: string;
  made?: Element;
  active: boolean;
}) {
  const { byId, source } = usePhoneApp();
  const state = usePage(id, active, made);
  const { page } = state;
  if (!page)
    return (
      <>
        <OverHeader title={byId.get(id)?.name ?? "Page"} />
        <PageWaiting state={state} />
      </>
    );
  const { updateNote, deleteNote } = source;
  if (
    updateNote &&
    deleteNote &&
    ownsNote(page, source.playerName, source.playerId)
  )
    return (
      <NoteEditor
        key={page.id}
        element={page}
        fresh={made !== undefined}
        onSave={(input) => updateNote(page.id, input)}
        onDelete={() => deleteNote(page.id)}
      />
    );
  return <Reader key={page.id} page={page} />;
}

/** How tall the picture is (h-[372px]), and the bar that follows it. */
const PICTURE_PX = 372;
const BAR_PX = 130;

/** A page to read: its picture under the status bar, then the words. */
export function Reader({
  page,
  tab = false,
}: {
  page: Element;
  tab?: boolean;
}) {
  const { source, byId, calendar, back, open } = usePhoneApp();
  const url = usePortraitUrl(portraitOf(page), "player", source.readAsset);
  const kind = kindForPlayers(page.type).label;
  const details = detailsFor(page, byId, calendar, source.players ?? []);
  const file = page.type === "document" ? documentFileOf(page) : null;
  const statblock =
    page.type === "creature" ? readStatBlock5e(page.statblock) : null;
  // The table sends no turn when it is a hidden combatant's.
  const encounter = useMemo(() => {
    if (page.type !== "encounter") return null;
    const data = readEncounter(page);
    return hiddenTurn(page) ? { ...data, turn: -1 } : data;
  }, [page]);
  // The picture has scrolled away: the buttons need a bar of their own.
  const [past, setPast] = useState(false);
  const empty = !page.body.trim() && !file && !statblock && !encounter;

  const article = (
    <article className="flex flex-col gap-6">
      <div>
        <p className={MUTED}>
          {[kind, page.tags.join(", ")].filter(Boolean).join(" · ")}
        </p>
        <h1 className="mt-0.5 font-serif text-[34px] leading-[1.15] font-semibold [overflow-wrap:anywhere]">
          {page.name}
        </h1>
        {details.length > 0 && (
          <dl className="mt-3">
            {details.map((d) => (
              <div
                key={d.label}
                className="flex min-h-11 items-center justify-between gap-4"
              >
                <dt className="shrink-0 text-ink-300">{d.label}</dt>
                <dd className="m-0 min-w-0 text-right font-medium [overflow-wrap:anywhere]">
                  {d.link ? (
                    <button
                      type="button"
                      onClick={() => open(d.link!)}
                      className="min-h-11 text-right text-ember-300"
                    >
                      {d.value}
                    </button>
                  ) : (
                    d.value
                  )}
                </dd>
              </div>
            ))}
          </dl>
        )}
        <div className="mt-2 -ml-2 empty:hidden [&>button]:min-h-11 [&>button]:text-sm">
          <PinToTheories source={source} pageId={page.id} />
        </div>
      </div>
      {page.body.trim() && <PageText body={page.body} />}
      {statblock && <StatBlockView name={page.name} sb={statblock} />}
      {encounter && (
        <PlayerBoard
          encounterId={page.id}
          data={encounter}
          board={page.board}
          byId={byId}
          source={source}
        />
      )}
      {encounter && encounter.combatants.length > 0 && (
        <section>
          <h2 className={`${SECTION} mb-2`}>
            Turn order
            {encounter.status === "running" && (
              <span className="font-normal text-ink-300">
                {" "}
                · Round {encounter.round}
              </span>
            )}
          </h2>
          <TurnOrder data={encounter} onOpen={open} />
        </section>
      )}
      {file && (
        <PdfViewer
          path={file}
          scope="player"
          load={source.readAsset}
          title={page.name}
        />
      )}
      {empty && <p className="text-ink-300">Nothing written here yet.</p>}
      <Connected id={page.id} />
    </article>
  );

  if (tab || !url)
    return (
      <>
        {tab ? <TabHeader title={kind} /> : <OverHeader title={kind} />}
        <main className="min-h-0 flex-1 overflow-y-auto px-6 pt-3 pb-[calc(var(--phone-bottom)+24px)]">
          {article}
        </main>
      </>
    );
  return (
    <>
      <main
        className="min-h-0 flex-1 overflow-y-auto"
        onScroll={(event) =>
          setPast(event.currentTarget.scrollTop > PICTURE_PX - BAR_PX)
        }
      >
        <img
          src={url}
          alt=""
          draggable={false}
          className="block h-[372px] w-full object-cover"
        />
        <div className="relative -mt-8 rounded-t-[32px] bg-ink-950 px-6 pt-6 pb-[calc(var(--phone-bottom)+24px)]">
          {article}
        </div>
      </main>
      <header
        className={`absolute inset-x-0 top-0 flex items-center gap-1 px-3 pt-[var(--phone-top)] pb-2 transition-colors ${
          past ? "bg-ink-950" : "bg-transparent"
        }`}
      >
        <button
          type="button"
          aria-label="Back"
          onClick={back}
          className={`${ICON_BUTTON} ${past ? "" : OVER_PICTURE}`}
        >
          <ArrowLeft size={23} />
        </button>
        {/* The page's own heading says it to a screen reader. */}
        <span
          aria-hidden
          className={`min-w-0 flex-1 truncate text-lg font-bold transition-opacity ${past ? "" : "opacity-0"}`}
        >
          {page.name}
        </span>
        <Tools over={!past} />
      </header>
    </>
  );
}
