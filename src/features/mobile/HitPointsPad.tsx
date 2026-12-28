import { Delete } from "lucide-react";
import { useState } from "react";

import type { Sheet5e } from "@/features/templates/dnd5e-model";

import { damaged, healed, hpNow } from "./hit-points";
import { usePhoneApp } from "./phone";
import { Sheet } from "./Sheet";
import { PRIMARY, QUIET } from "./styles";

const KEYS = "1 2 3 4 5 6 7 8 9 C 0 ⌫".split(" ");

/** "How much?": keys big enough to hit across a table. */
export function HitPointsPad({
  hp,
  update,
  onClose,
}: {
  hp: Sheet5e["hp"];
  update: (change: (sheet: Sheet5e) => Sheet5e) => void;
  onClose: () => void;
}) {
  const { say } = usePhoneApp();
  const [typed, setTyped] = useState("");
  const amount = Number(typed || 0);
  const now = hpNow(hp);

  function press(key: string) {
    if (key === "C") setTyped("");
    else if (key === "⌫") setTyped((t) => t.slice(0, -1));
    else setTyped((t) => (t + key).replace(/^0+/, "").slice(0, 3));
  }

  function apply(kind: "damage" | "heal" | "temporary") {
    if (!amount) return;
    const next =
      kind === "damage"
        ? damaged(hp, amount)
        : kind === "heal"
          ? healed(hp, amount)
          : // They don't add up: the higher one counts.
            { ...hp, temp: Math.max(hp.temp ?? 0, amount) };
    update((s) => ({ ...s, hp: { ...s.hp, ...next, max: s.hp.max } }));
    say(
      kind === "damage"
        ? `Took ${amount} damage`
        : kind === "heal"
          ? `Healed ${hpNow(next) - now}`
          : `${next.temp} temporary hit points`,
      () =>
        update((s) => ({
          ...s,
          hp: { ...s.hp, current: hp.current, temp: hp.temp },
        })),
    );
  }

  return (
    <Sheet
      title="How much?"
      aside={
        <span aria-live="polite" className="text-right text-sm text-ink-300">
          {amount
            ? `${now} now, ${hpNow(damaged(hp, amount))} after damage`
            : `${now} now`}
        </span>
      }
      onClose={onClose}
    >
      {(close) => (
        <>
          <output className="block h-[84px] text-center font-serif text-[64px] leading-[84px] font-semibold">
            {amount}
          </output>
          <div className="grid grid-cols-3 gap-2">
            {KEYS.map((key) => (
              <button
                key={key}
                type="button"
                aria-label={
                  key === "C" ? "Clear" : key === "⌫" ? "Delete" : key
                }
                onClick={() => press(key)}
                className="grid h-[54px] place-items-center rounded-[27px] bg-ink-800 text-[22px] font-medium"
              >
                {key === "⌫" ? <Delete size={24} /> : key}
              </button>
            ))}
          </div>
          <div className="mt-4 grid grid-cols-3 gap-2">
            {(
              [
                ["damage", "Damage", PRIMARY],
                ["heal", "Heal", QUIET],
                ["temporary", "Temporary", QUIET],
              ] as const
            ).map(([kind, label, look]) => (
              <button
                key={kind}
                type="button"
                disabled={!amount}
                onClick={() => {
                  apply(kind);
                  close();
                }}
                className={`${look} px-1!`}
              >
                {label}
              </button>
            ))}
          </div>
        </>
      )}
    </Sheet>
  );
}
