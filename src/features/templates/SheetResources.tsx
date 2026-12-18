import { X } from "lucide-react";
import { restResources } from "@/lib/sheet-5e.js";
import { newId, type Sheet5e, type Resource } from "./dnd5e-model";
import {
  AddButton,
  ICON_BTN,
  Section,
  SMALL,
  TEXT_BUTTON,
  type Update,
} from "./SheetSection";

type Props = { sheet: Sheet5e; update: Update };
const GROUPS = {
  armor: "Armour and shields",
  weapons: "Weapons",
  tools: "Tools",
} as const;

export function Proficiencies({ sheet, update }: Props) {
  const keys = Object.keys(GROUPS) as (keyof typeof GROUPS)[];
  return (
    <Section
      title="Proficiencies"
      open={keys.some((k) => sheet.proficiencies[k].length > 0)}
    >
      <p data-edit-only className="text-xs text-ink-400">
        Record one proficiency per line. Class suggestions appear above.
      </p>
      <div className="grid gap-2 @xl:grid-cols-3">
        {keys.map((k) => (
          <label className="text-xs text-ink-400" key={k}>
            {GROUPS[k]}
            <textarea
              className={SMALL + " mt-1"}
              rows={Math.min(8, Math.max(3, sheet.proficiencies[k].length))}
              value={sheet.proficiencies[k].join("\n")}
              onChange={(e) => {
                const values = e.target.value ? e.target.value.split("\n") : [];
                update((s) => ({
                  ...s,
                  proficiencies: { ...s.proficiencies, [k]: values },
                }));
              }}
            />
          </label>
        ))}
      </div>
    </Section>
  );
}

export function Resources({ sheet, update }: Props) {
  const set = (id: string, patch: Partial<Resource>) =>
    update((s) => ({
      ...s,
      resources: s.resources.map((r) => (r.id === id ? { ...r, ...patch } : r)),
    }));
  return (
    <Section title="Resources" count={sheet.resources.length}>
      {sheet.resources.map((r) => (
        <div
          key={r.id}
          className="flex flex-wrap items-center gap-2 text-xs text-ink-400"
        >
          <input
            className={SMALL + " min-w-28 flex-1"}
            value={r.name}
            aria-label="Resource name"
            placeholder="Wild Shape"
            onChange={(e) => set(r.id, { name: e.target.value })}
          />
          <span
            className="min-w-12 text-center font-mono font-semibold text-ember-200"
            aria-live="polite"
            aria-label={`${r.name} remaining`}
          >
            {r.max - r.used}/{r.max}
          </span>
          <button
            type="button"
            data-edit-only
            className={TEXT_BUTTON}
            aria-label={`Spend ${r.name}`}
            disabled={r.used >= r.max}
            onClick={() => set(r.id, { used: r.used + 1 })}
          >
            Spend
          </button>
          <button
            type="button"
            data-edit-only
            className={TEXT_BUTTON}
            aria-label={`Restore ${r.name}`}
            disabled={r.used === 0}
            onClick={() => set(r.id, { used: r.used - 1 })}
          >
            Restore
          </button>
          <label className="flex items-center gap-1">
            Max
            <input
              className={SMALL + " max-w-16"}
              type="number"
              value={r.max}
              min={r.used}
              max={999}
              aria-label={`${r.name} maximum`}
              onChange={(e) =>
                set(r.id, {
                  max: Math.min(
                    999,
                    Math.max(r.used, Math.round(Number(e.target.value)) || 0),
                  ),
                })
              }
            />
          </label>
          <select
            className={SMALL + " max-w-32"}
            aria-label={`${r.name} recovery`}
            value={r.recovery}
            onChange={(e) =>
              set(r.id, { recovery: e.target.value as Resource["recovery"] })
            }
          >
            <option value="manual">Manual</option>
            <option value="short">Short rest</option>
            <option value="long">Long rest</option>
          </select>
          <button
            className={ICON_BTN}
            aria-label={`Remove ${r.name || "resource"}`}
            type="button"
            onClick={() =>
              update((s) => ({
                ...s,
                resources: s.resources.filter((x) => x.id !== r.id),
              }))
            }
          >
            <X size={13} />
          </button>
        </div>
      ))}
      <div className="flex flex-wrap gap-2" data-edit-only>
        <AddButton
          label="Add resource"
          onClick={() =>
            update((s) => ({
              ...s,
              resources: [
                ...s.resources,
                { id: newId(), name: "", max: 1, used: 0, recovery: "manual" },
              ],
            }))
          }
        />
        {(["short", "long"] as const).map((rest) => {
          const eligible = restResources(sheet.resources, rest).some(
            (r, i) => r.used !== sheet.resources[i]?.used,
          );
          return (
            sheet.resources.length > 0 && (
              <button
                key={rest}
                type="button"
                className={TEXT_BUTTON}
                disabled={!eligible}
                onClick={() =>
                  update((s) => ({
                    ...s,
                    resources: restResources(s.resources, rest),
                  }))
                }
              >
                {rest === "short" ? "Short" : "Long"} rest · restore resources
              </button>
            )
          );
        })}
      </div>
    </Section>
  );
}
