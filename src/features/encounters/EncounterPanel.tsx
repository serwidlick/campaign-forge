import {
  ArrowDown,
  ArrowDownWideNarrow,
  ArrowUp,
  Dices,
  GripVertical,
  MonitorUp,
  Play,
  Plus,
  RotateCcw,
  Search,
  SkipBack,
  SkipForward,
  Skull,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { useMemo, useState, type DragEvent, type KeyboardEvent } from "react";

import { Button } from "@/components/Button";
import { BattleSection } from "@/features/battle/BattleSection";
import { useElementDraft } from "@/features/bible/use-element-draft";
import { Portrait } from "@/features/images/Portrait";
import { portraitOf } from "@/features/images/portrait-model";
import { isShared } from "@/features/player/player-model";
import { CONDITIONS, signed } from "@/features/templates/dnd5e-model";
import { AskInitiative } from "@/features/rolls/AskInitiative";
import {
  isWaiting,
  rowRolls,
  targetNote,
  type RowRoll,
} from "@/features/rolls/roll-model";
import { errorMessage, rolls as rollsApi, storage } from "@/lib/tauri";
import {
  elementLabel,
  type Element,
  type ElementSummary,
  type RollAction,
} from "@/lib/types";
import { CanReveal } from "@/features/secrets/CanReveal";
import { useCampaignStore } from "@/stores/campaign-store";
import { useTableStore } from "@/stores/table-store";

import {
  addCombatant,
  applyHpInput,
  combatantFrom,
  customCombatant,
  endEncounter,
  moveCombatant,
  nextTurn,
  patchCombatant,
  placeToken,
  prevTurn,
  putInRolls,
  readEncounter,
  removeCombatant,
  resetEncounter,
  restrictedRow,
  screenNameMatches,
  rollFits,
  rollForTheRest,
  searchPeople,
  setBattleMap,
  showAllOnScreen,
  shownOnScreen,
  sortByInitiative,
  startEncounter,
  type Combatant,
  type EncounterData,
  type InitiativeRoll,
} from "./encounter-model";

const NUM =
  "w-12 rounded-md border border-ink-700 bg-ink-900 px-1.5 py-0.5 text-center font-mono text-sm text-ink-100 outline-none focus:border-ember-500";

/**
 * The structured part of an encounter: who is in it, in what order, and whose
 * turn it is. Combatants come from the People family (search and add, the
 * same one twice for a pack of goblins) or are typed in as one-offs; drag
 * them into order or sort by initiative, then run the fight round by round.
 * The free-form prep, tactics and aftermath live in the body below.
 */
export function EncounterPanel({ element }: { element: Element }) {
  const elements = useCampaignStore((s) => s.elements);
  const navigate = useCampaignStore((s) => s.navigate);

  const {
    draft: data,
    update,
    flush,
  } = useElementDraft(
    element.id,
    () => readEncounter(element),
    // An encounter that never had a battle map keeps a file without one.
    ({ battle, ...encounter }) =>
      battle || "battle" in element ? { ...encounter, battle } : encounter,
  );

  /** The pages of everyone taking part, for the secrets they know. */
  const present = useMemo(
    () => data.combatants.flatMap((c) => c.element ?? []),
    [data.combatants],
  );

  // ---- Adding combatants ---------------------------------------------------
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const hits = useMemo(() => searchPeople(elements, query), [elements, query]);
  const canAddCustom = query.trim().length > 0;
  // The rows the dropdown offers: every hit, then the one-off at the end.
  const optionCount = hits.length + (canAddCustom ? 1 : 0);

  function add(c: Combatant) {
    update((d) => addCombatant(d, c), "immediate");
    setQuery("");
    setHighlight(0);
  }

  function addHit(e: ElementSummary) {
    add(combatantFrom(e, data.combatants));
  }

  function addCustom() {
    add(customCombatant(query, data.combatants));
  }

  function pick(index: number) {
    const hit = hits[index];
    if (hit) addHit(hit);
    else if (canAddCustom) addCustom();
  }

  function onSearchKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlight((h) => Math.min(h + 1, optionCount - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlight((h) => Math.max(h - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (optionCount > 0) pick(Math.min(highlight, optionCount - 1));
    } else if (e.key === "Escape") {
      setQuery("");
    }
  }

  // ---- Drag to reorder -----------------------------------------------------
  // Only a drag that began on the grip handle moves a row, so selecting text
  // in a notes field never picks the row up by accident.
  const [armed, setArmed] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);

  function onDragStart(e: DragEvent<HTMLLIElement>, id: string) {
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", id);
    setDragging(id);
  }

  function onDragOver(e: DragEvent<HTMLLIElement>, overId: string) {
    if (!dragging || dragging === overId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    // Reorder live as the pointer passes rows; the save waits for the drop.
    update((current) => {
      const from = current.combatants.findIndex((c) => c.id === dragging);
      const to = current.combatants.findIndex((c) => c.id === overId);
      return moveCombatant(current, from, to);
    }, "manual");
  }

  function onDragEnd() {
    setDragging(null);
    setArmed(null);
    flush();
  }

  // Display names typed for unticked combatants, by id. They are only saved,
  // and only reach a TV, together with the tick.
  const [aliases, setAliases] = useState<Record<string, string>>({});

  function showAll() {
    update((d) => showAllOnScreen(d, aliases), "immediate");
    setAliases({});
  }

  const { status, round, turn, combatants } = data;

  // ---- Initiative from the table --------------------------------------------
  // Answers wait on the host and are shown beside their rows. Nothing goes
  // into the encounter until the GM says so.
  const requests = useTableStore((s) => s.hostRolls);
  const [asking, setAsking] = useState(false);
  const [rollError, setRollError] = useState<string | null>(null);
  const byRow = useMemo(
    () => rowRolls(requests, element.id),
    [requests, element.id],
  );
  const pending = combatants.flatMap((c) => byRow.get(c.id) ?? []);
  const ready = pending.filter((roll) => {
    const it = asInitiative(roll);
    return it !== null && rollFits(data, it);
  });
  const waiting = pending.filter(({ target }) => isWaiting(target)).length;

  function act(action: RollAction) {
    rollsApi.act(action).catch((err) => setRollError(errorMessage(err)));
  }

  /** Tells the host which totals are in the encounter now: they stand. */
  function used(rolls: RowRoll[]) {
    for (const request of new Set(rolls.map((r) => r.request))) {
      act({
        do: "use",
        request,
        rolls: rolls.flatMap(({ request: from, target }) =>
          from === request && target.result
            ? [{ target: target.id, total: target.result.total }]
            : [],
        ),
      });
    }
  }

  function applyAll() {
    setRollError(null);
    // Judged against the latest draft, which may be ahead of this render.
    let fitting: RowRoll[] = [];
    update((d) => {
      fitting = pending.filter((roll) => {
        const it = asInitiative(roll);
        return it !== null && rollFits(d, it);
      });
      return putInRolls(
        d,
        fitting.flatMap((roll) => asInitiative(roll) ?? []),
      );
    }, "immediate");
    used(fitting);
  }

  /** One roll, also over a value typed since. The order stays. */
  function applyOne(roll: RowRoll) {
    setRollError(null);
    const it = asInitiative(roll);
    if (!it) return;
    update(
      (d) => patchCombatant(d, it.row, { initiative: it.total }),
      "immediate",
    );
    used([roll]);
  }

  function closeRequests() {
    setRollError(null);
    for (const { id, encounter } of requests ?? [])
      if (encounter === element.id) act({ do: "close", request: id });
  }
  const standing = combatants.filter((c) => !c.down).length;
  const selected = combatants.filter(shownOnScreen).length;
  const linkedPages = useMemo(
    () =>
      new Map(
        elements
          .filter((page) => !("fog" in page))
          .map((page) => [page.id, page]),
      ),
    [elements],
  );
  const canShowMore = combatants.some(
    (c) => !shownOnScreen(c) && !restrictedRow(c),
  );

  return (
    <section className="rounded-lg border border-ink-800 bg-ink-900/60 p-4">
      {/* ---- Status and controls ---------------------------------------- */}
      <div className="flex flex-wrap items-center gap-2">
        <StatusPill status={status} />
        {status !== "planned" && (
          <span className="font-serif text-lg font-semibold text-ink-100">
            Round {round}
          </span>
        )}
        <span className="text-xs text-ink-500">
          {combatants.length === 0
            ? "No combatants yet"
            : `${standing} of ${combatants.length} standing`}
        </span>
        <span className="flex-1" />
        {status === "planned" && (
          <Button
            size="sm"
            disabled={combatants.length === 0}
            onClick={() => update(startEncounter, "immediate")}
            title="Round one, first combatant"
          >
            <Play size={14} /> Start encounter
          </Button>
        )}
        {status === "running" && (
          <>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => update(prevTurn, "immediate")}
              title="Back one turn"
            >
              <SkipBack size={14} /> Back
            </Button>
            <Button
              size="sm"
              onClick={() => update(nextTurn, "immediate")}
              title="Next combatant still standing"
            >
              Next turn <SkipForward size={14} />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => update(endEncounter, "immediate")}
              title="Mark the encounter finished"
            >
              <Square size={13} /> End
            </Button>
          </>
        )}
        {status === "done" && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => update(resetEncounter, "immediate")}
            title="Back to planned; combatants and their hit points are kept"
          >
            <RotateCcw size={14} /> Reset
          </Button>
        )}
      </div>

      {!isShared(element) && status !== "done" && (
        <p className="mt-2 text-xs text-ink-500">
          Players get turn alerts when you share this encounter.
        </p>
      )}

      <BattleSection
        data={data}
        elements={elements}
        onMap={(map) => update((d) => setBattleMap(d, map), "immediate")}
        onPlace={(id, cell) =>
          update((d) => placeToken(d, id, cell), "immediate")
        }
        onOpen={(id, pane) => void navigate(id, { pane })}
      />

      {/* ---- What they could give away ------------------------------------ */}
      <div className="mt-4 empty:hidden">
        <CanReveal pages={present} named />
      </div>

      {/* ---- Add combatants ---------------------------------------------- */}
      <div className="relative mt-4">
        <div className="flex items-center gap-2 rounded-md border border-ink-700 bg-ink-900 px-2 py-1.5 focus-within:border-ember-500">
          <Search size={14} className="shrink-0 text-ink-500" />
          <input
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setHighlight(0);
            }}
            onKeyDown={onSearchKey}
            placeholder="Add a character or creature by name, or type a one-off…"
            aria-label="Add a combatant"
            className="w-full bg-transparent text-sm text-ink-100 outline-none placeholder:text-ink-600"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="Clear search"
              className="text-ink-500 hover:text-ink-200"
            >
              <X size={13} />
            </button>
          )}
        </div>
        {optionCount > 0 && (
          <ul
            role="listbox"
            className="absolute left-0 right-0 z-10 mt-1 max-h-72 overflow-y-auto rounded-md border border-ink-700 bg-ink-900 py-1 shadow-lg shadow-black/40"
          >
            {hits.map((e, i) => (
              <li key={e.id} role="option" aria-selected={i === highlight}>
                <button
                  type="button"
                  onMouseEnter={() => setHighlight(i)}
                  onClick={() => addHit(e)}
                  className={`flex w-full items-center gap-2.5 px-2.5 py-1.5 text-left ${
                    i === highlight ? "bg-ink-700/60" : "hover:bg-ink-800"
                  }`}
                >
                  <Portrait
                    path={portraitOf(e)}
                    name={e.name}
                    kind={e.type}
                    size={24}
                    scope="thumb"
                    load={storage.readThumbnail}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm text-ink-100">
                      {e.name}
                    </span>
                    <span className="block truncate text-[11px] text-ink-500">
                      {elementLabel(e)}
                      {e.tags.length > 0 && <> · {e.tags.join(", ")}</>}
                    </span>
                  </span>
                  <Plus size={14} className="shrink-0 text-ink-500" />
                </button>
              </li>
            ))}
            {canAddCustom && (
              <li role="option" aria-selected={highlight === hits.length}>
                <button
                  type="button"
                  onMouseEnter={() => setHighlight(hits.length)}
                  onClick={addCustom}
                  className={`flex w-full items-center gap-2.5 px-2.5 py-1.5 text-left text-sm ${
                    highlight === hits.length
                      ? "bg-ink-700/60"
                      : "hover:bg-ink-800"
                  }`}
                >
                  <Plus size={14} className="shrink-0 text-ember-400" />
                  <span className="text-ink-200">
                    Add “{query.trim()}” as a one-off
                  </span>
                  <span className="text-[11px] text-ink-500">
                    not in the bible
                  </span>
                </button>
              </li>
            )}
          </ul>
        )}
      </div>

      {/* ---- Turn order ---------------------------------------------------- */}
      <div className="mt-4 flex flex-wrap items-center gap-1">
        <h2 className="text-[11px] font-semibold uppercase tracking-wider text-ink-500">
          Turn order
          {combatants.length > 0 && (
            <span className="ml-2 font-normal normal-case tracking-normal text-ink-300">
              {selected} of {combatants.length} selected for screen
            </span>
          )}
        </h2>
        <span className="flex flex-wrap justify-end gap-1">
          <Button
            size="sm"
            variant="ghost"
            disabled={!canShowMore}
            onClick={showAll}
            title="Tick Show on screen for everyone who is not hidden. A TV showing this encounter changes at once."
          >
            <MonitorUp size={14} /> Show all on screen
          </Button>
          {requests !== null && (
            <Button
              size="sm"
              variant="ghost"
              disabled={combatants.length === 0}
              aria-expanded={asking}
              onClick={() => setAsking(!asking)}
              title="Ask the players at the table to roll"
            >
              <Dices size={14} /> Ask for initiative
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            disabled={rollForTheRest(data, elements, () => 1) === data}
            onClick={() =>
              update((d) => rollForTheRest(d, elements), "immediate")
            }
            title="A d20 for every creature, NPC and one-off without a value"
          >
            <Dices size={14} /> Roll for the rest
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={combatants.length < 2}
            onClick={() => update(sortByInitiative, "immediate")}
            title="Highest initiative first; blanks last"
          >
            <ArrowDownWideNarrow size={14} /> Sort by initiative
          </Button>
        </span>
      </div>

      {asking && requests !== null && (
        <AskInitiative
          encounter={element.id}
          combatants={combatants}
          close={() => setAsking(false)}
        />
      )}
      {pending.length > 0 && (
        <div className="my-2 flex flex-wrap items-center gap-2 rounded-md border border-ink-700 bg-ink-900 px-3 py-2 text-xs text-ink-300">
          <p role="status" className="min-w-40 flex-1">
            {waiting > 0
              ? `Waiting for ${waiting} of ${pending.length} rolls.`
              : "Every roll is in."}{" "}
            {status === "running" &&
              "The fight has started, so use them one by one."}
          </p>
          {status !== "running" && (
            <Button size="sm" disabled={ready.length === 0} onClick={applyAll}>
              Use rolls and sort
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            onClick={closeRequests}
            title="Stop asking, and forget the rolls not used"
          >
            <X size={13} /> Close
          </Button>
        </div>
      )}
      {rollError && (
        <p role="alert" className="my-2 text-xs text-red-300">
          {rollError}
        </p>
      )}

      {combatants.length > 0 && (
        <p className="text-xs text-ink-400">
          <strong>Show on screen</strong> puts the name on the TV, and the
          portrait on the battle map, even for a private page. It can appear
          immediately. To use an alias, enter a <strong>Display name</strong>{" "}
          before ticking. A name that is not the page’s own keeps the portrait
          hidden. Seated players still see the usual names in a shared
          encounter.
        </p>
      )}
      {combatants.length === 0 ? (
        <p className="mt-2 text-sm text-ink-600">
          Nobody here yet. Search above to add the party and their foes; add the
          same creature twice for a pack. Type an initiative for each, sort,
          then press Start.
        </p>
      ) : (
        <ol className="mt-2 space-y-1.5">
          {combatants.map((c, i) => (
            <CombatantRow
              key={c.id}
              combatant={c}
              roll={byRow.get(c.id)}
              onUseRoll={applyOne}
              onAskAgain={({ request, target }) => {
                setRollError(null);
                act({ do: "again", request, target: target.id });
              }}
              missingLink={c.element !== null && !linkedPages.has(c.element)}
              page={c.element ? linkedPages.get(c.element) : undefined}
              draftAlias={aliases[c.id]}
              onDraftAlias={(alias) =>
                setAliases(({ [c.id]: _, ...others }) =>
                  alias === null ? others : { ...others, [c.id]: alias },
                )
              }
              index={i}
              current={status === "running" && i === turn}
              isFirst={i === 0}
              isLast={i === combatants.length - 1}
              dragging={dragging === c.id}
              draggable={armed === c.id}
              onArm={() => setArmed(c.id)}
              onDisarm={() => setArmed(null)}
              onDragStart={(e) => onDragStart(e, c.id)}
              onDragOver={(e) => onDragOver(e, c.id)}
              onDragEnd={onDragEnd}
              onChange={(patch, timing) =>
                update((d) => patchCombatant(d, c.id, patch), timing)
              }
              onMove={(delta) =>
                update((d) => moveCombatant(d, i, i + delta), "immediate")
              }
              onRemove={() =>
                update((d) => removeCombatant(d, c.id), "immediate")
              }
              onOpen={
                c.element
                  ? (pane) => void navigate(c.element as string, { pane })
                  : undefined
              }
            />
          ))}
        </ol>
      )}
    </section>
  );
}

/** A row's answer as the encounter takes it, or null while there is none. */
function asInitiative({ target }: RowRoll): InitiativeRoll | null {
  return target.row && target.result
    ? { row: target.row, had: target.had, total: target.result.total }
    : null;
}

function StatusPill({ status }: { status: EncounterData["status"] }) {
  const style =
    status === "running"
      ? "bg-red-500/20 text-red-200"
      : status === "done"
        ? "bg-emerald-500/20 text-emerald-200"
        : "bg-ink-800 text-ink-300";
  const label =
    status === "running"
      ? "Running"
      : status === "done"
        ? "Finished"
        : "Planned";
  return (
    <span className={`rounded-md px-2 py-0.5 text-xs font-medium ${style}`}>
      {label}
    </span>
  );
}

function CombatantRow({
  combatant: c,
  roll,
  onUseRoll,
  onAskAgain,
  missingLink,
  page,
  draftAlias,
  onDraftAlias,
  index,
  current,
  isFirst,
  isLast,
  dragging,
  draggable,
  onArm,
  onDisarm,
  onDragStart,
  onDragOver,
  onDragEnd,
  onChange,
  onMove,
  onRemove,
  onOpen,
}: {
  combatant: Combatant;
  /** What the table was asked for this row, until it is used. */
  roll?: RowRoll;
  onUseRoll: (roll: RowRoll) => void;
  onAskAgain: (roll: RowRoll) => void;
  missingLink: boolean;
  /** The page this combatant stands for, when it is in the campaign. */
  page?: ElementSummary;
  /** A display name typed while unticked. */
  draftAlias?: string;
  onDraftAlias: (alias: string | null) => void;
  index: number;
  current: boolean;
  isFirst: boolean;
  isLast: boolean;
  dragging: boolean;
  draggable: boolean;
  onArm: () => void;
  onDisarm: () => void;
  onDragStart: (e: DragEvent<HTMLLIElement>) => void;
  onDragOver: (e: DragEvent<HTMLLIElement>) => void;
  onDragEnd: () => void;
  onChange: (patch: Partial<Combatant>, timing?: "immediate") => void;
  onMove: (delta: -1 | 1) => void;
  onRemove: () => void;
  /** Opens the element this combatant stands for; absent for a one-off. */
  onOpen?: (pane: boolean) => void;
}) {
  // Number fields keep their own text so a half-typed "-" or "" survives.
  const [initText, setInitText] = useState(
    c.initiative === null ? "" : String(c.initiative),
  );
  // Rolls change it from outside the field.
  const [shownInit, setShownInit] = useState(c.initiative);
  if (shownInit !== c.initiative) {
    setShownInit(c.initiative);
    setInitText(c.initiative === null ? "" : String(c.initiative));
  }
  // Only an edit can be a delta. A negative total left untouched on blur
  // must not damage the combatant a second time.
  const [hpDraft, setHpDraft] = useState<string | null>(null);
  const hpText = hpDraft ?? String(c.hp ?? "");
  const [hpMaxText, setHpMaxText] = useState(
    c.hpMax === null ? "" : String(c.hpMax),
  );
  const [acText, setAcText] = useState(c.ac === null ? "" : String(c.ac));
  const [shownHp, setShownHp] = useState(c.hp);
  if (shownHp !== c.hp) {
    setShownHp(c.hp);
    setHpDraft(null);
  }

  function commitInt(
    text: string,
    key: "initiative" | "hpMax" | "ac",
    setText: (t: string) => void,
  ) {
    const n = Number(text);
    const value = text.trim() && Number.isFinite(n) ? Math.round(n) : null;
    setText(value === null ? "" : String(value));
    if (value !== c[key]) onChange({ [key]: value }, "immediate");
  }

  const needsStart = c.hp === null && /^[+-]/.test(hpText.trim());
  function commitHp() {
    if (hpDraft === null || needsStart) return;
    const value = applyHpInput(c.hp, hpDraft);
    setHpDraft(null);
    if (value !== c.hp) onChange({ hp: value }, "immediate");
  }

  const show = shownOnScreen(c);
  // Keep an unticked alias local, including the last one for a quick undo.
  // Publish it with the checkbox so a live TV never flashes the usual name.
  const alias =
    (show ? null : draftAlias) ??
    (typeof c.screenName === "string" && c.screenName.trim()
      ? c.screenName
      : "");
  const label = alias.trim() || c.name.trim();
  const masked =
    !!page && !!portraitOf(page) && !screenNameMatches(label, page.name);
  const issue = restrictedRow(c)
    ? "This combatant is hidden or restricted and won’t appear on the TV."
    : missingLink
      ? "The linked page is missing or protected."
      : !label || [...label].length > 64
        ? "Enter a display name of 1 to 64 characters."
        : null;

  const hurt =
    c.hp !== null && c.hpMax !== null && c.hpMax > 0 ? c.hp / c.hpMax : null;
  const hpTone =
    c.hp !== null && c.hp <= 0
      ? "text-red-300"
      : hurt !== null && hurt <= 0.5
        ? "text-amber-200"
        : "text-ink-100";

  const accent = current
    ? "border-ember-500/70 border-l-ember-400 bg-ember-500/10"
    : c.down
      ? "border-ink-800 border-l-ink-700 opacity-50"
      : "border-ink-800 border-l-ink-700";

  return (
    <li
      draggable={draggable}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDrop={(e) => e.preventDefault()}
      onDragEnd={onDragEnd}
      className={`rounded-md border border-l-2 bg-ink-900 px-2 py-2 ${accent} ${
        dragging ? "opacity-40" : ""
      }`}
      aria-current={current ? "step" : undefined}
    >
      <div className="flex items-center gap-2">
        <button
          type="button"
          onMouseDown={onArm}
          onMouseUp={onDisarm}
          onMouseLeave={onDisarm}
          title="Drag to reorder"
          aria-label="Drag to reorder"
          className="cursor-grab text-ink-600 hover:text-ink-300 active:cursor-grabbing"
        >
          <GripVertical size={14} />
        </button>

        <label className="flex flex-col items-center" title="Initiative">
          <input
            value={initText}
            onChange={(e) => setInitText(e.target.value)}
            onBlur={() => commitInt(initText, "initiative", setInitText)}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
            inputMode="numeric"
            placeholder="—"
            aria-label="Initiative"
            className={NUM}
          />
          <span className="text-[10px] leading-tight text-ink-600">
            {c.initiativeBonus === null ? "init" : signed(c.initiativeBonus)}
          </span>
        </label>

        <span className="w-5 shrink-0 text-right font-mono text-[11px] text-ink-600">
          {index + 1}
        </span>

        {c.element ? (
          <button
            type="button"
            onClick={(e) => onOpen?.(e.ctrlKey || e.metaKey)}
            title="Click to open · Ctrl+click to open beside"
            className={`min-w-0 flex-1 truncate text-left text-sm hover:underline ${
              c.down ? "line-through" : ""
            } ${current ? "font-semibold text-ember-100" : "text-ink-100"}`}
          >
            {c.name}
          </button>
        ) : (
          <input
            value={c.name}
            onChange={(e) => onChange({ name: e.target.value })}
            placeholder="Name"
            aria-label="Name"
            className={`min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-ink-600 ${
              c.down ? "line-through" : ""
            } ${current ? "font-semibold text-ember-100" : "text-ink-100"}`}
          />
        )}

        {current && (
          <span className="rounded bg-ember-500/25 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-ember-200">
            Turn
          </span>
        )}

        <label
          className="flex items-center gap-1 text-[11px] text-ink-500"
          title="Hit points. Type +5 to heal or -7 to damage, or a number to set."
        >
          HP
          <input
            value={hpText}
            aria-invalid={needsStart}
            onChange={(e) => setHpDraft(e.target.value)}
            onBlur={commitHp}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
            inputMode="numeric"
            placeholder="—"
            aria-label="Hit points"
            className={`${NUM} ${hpTone}`}
          />
          <span className="text-ink-600">/</span>
          <input
            value={hpMaxText}
            onChange={(e) => setHpMaxText(e.target.value)}
            onBlur={() => commitInt(hpMaxText, "hpMax", setHpMaxText)}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
            inputMode="numeric"
            placeholder="—"
            aria-label="Maximum hit points"
            className={NUM}
          />
        </label>

        <label
          className="flex items-center gap-1 text-[11px] text-ink-500"
          title="Armour class"
        >
          AC
          <input
            value={acText}
            onChange={(e) => setAcText(e.target.value)}
            onBlur={() => commitInt(acText, "ac", setAcText)}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
            inputMode="numeric"
            placeholder="—"
            aria-label="Armour class"
            className={NUM}
          />
        </label>

        <button
          type="button"
          onClick={() => onChange({ down: !c.down }, "immediate")}
          title={c.down ? "Back in the fight" : "Out of the fight (skipped)"}
          aria-pressed={c.down}
          aria-label={c.down ? "Back in the fight" : "Out of the fight"}
          className={`rounded p-1 ${
            c.down
              ? "bg-red-500/20 text-red-200"
              : "text-ink-600 hover:bg-ink-800 hover:text-ink-300"
          }`}
        >
          <Skull size={13} />
        </button>
        <button
          type="button"
          onClick={() => onMove(-1)}
          disabled={isFirst}
          aria-label="Move up"
          className="text-ink-600 hover:text-ink-300 disabled:opacity-30"
        >
          <ArrowUp size={13} />
        </button>
        <button
          type="button"
          onClick={() => onMove(1)}
          disabled={isLast}
          aria-label="Move down"
          className="text-ink-600 hover:text-ink-300 disabled:opacity-30"
        >
          <ArrowDown size={13} />
        </button>
        <button
          type="button"
          onClick={onRemove}
          aria-label="Remove from encounter"
          className="text-ink-600 hover:text-red-300"
        >
          <Trash2 size={13} />
        </button>
      </div>

      {needsStart && (
        <p role="alert" className="mt-1 text-xs text-amber-200">
          Enter current HP before adding healing or damage.
        </p>
      )}

      {roll && (
        <div className="mt-1 ml-[4.75rem] flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-300">
          <span>
            Initiative:{" "}
            {roll.target.result && (
              <strong className="font-mono text-sm text-ink-100">
                {roll.target.result.total}
              </strong>
            )}{" "}
            {targetNote(roll.target)}
          </span>
          {roll.target.result && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => onUseRoll(roll)}
              aria-label={`Use the roll for ${c.name}`}
            >
              Use
            </Button>
          )}
          {(roll.target.result || roll.target.gone) && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => onAskAgain(roll)}
              aria-label={`Ask ${c.name} again`}
            >
              Ask again
            </Button>
          )}
        </div>
      )}

      {/* ---- Conditions and notes ---------------------------------------- */}
      <div className="mt-1.5 ml-[4.75rem] flex flex-wrap items-center gap-1.5">
        {c.conditions.map((cond) => (
          <span
            key={cond}
            className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-100"
          >
            {cond}
            <button
              type="button"
              onClick={() =>
                onChange(
                  { conditions: c.conditions.filter((x) => x !== cond) },
                  "immediate",
                )
              }
              aria-label={`Remove ${cond}`}
              className="text-amber-200/70 hover:text-amber-50"
            >
              <X size={11} />
            </button>
          </span>
        ))}
        <select
          value=""
          onChange={(e) => {
            const cond = e.target.value;
            if (cond && !c.conditions.includes(cond)) {
              onChange({ conditions: [...c.conditions, cond] }, "immediate");
            }
          }}
          aria-label="Add a condition"
          className="rounded-md border border-ink-700 bg-ink-900 px-2 py-0.5 text-[11px] text-ink-400 outline-none focus:border-ember-500"
        >
          <option value="">+ condition</option>
          {CONDITIONS.filter((x) => !c.conditions.includes(x)).map((x) => (
            <option key={x} value={x}>
              {x}
            </option>
          ))}
        </select>
        <input
          value={c.notes}
          onChange={(e) => onChange({ notes: e.target.value })}
          placeholder="Notes: concentration, legendary actions left, who it is fighting…"
          aria-label="Notes"
          className="min-w-[10rem] flex-1 bg-transparent text-xs text-ink-300 outline-none placeholder:text-ink-700"
        />
      </div>
      <div className="mt-1.5 ml-[4.75rem] flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        <label className="flex min-w-0 flex-wrap items-center gap-1.5 text-ink-400">
          Display name (optional)
          <input
            aria-label={"Display name for " + c.name}
            placeholder={c.name}
            maxLength={64}
            value={alias}
            onChange={(event) => {
              const value = event.target.value;
              const screenName = value.trim() ? value : "";
              if (show) onChange({ screenName });
              else onDraftAlias(screenName);
            }}
            className="w-40 min-w-0 max-w-full rounded-md border border-ink-700 bg-ink-950 px-2 py-1 text-ink-100 outline-none placeholder:text-ink-400 focus:border-ember-500"
          />
        </label>
        <label className="flex cursor-pointer items-center gap-1.5 text-ink-200">
          <input
            type="checkbox"
            aria-label={"Show on screen for " + c.name}
            className="accent-ember-500"
            checked={show}
            onChange={(event) => {
              const checked = event.target.checked;
              onDraftAlias(checked ? null : alias);
              onChange(
                {
                  showOnScreen: checked,
                  screenName: checked ? alias : "",
                },
                "immediate",
              );
            }}
          />
          Show on screen
        </label>
        {show && issue ? (
          <span className="text-amber-300">{issue}</span>
        ) : (
          show &&
          masked && (
            <span className="text-ink-300">
              The portrait stays off the TV because this is not the page’s name.
            </span>
          )
        )}
      </div>
    </li>
  );
}
