import { ClipboardList, Plus, X } from "lucide-react";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";

import { Button } from "@/components/Button";
import { WaitingCaptures } from "@/features/capture/WaitingCaptures";
import {
  formatIsoDate,
  readJournal,
  todayIso,
} from "@/features/journal/journal-model";
import { beatKey, isCarried } from "@/features/sessions/carry-beat";
import {
  displayName,
  readSession,
  type Beat,
  type BeatRole,
} from "@/features/sessions/session-model";
import type { ElementSummary } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";
import { useWaitingCaptures } from "@/stores/capture-store";

import { CarryButton } from "./CarryButton";
import { PageMarkdown } from "./PageMarkdown";
import {
  encounterOf,
  journalsOf,
  likelyCharacters,
  prepSessions,
  questsInPlay,
  sessionTag,
  sessionsWithStatus,
  unfinishedBeats,
  type PrepChoice,
} from "./prep-model";
import { useCarry } from "./use-carry";
import { usePageBody } from "./use-page-body";

/** Characters shown before "Show all". */
const FIRST_CHARACTERS = 12;

const ROLE_LABELS: Record<BeatRole, string | null> = {
  beat: null,
  encounter: "Main encounter",
  cliffhanger: "Cliffhanger",
};

type Open = (id: string, pane: boolean) => void;

/**
 * "Prep next session": what happened last time and what it leaves open, on
 * one page. The rules are in `prep-model.ts`; `use-carry.ts` does all it can
 * write: copy a beat into the next session, or add that session.
 */
export function PrepPanel({
  choice,
  onChoose,
  onClose,
  onCaptures,
}: {
  choice: PrepChoice;
  onChoose: (choice: PrepChoice) => void;
  onClose: () => void;
  /** Opens the view that sorts captured lines. */
  onCaptures?: () => void;
}) {
  const elements = useCampaignStore((s) => s.elements);
  const navigate = useCampaignStore((s) => s.navigate);
  const holdMain = useCampaignStore((s) => s.holdMain);
  const [showAll, setShowAll] = useState(false);
  const waiting = useWaitingCaptures();
  const { offline, busy, notice, carry, addSession } = useCarry();
  const heading = useRef<HTMLHeadingElement>(null);

  // Pages opened beside must not take this column, even with none open yet.
  useEffect(() => holdMain(), [holdMain]);
  // The button that opened the page went away with the view it was on.
  useEffect(() => heading.current?.focus(), []);

  const today = todayIso();
  const { last, next } = useMemo(
    () => prepSessions(elements, choice, today),
    [elements, choice, today],
  );
  const played = useMemo(
    () => sessionsWithStatus(elements, "played").reverse(),
    [elements],
  );
  const planned = useMemo(
    () => sessionsWithStatus(elements, "planned"),
    [elements],
  );
  const journals = useMemo(() => journalsOf(elements, last), [elements, last]);
  const quests = useMemo(
    () => questsInPlay(elements, last, next),
    [elements, last, next],
  );
  const characters = useMemo(
    () => likelyCharacters(elements, last, next),
    [elements, last, next],
  );
  const ids = useMemo(() => new Set(elements.map((e) => e.id)), [elements]);

  const open: Open = (id, pane) => void navigate(id, { pane });
  const exists = (id: string) => ids.has(id);
  const unfinished = unfinishedBeats(last);
  const plannedBeats = next ? readSession(next).beats : [];
  const shown = showAll ? characters : characters.slice(0, FIRST_CHARACTERS);
  const both = listNames([last, next]);

  return (
    <div className="flex h-full flex-col">
      <header className="border-b border-ink-800 px-6 py-4">
        <div className="flex items-start gap-3">
          <div className="flex-1">
            <h1
              ref={heading}
              tabIndex={-1}
              className="flex items-center gap-2 font-serif text-2xl font-semibold text-ink-100 outline-none"
            >
              <ClipboardList size={20} className="text-ember-400" /> Prep next
              session
            </h1>
            <p className="mt-1 text-xs text-ink-400">
              Gathered from your own pages by fixed rules. They only change when
              you carry a beat over.
            </p>
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={onClose}
            aria-label="Close"
          >
            <X size={14} />
          </Button>
        </div>
        <div className="mt-3 flex flex-wrap gap-3">
          <SessionMenu
            label="Last session"
            none="None played yet"
            sessions={played}
            value={last}
            onChange={(id) => onChoose({ ...choice, last: id })}
          />
          <SessionMenu
            label="Next session"
            none={planned.length ? "Choose a session" : "None planned"}
            sessions={planned}
            value={next}
            onChange={(id) => onChoose({ ...choice, next: id })}
          />
        </div>
      </header>

      <div className="flex-1 overflow-y-auto px-8 py-6">
        <div className="mx-auto max-w-3xl space-y-8">
          {last ? (
            <Section
              title="Last time"
              action={<PageLink page={last} onOpen={open} />}
            >
              {journals.length > 0 ? (
                <div className="space-y-5">
                  {journals.map((entry) => (
                    <PageText
                      key={entry.id}
                      page={entry}
                      exists={exists}
                      onOpen={open}
                      empty="Nothing is written in this entry yet."
                      heading
                    />
                  ))}
                </div>
              ) : (
                <>
                  <Empty>
                    No journal entry belongs to {sessionTag(last)}, so this is
                    the session’s own page. To add an entry, open the session
                    and choose New entry under Journal.
                  </Empty>
                  <PageText
                    key={last.id}
                    page={last}
                    exists={exists}
                    onOpen={open}
                    empty="Nothing is written on the session’s page either."
                  />
                </>
              )}
            </Section>
          ) : (
            <Empty>
              No session is marked as played, so there is no last time to show.
              After you play one, open it and switch Planned to Played.
            </Empty>
          )}

          <Section
            title="Waiting captures"
            count={waiting.length}
            action={
              waiting.length > 0 &&
              onCaptures && (
                <Button size="sm" variant="ghost" onClick={onCaptures}>
                  Sort them
                </Button>
              )
            }
          >
            <WaitingCaptures />
          </Section>

          <Section title="Unfinished beats" count={unfinished.length}>
            {last && unfinished.length > 0 ? (
              <>
                {!next && (
                  <Empty>
                    {planned.length > 0
                      ? "To carry a beat over, choose the next session at the top of the page."
                      : "To carry a beat over, add the next session under Planned for next time."}
                  </Empty>
                )}
                <BeatList
                  beats={unfinished}
                  elements={elements}
                  onOpen={open}
                  action={
                    next &&
                    ((beat) => (
                      <CarryButton
                        key={`${beatKey(last, beat)}:${next.id}`}
                        title={beat.title}
                        to={sessionTag(next)}
                        carried={isCarried(
                          beat,
                          readSession(last).beats,
                          plannedBeats,
                        )}
                        busy={busy.has(beatKey(last, beat))}
                        disabled={offline}
                        onCarry={() => void carry(last, beat, next)}
                      />
                    ))
                  }
                />
              </>
            ) : (
              <Empty>
                {!last
                  ? "These come from the last played session, and there is none yet."
                  : readSession(last).beats.length === 0
                    ? `${sessionTag(last)} has no beats.`
                    : `Every beat in ${sessionTag(last)} is ticked off.`}
              </Empty>
            )}
            {offline && (
              <Empty>
                The computer that holds the campaign can’t be reached. You can
                carry beats over once it is back.
              </Empty>
            )}
            <p role="status" className="text-sm text-ink-300">
              {notice && !notice.failed && notice.text}
            </p>
            {notice?.failed && (
              <p role="alert" className="break-words text-sm text-red-300">
                {notice.text}
              </p>
            )}
          </Section>

          <Section title="Quests in play" count={quests.length}>
            {quests.length > 0 ? (
              <ul className="space-y-2">
                {quests.map(({ quest, reason }) => (
                  <li key={quest.id}>
                    <PageLink page={quest} onOpen={open} />
                    <p className="text-xs text-ink-500">{reason}</p>
                  </li>
                ))}
              </ul>
            ) : (
              <Empty>
                {both
                  ? `No quest is linked from ${both}, their journal entries or their arcs. Type @ in one of those pages to link a quest.`
                  : "Quests linked from the last or next session appear here, and there is neither yet."}
              </Empty>
            )}
          </Section>

          <Section title="Characters likely" count={characters.length}>
            {characters.length === 0 && (
              <Empty>
                {both
                  ? `No NPC is in an encounter on an unfinished beat of ${both}, or linked from those sessions, the last one’s journal, the quests above or the next session’s arc.`
                  : "NPCs are found through the last and next sessions, and there is neither yet."}
              </Empty>
            )}
            {next && next.links.length === 0 && (
              <Empty>
                The notes of {sessionTag(next)} link to nothing yet. Typing @
                there to link the people you expect improves this list.
              </Empty>
            )}
            {shown.length > 0 && (
              <ul className="space-y-2">
                {shown.map(({ character, reasons }) => (
                  <li key={character.id}>
                    <PageLink page={character} onOpen={open} />
                    <ul className="text-xs text-ink-500">
                      {reasons.map((r) => (
                        <li key={r.rule}>{r.text}</li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            )}
            {characters.length > FIRST_CHARACTERS && (
              <Button
                size="sm"
                variant="ghost"
                aria-expanded={showAll}
                onClick={() => setShowAll((v) => !v)}
              >
                {showAll
                  ? `Show the first ${FIRST_CHARACTERS}`
                  : `Show all ${characters.length}`}
              </Button>
            )}
          </Section>

          <Section
            title="Planned for next time"
            count={plannedBeats.length}
            action={next && <PageLink page={next} onOpen={open} />}
          >
            {plannedBeats.length > 0 ? (
              <BeatList
                beats={plannedBeats}
                elements={elements}
                onOpen={open}
              />
            ) : (
              <Empty>
                {next
                  ? `${sessionTag(next)} has no beats yet. Open it to add some.`
                  : planned.length > 0
                    ? `No planned session has ${nextRule(last)}a date from today onwards. Choose one at the top of the page.`
                    : "No session is planned."}
              </Empty>
            )}
            {planned.length === 0 && (
              <Button
                size="sm"
                disabled={offline}
                onClick={() => void addSession(last)}
              >
                <Plus size={14} /> New session
              </Button>
            )}
          </Section>
        </div>
      </div>
    </div>
  );
}

/** The number rule in words, which needs a number to count from. */
function nextRule(last: ElementSummary | null): string {
  if (!last) return "a number or ";
  return readSession(last).number === null
    ? ""
    : `a number above ${sessionTag(last)} or `;
}

/** "#12 and #13", "#12", or nothing. */
function listNames(sessions: (ElementSummary | null)[]): string {
  return sessions
    .filter((s): s is ElementSummary => s !== null)
    .map(sessionTag)
    .join(" and ");
}

function SessionMenu({
  label,
  none,
  sessions,
  value,
  onChange,
}: {
  label: string;
  /** Shown while no session is chosen. */
  none: string;
  sessions: ElementSummary[];
  value: ElementSummary | null;
  onChange: (id: string) => void;
}) {
  return (
    <label className="min-w-0 flex-1 text-[11px] text-ink-400">
      {label}
      <select
        value={value?.id ?? ""}
        disabled={sessions.length === 0}
        onChange={(e) => onChange(e.target.value)}
        className="mt-1 block w-full rounded-md border border-ink-700 bg-ink-900 px-2 py-1 text-sm text-ink-100 outline-none focus:border-ember-500 disabled:text-ink-500"
      >
        {!value && (
          <option value="" disabled>
            {none}
          </option>
        )}
        {sessions.map((s) => {
          const { date } = readSession(s);
          return (
            <option key={s.id} value={s.id}>
              {displayName(s)}
              {date ? ` · ${formatIsoDate(date)}` : ""}
            </option>
          );
        })}
      </select>
    </label>
  );
}

function Section({
  title,
  count,
  action,
  children,
}: {
  title: string;
  count?: number;
  action?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="space-y-3">
      <div className="flex items-baseline justify-between gap-3 border-b border-ink-800 pb-2">
        <h2
          id={id}
          className="shrink-0 text-[11px] font-semibold uppercase tracking-wider text-ink-300"
        >
          {title}
          {count ? (
            <span className="ml-2 font-normal text-ink-600">{count}</span>
          ) : null}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="text-sm text-ink-500">{children}</p>;
}

function PageLink({ page, onOpen }: { page: ElementSummary; onOpen: Open }) {
  return (
    <button
      type="button"
      onClick={(e: MouseEvent) => onOpen(page.id, e.ctrlKey || e.metaKey)}
      title="Click to open · Ctrl+click to open beside"
      className="min-w-0 max-w-full truncate text-left text-sm text-ember-300 hover:underline"
    >
      {displayName(page)}
    </button>
  );
}

/** One page in full, with its own loading and failure states. */
function PageText({
  page,
  exists,
  onOpen,
  empty,
  heading = false,
}: {
  page: ElementSummary;
  exists: (id: string) => boolean;
  onOpen: Open;
  empty: string;
  /** Name and date the page above its text. */
  heading?: boolean;
}) {
  const { body, error, retry } = usePageBody(page);
  const { date } = readJournal(page);
  return (
    <article className="space-y-2">
      {heading && (
        <h3 className="flex flex-wrap items-baseline gap-x-3">
          <PageLink page={page} onOpen={onOpen} />
          <span className="text-xs text-ink-500">
            {date ? formatIsoDate(date) : "Undated"}
          </span>
        </h3>
      )}
      {error !== null && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 text-sm text-red-300"
        >
          <span className="min-w-0 break-words">
            {body === null
              ? `Couldn’t read “${page.name}”.`
              : `Couldn’t refresh “${page.name}”. This is the last copy read.`}{" "}
            {error}
          </span>
          <Button size="sm" variant="ghost" onClick={retry}>
            Try again
          </Button>
        </div>
      )}
      {body !== null ? (
        body.trim() ? (
          <PageMarkdown body={body} exists={exists} onOpen={onOpen} />
        ) : (
          <Empty>{empty}</Empty>
        )
      ) : (
        error === null && (
          <p role="status" className="text-sm text-ink-500">
            Loading…
          </p>
        )
      )}
    </article>
  );
}

function BeatList({
  beats,
  elements,
  onOpen,
  action,
}: {
  beats: Beat[];
  elements: ElementSummary[];
  onOpen: Open;
  action?: ((beat: Beat) => ReactNode) | null;
}) {
  return (
    <ol className="space-y-2">
      {/* Keyed by place: a beat without a saved id is given a new one on
          every read. */}
      {beats.map((beat, i) => {
        const encounter = encounterOf(elements, beat);
        const role = ROLE_LABELS[beat.role];
        return (
          <li
            key={i}
            className="rounded-md border border-ink-800 bg-ink-900 px-3 py-2 text-sm"
          >
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span className={beat.title ? "text-ink-100" : "text-ink-500"}>
                {beat.title || "Untitled beat"}
              </span>
              {role && <span className="text-xs text-ink-400">{role}</span>}
              {beat.done && <span className="text-xs text-ink-500">Done</span>}
              {encounter ? (
                <PageLink page={encounter} onOpen={onOpen} />
              ) : (
                beat.encounterId && (
                  <span className="text-xs text-ink-500">
                    Encounter unavailable
                  </span>
                )
              )}
              {action && <span className="ml-auto">{action(beat)}</span>}
            </div>
            {beat.notes.trim() && (
              <p className="mt-1 whitespace-pre-wrap text-xs text-ink-400">
                {beat.notes}
              </p>
            )}
          </li>
        );
      })}
    </ol>
  );
}
