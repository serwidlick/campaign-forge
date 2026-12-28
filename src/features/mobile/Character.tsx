import { ChevronRight, Minus, Plus, Swords, WandSparkles } from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";

import { ownsCharacter, ownerLabel } from "@/features/player/player-model";
import { ownCharacter, partyCharacters } from "@/features/player/player-views";
import { useRowItem } from "@/features/stash/stash-links";
import {
  ABILITIES,
  ABILITY_NAMES,
  ATTACK_KINDS,
  CONDITIONS,
  SKILLS,
  attackRoll,
  initiativeRoll,
  modifier,
  passivePerception,
  readSheet5e,
  rollTotal,
  saveBonus,
  sheetSummary,
  signed,
  skillBonus,
  spellAttackBonus,
  spellSaveDc,
  type InventoryItem,
  type Resource,
  type Sheet5e,
  type SlotRow,
} from "@/features/templates/dnd5e-model";
import { actionGuide } from "@/lib/sheet-5e.js";
import { SheetDraftError } from "@/features/templates/SheetDraftError";
import { editorPatch } from "@/features/templates/sheet-save";
import { useSheetDraft } from "@/features/templates/use-sheet-draft";
import type { Element, ElementSummary } from "@/lib/types";
import { useTableStore } from "@/stores/table-store";

import { hpColour, hpNow, isLow, rested } from "./hit-points";
import { HitPointsPad } from "./HitPointsPad";
import { Connected, PageText, PageWaiting } from "./PageParts";
import { usePhoneApp } from "./phone";
import { Reader } from "./Reader";
import { Sheet } from "./Sheet";
import { ICON_BUTTON, MUTED, SECTION, TEXT_ACTION } from "./styles";
import { OverHeader, PageRow, SwitchRow, TabHeader } from "./ui";
import { usePage } from "./use-page";

type Update = (change: (sheet: Sheet5e) => Sheet5e) => void;

/** The Character tab: yours, or whose there are until the GM hands you one. */
export function CharacterTab({ active }: { active: boolean }) {
  const { source, me, open } = usePhoneApp();
  const mine = ownCharacter(source.elements, me);
  if (mine)
    return <CharacterScreen key={mine.id} id={mine.id} active={active} tab />;
  const party = partyCharacters(source.elements, me);
  if (party.length === 0)
    return (
      <>
        <TabHeader title="Character" />
        <main className="flex min-h-0 flex-1 flex-col items-center justify-center px-10 text-center text-ink-300">
          <p>No character sheet has been shared with you yet.</p>
        </main>
      </>
    );
  return (
    <>
      <TabHeader title="Character" />
      <main className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 pt-2 pb-6">
        <p className="text-ink-200">
          None of the shared characters is yours yet. Ask the GM to hand you
          your sheet, and it will open here.
        </p>
        <section>
          <h2 className={SECTION}>The party</h2>
          <ul>
            {party.map((pc) => (
              <li key={pc.id}>
                <PageRow
                  element={pc}
                  sub={summaryOf(pc)}
                  onOpen={() => open(pc.id)}
                />
              </li>
            ))}
          </ul>
        </section>
      </main>
    </>
  );
}

function summaryOf(pc: ElementSummary): string {
  const sheet = readSheet5e(pc.sheet);
  return (sheet && sheetSummary(sheet)) || "Player character";
}

/** One player character. Only your own takes changes. */
export function CharacterScreen({
  id,
  active,
  tab = false,
}: {
  id: string;
  active: boolean;
  tab?: boolean;
}) {
  const { byId } = usePhoneApp();
  const state = usePage(id, active);
  const { page } = state;
  if (page && readSheet5e(page.sheet))
    return <SheetScreen key={page.id} element={page} tab={tab} />;
  if (page) return <Reader page={page} tab={tab} />;
  const name = byId.get(id)?.name ?? "Character";
  return (
    <>
      {tab ? <TabHeader title={name} /> : <OverHeader title={name} />}
      <PageWaiting state={state} />
    </>
  );
}

const TABS = ["Now", "Checks", "Spells", "Pack", "About"] as const;

function SheetScreen({ element, tab }: { element: Element; tab: boolean }) {
  const phone = usePhoneApp();
  const { source } = phone;
  const save = source.updateSheet;
  const mine =
    !!save && ownsCharacter(element, source.playerName, source.playerId);
  const { sheet, update, failure } = useSheetDraft({
    element,
    readOnly: !mine,
    onReadLatest: () => source.readElement(element.id),
    onSave: save
      ? (next, baseVersion, base) =>
          save(element.id, editorPatch(base, next), baseVersion)
      : undefined,
  });
  const [shown, setShown] = useState<(typeof TABS)[number]>("Now");
  const casts =
    sheet.spellcasting.spells.length > 0 || slotRows(sheet).length > 0;
  const now = shown === "Spells" && !casts ? "Now" : shown;
  // An Undo is pressed seconds later, and must change the sheet as it is then:
  // the draft's own `update` starts from the render it came with.
  const latest = useRef(update);
  useEffect(() => {
    latest.current = update;
  });
  const change: Update = useCallback((fn) => latest.current(fn), []);
  const edit = mine ? change : null;
  const summary = sheetSummary(sheet);
  const eyebrow = mine
    ? summary || "Your character"
    : [summary, sheet.owner && ownerLabel(sheet.owner, source.players ?? [])]
        .filter(Boolean)
        .join(" · ");

  return (
    <>
      {tab ? (
        <TabHeader title={element.name} eyebrow={eyebrow} />
      ) : (
        <OverHeader title={element.name} sub={eyebrow} />
      )}
      <main className="min-h-0 flex-1 overflow-y-auto">
        {failure && (
          <div className="px-5 pb-3">
            <SaveFailed {...failure} />
          </div>
        )}
        <HitPoints sheet={sheet} update={edit} />
        <dl className="grid grid-cols-4 px-3 pt-4 pb-2 text-center">
          <Stat
            label="Armour"
            value={sheet.ac === null ? "—" : String(sheet.ac)}
          />
          <Stat
            label="Initiative"
            value={signed(rollTotal(initiativeRoll(sheet)))}
          />
          <Stat label="Speed" value={sheet.speed.trim() || "—"} />
          <Stat label="Perception" value={String(passivePerception(sheet))} />
        </dl>
        <div className="sticky top-0 z-10 flex border-b border-ink-800 bg-ink-950 px-2">
          {TABS.filter((name) => name !== "Spells" || casts).map((name) => (
            <button
              key={name}
              type="button"
              aria-pressed={name === now}
              onClick={() => setShown(name)}
              className={`h-12 flex-1 text-[15px] font-medium ${
                name === now ? "text-ink-100" : "text-ink-300"
              }`}
            >
              <span
                className={`inline-block border-b-[3px] leading-[45px] ${
                  name === now ? "border-ember-500" : "border-transparent"
                }`}
              >
                {name}
              </span>
            </button>
          ))}
        </div>
        <div className="flex flex-col gap-5 px-5 pt-4 pb-7">
          {now === "Now" && <Now sheet={sheet} update={edit} />}
          {now === "Checks" && <Checks sheet={sheet} />}
          {now === "Spells" && <Spells sheet={sheet} update={edit} />}
          {now === "Pack" && <Pack sheet={sheet} character={element.id} />}
          {now === "About" && <About sheet={sheet} element={element} />}
          {(now === "Pack" || now === "About") && (
            <button
              type="button"
              onClick={() => phone.push({ at: "sheet", id: element.id })}
              className="flex min-h-14 items-center justify-between gap-3 rounded-[20px] bg-ink-900 px-[18px] text-left font-medium"
            >
              {mine ? "Change anything on the sheet" : "See the whole sheet"}
              <ChevronRight size={20} aria-hidden className="text-ink-300" />
            </button>
          )}
        </div>
      </main>
    </>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 flex-col-reverse">
      <dt className="text-[13px] text-ink-300">{label}</dt>
      <dd className="m-0 text-xl leading-tight font-bold [overflow-wrap:anywhere]">
        {value}
      </dd>
    </div>
  );
}

function HitPoints({
  sheet,
  update,
}: {
  sheet: Sheet5e;
  update: Update | null;
}) {
  const [pad, setPad] = useState(false);
  const { hp } = sheet;
  const now = hpNow(hp);
  const low = isLow(now, hp.max);
  const step = (by: number) =>
    update?.((s) => {
      const from = hpNow(s.hp);
      // Someone above their maximum isn't pulled down by a "+".
      const top = Math.max(from, s.hp.max ?? Infinity);
      return {
        ...s,
        hp: { ...s.hp, current: Math.max(0, Math.min(top, from + by)) },
      };
    });
  const number = (
    <>
      <span className="font-serif text-[84px] leading-none font-semibold tracking-[-0.03em]">
        {hp.current === null && hp.max === null ? "—" : now}
      </span>
      {hp.max !== null && (
        <span className="text-xl text-ink-300"> / {hp.max}</span>
      )}
      {!!hp.temp && (
        <span className="mt-1 block text-sm font-medium text-ember-300">
          {hp.temp} temporary
        </span>
      )}
    </>
  );
  const colour = low ? { color: "var(--phone-low)" } : undefined;
  return (
    <section aria-label="Hit points" className="px-5 pt-1">
      <div className="flex items-center justify-between">
        {update && (
          <RoundButton label="Lose 1 hit point" onClick={() => step(-1)}>
            <Minus size={26} />
          </RoundButton>
        )}
        {update ? (
          <button
            type="button"
            onClick={() => setPad(true)}
            aria-label={`Hit points ${now}${hp.max === null ? "" : ` of ${hp.max}`}${hp.temp ? `, ${hp.temp} temporary` : ""}. Enter damage or healing`}
            className="min-w-0 flex-1 text-center"
            style={colour}
          >
            {number}
          </button>
        ) : (
          <div className="flex-1 text-center" style={colour}>
            {number}
          </div>
        )}
        {update && (
          <RoundButton label="Regain 1 hit point" onClick={() => step(1)}>
            <Plus size={26} />
          </RoundButton>
        )}
      </div>
      {hp.max !== null && hp.max > 0 && (
        <div
          role="meter"
          aria-label="Hit points"
          aria-valuemin={0}
          aria-valuemax={hp.max}
          aria-valuenow={now}
          className="mt-3 h-2 overflow-hidden rounded bg-ink-800"
        >
          <div
            className="h-full rounded transition-[width] duration-200 ease-out"
            style={{
              width: `${Math.max(0, Math.min(1, now / hp.max)) * 100}%`,
              background: hpColour(now, hp.max),
            }}
          />
        </div>
      )}
      {pad && update && (
        <HitPointsPad hp={hp} update={update} onClose={() => setPad(false)} />
      )}
    </section>
  );
}

/** A change the GM's computer didn't take, and what to do about it. */
function SaveFailed(props: ComponentProps<typeof SheetDraftError>) {
  const { settled, gm } = usePhoneApp();
  useEffect(() => settled, [settled]);
  const { failure, host, retry, discard } = props;
  // The GM's copy moved on as well: only the full comparison settles that.
  if (host.version && host.version !== failure.version)
    return <SheetDraftError {...props} />;
  const why = failure.message.replace(/^(\w*Error: )+/, "");
  return (
    <div
      role="alert"
      className="rounded-[20px] bg-red-500/15 px-[18px] pt-3 pb-1 text-[15px] [overflow-wrap:anywhere]"
    >
      <p>
        Your last change isn’t saved. {why.charAt(0).toUpperCase()}
        {why.slice(1)}
      </p>
      <div className="flex flex-wrap gap-x-5">
        <button type="button" onClick={retry} className="min-h-11 font-bold">
          Try again
        </button>
        <button type="button" onClick={discard} className="min-h-11">
          Go back to {gm.name === "the GM" ? "the GM’s" : `${gm.name}’s`} copy
        </button>
      </div>
    </div>
  );
}

function RoundButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className="grid h-16 w-16 shrink-0 place-items-center rounded-full bg-ink-800"
    >
      {children}
    </button>
  );
}

/** What someone reaches for while it is their turn. */
function Now({ sheet, update }: { sheet: Sheet5e; update: Update | null }) {
  const { say } = usePhoneApp();
  const slots = slotRows(sheet);
  const rest = (kind: "short" | "long") => {
    const { hp, resources, spellcasting: magic } = sheet;
    update?.((s) => rested(s, kind));
    say(kind === "short" ? "Short rest taken" : "Long rest taken", () =>
      update?.((s) => ({
        ...s,
        hp,
        resources,
        spellcasting: {
          ...s.spellcasting,
          slots: magic.slots,
          pact: magic.pact,
        },
      })),
    );
  };
  const rows = sheet.attacks.length + sheet.actions.length;
  return (
    <>
      <Condition sheet={sheet} update={update} />
      {rows > 0 ? (
        <section aria-label="Attacks and actions">
          {sheet.attacks.map((a) => (
            <Action
              key={a.id}
              icon={<Swords size={22} />}
              name={a.name || "Attack"}
              sub={
                a.notes.trim() ||
                (a.kind && ATTACK_KINDS.find((k) => k.id === a.kind)?.label) ||
                "To hit"
              }
              big={signed(rollTotal(attackRoll(sheet, a)))}
              small={a.damage}
            />
          ))}
          {sheet.actions.map((a) => {
            const guide = actionGuide(sheet, a);
            return (
              <Action
                key={a.id}
                icon={<WandSparkles size={22} />}
                name={a.name || "Action"}
                sub={[guide.instruction, a.notes.trim()]
                  .filter(Boolean)
                  .join(". ")}
                big={a.resolution === "info" ? "" : a.formula}
                small={
                  a.effect === "healing"
                    ? "Heals"
                    : a.effect === "damage"
                      ? "Damage"
                      : ""
                }
              />
            );
          })}
        </section>
      ) : (
        <p className={MUTED}>No attacks or actions on the sheet yet.</p>
      )}
      {(sheet.resources.length > 0 || slots.length > 0) && (
        <section>
          <h2 className={SECTION}>Left today</h2>
          <Resources sheet={sheet} update={update} />
          <Slots sheet={sheet} update={update} />
        </section>
      )}
      {update && (
        <div className="grid grid-cols-2 gap-2">
          {(["short", "long"] as const).map((kind) => (
            <button
              key={kind}
              type="button"
              onClick={() => rest(kind)}
              className="min-h-12 rounded-3xl bg-ink-800 font-medium"
            >
              {kind === "short" ? "Short rest" : "Long rest"}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

function Action({
  icon,
  name,
  sub,
  big,
  small,
}: {
  icon: ReactNode;
  name: string;
  sub: string;
  big: string;
  small: string;
}) {
  return (
    <div className="flex min-h-[68px] items-center gap-3.5 py-2">
      <span
        aria-hidden
        className="grid h-12 w-12 shrink-0 place-items-center rounded-[14px] bg-ink-800 text-ink-200"
      >
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block font-medium [overflow-wrap:anywhere]">
          {name}
        </span>
        {sub && (
          <span className="block text-sm text-ink-300 [overflow-wrap:anywhere]">
            {sub}
          </span>
        )}
      </span>
      <span className="max-w-[45%] text-right">
        <span className="block text-lg leading-snug font-bold [overflow-wrap:anywhere]">
          {big}
        </span>
        <span className="block text-sm text-ink-300 [overflow-wrap:anywhere]">
          {small}
        </span>
      </span>
    </div>
  );
}

/** Conditions, exhaustion, inspiration, and death saves at 0 hit points. */
function Condition({
  sheet,
  update,
}: {
  sheet: Sheet5e;
  update: Update | null;
}) {
  const [choosing, setChoosing] = useState(false);
  const { status } = sheet;
  const set = (change: Partial<Sheet5e["status"]>) =>
    update?.((s) => ({ ...s, status: { ...s.status, ...change } }));
  const marks = [
    ...status.conditions,
    status.exhaustion > 0 && `Exhaustion ${status.exhaustion}`,
    status.inspiration && "Inspired",
  ].filter((mark): mark is string => !!mark);
  const dying = sheet.hp.max !== null && sheet.hp.current === 0;
  const { successes, failures } = status.deathSaves;
  return (
    <>
      {dying && (
        <section>
          <h2 className={SECTION}>Death saves</h2>
          <Pips
            label="Successes"
            max={3}
            on={successes}
            said={`${successes} of 3`}
            onChange={
              update &&
              ((n) =>
                set({ deathSaves: { ...status.deathSaves, successes: n } }))
            }
          />
          <Pips
            label="Failures"
            max={3}
            on={failures}
            said={`${failures} of 3`}
            onChange={
              update &&
              ((n) =>
                set({ deathSaves: { ...status.deathSaves, failures: n } }))
            }
          />
        </section>
      )}
      {(marks.length > 0 || update) && (
        <div className="flex flex-wrap items-center gap-2">
          {marks.map((mark) => (
            <span
              key={mark}
              className="rounded-2xl bg-ember-500/20 px-3 py-1 text-sm font-medium text-ember-200"
            >
              {mark}
            </span>
          ))}
          {update && (
            <button
              type="button"
              onClick={() => setChoosing(true)}
              className={TEXT_ACTION}
            >
              {marks.length > 0 ? "Change" : "Add a condition"}
            </button>
          )}
        </div>
      )}
      {choosing && (
        <Sheet title="Conditions" onClose={() => setChoosing(false)}>
          {() => (
            <>
              <div className="grid grid-cols-2 gap-2 pt-1">
                {CONDITIONS.map((name) => {
                  const on = status.conditions.includes(name);
                  return (
                    <button
                      key={name}
                      type="button"
                      aria-pressed={on}
                      onClick={() =>
                        set({
                          conditions: on
                            ? status.conditions.filter((c) => c !== name)
                            : [...status.conditions, name],
                        })
                      }
                      className={`min-h-12 rounded-2xl px-3 text-[15px] font-medium ${
                        on ? "bg-ember-500 text-ink-950" : "bg-ink-800"
                      }`}
                    >
                      {name}
                    </button>
                  );
                })}
              </div>
              <Stepper
                label="Exhaustion"
                value={status.exhaustion}
                max={6}
                said={status.exhaustion ? `Level ${status.exhaustion}` : "None"}
                onChange={(n) => set({ exhaustion: n })}
              />
              <SwitchRow
                label="Inspiration"
                on={status.inspiration}
                onChange={(on) => set({ inspiration: on })}
              />
            </>
          )}
        </Sheet>
      )}
    </>
  );
}

function Resources({
  sheet,
  update,
}: {
  sheet: Sheet5e;
  update: Update | null;
}) {
  return sheet.resources.map((r: Resource) => (
    <Left
      key={r.id}
      label={r.name || "Resource"}
      row={r}
      onChange={
        update &&
        ((used) =>
          update((s) => ({
            ...s,
            resources: s.resources.map((other) =>
              other.id === r.id ? { ...other, used } : other,
            ),
          })))
      }
    />
  ));
}

const ORDINAL = ["", "1st", "2nd", "3rd"];
const levelName = (level: number) =>
  level === 0 ? "Cantrips" : `${ORDINAL[level] ?? `${level}th`} level`;

function slotRows(sheet: Sheet5e) {
  return Object.entries(sheet.spellcasting.slots)
    .map(([key, row]) => ({ key, level: Number(key), row }))
    .filter(({ row }) => row.max > 0)
    .sort((a, b) => a.level - b.level);
}

function Slots({ sheet, update }: { sheet: Sheet5e; update: Update | null }) {
  const { pact } = sheet.spellcasting;
  return (
    <>
      {slotRows(sheet).map(({ key, level, row }) => (
        <Left
          key={key}
          label={levelName(level)}
          row={row}
          onChange={
            update &&
            ((used) =>
              update((s) => {
                const slots = s.spellcasting.slots;
                const slot = slots[key];
                if (!slot) return s;
                return {
                  ...s,
                  spellcasting: {
                    ...s.spellcasting,
                    slots: { ...slots, [key]: { ...slot, used } },
                  },
                };
              }))
          }
        />
      ))}
      {pact && pact.max > 0 && (
        <Left
          label={`Pact, ${levelName(pact.level)}`}
          row={pact}
          onChange={
            update &&
            ((used) =>
              update((s) => ({
                ...s,
                spellcasting: {
                  ...s.spellcasting,
                  pact: s.spellcasting.pact && { ...s.spellcasting.pact, used },
                },
              })))
          }
        />
      )}
    </>
  );
}

/** Something that runs out: a pip for each one left, or a count of many. */
function Left({
  label,
  row,
  onChange,
}: {
  label: string;
  row: SlotRow;
  onChange: ((used: number) => void) | null;
}) {
  const left = Math.max(0, row.max - row.used);
  const said = `${left} of ${row.max} left`;
  if (row.max > 10)
    return (
      <Stepper
        label={label}
        value={left}
        max={row.max}
        said={said}
        onChange={onChange && ((n) => onChange(row.max - n))}
      />
    );
  return (
    <Pips
      label={label}
      max={row.max}
      on={left}
      said={said}
      onChange={onChange && ((n) => onChange(row.max - n))}
    />
  );
}

function Pips({
  label,
  max,
  on,
  said,
  onChange,
}: {
  label: string;
  max: number;
  on: number;
  said: string;
  onChange: ((on: number) => void) | null;
}) {
  return (
    <div
      role="group"
      aria-label={`${label}: ${said}`}
      className="flex min-h-[52px] flex-wrap items-center"
    >
      <span className="min-w-24 flex-1 [overflow-wrap:anywhere]">{label}</span>
      <span className="flex flex-wrap justify-end">
        {Array.from({ length: max }, (_, i) => {
          const filled = i < on;
          const pip = (
            <span
              className={`h-6 w-6 rounded-full border-2 border-ember-500 ${filled ? "bg-ember-500" : ""}`}
            />
          );
          return onChange ? (
            <button
              key={i}
              type="button"
              aria-pressed={filled}
              aria-label={`${label} ${i + 1}`}
              onClick={() => onChange(filled ? on - 1 : on + 1)}
              className="grid h-12 w-11 place-items-center"
            >
              {pip}
            </button>
          ) : (
            <span
              key={i}
              aria-hidden
              className="grid h-12 w-9 place-items-center"
            >
              {pip}
            </span>
          );
        })}
      </span>
    </div>
  );
}

function Stepper({
  label,
  value,
  max,
  said,
  onChange,
}: {
  label: string;
  value: number;
  max: number;
  said: string;
  onChange: ((value: number) => void) | null;
}) {
  return (
    <div className="flex min-h-14 items-center gap-2">
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{label}</span>
      {onChange && (
        <button
          type="button"
          aria-label={`${label}: one less`}
          disabled={value <= 0}
          onClick={() => onChange(value - 1)}
          className={`${ICON_BUTTON} bg-ink-800 disabled:opacity-40`}
        >
          <Minus size={20} />
        </button>
      )}
      <span
        aria-live="polite"
        className="min-w-20 text-center text-[15px] font-medium"
      >
        {said}
      </span>
      {onChange && (
        <button
          type="button"
          aria-label={`${label}: one more`}
          disabled={value >= max}
          onClick={() => onChange(value + 1)}
          className={`${ICON_BUTTON} bg-ink-800 disabled:opacity-40`}
        >
          <Plus size={20} />
        </button>
      )}
    </div>
  );
}

function Checks({ sheet }: { sheet: Sheet5e }) {
  const trained = SKILLS.filter(
    (k) => sheet.skills.includes(k.id) || sheet.expertise.includes(k.id),
  );
  const others = SKILLS.filter((k) => !trained.includes(k));
  const rows = (skills: typeof SKILLS) =>
    skills.map((k) => (
      <Pair key={k.id} label={k.name} value={signed(skillBonus(sheet, k))} />
    ));
  return (
    <>
      <dl className="grid grid-cols-3 gap-2">
        {ABILITIES.map((a) => (
          <div
            key={a}
            className="flex flex-col rounded-[18px] bg-ink-900 py-3 text-center"
          >
            <dt className="text-[13px] text-ink-300">{ABILITY_NAMES[a]}</dt>
            <dd className="m-0 font-serif text-[28px] leading-tight font-semibold">
              {signed(modifier(sheet.abilities[a]))}
            </dd>
            <dd
              className={`m-0 text-[13px] ${
                sheet.saves.includes(a)
                  ? "font-bold text-ink-100"
                  : "text-ink-300"
              }`}
            >
              Save {signed(saveBonus(sheet, a))}
            </dd>
          </div>
        ))}
      </dl>
      {trained.length > 0 && (
        <section>
          <h2 className={SECTION}>Trained skills</h2>
          {rows(trained)}
        </section>
      )}
      <section>
        <h2 className={SECTION}>
          {trained.length > 0 ? "Other skills" : "Skills"}
        </h2>
        {rows(others)}
      </section>
    </>
  );
}

function Spells({ sheet, update }: { sheet: Sheet5e; update: Update | null }) {
  const { spells, ability } = sheet.spellcasting;
  const levels = [...new Set(spells.map((s) => s.level))].sort((a, b) => a - b);
  return (
    <>
      {ability && (
        <section>
          <Pair label="Spell save" value={`DC ${spellSaveDc(sheet)}`} />
          <Pair label="Spell attack" value={signed(spellAttackBonus(sheet))} />
        </section>
      )}
      <section aria-label="Spell slots">
        <Slots sheet={sheet} update={update} />
      </section>
      {levels.map((level) => (
        <section key={level}>
          <h2 className="m-0 text-sm font-medium text-ink-300">
            {levelName(level)}
          </h2>
          {spells
            .filter((s) => s.level === level)
            .map((spell) => {
              const name = (
                <span className="flex min-h-12 items-center gap-2 font-medium">
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                    {spell.name || "Spell"}
                  </span>
                  {level > 0 && spell.prepared && (
                    <span className="text-sm font-normal text-ink-300">
                      Prepared
                    </span>
                  )}
                </span>
              );
              if (!spell.notes.trim()) return <div key={spell.id}>{name}</div>;
              return (
                <details key={spell.id}>
                  <summary className="cursor-pointer list-none">{name}</summary>
                  <p className="pb-3 text-[15px] leading-normal whitespace-pre-wrap text-ink-200">
                    {spell.notes}
                  </p>
                </details>
              );
            })}
        </section>
      ))}
    </>
  );
}

const COINS = ["pp", "gp", "ep", "sp", "cp"] as const;

function Pack({ sheet, character }: { sheet: Sheet5e; character: string }) {
  const { push } = usePhoneApp();
  const stash = useTableStore((s) =>
    s.plugins.find((p) => p.id === "party-stash"),
  );
  const coins = COINS.filter((c) => sheet.currency[c] > 0)
    .map((c) => `${sheet.currency[c]} ${c}`)
    .join(", ");
  return (
    <section>
      {stash && (
        <button
          type="button"
          onClick={() => push({ at: "plugin", id: stash.id })}
          className="mb-2 flex min-h-14 w-full items-center justify-between gap-3 rounded-[20px] bg-ink-900 px-[18px] text-left font-medium"
        >
          {stash.name}
          <ChevronRight size={20} aria-hidden className="text-ink-300" />
        </button>
      )}
      <Pair label="Coins" value={coins || "None"} />
      {sheet.inventory.map((item) => (
        <Item key={item.id} item={item} character={character} />
      ))}
      {sheet.inventory.length === 0 && (
        <p className={MUTED}>Nothing in the pack yet.</p>
      )}
    </section>
  );
}

function Item({ item, character }: { item: InventoryItem; character: string }) {
  const open = useRowItem(character, item.id, false);
  const name = item.name || "Item";
  return (
    <div className="flex min-h-12 items-center gap-4 py-1.5">
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        {open ? (
          <button
            type="button"
            onClick={open}
            className="min-h-11 text-left font-medium text-ember-300"
          >
            {name}
          </button>
        ) : (
          <span className="font-medium">{name}</span>
        )}
        {item.notes.trim() && (
          <span className="block text-sm text-ink-300">{item.notes}</span>
        )}
      </span>
      <span className="text-ink-300">{item.qty}</span>
    </div>
  );
}

function About({ sheet, element }: { sheet: Sheet5e; element: Element }) {
  const facts = [
    ["Species", sheet.species],
    [
      "Class",
      sheet.classes
        .filter((c) => c.name)
        .map((c) => [c.name, c.level, c.subclass].filter(Boolean).join(" "))
        .join(", "),
    ],
    ["Background", sheet.background],
    ["Alignment", sheet.alignment],
    ["Languages", sheet.languages],
    ["Senses", sheet.senses],
    ["Armour", sheet.proficiencies.armor.join(", ")],
    ["Weapons", sheet.proficiencies.weapons.join(", ")],
    ["Tools", sheet.proficiencies.tools.join(", ")],
  ].filter((fact): fact is [string, string] => !!fact[1]?.trim());
  const { traits, ideals, bonds, flaws } = sheet.personality;
  const personality = [traits, ideals, bonds, flaws].filter((t) => t.trim());
  return (
    <>
      <section>
        {facts.map(([label, value]) => (
          <Pair key={label} label={label} value={value} />
        ))}
      </section>
      {sheet.features.length > 0 && (
        <section>
          <h2 className={SECTION}>Features</h2>
          {sheet.features.map((f) => (
            <div key={f.id} className="py-2">
              <h3 className="m-0 text-base font-medium">{f.name}</h3>
              {f.source && <p className={MUTED}>{f.source}</p>}
              {f.notes && (
                <p className="mt-1 text-[15px] whitespace-pre-wrap text-ink-200">
                  {f.notes}
                </p>
              )}
            </div>
          ))}
        </section>
      )}
      {personality.length > 0 && (
        <section className="flex flex-col gap-1.5">
          <h2 className={SECTION}>Personality</h2>
          {personality.map((text, i) => (
            <p
              key={i}
              className="leading-[1.55] whitespace-pre-wrap text-ink-200"
            >
              {text}
            </p>
          ))}
        </section>
      )}
      {element.body.trim() && <PageText body={element.body} />}
      <Connected id={element.id} />
    </>
  );
}

function Pair({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-4 py-1">
      <span className="shrink-0 text-ink-300">{label}</span>
      <span className="min-w-0 text-right font-medium [overflow-wrap:anywhere]">
        {value}
      </span>
    </div>
  );
}
