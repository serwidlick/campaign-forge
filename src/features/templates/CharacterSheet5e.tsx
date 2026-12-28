import { useEffect, useId, useRef, useState } from "react";

import { rebaseDraft, sheetPatch } from "@/lib/sheet-edits.js";
import type { Element } from "@/lib/types";
import { registerEditorFlush, useCampaignStore } from "@/stores/campaign-store";
import { playersOf } from "@/features/table/players-model";
import { createPlayerSave } from "@/features/player/player-saves";

import {
  hitDiceText,
  sameSet,
  shiftAbilities,
  subclassLevel,
  withClassSlots,
  withGrantedSkills,
} from "./dnd5e-build";
import {
  BACKGROUNDS,
  CLASSES,
  SPECIES,
  backgroundByName,
  classByName,
  speciesByName,
} from "./dnd5e-data";
import {
  ABILITIES,
  ABILITY_NAMES,
  ALIGNMENTS,
  EMPTY_SHEET,
  SKILLS,
  modifier,
  passivePerception,
  proficiencyBonus,
  readSheet5e,
  saveBonus,
  signed,
  skillBonus,
  withClasses,
  type Ability,
  type ClassLevel,
  type Sheet5e,
} from "./dnd5e-model";
import { RollGuide } from "./RollGuide";
import { SheetDraftError, type SheetFailure } from "./SheetDraftError";
import { SheetExtras } from "./SheetExtras";
import { ChoiceChip } from "./ChoiceChip";

const FIELD =
  "rounded-md border border-ink-700 bg-ink-900 px-2 py-1 text-sm text-ink-100 outline-none focus:border-ember-500";
const LABEL = "text-[11px] text-ink-400";
const AUTOSAVE_MS = 400;
/** How often a save moves onto a newer host copy before it asks the player. */
const REBASES = 5;

/**
 * The structured part of a D&D 5e character. Edits save on a short
 * debounce; everything derived (modifiers, proficiency, totals) is computed
 * from the stored scores.
 */
export function CharacterSheet5e({
  element,
  onSave,
  onReadLatest,
  readOnly = false,
}: {
  element: Element;
  /** Where edits go; the GM's store by default, the table for a player. */
  onSave?: (
    sheet: Sheet5e,
    baseVersion: string,
    base: Sheet5e,
  ) => Promise<Element>;
  /** Obtain the conflicting host copy if the live update is still in transit. */
  onReadLatest?: () => Promise<Element | null>;
  /**
   * A player looking at a character that is not theirs: the whole sheet,
   * scores, saves, skills and what to roll, with nothing to change.
   */
  readOnly?: boolean;
}) {
  const saveElement = useCampaignStore((s) => s.saveElement);
  const campaign = useCampaignStore((s) => s.campaign);
  const registry = playersOf(campaign);
  const [draft, setSheet] = useState<Sheet5e>(
    () => readSheet5e(element.sheet) ?? EMPTY_SHEET,
  );
  // A spectator has no draft. Follow host changes even when the same
  // character stays open across several updates.
  const sheet = readOnly ? (readSheet5e(element.sheet) ?? EMPTY_SHEET) : draft;
  // The newest sheet, kept outside React state so a flush can read it at any
  // moment, including while the component unmounts: a state update there is
  // ignored, and a save routed through one would be lost. The editor remounts
  // whenever the file changes outside this window (a player's save at the
  // table, say), so edits made in the 400 ms before that must still land.
  const latest = useRef(sheet);
  const acknowledgedSheet = useRef(sheet);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirty = useRef(false);

  const baseVersion = useRef(element.version ?? "");
  const [playerSave] = useState(() => createPlayerSave(AUTOSAVE_MS));
  const acknowledgedFrom = useRef<string | undefined | null>(null);
  const [saveError, setSaveError] = useState<SheetFailure | null>(null);
  const hostCopy = saveError?.host ?? element;
  const [pending, setPending] = useState(false);
  const [seenVersion, setSeenVersion] = useState(element.version);
  if (onSave && seenVersion !== element.version) {
    setSeenVersion(element.version);
    if (!pending) setSheet(readSheet5e(element.sheet) ?? EMPTY_SHEET);
  }

  /**
   * Moves the draft onto a newer host copy. `sent` is what the host may have
   * saved already without the answer reaching us. Returns whether both sides
   * changed something; then nothing moves, unless `yielding` gives the host
   * the last word on exactly that.
   */
  function rebase(host: Element, sent: Sheet5e, yielding = false) {
    const theirs = readSheet5e(host.sheet);
    if (!theirs || !host.version) return true;
    const ours = rebaseDraft(acknowledgedSheet.current, sent, theirs);
    const later = rebaseDraft(sent, latest.current, ours.sheet);
    if (!yielding && ours.conflicts.length + later.conflicts.length)
      return true;
    acknowledgedSheet.current = ours.base;
    latest.current = later.sheet;
    baseVersion.current = host.version;
    setSheet(later.sheet);
    return false;
  }

  function update(fn: (s: Sheet5e) => Sheet5e) {
    if (onSave && !playerSave.busy()) {
      // The rendered host copy is the base for a new editing session.
      if (acknowledgedFrom.current !== element.version)
        baseVersion.current = element.version ?? "";
      latest.current = sheet;
      acknowledgedSheet.current = sheet;
    }
    latest.current = fn(latest.current);
    setSheet(latest.current);
    if (onSave) {
      setPending(true);
      playerSave.queue(async () => {
        for (let tries = 0; ; tries++) {
          const sent = latest.current;
          try {
            const saved = await onSave(
              sent,
              baseVersion.current,
              acknowledgedSheet.current,
            );
            acknowledgedSheet.current = sent;
            baseVersion.current = saved.version ?? "";
          } catch (err) {
            const message = String(err);
            const read = /conflict:|\b409\b/i.test(message)
              ? await onReadLatest?.().catch(() => null)
              : null;
            const host = read?.id === element.id ? read : undefined;
            // Something landed on the sheet in the meantime, such as an item
            // from the party stash. Only what both sides changed needs the
            // player; the rest goes on top of the host's copy.
            if (host && tries < REBASES && !rebase(host, sent)) {
              if (
                sheetPatch(acknowledgedSheet.current, latest.current).changes
                  .length
              )
                continue;
            } else {
              setSaveError({
                message: /\b405\b/.test(message)
                  ? "Update the GM’s copy of Campaign Forge before retrying."
                  : message,
                base: acknowledgedSheet.current,
                version: baseVersion.current,
                host,
              });
              return false;
            }
          }
          acknowledgedFrom.current = element.version;
          setSaveError(null);
          if (!playerSave.queued()) setPending(false);
          return true;
        }
      });
      return;
    }
    dirty.current = true;
    if (timer.current) clearTimeout(timer.current);
    // Through the ref so the save sees the element as it is at flush time.
    timer.current = setTimeout(() => flushRef.current(), AUTOSAVE_MS);
  }

  function flush() {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    if (!dirty.current) return;
    dirty.current = false;
    // The role has its own control and may have changed since this render.
    void saveElement(element.id, { sheet: latest.current });
  }

  const flushRef = useRef(flush);
  useEffect(() => {
    flushRef.current = flush;
  });
  const owned = !!onSave;
  useEffect(() => {
    if (readOnly) return;
    if (owned) return playerSave.register();
    return registerEditorFlush(() => flushRef.current());
  }, [owned, playerSave, readOnly]);
  useEffect(() => () => flushRef.current(), []);

  /** Replaces one class row, keeping the mirrors and slots in step. */
  function patchClass(index: number, fn: (c: ClassLevel) => ClassLevel) {
    update((s) =>
      withClassSlots(
        withClasses(
          s,
          s.classes.map((c, i) => (i === index ? fn(c) : c)),
        ),
      ),
    );
  }

  /**
   * Picking a class clears a subclass that belonged to the previous one.
   * For the starting class it also fills the saving throws unless the GM
   * already chose their own, and seeds hit points while they are blank;
   * a class taken later grants neither.
   */
  function setClassName(index: number, value: string) {
    update((s) => {
      const row = s.classes[index];
      if (!row) return s;
      const prev = classByName(row.name);
      const next = classByName(value);
      const subclassStale =
        prev !== undefined &&
        prev.subclasses.includes(row.subclass) &&
        !(next?.subclasses.includes(row.subclass) ?? false);
      const classes = s.classes.map((c, i) =>
        i === index
          ? { ...c, name: value, subclass: subclassStale ? "" : c.subclass }
          : c,
      );
      if (index !== 0) return withClassSlots(withClasses(s, classes));
      const savesUntouched =
        s.saves.length === 0 ||
        (prev !== undefined && sameSet(s.saves, prev.saves));
      const startingHp = next
        ? Math.max(1, next.hitDie + modifier(s.abilities.con))
        : null;
      const hp =
        !s.abilitiesFinal && s.hp.max === null && startingHp !== null
          ? { ...s.hp, max: startingHp, current: s.hp.current ?? startingHp }
          : s.hp;
      return withClassSlots(
        withClasses(
          {
            ...s,
            hp,
            saves: next && savesUntouched ? [...next.saves] : s.saves,
          },
          classes,
        ),
      );
    });
  }

  /** Levels in one class, kept so the character level stays within 20. */
  function setClassLevel(index: number, value: number) {
    update((s) => {
      const others = s.classes.reduce(
        (n, c, i) => (i === index ? n : n + c.level),
        0,
      );
      const level = Math.max(1, Math.min(20 - others, value || 1));
      return withClassSlots(
        withClasses(
          s,
          s.classes.map((c, i) => (i === index ? { ...c, level } : c)),
        ),
      );
    });
  }

  /** Multiclassing: a new class at its first level, below the others. */
  function addClass() {
    update((s) =>
      s.level >= 20
        ? s
        : withClasses(s, [...s.classes, { name: "", subclass: "", level: 1 }]),
    );
  }

  function removeClass(index: number) {
    update((s) =>
      withClassSlots(
        withClasses(
          s,
          s.classes.filter((_, i) => i !== index),
        ),
      ),
    );
  }

  /**
   * Picking a species applies what it grants: fixed ability bonuses go
   * straight onto the scores, its skills are ticked, and speed, senses and
   * languages are filled in unless typed by hand. Whatever the previous
   * species had given is taken back first.
   */
  function setSpecies(value: string) {
    update((s) => {
      // A final score already includes any species adjustment. Without a
      // recorded allocation, switching species must leave it untouched.
      if (s.abilitiesFinal) return { ...s, species: value };
      const prev = speciesByName(s.species);
      const next = speciesByName(value);
      let abilities = s.abilities;
      if (prev && s.asiFrom === prev.name) {
        abilities = shiftAbilities(abilities, prev.asi, -1);
      }
      abilities = shiftAbilities(abilities, s.asiChosen, -1);
      if (next) abilities = shiftAbilities(abilities, next.asi, 1);

      const speedUntouched =
        s.speed === EMPTY_SHEET.speed ||
        (prev !== undefined && s.speed === `${prev.speed} ft.`);
      const prevSenses = prev?.darkvision
        ? `Darkvision ${prev.darkvision} ft.`
        : "";
      const sensesUntouched = s.senses.trim() === "" || s.senses === prevSenses;
      const languagesUntouched =
        s.languages.trim() === "" || s.languages === prev?.languages;

      return {
        ...s,
        species: value,
        abilities,
        asiFrom: next && Object.keys(next.asi).length > 0 ? next.name : "",
        asiChosen: {},
        skills: withGrantedSkills(
          s.skills,
          prev?.skills ?? [],
          next?.skills ?? [],
        ),
        speed: next && speedUntouched ? `${next.speed} ft.` : s.speed,
        senses: sensesUntouched
          ? next?.darkvision
            ? `Darkvision ${next.darkvision} ft.`
            : ""
          : s.senses,
        languages: languagesUntouched && next ? next.languages : s.languages,
      };
    });
  }

  /** Places or removes one bonus point from the species' pool. */
  function adjustChoice(a: Ability, delta: 1 | -1) {
    update((s) => {
      const pool = speciesByName(s.species)?.asiChoice;
      if (!pool) return s;
      const current = s.asiChosen[a] ?? 0;
      const used = Object.values(s.asiChosen).reduce((n, v) => n + (v ?? 0), 0);
      if (delta > 0 && (used >= pool.points || current >= pool.maxPer)) {
        return s;
      }
      if (delta < 0 && current <= 0) return s;
      const asiChosen = { ...s.asiChosen, [a]: current + delta };
      if (asiChosen[a] === 0) delete asiChosen[a];
      return {
        ...s,
        asiChosen,
        abilities: shiftAbilities(s.abilities, { [a]: 1 }, delta),
      };
    });
  }

  /** For sheets made before bonuses applied themselves. */
  function applyAsi() {
    update((s) => {
      const sp = speciesByName(s.species);
      if (!sp || s.asiFrom === sp.name) return s;
      return {
        ...s,
        abilities: shiftAbilities(s.abilities, sp.asi, 1),
        asiFrom: sp.name,
      };
    });
  }

  /** Picking a background swaps its skill proficiencies in. */
  function setBackground(value: string) {
    update((s) => {
      const prev = backgroundByName(s.background);
      const next = backgroundByName(value);
      return {
        ...s,
        background: value,
        skills: withGrantedSkills(
          s.skills,
          prev?.skills ?? [],
          next?.skills ?? [],
        ),
      };
    });
  }

  const classSkills = sheet.classes.flatMap(
    (c) => classByName(c.name)?.skills.from ?? [],
  );
  const multiclass = sheet.classes.length > 1;
  const speciesInfo = speciesByName(sheet.species);
  const pool = sheet.abilitiesFinal ? undefined : speciesInfo?.asiChoice;
  const choiceUsed = Object.values(sheet.asiChosen).reduce(
    (n, v) => n + (v ?? 0),
    0,
  );
  const choiceLeft = pool ? Math.max(0, pool.points - choiceUsed) : 0;
  const fixedApplied =
    speciesInfo !== undefined && sheet.asiFrom === speciesInfo.name;
  const fixedText = speciesInfo
    ? (Object.entries(speciesInfo.asi) as [Ability, number][])
        .map(([k, v]) => `${signed(v)} ${k.toUpperCase()}`)
        .join(", ")
    : "";
  const pb = proficiencyBonus(sheet.level);
  const number = (v: string): number | null => {
    if (v.trim() === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? Math.round(n) : null;
  };

  return (
    // A disabled fieldset switches off every control inside at once; the
    // `sheet-readonly` styles then show the fields as plain values.
    <fieldset
      disabled={readOnly}
      className={`@container min-w-0 space-y-4 rounded-lg border border-ink-800 bg-ink-900/60 p-4 ${
        readOnly ? "sheet-readonly" : ""
      }`}
    >
      {saveError && (
        <SheetDraftError
          failure={saveError}
          draft={sheet}
          host={hostCopy}
          retry={playerSave.retry}
          yieldTo={(host) => {
            if (!rebase(host, latest.current, true)) void playerSave.retry();
          }}
          discard={() => {
            playerSave.discard();
            latest.current = readSheet5e(hostCopy.sheet) ?? EMPTY_SHEET;
            acknowledgedSheet.current = latest.current;
            setSheet(latest.current);
            baseVersion.current = hostCopy.version ?? "";
            acknowledgedFrom.current = element.version;
            setPending(false);
            setSaveError(null);
          }}
        />
      )}
      {/* Identity */}
      <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
        {!onSave && !readOnly && (
          <label className={LABEL}>
            Player
            <select
              value={sheet.owner}
              onChange={(e) => update((s) => ({ ...s, owner: e.target.value }))}
              className={`mt-1 block w-40 ${FIELD}`}
              title="The paired player who may edit this sheet at the table"
            >
              <option value="">Nobody (GM only)</option>
              {registry.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
              {sheet.owner && !registry.some((p) => p.id === sheet.owner) && (
                <option value={sheet.owner}>{sheet.owner} (by name)</option>
              )}
            </select>
          </label>
        )}
        <ClassFields
          row={sheet.classes[0]!}
          index={0}
          multiclass={multiclass}
          onName={setClassName}
          onSubclass={(i, v) => patchClass(i, (c) => ({ ...c, subclass: v }))}
          onLevel={setClassLevel}
        />
        <Combo
          label="Species"
          value={sheet.species}
          onChange={setSpecies}
          options={SPECIES.map((sp) => sp.name)}
          width="w-36"
          placeholder="Human"
        />
        <Combo
          label="Background"
          value={sheet.background}
          onChange={setBackground}
          options={BACKGROUNDS.map((b) => b.name)}
          width="w-36"
          placeholder="Soldier"
        />
        <label className={LABEL}>
          Alignment
          <select
            value={sheet.alignment}
            onChange={(e) =>
              update((s) => ({ ...s, alignment: e.target.value }))
            }
            className={`mt-1 block ${FIELD}`}
          >
            <option value="">—</option>
            {sheet.alignment && !ALIGNMENTS.includes(sheet.alignment) && (
              <option>{sheet.alignment}</option>
            )}
            {ALIGNMENTS.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        </label>
      </div>

      {/* Multiclassing: every class after the first on its own line. */}
      {sheet.classes.slice(1).map((row, i) => (
        <div key={i + 1} className="flex flex-wrap items-end gap-x-4 gap-y-3">
          <ClassFields
            row={row}
            index={i + 1}
            multiclass
            onName={setClassName}
            onSubclass={(idx, v) =>
              patchClass(idx, (c) => ({ ...c, subclass: v }))
            }
            onLevel={setClassLevel}
          />
          <button
            type="button"
            onClick={() => removeClass(i + 1)}
            data-edit-only
            aria-label={`Remove ${row.name.trim() || "this class"}`}
            title="Remove this class and its levels"
            className="mb-1 rounded border border-ink-700 px-2 py-0.5 text-xs text-ink-400 hover:border-red-400/60 hover:text-red-300"
          >
            Remove
          </button>
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-400">
        <button
          type="button"
          onClick={addClass}
          disabled={sheet.level >= 20}
          data-edit-only
          title="Multiclass: add a level in another class"
          className="rounded border border-ink-700 px-2 py-0.5 text-ink-300 hover:border-ember-500/60 hover:text-ember-200 disabled:opacity-40"
        >
          + Add a class
        </button>
        {multiclass && (
          <span>
            Character level {sheet.level} · proficiency {signed(pb)} · a
            subclass is chosen by each class's own level
          </span>
        )}
      </div>

      <Grants sheet={sheet} />

      {/* Abilities */}
      {pool && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-100">
          <span className="font-semibold">
            {speciesInfo?.name}: {choiceLeft === 0 ? "all" : choiceLeft} of{" "}
            {pool.points} bonus {pool.points === 1 ? "point" : "points"}{" "}
            {choiceLeft === 0 ? "placed" : "still to place"}
          </span>
          <span className="text-amber-200/80">
            at most +{pool.maxPer} to one score · use the + and − under each
            score
          </span>
        </div>
      )}
      {sheet.abilitiesFinal && (
        <div
          data-edit-only
          className="flex flex-wrap items-center gap-2 text-xs text-ink-400"
        >
          <span>
            These scores include species bonuses. Changing species keeps them as
            entered.
          </span>
          <button
            type="button"
            className="rounded border border-ink-700 px-2 py-1 text-ink-200 hover:bg-ink-800"
            title="Treat these scores as base scores and enable species adjustments"
            onClick={() =>
              update((s) => ({
                ...s,
                abilitiesFinal: false,
                asiFrom: "",
                asiChosen: {},
              }))
            }
          >
            Use as base scores
          </button>
        </div>
      )}
      {!sheet.abilitiesFinal && speciesInfo && !fixedApplied && fixedText && (
        <div className="flex flex-wrap items-center gap-3 rounded-md border border-ink-700 bg-ink-900 px-3 py-2 text-xs text-ink-300">
          <span>
            {speciesInfo.name} gives {fixedText}. These scores do not include it
            yet.
          </span>
          <button
            type="button"
            onClick={applyAsi}
            data-edit-only
            className="rounded border border-ember-500/50 px-2 py-0.5 text-ember-200 hover:bg-ember-500/15"
          >
            Add to scores
          </button>
        </div>
      )}
      <div className="grid grid-cols-3 gap-2 @lg:grid-cols-6">
        {ABILITIES.map((a) => {
          const chosen = sheet.asiChosen[a] ?? 0;
          const fixed =
            fixedApplied && speciesInfo ? (speciesInfo.asi[a] ?? 0) : 0;
          return (
            <div
              key={a}
              className="flex flex-col items-center rounded-md border border-ink-800 bg-ink-900 px-2 py-2"
            >
              <span className="text-[10px] font-semibold tracking-wider text-ink-500 uppercase">
                {a}
              </span>
              <span className="font-serif text-2xl font-semibold text-ink-100">
                {signed(modifier(sheet.abilities[a]))}
              </span>
              <input
                type="number"
                min={1}
                max={30}
                value={sheet.abilities[a]}
                onChange={(e) =>
                  update((s) => ({
                    ...s,
                    abilities: {
                      ...s.abilities,
                      [a]: Math.max(
                        1,
                        Math.min(30, Number(e.target.value) || 10),
                      ),
                    },
                  }))
                }
                aria-label={`${ABILITY_NAMES[a]} score`}
                className="mt-1 w-14 rounded border border-ink-700 bg-ink-850 px-1 py-0.5 text-center text-xs text-ink-200 outline-none focus:border-ember-500"
              />
              {(fixed > 0 || chosen > 0) && (
                <span className="mt-1 text-[10px] text-ember-300">
                  {fixed > 0 ? `+${fixed} species` : ""}
                  {fixed > 0 && chosen > 0 ? " · " : ""}
                  {chosen > 0 ? `+${chosen} chosen` : ""}
                </span>
              )}
              {pool && (
                <div className="mt-1 flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => adjustChoice(a, -1)}
                    disabled={chosen <= 0}
                    aria-label={`Remove a bonus point from ${ABILITY_NAMES[a]}`}
                    className="h-5 w-5 rounded border border-ink-700 text-xs text-ink-300 hover:bg-ink-800 disabled:opacity-30"
                  >
                    −
                  </button>
                  <span className="w-6 text-center text-xs text-ember-200">
                    {chosen > 0 ? `+${chosen}` : "0"}
                  </span>
                  <button
                    type="button"
                    onClick={() => adjustChoice(a, 1)}
                    disabled={choiceLeft <= 0 || chosen >= pool.maxPer}
                    aria-label={`Add a bonus point to ${ABILITY_NAMES[a]}`}
                    className="h-5 w-5 rounded border border-ink-700 text-xs text-ink-300 hover:bg-ink-800 disabled:opacity-30"
                  >
                    +
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Combat */}
      <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
        <Num
          label="AC"
          value={sheet.ac}
          onChange={(v) => update((s) => ({ ...s, ac: v }))}
        />
        <div className={LABEL}>
          Hit points
          <div className="mt-1 flex items-center gap-1">
            <input
              type="number"
              min={0}
              value={sheet.hp.current ?? ""}
              onChange={(e) =>
                update((s) => ({
                  ...s,
                  hp: { ...s.hp, current: number(e.target.value) },
                }))
              }
              placeholder="now"
              aria-label="Current hit points"
              className={`w-16 ${FIELD}`}
            />
            <span className="text-ink-500">/</span>
            <input
              type="number"
              min={0}
              value={sheet.hp.max ?? ""}
              onChange={(e) =>
                update((s) => ({
                  ...s,
                  hp: { ...s.hp, max: number(e.target.value) },
                }))
              }
              placeholder="max"
              aria-label="Maximum hit points"
              className={`w-16 ${FIELD}`}
            />
            <input
              type="number"
              min={0}
              value={sheet.hp.temp ?? ""}
              onChange={(e) =>
                update((s) => ({
                  ...s,
                  hp: { ...s.hp, temp: number(e.target.value) },
                }))
              }
              placeholder="temp"
              aria-label="Temporary hit points"
              className={`ml-1 w-16 ${FIELD}`}
            />
          </div>
        </div>
        <Text
          label="Speed"
          value={sheet.speed}
          onChange={(v) => update((s) => ({ ...s, speed: v }))}
          width="w-24"
          placeholder="30 ft."
        />
        <Derived
          label="Initiative"
          value={signed(modifier(sheet.abilities.dex))}
        />
        <Derived label="Proficiency" value={signed(pb)} />
        <Derived
          label={multiclass ? "Hit dice" : "Hit die"}
          value={hitDiceText(sheet.classes)}
        />
        <Derived
          label="Passive Perception"
          value={String(passivePerception(sheet))}
        />
      </div>

      {/* Which dice to pick up, and what to add; open for a player at the table. */}
      <RollGuide sheet={sheet} open={onSave !== undefined || readOnly} />

      {/* Saves and skills */}
      <div className="grid gap-4 @2xl:grid-cols-[17rem_1fr]">
        <div>
          <div className={LABEL}>Saving throws</div>
          <div className="mt-1.5 grid grid-cols-3 gap-1.5">
            {ABILITIES.map((a) => (
              <ChoiceChip
                key={a}
                active={sheet.saves.includes(a)}
                onClick={() =>
                  update((s) => ({ ...s, saves: toggle(s.saves, a) }))
                }
                title={`${ABILITY_NAMES[a]} saving throw`}
                value={signed(saveBonus(sheet, a))}
              >
                {a.toUpperCase()}
              </ChoiceChip>
            ))}
          </div>
        </div>
        <div>
          <div className={LABEL}>
            Skills
            <span className="ml-2 text-ink-600">
              click for proficiency, click again for expertise · dot marks a
              class skill choice
            </span>
          </div>
          <div className="mt-1.5 grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-1.5">
            {SKILLS.map((sk) => {
              const expert = sheet.expertise.includes(sk.id);
              const prof = expert || sheet.skills.includes(sk.id);
              return (
                <ChoiceChip
                  key={sk.id}
                  active={prof}
                  strong={expert}
                  onClick={() =>
                    update((s) => {
                      if (s.expertise.includes(sk.id)) {
                        return {
                          ...s,
                          expertise: s.expertise.filter((x) => x !== sk.id),
                          skills: s.skills.filter((x) => x !== sk.id),
                        };
                      }
                      if (s.skills.includes(sk.id)) {
                        return { ...s, expertise: [...s.expertise, sk.id] };
                      }
                      return { ...s, skills: [...s.skills, sk.id] };
                    })
                  }
                  title={`${sk.name} (${ABILITY_NAMES[sk.ability]})`}
                  value={signed(skillBonus(sheet, sk))}
                >
                  {classSkills.includes(sk.id) && (
                    <span className="mr-1 text-ember-400" aria-hidden="true">
                      •
                    </span>
                  )}
                  {sk.name} <span className="text-ink-500">{sk.ability}</span>
                </ChoiceChip>
              );
            })}
          </div>
        </div>
      </div>

      {/* Senses and languages */}
      <div className="flex flex-wrap gap-4">
        <Text
          label="Senses"
          value={sheet.senses}
          onChange={(v) => update((s) => ({ ...s, senses: v }))}
          width="w-72"
          placeholder="Darkvision 60 ft."
        />
        <Text
          label="Languages"
          value={sheet.languages}
          onChange={(v) => update((s) => ({ ...s, languages: v }))}
          width="w-72"
          placeholder="Common, Elvish"
        />
      </div>

      <SheetExtras
        sheet={sheet}
        update={update}
        character={element.id}
        asGm={!onSave && !readOnly}
      />
    </fieldset>
  );
}

/**
 * One class's fields: name, subclass and the levels taken in it. The first
 * class sits in the identity row; later ones each get a line of their own.
 */
function ClassFields({
  row,
  index,
  multiclass,
  onName,
  onSubclass,
  onLevel,
}: {
  row: ClassLevel;
  index: number;
  multiclass: boolean;
  onName: (index: number, value: string) => void;
  onSubclass: (index: number, value: string) => void;
  onLevel: (index: number, value: number) => void;
}) {
  const cls = classByName(row.name);
  const subAt = subclassLevel(row.name);
  const tooEarly = cls !== undefined && row.level < subAt;
  return (
    <>
      <Combo
        label={index === 0 ? "Class" : `Class ${index + 1}`}
        value={row.name}
        onChange={(v) => onName(index, v)}
        options={CLASSES.map((c) => c.name)}
        width="w-32"
        placeholder={index === 0 ? "Fighter" : "Rogue"}
      />
      <Combo
        label="Subclass"
        value={row.subclass}
        onChange={(v) => onSubclass(index, v)}
        options={cls?.subclasses ?? CLASSES.flatMap((c) => c.subclasses)}
        width="w-44"
        placeholder={
          tooEarly
            ? `at ${cls.name} level ${subAt}`
            : (cls?.subclasses[0] ?? "Champion")
        }
      />
      <label className={LABEL}>
        {multiclass ? `${cls?.name ?? "Class"} level` : "Level"}
        <input
          type="number"
          min={1}
          max={20}
          value={row.level}
          onChange={(e) => onLevel(index, Number(e.target.value))}
          className={`mt-1 block w-16 ${FIELD}`}
        />
      </label>
    </>
  );
}

function skillName(id: string): string {
  return SKILLS.find((s) => s.id === id)?.name ?? id;
}

/** What the chosen classes, species and background give, in one glance. */
function Grants({ sheet }: { sheet: Sheet5e }) {
  const classes = sheet.classes
    .map((c, i) => ({ info: classByName(c.name), index: i }))
    .filter((c) => c.info !== undefined);
  const sp = speciesByName(sheet.species);
  const bg = backgroundByName(sheet.background);
  if (classes.length === 0 && !sp && !bg) return null;

  const fixed = sp
    ? (Object.entries(sp.asi) as [Ability, number][])
        .map(([a, n]) => `${signed(n)} ${a.toUpperCase()}`)
        .join(", ")
    : "";

  return (
    <div className="space-y-1.5 rounded-md border border-ink-800 bg-ink-900/60 px-3 py-2 text-[11px] leading-relaxed text-ink-400">
      {classes.map(({ info, index }) => {
        const cls = info!;
        const from =
          cls.skills.from.length > 0
            ? ` from ${cls.skills.from.map(skillName).join(", ")}`
            : " of any";
        return index === 0 ? (
          <GrantRow key={index} label={cls.name}>
            Hit die d{cls.hitDie} · Saves{" "}
            {cls.saves.map((a) => a.toUpperCase()).join(" and ")} · Skills:
            choose {cls.skills.choose}
            {from} · Armour: {cls.armor} · Weapons: {cls.weapons}
          </GrantRow>
        ) : (
          <GrantRow key={index} label={`${cls.name} (multiclass)`}>
            Hit die d{cls.hitDie} · No new saving throws ·{" "}
            {multiclassSkillText(cls.name, from)} · Subclass at {cls.name} level{" "}
            {subclassLevel(cls.name)}
          </GrantRow>
        );
      })}
      {sp && (
        <GrantRow label={sp.name}>
          {!sheet.abilitiesFinal && fixed
            ? `Ability scores ${fixed}${sheet.asiFrom === sp.name ? " (applied)" : ""} · `
            : ""}
          {!sheet.abilitiesFinal && sp.asiChoice
            ? `${sp.asiChoice.points} bonus ${sp.asiChoice.points === 1 ? "point" : "points"} of your choice, at most +${sp.asiChoice.maxPer} per score · `
            : ""}
          Speed {sp.speed} ft. · {sp.size}
          {sp.darkvision ? ` · Darkvision ${sp.darkvision} ft.` : ""}
          {sp.skills?.length
            ? ` · Skills: ${sp.skills.map(skillName).join(", ")}`
            : ""}
          {sp.traits.length > 0 ? ` · Traits: ${sp.traits.join(", ")}` : ""} ·
          Languages: {sp.languages}
        </GrantRow>
      )}
      {bg && (
        <GrantRow label={bg.name}>
          Skills:{" "}
          {[
            ...bg.skills.map(skillName),
            ...(bg.choose
              ? [
                  `choose ${bg.choose.count} of ${bg.choose.from.map(skillName).join(", ")}`,
                ]
              : []),
          ].join(", ") || "none"}
          {bg.tools ? ` · Tools: ${bg.tools}` : ""}
          {bg.languages ? ` · Languages: ${bg.languages}` : ""}
        </GrantRow>
      )}
    </div>
  );
}

/** The skills a class grants when taken after the first, by the book. */
function multiclassSkillText(className: string, from: string): string {
  switch (className) {
    case "Bard":
      return "Skills: choose 1 of any";
    case "Ranger":
    case "Rogue":
      return `Skills: choose 1${from}`;
    default:
      return "No new skills";
  }
}

function GrantRow({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <span className="font-semibold text-ink-200">{label}</span>
      <span className="mx-1.5 text-ink-600">·</span>
      {children}
    </div>
  );
}

/** A text field with suggestions: pick from the list or type anything. */
function Combo({
  label,
  value,
  onChange,
  options,
  width,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: string[];
  width: string;
  placeholder?: string;
}) {
  const listId = useId();
  return (
    <label className={LABEL}>
      {label}
      <input
        list={listId}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        autoComplete="off"
        className={`mt-1 block ${width} ${FIELD} placeholder:text-ink-600`}
      />
      <datalist id={listId}>
        {options.map((o) => (
          <option key={o} value={o} />
        ))}
      </datalist>
    </label>
  );
}

function toggle<T>(list: T[], item: T): T[] {
  return list.includes(item) ? list.filter((x) => x !== item) : [...list, item];
}

function Text({
  label,
  value,
  onChange,
  width,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  width: string;
  placeholder?: string;
}) {
  return (
    <label className={LABEL}>
      {label}
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={`mt-1 block ${width} ${FIELD} placeholder:text-ink-600`}
      />
    </label>
  );
}

function Num({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number | null;
  onChange: (v: number | null) => void;
}) {
  return (
    <label className={LABEL}>
      {label}
      <input
        type="number"
        value={value ?? ""}
        onChange={(e) => {
          const v = e.target.value.trim();
          onChange(v === "" ? null : Math.round(Number(v)) || 0);
        }}
        className={`mt-1 block w-16 ${FIELD}`}
      />
    </label>
  );
}

function Derived({ label, value }: { label: string; value: string }) {
  return (
    <div className={LABEL}>
      {label}
      <div className="mt-1 rounded-md border border-ink-800 bg-ink-900/60 px-2 py-1 text-center font-serif text-base text-ink-100">
        {value}
      </div>
    </div>
  );
}

/**
 * One cell of the saves or skills grid: the name on the left, the bonus
 * pinned to the right, so a column of chips reads like a table however
 * long the names are.
 */
export type { Ability };
