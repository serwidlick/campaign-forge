import { Unlink, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { Button } from "@/components/Button";
import { Empty, PageLink, Section, type Open } from "@/components/PageSection";
import { formatIsoDate, todayIso } from "@/features/journal/journal-model";
import { sessionTag } from "@/features/sessions/play-record";
import { elementLabel } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";
import { useStashStore } from "@/stores/stash-store";
import { useTableStore } from "@/stores/table-store";

import {
  MAX_SESSIONS,
  looseEnds,
  readLooseEnds,
  withDismissal,
  withSessions,
  withoutDismissal,
  type LooseEnd,
  type LooseEndsReport,
  type Rule,
} from "./loose-ends-model";
import { NoteSearch } from "./NoteSearch";
import { editLooseEnds } from "./save-loose-ends";
import { useScenePages, type SceneCheck } from "./use-scene-pages";

/** Rows shown before "Show all". */
const FIRST_ROWS = 50;

const TITLES: Record<Rule, string> = {
  "quiet-quest": "Quiet quests",
  "seen-once": "Seen once",
  unlinked: "Nothing links here",
};

/**
 * "Loose ends": what play has left behind. It only writes the GM's own
 * dismissals and the number of sessions; the rules are in
 * `loose-ends-model.ts`.
 */
export function LooseEndsPanel({ onClose }: { onClose: () => void }) {
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const saved = useCampaignStore((s) => s.campaign?.looseEnds);
  const clocks = useCampaignStore((s) => s.campaign?.clocks);
  const stash = useStashStore((s) => s.view);
  const elements = useCampaignStore((s) => s.elements);
  const navigate = useCampaignStore((s) => s.navigate);
  const holdMain = useCampaignStore((s) => s.holdMain);
  const offline = useTableStore(
    (s) => s.session?.gm === true && s.connection === "reconnecting",
  );
  const scenes = useScenePages(campaignId);
  const [undo, setUndo] = useState<LooseEnd | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  // Pages opened beside must not take this column, even with none open yet.
  useEffect(() => holdMain(), [holdMain]);
  // The button that opened the page went away with the view it was on.
  useEffect(() => heading.current?.focus(), []);

  const settings = useMemo(() => readLooseEnds(saved), [saved]);
  const inUse = useMemo(
    () => [
      ...(scenes.state === "checked" ? scenes.pages : []),
      ...(stash?.entries ?? []).flatMap(({ item }) => item ?? []),
    ],
    [scenes, stash],
  );
  const report = useMemo(
    () => looseEnds(elements, settings, inUse, clocks),
    [elements, settings, inUse, clocks],
  );
  const { results, dismissed } = report;

  const open: Open = (id, pane) => void navigate(id, { pane });

  async function dismiss(end: LooseEnd) {
    setUndo(end);
    const kept = await editLooseEnds((raw) =>
      withDismissal(raw, end, todayIso()),
    );
    // The row is back, and the error banner says why.
    if (!kept) setUndo((now) => (now === end ? null : now));
  }

  function restore(rule: Rule, id: string) {
    setUndo(null);
    // The button that was pressed goes away.
    heading.current?.focus();
    void editLooseEnds((raw) => withoutDismissal(raw, rule, id));
  }

  const section = (rule: Rule, about: ReactNode, body?: ReactNode) => (
    <Section title={TITLES[rule]} count={results[rule].length}>
      <Empty>{about}</Empty>
      {undo?.rule === rule && (
        <p
          role="status"
          className="flex flex-wrap items-center gap-2 text-sm text-ink-300"
        >
          Dismissed “{undo.page.name}”.
          <Button
            key={undo.page.id}
            autoFocus
            size="sm"
            variant="ghost"
            disabled={offline}
            onClick={() => restore(rule, undo.page.id)}
          >
            Undo
          </Button>
        </p>
      )}
      {body ?? (
        <Rows
          ends={results[rule]}
          offline={offline}
          onDismiss={(end) => void dismiss(end)}
          onOpen={open}
        >
          {(end) => (
            <>
              <Reason end={end} onOpen={open} />
              {rule !== "unlinked" && (
                <NoteSearch page={end.page} elements={elements} onOpen={open} />
              )}
            </>
          )}
        </Rows>
      )}
    </Section>
  );
  const waiting = report.started ? undefined : (
    <Empty>{startsAfter(report, settings.sessions)}</Empty>
  );
  const recent =
    settings.sessions === 1
      ? "the last played session"
      : `the last ${settings.sessions} played sessions`;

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
              <Unlink size={20} className="text-ember-400" /> Loose ends
            </h1>
            <p className="mt-1 text-xs text-ink-400">
              Worked out from the links in your own pages. Only links made with
              @ count as a mention, so a name typed as plain text is missed.
              Nothing here changes or deletes a page.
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
        <label className="mt-3 flex items-center gap-2 text-xs text-ink-400">
          Played sessions that count as recent
          <select
            value={settings.sessions}
            disabled={offline}
            onChange={(e) => {
              const count = Number(e.target.value);
              void editLooseEnds((raw) => withSessions(raw, count));
            }}
            className="rounded-md border border-ink-700 bg-ink-900 px-2 py-1 text-sm text-ink-100 outline-none focus:border-ember-500 disabled:text-ink-500"
          >
            {Array.from({ length: MAX_SESSIONS }, (_, i) => (
              <option key={i} value={i + 1}>
                {i + 1}
              </option>
            ))}
          </select>
        </label>
        {report.unplaced > 0 && (
          <p className="mt-2 text-xs text-ink-400">
            {report.unplaced === 1
              ? "1 played session has neither a number nor a date, so it is left out."
              : `${report.unplaced} played sessions have neither a number nor a date, so they are left out.`}
          </p>
        )}
        {offline && (
          <p role="status" className="mt-2 text-xs text-ink-400">
            The host cannot be reached. You can dismiss and restore again once
            it is back.
          </p>
        )}
      </header>

      <div className="flex-1 overflow-y-auto px-8 py-6">
        <div className="mx-auto max-w-3xl space-y-8">
          {section(
            "quiet-quest",
            <>
              Quests that {recent} did not mention, unless they are newer than
              that or marked complete or dropped.
              {report.undated &&
                ` ${sessionTag(report.undated)} has no date, so new quests are listed too.`}
            </>,
            waiting,
          )}
          {section(
            "seen-once",
            <>NPCs mentioned in a single played session, before {recent}.</>,
            waiting,
          )}
          {section(
            "unlinked",
            <>
              Pages that no other page, map, encounter, clock or party stash
              points to. Arcs, sessions, journal entries, notes, random tables,
              secrets, the theory board, player characters and dated events are
              left out. {sceneNote(scenes)}
            </>,
            scenes.state === "checking" ? <></> : undefined,
          )}
          {dismissed.length > 0 && (
            <Section title="Dismissed" count={dismissed.length}>
              <ul className="space-y-2">
                {dismissed.map((d) => (
                  <li
                    key={`${d.rule}:${d.id}`}
                    className="flex items-start gap-3"
                  >
                    <div className="min-w-0 flex-1">
                      {d.page ? (
                        <PageLink page={d.page} onOpen={open} />
                      ) : (
                        <span className="text-sm text-ink-300">
                          {d.name ?? "Unnamed page"}
                        </span>
                      )}
                      <p className="text-xs text-ink-500">
                        {[
                          !d.page && "Deleted page",
                          TITLES[d.rule],
                          d.on && `Dismissed ${formatIsoDate(d.on)}`,
                          d.lapsed &&
                            "Its last mention has changed, so it can be listed again",
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={offline}
                      aria-label={`${d.page ? "Restore" : "Remove"} ${d.page?.name ?? d.name ?? "unnamed page"}, ${TITLES[d.rule]}`}
                      onClick={() => restore(d.rule, d.id)}
                    >
                      {d.page ? "Restore" : "Remove"}
                    </Button>
                  </li>
                ))}
              </ul>
            </Section>
          )}
        </div>
      </div>
    </div>
  );
}

function startsAfter({ played }: LooseEndsReport, sessions: number): string {
  return `This starts after ${sessions} played ${sessions === 1 ? "session" : "sessions"}. There ${
    played === 1 ? "is 1" : `are ${played || "none"}`
  } so far.`;
}

function sceneNote(scenes: SceneCheck): string {
  if (scenes.state === "checking") return "Checking saved scenes…";
  if (scenes.state !== "checked")
    return "Scenes are not checked, so a page used only in a scene is listed.";
  if (scenes.unreadable === 0) return "Pages used in a saved scene are too.";
  return `Pages used in a saved scene are too, but ${
    scenes.unreadable === 1
      ? "1 scene file"
      : `${scenes.unreadable} scene files`
  } could not be read.`;
}

/** Why one row is listed. */
function Reason({ end, onOpen }: { end: LooseEnd; onOpen: Open }) {
  const { rule, page, last, linksTo } = end;
  if (rule === "unlinked")
    return (
      <>
        {elementLabel(page)} ·{" "}
        {linksTo === 0
          ? "Links to no other page"
          : `Links to ${linksTo} ${linksTo === 1 ? "page" : "pages"}`}
      </>
    );
  if (!last) return "Never mentioned in play";
  return (
    <>
      {rule === "seen-once" ? "Only in " : "Last mentioned in "}
      <PageLink page={last} onOpen={onOpen} label={sessionTag(last)} />
    </>
  );
}

function Rows({
  ends,
  offline,
  onDismiss,
  onOpen,
  children,
}: {
  ends: LooseEnd[];
  offline: boolean;
  onDismiss: (end: LooseEnd) => void;
  onOpen: Open;
  children: (end: LooseEnd) => ReactNode;
}) {
  const [showAll, setShowAll] = useState(false);
  if (ends.length === 0) return <Empty>Nothing to report.</Empty>;
  return (
    <>
      <ul className="space-y-2">
        {(showAll ? ends : ends.slice(0, FIRST_ROWS)).map((end) => (
          <li key={end.page.id} className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <PageLink page={end.page} onOpen={onOpen} />
              <div className="text-xs text-ink-500">{children(end)}</div>
            </div>
            <Button
              size="sm"
              variant="ghost"
              disabled={offline}
              aria-label={`Dismiss ${end.page.name}`}
              onClick={() => onDismiss(end)}
            >
              Dismiss
            </Button>
          </li>
        ))}
      </ul>
      {ends.length > FIRST_ROWS && (
        <Button
          size="sm"
          variant="ghost"
          aria-expanded={showAll}
          onClick={() => setShowAll((v) => !v)}
        >
          {showAll ? `Show the first ${FIRST_ROWS}` : `Show all ${ends.length}`}
        </Button>
      )}
    </>
  );
}
