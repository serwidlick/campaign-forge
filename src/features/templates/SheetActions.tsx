import { useState } from "react";
import { X } from "lucide-react";
import { actionGuide } from "@/lib/sheet-5e.js";
import {
  ABILITIES,
  ABILITY_NAMES,
  ATTACK_KINDS,
  attackRoll,
  formatRoll,
  newId,
  previewAction,
  rollTotal,
  shillelaghAttack,
  signed,
  type Action,
  type Attack,
  type AttackKind,
  type Sheet5e,
} from "./dnd5e-model";
import {
  AddButton,
  ICON_BTN,
  Section,
  SMALL,
  TEXT_BUTTON,
  type Update,
} from "./SheetSection";

type Props = { sheet: Sheet5e; update: Update };
const CARD =
  "space-y-2 rounded-md border border-ink-800 bg-ink-900 p-2 text-[11px] text-ink-400";

function Links({
  sheet,
  row,
  onChange,
}: {
  sheet: Sheet5e;
  row: Attack | Action;
  onChange: (patch: Pick<Action, "spellId" | "itemId">) => void;
}) {
  const spell = sheet.spellcasting.spells.find((s) => s.id === row.spellId);
  const item = sheet.inventory.find((i) => i.id === row.itemId);
  const label = [spell?.name, item?.name].filter(Boolean).join(" · ");
  if (
    !row.itemId &&
    !row.spellId &&
    !sheet.inventory.length &&
    !sheet.spellcasting.spells.length
  )
    return null;
  return (
    <details
      className="min-w-28 flex-1 [overflow-wrap:anywhere]"
      data-edit-only={label ? undefined : true}
    >
      <summary className="cursor-pointer text-ink-400 hover:text-ink-200">
        {label ? `Linked to ${label}` : "Link a spell or item"}
      </summary>
      <div className="mt-1 grid gap-2 @md:grid-cols-2">
        <select
          className={SMALL}
          aria-label="Linked spell"
          value={row.spellId ?? ""}
          onChange={(e) => onChange({ spellId: e.target.value })}
        >
          <option value="">No linked spell</option>
          {sheet.spellcasting.spells.map((sp, i) => (
            <option key={sp.id} value={sp.id}>
              {sp.name || `Spell ${i + 1}`}
            </option>
          ))}
        </select>
        <select
          className={SMALL}
          aria-label="Linked item"
          value={row.itemId ?? ""}
          onChange={(e) => onChange({ itemId: e.target.value })}
        >
          <option value="">No linked item</option>
          {sheet.inventory.map((it, i) => (
            <option key={it.id} value={it.id}>
              {it.name || "Item"} (#{i + 1})
            </option>
          ))}
        </select>
      </div>
    </details>
  );
}

function ActionFields({
  sheet,
  action: a,
  onChange,
}: {
  sheet: Sheet5e;
  action: Action;
  onChange: (patch: Partial<Action>) => void;
}) {
  const { instruction, effect } = actionGuide(sheet, a);
  return (
    <>
      <div className="grid gap-2 @md:grid-cols-2">
        <label>
          Action
          <input
            value={a.name}
            onChange={(e) => onChange({ name: e.target.value })}
            placeholder="Spell or ability"
            className={SMALL}
          />
        </label>
        <label>
          Resolution
          <select
            value={a.resolution}
            onChange={(e) =>
              onChange({ resolution: e.target.value as Action["resolution"] })
            }
            className={SMALL}
          >
            <option value="info">Information only</option>
            <option value="save">Target saves</option>
            <option value="direct">Direct effect</option>
          </select>
        </label>
        {a.resolution === "save" && (
          <>
            <label>
              Target's saving throw
              <select
                className={SMALL}
                value={a.saveAbility}
                onChange={(e) =>
                  onChange({
                    saveAbility: e.target.value as Action["saveAbility"],
                  })
                }
              >
                <option value="">Unknown</option>
                {ABILITIES.map((ab) => (
                  <option key={ab} value={ab}>
                    {ABILITY_NAMES[ab]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Save DC
              <input
                type="number"
                min={1}
                max={999}
                className={SMALL}
                value={a.dc ?? ""}
                placeholder="Use spell save DC"
                onChange={(e) =>
                  onChange({
                    dc: e.target.value
                      ? Math.max(
                          1,
                          Math.min(999, Math.round(Number(e.target.value))),
                        )
                      : null,
                  })
                }
              />
            </label>
          </>
        )}
        {a.resolution !== "info" && (
          <>
            <label>
              Effect
              <select
                className={SMALL}
                value={a.effect}
                onChange={(e) =>
                  onChange({ effect: e.target.value as Action["effect"] })
                }
              >
                <option value="">Other</option>
                <option value="damage">Damage</option>
                <option value="healing">Healing</option>
              </select>
            </label>
            <label>
              Formula
              <input
                className={SMALL}
                value={a.formula}
                placeholder="1d4+3"
                onChange={(e) => onChange({ formula: e.target.value })}
              />
            </label>
          </>
        )}
      </div>
      <label className="block">
        Notes
        <textarea
          rows={2}
          className={SMALL}
          value={a.notes}
          onChange={(e) => onChange({ notes: e.target.value })}
        />
      </label>
      <Links sheet={sheet} row={a} onChange={onChange} />
      {(effect || instruction) && (
        <div className="text-xs text-ember-200">
          {[instruction, effect].filter(Boolean).join(" · ")}
        </div>
      )}
    </>
  );
}

// Draft changes stay local until the player confirms replacing the attack.
function ConvertAttack({ attack, sheet, update }: Props & { attack: Attack }) {
  const [preview, setPreview] = useState<Action | null>(null);
  if (!preview)
    return (
      <button
        type="button"
        data-edit-only
        className="ml-auto text-ink-400 underline hover:text-ink-200"
        onClick={() => setPreview(previewAction(attack))}
      >
        Convert to action…
      </button>
    );
  return (
    <div className="w-full space-y-2 border-t border-ink-700 pt-2">
      <p className="text-amber-200">
        Check the action below. Confirming removes this attack and its d20 roll.
      </p>
      <ActionFields
        sheet={sheet}
        action={preview}
        onChange={(patch) => setPreview({ ...preview, ...patch })}
      />
      <div className="flex gap-2">
        <button
          type="button"
          className={TEXT_BUTTON}
          onClick={() =>
            update((s) => ({
              ...s,
              attacks: s.attacks.filter((a) => a.id !== attack.id),
              actions: [...s.actions, preview],
            }))
          }
        >
          Replace attack
        </button>
        <button
          type="button"
          className={TEXT_BUTTON}
          onClick={() => setPreview(null)}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

function AttackRow({ sheet, attack: a, update }: Props & { attack: Attack }) {
  const edit = (patch: Partial<Attack>) =>
    update((s) => ({
      ...s,
      attacks: s.attacks.map((x) => (x.id === a.id ? { ...x, ...patch } : x)),
    }));
  const roll = attackRoll(sheet, a);
  const mode = a.kind ? (a.bonusMode ?? "extra") : "total";
  function changeKind(kind: AttackKind) {
    // A written total stays a total when the attack is classified.
    if (!kind && mode === "extra")
      edit({ kind, bonus: signed(rollTotal(roll)), bonusMode: "total" });
    else edit({ kind, bonusMode: !a.kind && !a.bonus.trim() ? "extra" : mode });
  }
  return (
    <div className={CARD}>
      <div className="grid grid-cols-2 items-end gap-2 @xl:grid-cols-[minmax(0,1fr)_9rem_6rem_5rem]">
        <label>
          Attack
          <input
            value={a.name}
            onChange={(e) => edit({ name: e.target.value })}
            placeholder="Longsword"
            className={SMALL}
          />
        </label>
        <label>
          Kind
          <select
            className={SMALL}
            value={a.kind}
            onChange={(e) => changeKind(e.target.value as AttackKind)}
          >
            {ATTACK_KINDS.map((k) => (
              <option key={k.id} value={k.id}>
                {k.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Bonus
          <select
            className={SMALL}
            value={mode}
            disabled={!a.kind}
            onChange={(e) =>
              edit({ bonusMode: e.target.value as Attack["bonusMode"] })
            }
          >
            <option value="total">Total</option>
            <option value="extra">Extra</option>
          </select>
        </label>
        <label>
          To hit
          <input
            value={a.bonus}
            onChange={(e) => edit({ bonus: e.target.value })}
            placeholder={mode === "extra" ? "+0" : "+5"}
            className={SMALL}
          />
        </label>
      </div>
      <div className="grid gap-2 @md:grid-cols-[9rem_1fr]">
        <label>
          Damage
          <input
            value={a.damage}
            onChange={(e) => edit({ damage: e.target.value })}
            placeholder="1d8+3 slashing"
            className={SMALL}
          />
        </label>
        <label>
          Notes
          <input
            value={a.notes}
            onChange={(e) => edit({ notes: e.target.value })}
            placeholder="Versatile (1d10)"
            className={SMALL}
          />
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-mono text-xs text-ember-200">
          {formatRoll(roll)}
          {roll.parts.length > 1 && ` = 1d20 ${signed(rollTotal(roll))}`}
        </span>
        <Links sheet={sheet} row={a} onChange={edit} />
        <ConvertAttack
          key={JSON.stringify(a)}
          sheet={sheet}
          attack={a}
          update={update}
        />
        <button
          type="button"
          className={ICON_BTN}
          aria-label={`Remove ${a.name || "attack"}`}
          onClick={() =>
            update((s) => ({
              ...s,
              attacks: s.attacks.filter((x) => x.id !== a.id),
            }))
          }
        >
          <X size={13} />
        </button>
      </div>
    </div>
  );
}

function Shillelagh({ sheet, update, spellId }: Props & { spellId: string }) {
  const [itemId, setItemId] = useState("");
  const weapons = sheet.inventory.filter((i) =>
    /\b(?:quarterstaff|staff|club)\b/i.test(i.name),
  );
  const selected = weapons.find((i) => i.id === itemId);
  const ability = sheet.spellcasting.ability;
  if (!ability || !weapons.length) return null;
  return (
    <div
      data-edit-only
      className="flex flex-wrap items-center gap-2 text-xs text-ink-300"
    >
      <select
        className={SMALL + " max-w-48"}
        aria-label="Weapon for Shillelagh"
        value={selected?.id ?? ""}
        onChange={(e) => setItemId(e.target.value)}
      >
        <option value="">Choose a weapon</option>
        {weapons.map((w) => (
          <option key={w.id} value={w.id}>
            {w.name}
          </option>
        ))}
      </select>
      <button
        type="button"
        className={TEXT_BUTTON}
        disabled={!selected}
        onClick={() =>
          update((s) => {
            const variant = shillelaghAttack(s, spellId, itemId);
            return variant ? { ...s, attacks: [...s.attacks, variant] } : s;
          })
        }
      >
        Add Shillelagh attack
      </button>
    </div>
  );
}

export function SheetActions({ sheet, update }: Props) {
  const variant = sheet.spellcasting.spells.find(
    (sp) =>
      sp.name.trim().toLowerCase() === "shillelagh" &&
      !sheet.attacks.some((a) => a.spellId === sp.id),
  );
  return (
    <>
      <Section title="Attacks" count={sheet.attacks.length}>
        {sheet.attacks.map((a) => (
          <AttackRow key={a.id} sheet={sheet} attack={a} update={update} />
        ))}
        {variant && (
          <Shillelagh sheet={sheet} update={update} spellId={variant.id} />
        )}
        <AddButton
          label="Add attack"
          onClick={() =>
            update((s) => ({
              ...s,
              attacks: [
                ...s.attacks,
                {
                  id: newId(),
                  name: "",
                  bonus: "",
                  damage: "",
                  notes: "",
                  kind: "",
                },
              ],
            }))
          }
        />
      </Section>
      <Section title="Actions and spells" count={sheet.actions.length}>
        {sheet.actions.map((a) => (
          <div key={a.id} className={CARD}>
            <ActionFields
              action={a}
              sheet={sheet}
              onChange={(patch) =>
                update((s) => ({
                  ...s,
                  actions: s.actions.map((x) =>
                    x.id === a.id ? { ...x, ...patch } : x,
                  ),
                }))
              }
            />
            <button
              type="button"
              className={ICON_BTN}
              aria-label={`Remove ${a.name || "action"}`}
              onClick={() =>
                update((s) => ({
                  ...s,
                  actions: s.actions.filter((x) => x.id !== a.id),
                }))
              }
            >
              <X size={13} />
            </button>
          </div>
        ))}
        <AddButton
          label="Add action"
          onClick={() =>
            update((s) => ({
              ...s,
              actions: [
                ...s.actions,
                {
                  id: newId(),
                  name: "",
                  resolution: "info",
                  saveAbility: "",
                  dc: null,
                  effect: "",
                  formula: "",
                  notes: "",
                },
              ],
            }))
          }
        />
      </Section>
    </>
  );
}
