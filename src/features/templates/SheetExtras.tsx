import { X } from "lucide-react";
import { RowItemLink } from "@/features/stash/RowItemLink";
import { SheetActions } from "./SheetActions";
import { Proficiencies, Resources } from "./SheetResources";
import {
  Section,
  AddButton,
  FIELD,
  SMALL,
  ICON_BTN,
  type Update,
} from "./SheetSection";
import { withClassSlots } from "./dnd5e-build";

import {
  ABILITIES,
  CONDITIONS,
  inventoryWeight,
  modifier,
  newId,
  proficiencyBonus,
  signed,
  spellAttackBonus,
  spellSaveDc,
  type Ability,
  type Sheet5e,
} from "./dnd5e-model";

// The tables below lay a row out in named columns when the sheet is wide.
// In a narrow sheet (a phone, or a tall monitor where the editor pane is
// slim) the same cells wrap onto two lines instead, with the free-text cell
// (notes, description) spanning the second line, and the column headings
// are left out; the fields' placeholders say what each one is. The widths
// are container queries against the sheet itself, not the window.
const ROW = "grid items-center gap-x-2 gap-y-1";
const HEAD = "hidden gap-x-2 text-[10px] text-ink-500 uppercase @2xl:grid";
const FEATURE_COLS =
  "grid-cols-[1fr_1fr_auto] @2xl:grid-cols-[12rem_8rem_1fr_auto]";
const SPELL_COLS =
  "grid-cols-[1fr_5.5rem_6rem] @2xl:grid-cols-[1fr_5.5rem_6rem_1fr_auto]";
const ITEM_COLS =
  "grid-cols-[1fr_4rem_5rem] @2xl:grid-cols-[1fr_4rem_5rem_1fr_auto]";
/** The free-text cell: the whole line on a phone, one column otherwise. */
const WIDE_CELL = "col-span-2 @2xl:col-span-1";

/**
 * The rest of a player character's sheet, below the stats: what they fight
 * with, what they can do, what they cast, what they carry, who they are,
 * and how they are doing right now. Each part folds away.
 */
export function SheetExtras({
  sheet,
  update,
  character,
  asGm,
}: {
  sheet: Sheet5e;
  update: Update;
  character: string;
  /** The GM's own editor, not a player's view of the sheet. */
  asGm: boolean;
}) {
  return (
    <div className="space-y-3">
      <Proficiencies sheet={sheet} update={update} />
      <Resources sheet={sheet} update={update} />
      <SheetActions sheet={sheet} update={update} />
      <Features sheet={sheet} update={update} />
      <Spellcasting sheet={sheet} update={update} />
      <Inventory
        sheet={sheet}
        update={update}
        character={character}
        asGm={asGm}
      />
      <Personality sheet={sheet} update={update} />
      <Status sheet={sheet} update={update} />
    </div>
  );
}

/** Removing an item or spell leaves the actual action intact. An empty
 * link explicitly clears it when the host merges surviving rows by ID. */
function unlink(sheet: Sheet5e, key: "itemId" | "spellId", id: string) {
  const clear = <T extends { itemId?: string; spellId?: string }>(row: T) =>
    row[key] === id ? { ...row, [key]: "" } : row;
  return {
    actions: sheet.actions.map(clear),
    attacks: sheet.attacks.map(clear),
  };
}

// ---- Features and traits -----------------------------------------------------

function Features({ sheet, update }: { sheet: Sheet5e; update: Update }) {
  const set = (id: string, patch: Partial<Sheet5e["features"][number]>) =>
    update((s) => ({
      ...s,
      features: s.features.map((f) => (f.id === id ? { ...f, ...patch } : f)),
    }));
  return (
    <Section title="Features and traits" count={sheet.features.length}>
      {sheet.features.map((f) => (
        <div key={f.id} className={`${ROW} ${FEATURE_COLS}`}>
          <input
            value={f.name}
            onChange={(e) => set(f.id, { name: e.target.value })}
            placeholder="Second Wind"
            className={SMALL}
          />
          <input
            value={f.source}
            onChange={(e) => set(f.id, { source: e.target.value })}
            placeholder="Fighter 1"
            className={SMALL}
          />
          <input
            value={f.notes}
            onChange={(e) => set(f.id, { notes: e.target.value })}
            placeholder="Bonus action, 1d10 + level, once per short rest"
            className={`${SMALL} col-span-3 @2xl:col-span-1`}
          />
          <button
            type="button"
            onClick={() =>
              update((s) => ({
                ...s,
                features: s.features.filter((x) => x.id !== f.id),
              }))
            }
            aria-label={`Remove ${f.name || "feature"}`}
            // On a phone the description takes the second line, so the
            // cross stays on the first, after the source.
            className={`${ICON_BTN} col-start-3 row-start-1 @2xl:col-start-auto @2xl:row-start-auto`}
          >
            <X size={13} />
          </button>
        </div>
      ))}
      <AddButton
        label="Add feature"
        onClick={() =>
          update((s) => ({
            ...s,
            features: [
              ...s.features,
              { id: newId(), name: "", source: "", notes: "" },
            ],
          }))
        }
      />
    </Section>
  );
}

// ---- Spellcasting --------------------------------------------------------------

const SLOT_LEVELS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"] as const;

function Spellcasting({ sheet, update }: { sheet: Sheet5e; update: Update }) {
  const sc = sheet.spellcasting;
  const ability = sc.ability || null;
  const canAuto =
    !sc.slotsAuto &&
    withClassSlots({ ...sheet, spellcasting: { ...sc, slotsAuto: true } })
      .spellcasting.slotsAuto;
  const pb = proficiencyBonus(sheet.level);
  const hasSlots =
    SLOT_LEVELS.some((l) => (sc.slots[l]?.max ?? 0) > 0) || sc.pact !== null;
  const setPact = (pact: Sheet5e["spellcasting"]["pact"], byHand = false) =>
    update((s) => ({
      ...s,
      spellcasting: {
        ...s.spellcasting,
        pact,
        slotsAuto: byHand ? false : s.spellcasting.slotsAuto,
      },
    }));
  const spells = [...sc.spells].sort(
    (a, b) => a.level - b.level || a.name.localeCompare(b.name),
  );
  const setSpell = (
    id: string,
    patch: Partial<Sheet5e["spellcasting"]["spells"][number]>,
  ) =>
    update((s) => ({
      ...s,
      spellcasting: {
        ...s.spellcasting,
        spells: s.spellcasting.spells.map((x) =>
          x.id === id ? { ...x, ...patch } : x,
        ),
      },
    }));

  return (
    <Section
      title="Spellcasting"
      count={sc.spells.length}
      open={ability !== null || sc.spells.length > 0 || hasSlots}
      right={
        hasSlots ? (
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              update((s) => ({
                ...s,
                spellcasting: {
                  ...s.spellcasting,
                  slots: Object.fromEntries(
                    Object.entries(s.spellcasting.slots).map(([l, r]) => [
                      l,
                      { ...r, used: 0 },
                    ]),
                  ),
                  pact: s.spellcasting.pact
                    ? { ...s.spellcasting.pact, used: 0 }
                    : null,
                },
              }));
            }}
            className="rounded border border-ink-700 px-2 py-0.5 text-[10px] font-normal normal-case tracking-normal text-ink-300 hover:bg-ink-800"
          >
            Long rest · restore slots
          </button>
        ) : undefined
      }
    >
      <div className="flex flex-wrap items-end gap-4">
        <label className="text-[11px] text-ink-400">
          Spellcasting ability
          <select
            value={sc.ability}
            onChange={(e) =>
              update((s) => ({
                ...s,
                spellcasting: {
                  ...s.spellcasting,
                  ability: e.target.value as Ability | "",
                },
              }))
            }
            className={`mt-1 block ${FIELD}`}
          >
            <option value="">None</option>
            {ABILITIES.map((a) => (
              <option key={a} value={a}>
                {a.toUpperCase()}
              </option>
            ))}
          </select>
        </label>
        {ability && (
          <>
            <Derived label="Spell save DC" value={String(spellSaveDc(sheet))} />
            <Derived
              label="Spell attack"
              value={signed(spellAttackBonus(sheet))}
            />
            <Derived
              label="Modifier"
              value={signed(modifier(sheet.abilities[ability]))}
            />
            <Derived label="Proficiency" value={signed(pb)} />
          </>
        )}
      </div>

      <div>
        <div className="mb-1 text-[11px] text-ink-400">
          Spell slots
          <span className="ml-2 text-ink-600">
            used / max ·{" "}
            {sc.slotsAuto ? "maximums follow classes" : "manual maximums"}
            {sheet.classes.length > 1 ? " · Pact Magic stays separate" : ""}
          </span>
          {!sc.slotsAuto &&
            (canAuto ? (
              <button
                type="button"
                data-edit-only
                className="ml-2 text-ember-200 underline"
                onClick={() =>
                  update((s) =>
                    withClassSlots({
                      ...s,
                      spellcasting: { ...s.spellcasting, slotsAuto: true },
                    }),
                  )
                }
              >
                Recalculate from classes
              </button>
            ) : (
              <span className="ml-2 text-amber-200">
                Automatic slots would remove spent uses. Review the used counts
                first.
              </span>
            ))}
        </div>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(4.75rem,1fr))] gap-1.5">
          {SLOT_LEVELS.map((l) => {
            const row = sc.slots[l] ?? { max: 0, used: 0 };
            return (
              <div
                key={l}
                className={`flex flex-col items-center rounded-md border px-1 py-1 ${
                  row.max > 0
                    ? "border-ink-700 bg-ink-900"
                    : "border-ink-800 bg-ink-900/40 opacity-60"
                }`}
              >
                <span className="text-[10px] text-ink-500">
                  {l}
                  {l === "1"
                    ? "st"
                    : l === "2"
                      ? "nd"
                      : l === "3"
                        ? "rd"
                        : "th"}
                </span>
                <div className="flex items-center gap-0.5">
                  <input
                    type="number"
                    min={0}
                    max={row.max}
                    value={sc.slots[l] ? row.used : ""}
                    placeholder="—"
                    onChange={(e) =>
                      update((s) => ({
                        ...s,
                        spellcasting: {
                          ...s.spellcasting,
                          slots: {
                            ...s.spellcasting.slots,
                            [l]: {
                              ...row,
                              used: Math.max(
                                0,
                                Math.min(
                                  row.max,
                                  Math.round(Number(e.target.value)) || 0,
                                ),
                              ),
                            },
                          },
                        },
                      }))
                    }
                    aria-label={`Level ${l} slots used`}
                    className="w-7 rounded border border-ink-700 bg-ink-850 px-0.5 text-center text-xs text-ink-200 outline-none focus:border-ember-500"
                  />
                  <span className="text-ink-600">/</span>
                  <input
                    type="number"
                    min={row.used}
                    max={999}
                    value={sc.slots[l] ? row.max : ""}
                    placeholder="—"
                    onChange={(e) =>
                      update((s) => ({
                        ...s,
                        spellcasting: {
                          ...s.spellcasting,
                          slotsAuto: false,
                          slots: {
                            ...s.spellcasting.slots,
                            [l]: {
                              max: Math.max(
                                row.used,
                                Math.min(
                                  999,
                                  Math.round(Number(e.target.value)) || 0,
                                ),
                              ),
                              used: row.used,
                            },
                          },
                        },
                      }))
                    }
                    aria-label={`Level ${l} slots`}
                    className="w-7 rounded border border-ink-700 bg-ink-850 px-0.5 text-center text-xs text-ink-200 outline-none focus:border-ember-500"
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Pact Magic: a warlock's own slots, all of one level, back on a short rest. */}
      {sc.pact ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-ink-700 bg-ink-900 px-2.5 py-1.5 text-[11px] text-ink-400">
          <span className="font-semibold text-ink-200">Pact Magic</span>
          <span className="flex items-center gap-0.5">
            <input
              type="number"
              min={0}
              max={sc.pact.max}
              value={sc.pact.used}
              onChange={(e) =>
                setPact({
                  ...sc.pact!,
                  used: Math.max(
                    0,
                    Math.min(
                      sc.pact!.max,
                      Math.round(Number(e.target.value)) || 0,
                    ),
                  ),
                })
              }
              aria-label="Pact Magic slots used"
              className="w-7 rounded border border-ink-700 bg-ink-850 px-0.5 text-center text-xs text-ink-200 outline-none focus:border-ember-500"
            />
            <span className="text-ink-600">/</span>
            <input
              type="number"
              min={sc.pact.used}
              max={999}
              value={sc.pact.max}
              onChange={(e) => {
                const max = Math.max(
                  sc.pact!.used,
                  Math.min(999, Math.round(Number(e.target.value)) || 0),
                );
                setPact(
                  max === 0
                    ? null
                    : { ...sc.pact!, max, used: Math.min(sc.pact!.used, max) },
                  true,
                );
              }}
              aria-label="Pact Magic slots"
              className="w-7 rounded border border-ink-700 bg-ink-850 px-0.5 text-center text-xs text-ink-200 outline-none focus:border-ember-500"
            />
          </span>
          <span className="flex items-center gap-1">
            slots of level
            <input
              type="number"
              min={1}
              max={5}
              value={sc.pact.level}
              onChange={(e) =>
                setPact(
                  {
                    ...sc.pact!,
                    level: Math.max(
                      1,
                      Math.min(5, Number(e.target.value) || 1),
                    ),
                  },
                  true,
                )
              }
              aria-label="Pact Magic slot level"
              className="w-7 rounded border border-ink-700 bg-ink-850 px-0.5 text-center text-xs text-ink-200 outline-none focus:border-ember-500"
            />
          </span>
          <button
            type="button"
            onClick={() => setPact({ ...sc.pact!, used: 0 })}
            data-edit-only
            className="rounded border border-ink-700 px-2 py-0.5 text-[10px] text-ink-300 hover:bg-ink-800"
          >
            Short rest · restore pact slots
          </button>
        </div>
      ) : (
        !sc.slotsAuto && (
          <button
            type="button"
            onClick={() => setPact({ level: 1, max: 1, used: 0 }, true)}
            data-edit-only
            className="text-[11px] text-ink-500 hover:text-ink-300"
          >
            + Pact Magic slots
          </button>
        )
      )}

      <h4 className="text-xs font-semibold text-ink-300">Spell list</h4>
      {spells.length > 0 && (
        <div className={`${HEAD} ${SPELL_COLS}`}>
          <span>Spell</span>
          <span>Level</span>
          <span>Prepared</span>
          <span>Notes</span>
          <span />
        </div>
      )}
      {spells.map((sp) => (
        <div key={sp.id} className={`${ROW} ${SPELL_COLS}`}>
          <input
            value={sp.name}
            onChange={(e) => setSpell(sp.id, { name: e.target.value })}
            placeholder="Fireball"
            className={SMALL}
          />
          <select
            value={sp.level}
            onChange={(e) => setSpell(sp.id, { level: Number(e.target.value) })}
            className={SMALL}
          >
            <option value={0}>Cantrip</option>
            {SLOT_LEVELS.map((l) => (
              <option key={l} value={Number(l)}>
                Level {l}
              </option>
            ))}
          </select>
          <select
            value={sp.prepared === null ? "" : sp.prepared ? "yes" : "no"}
            onChange={(e) =>
              setSpell(sp.id, {
                prepared:
                  e.target.value === "" ? null : e.target.value === "yes",
              })
            }
            aria-label={`${sp.name || "Spell"} prepared`}
            className={SMALL}
          >
            <option value="">Unknown</option>
            <option value="yes">Yes</option>
            <option value="no">No</option>
          </select>
          <input
            value={sp.notes}
            onChange={(e) => setSpell(sp.id, { notes: e.target.value })}
            placeholder="8d6 fire, 20 ft radius, DEX save"
            className={`${SMALL} ${WIDE_CELL}`}
          />
          <button
            type="button"
            onClick={() =>
              update((s) => ({
                ...s,
                ...unlink(s, "spellId", sp.id),
                spellcasting: {
                  ...s.spellcasting,
                  spells: s.spellcasting.spells.filter((x) => x.id !== sp.id),
                },
              }))
            }
            aria-label={`Remove ${sp.name || "spell"}`}
            className={ICON_BTN}
          >
            <X size={13} />
          </button>
        </div>
      ))}
      <AddButton
        label="Add spell"
        onClick={() =>
          update((s) => ({
            ...s,
            spellcasting: {
              ...s.spellcasting,
              spells: [
                ...s.spellcasting.spells,
                { id: newId(), name: "", level: 0, prepared: true, notes: "" },
              ],
            },
          }))
        }
      />
    </Section>
  );
}

// ---- Inventory and coin ----------------------------------------------------------

const COINS = ["pp", "gp", "ep", "sp", "cp"] as const;

function Inventory({
  sheet,
  update,
  character,
  asGm,
}: {
  sheet: Sheet5e;
  update: Update;
  character: string;
  asGm: boolean;
}) {
  const set = (id: string, patch: Partial<Sheet5e["inventory"][number]>) =>
    update((s) => ({
      ...s,
      inventory: s.inventory.map((i) => (i.id === id ? { ...i, ...patch } : i)),
    }));
  const totalWeight = inventoryWeight(sheet.inventory);
  return (
    <Section
      title="Inventory and coin"
      count={sheet.inventory.length}
      right={
        totalWeight > 0 ? (
          <span className="font-normal normal-case tracking-normal text-ink-500">
            {Math.round(totalWeight * 10) / 10} lb
          </span>
        ) : undefined
      }
    >
      <div className="flex flex-wrap items-end gap-3">
        {COINS.map((c) => (
          <label key={c} className="text-[11px] text-ink-400 uppercase">
            {c}
            <input
              type="number"
              min={0}
              value={sheet.currency[c]}
              onChange={(e) =>
                update((s) => ({
                  ...s,
                  currency: {
                    ...s.currency,
                    [c]: Math.max(0, Math.round(Number(e.target.value)) || 0),
                  },
                }))
              }
              className={`mt-1 block w-20 ${FIELD} font-mono`}
            />
          </label>
        ))}
      </div>
      {sheet.inventory.length > 0 && (
        <div className={`${HEAD} ${ITEM_COLS}`}>
          <span>Item</span>
          <span>Qty</span>
          <span>Weight</span>
          <span>Notes</span>
          <span />
        </div>
      )}
      {sheet.inventory.map((i) => (
        <div key={i.id} className={`${ROW} ${ITEM_COLS}`}>
          <input
            value={i.name}
            onChange={(e) => set(i.id, { name: e.target.value })}
            placeholder="Rope, 50 ft"
            className={SMALL}
          />
          <input
            type="number"
            min={0}
            value={i.qty}
            onChange={(e) =>
              set(i.id, {
                qty: Math.max(0, Math.round(Number(e.target.value)) || 0),
              })
            }
            className={`${SMALL} text-center`}
          />
          <input
            value={i.weight}
            onChange={(e) => set(i.id, { weight: e.target.value })}
            placeholder="10"
            className={`${SMALL} text-center font-mono`}
          />
          <input
            value={i.notes}
            onChange={(e) => set(i.id, { notes: e.target.value })}
            placeholder=""
            className={`${SMALL} ${WIDE_CELL}`}
          />
          <button
            type="button"
            onClick={() =>
              update((s) => ({
                ...s,
                ...unlink(s, "itemId", i.id),
                inventory: s.inventory.filter((x) => x.id !== i.id),
              }))
            }
            aria-label={`Remove ${i.name || "item"}`}
            className={ICON_BTN}
          >
            <X size={13} />
          </button>
          <RowItemLink
            character={character}
            row={i.id}
            name={i.name}
            asGm={asGm}
          />
        </div>
      ))}
      <AddButton
        label="Add item"
        onClick={() =>
          update((s) => ({
            ...s,
            inventory: [
              ...s.inventory,
              { id: newId(), name: "", qty: 1, weight: "", notes: "" },
            ],
          }))
        }
      />
    </Section>
  );
}

// ---- Personality ---------------------------------------------------------------

function Personality({ sheet, update }: { sheet: Sheet5e; update: Update }) {
  const fields: [keyof Sheet5e["personality"], string, string][] = [
    ["traits", "Personality traits", "Two things anyone notices quickly."],
    ["ideals", "Ideals", "What they believe in."],
    ["bonds", "Bonds", "Who or what they would not abandon."],
    ["flaws", "Flaws", "What gets them into trouble."],
  ];
  return (
    <Section
      title="Personality"
      open={Object.values(sheet.personality).some((v) => v.trim() !== "")}
    >
      <div className="grid gap-3 @lg:grid-cols-2">
        {fields.map(([key, label, hint]) => (
          <label key={key} className="text-[11px] text-ink-400">
            {label}
            <textarea
              value={sheet.personality[key]}
              onChange={(e) =>
                update((s) => ({
                  ...s,
                  personality: { ...s.personality, [key]: e.target.value },
                }))
              }
              placeholder={hint}
              rows={2}
              className={`mt-1 block w-full resize-y ${FIELD}`}
            />
          </label>
        ))}
      </div>
    </Section>
  );
}

// ---- Status ---------------------------------------------------------------------

function Status({ sheet, update }: { sheet: Sheet5e; update: Update }) {
  const st = sheet.status;
  const setStatus = (patch: Partial<Sheet5e["status"]>) =>
    update((s) => ({ ...s, status: { ...s.status, ...patch } }));
  const pips = (kind: "successes" | "failures") => (
    <div className="flex items-center gap-1">
      {[1, 2, 3].map((n) => {
        const on = st.deathSaves[kind] >= n;
        return (
          <button
            key={n}
            type="button"
            onClick={() =>
              setStatus({
                deathSaves: {
                  ...st.deathSaves,
                  [kind]: on && st.deathSaves[kind] === n ? n - 1 : n,
                },
              })
            }
            aria-label={`${kind} ${n}`}
            aria-pressed={on}
            className={`h-4 w-4 rounded-full border ${
              on
                ? kind === "successes"
                  ? "border-green-400 bg-green-500/70"
                  : "border-red-400 bg-red-500/70"
                : "border-ink-600"
            }`}
          />
        );
      })}
    </div>
  );
  return (
    <Section title="Right now">
      <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
        <label className="flex items-center gap-2 text-sm text-ink-200">
          <input
            type="checkbox"
            checked={st.inspiration}
            onChange={(e) => setStatus({ inspiration: e.target.checked })}
            className="h-4 w-4 accent-ember-500"
          />
          Inspiration
        </label>
        <div className="text-[11px] text-ink-400">
          Death saves
          <div className="mt-1 flex items-center gap-3 text-xs">
            <span className="flex items-center gap-2">
              <span className="text-ink-500">Successes</span>
              {pips("successes")}
            </span>
            <span className="flex items-center gap-2">
              <span className="text-ink-500">Failures</span>
              {pips("failures")}
            </span>
            {(st.deathSaves.successes > 0 || st.deathSaves.failures > 0) && (
              <button
                type="button"
                onClick={() =>
                  setStatus({ deathSaves: { successes: 0, failures: 0 } })
                }
                className="text-ink-500 hover:text-ink-200"
              >
                reset
              </button>
            )}
          </div>
        </div>
        <label className="text-[11px] text-ink-400">
          Hit dice used
          <div className="mt-1 flex items-center gap-1">
            <input
              type="number"
              min={0}
              max={sheet.level}
              value={st.hitDiceUsed}
              onChange={(e) =>
                setStatus({
                  hitDiceUsed: Math.max(
                    0,
                    Math.min(sheet.level, Number(e.target.value) || 0),
                  ),
                })
              }
              className={`w-14 ${FIELD}`}
            />
            <span className="text-xs text-ink-500">of {sheet.level}</span>
          </div>
        </label>
        <label className="text-[11px] text-ink-400">
          Exhaustion
          <select
            value={st.exhaustion}
            onChange={(e) => setStatus({ exhaustion: Number(e.target.value) })}
            className={`mt-1 block ${FIELD}`}
          >
            {[0, 1, 2, 3, 4, 5, 6].map((n) => (
              <option key={n} value={n}>
                {n === 0 ? "None" : `Level ${n}`}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div>
        <div className="text-[11px] text-ink-400">Conditions</div>
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {CONDITIONS.map((c) => {
            const on = st.conditions.includes(c);
            return (
              <button
                key={c}
                type="button"
                onClick={() =>
                  setStatus({
                    conditions: on
                      ? st.conditions.filter((x) => x !== c)
                      : [...st.conditions, c],
                  })
                }
                aria-pressed={on}
                className={`rounded-full border px-2 py-0.5 text-[11px] ${
                  on
                    ? "border-red-400/70 bg-red-500/15 text-red-200"
                    : "border-ink-700 text-ink-400 hover:border-ink-500 hover:text-ink-200"
                }`}
              >
                {c}
              </button>
            );
          })}
        </div>
      </div>
    </Section>
  );
}

function Derived({ label, value }: { label: string; value: string }) {
  return (
    <div className="text-[11px] text-ink-400">
      {label}
      <div className="mt-1 rounded-md border border-ink-800 bg-ink-900/60 px-2 py-1 text-center font-serif text-base text-ink-100">
        {value}
      </div>
    </div>
  );
}
