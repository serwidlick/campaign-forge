import { ArrowLeft, ArrowLeftRight, Pencil, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";

import { Button } from "@/components/Button";
import { errorMessage, safety as safetyApi } from "@/lib/tauri";
import type {
  SafetyEdit,
  SafetyEntry,
  SafetyList,
  SafetySettings,
} from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";
import { useTableStore } from "@/stores/table-store";

import { AskTable } from "./AskTable";
import {
  LIST_NAMES,
  MAX_ENTRIES,
  MAX_TEXT,
  needsUpdate,
  otherList,
} from "./safety-model";

/**
 * The GM's Safety panel: the pause switch, the agreed lines and veils, and
 * Ask the table. The list lives in `campaign.json` and can be written with
 * no table running.
 */
export function SafetyPanel({ onClose }: { onClose: () => void }) {
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  // Also changes when campaign.json is edited elsewhere.
  const campaignStamp = useCampaignStore((s) => s.campaign?.updatedAt);
  const reloadCampaignMeta = useCampaignStore((s) => s.reloadCampaignMeta);
  const [settings, setSettings] = useState<SafetySettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let stale = false;
    safetyApi.settings().then(
      (next) => {
        if (!stale) setSettings(next);
      },
      (e: unknown) => {
        if (!stale) setError(errorMessage(e));
      },
    );
    return () => {
      stale = true;
    };
  }, [campaignId, campaignStamp]);

  /** Makes one change; false when it was refused, with the reason shown. */
  const change = useCallback(
    async (edit: SafetyEdit): Promise<boolean> => {
      if (!campaignId) return false;
      setSaving(true);
      setError(null);
      try {
        setSettings(await safetyApi.edit(campaignId, edit));
        await reloadCampaignMeta();
        return true;
      } catch (e) {
        setError(errorMessage(e));
        // Refused because another GM got there first: show how it is now.
        safetyApi.settings().then(setSettings, () => {});
        return false;
      } finally {
        setSaving(false);
      }
    },
    [campaignId, reloadCampaignMeta],
  );

  const locked = saving || !settings || settings.broken;

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-3 border-b border-ink-800 px-6 py-4">
        <div className="flex-1">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-500">
            Table
          </div>
          <h2 className="mt-0.5 font-serif text-2xl font-semibold text-ink-100">
            Safety
          </h2>
          <p className="mt-1 text-xs text-ink-400">
            What your group agreed to keep out of the game, and a button that
            asks everyone to stop.
          </p>
        </div>
        <Button variant="ghost" size="sm" onClick={onClose}>
          <ArrowLeft size={14} /> Back to Table
        </Button>
      </header>

      <div className="flex-1 space-y-8 overflow-y-auto px-6 py-6">
        {error && (
          <div
            role="alert"
            className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200"
          >
            {error}
          </div>
        )}
        {settings?.broken && (
          <p role="alert" className="text-sm text-amber-300">
            The <code>tableSafety</code> setting in campaign.json isn’t an
            object, so nothing here can be saved. Repair or remove it in a text
            editor. Players still have the pause button.
          </p>
        )}
        {!!settings?.unreadable && (
          <p role="alert" className="text-sm text-amber-300">
            {settings.unreadable === 1
              ? "1 entry in campaign.json can’t be read."
              : `${settings.unreadable} entries in campaign.json can’t be read.`}{" "}
            Players don’t see {settings.unreadable === 1 ? "it" : "them"}, and
            nothing here will change or delete{" "}
            {settings.unreadable === 1 ? "it" : "them"}.
          </p>
        )}

        <PauseSection
          on={settings?.pause ?? true}
          locked={locked}
          onChange={(on) => void change({ do: "pause", on })}
        />

        {settings && (
          <section className="space-y-4">
            <p className="rounded-md border border-ink-700 bg-ink-900 px-3 py-2 text-sm text-ink-200">
              Paired players and everyone who joined with the code can read
              this. Don’t write who asked for something. Guests who tapped Join
              on a listed table without the code are told to ask you.
            </p>
            <div className="grid gap-6 lg:grid-cols-2">
              <Entries
                list="lines"
                help="Stay out of the game."
                entries={settings.lines}
                locked={locked}
                change={change}
              />
              <Entries
                list="veils"
                help="Can happen, but off-screen."
                entries={settings.veils}
                locked={locked}
                change={change}
              />
            </div>
          </section>
        )}

        <AskTable campaignId={campaignId} onSaved={reloadCampaignMeta} />
      </div>
    </div>
  );
}

function PauseSection({
  on,
  locked,
  onChange,
}: {
  on: boolean;
  locked: boolean;
  onChange: (on: boolean) => void;
}) {
  const state = useTableStore((s) => s.hostSafety);
  const players = useTableStore((s) => s.hosting?.players);
  const pauseTable = useTableStore((s) => s.pauseTable);
  const [error, setError] = useState<string | null>(null);
  const outdated = needsUpdate(players);

  async function pause() {
    setError(null);
    try {
      await pauseTable();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <section className="space-y-3">
      <h3 className="text-sm font-semibold text-ink-100">Pause</h3>
      <label className="flex items-start gap-2 text-sm text-ink-200">
        <input
          type="checkbox"
          className="mt-0.5 accent-ember-500"
          checked={on}
          disabled={locked}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span>
          Pause button
          <span className="block text-xs text-ink-400">
            Any player can ask everyone to stop. The app doesn’t show or save
            who pressed it. Turned off, players are told to speak up instead.
          </span>
        </span>
      </label>
      {state && (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            size="sm"
            disabled={!on || state.pause !== null}
            onClick={() => void pause()}
          >
            Pause the table
          </Button>
          <span className="text-xs text-ink-400">
            {state.pause
              ? "The table is paused."
              : on
                ? "Players see the same message as when one of them pauses."
                : "Turn the pause button on to use this."}
          </span>
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-300">
          {error}
        </p>
      )}
      {outdated.map((name) => (
        <p key={name} className="text-xs text-amber-300">
          {name}’s app needs an update to show pauses.
        </p>
      ))}
    </section>
  );
}

function Entries({
  list,
  help,
  entries,
  locked,
  change,
}: {
  list: SafetyList;
  help: string;
  entries: SafetyEntry[];
  locked: boolean;
  change: (edit: SafetyEdit) => Promise<boolean>;
}) {
  const [text, setText] = useState("");
  const full = entries.length >= MAX_ENTRIES;

  async function add(e: FormEvent) {
    e.preventDefault();
    if (text.trim() && (await change({ do: "add", list, text }))) setText("");
  }

  return (
    <div>
      <h3 className="text-sm font-semibold text-ink-100">{LIST_NAMES[list]}</h3>
      <p className="text-xs text-ink-400">{help}</p>
      <ul className="mt-2 space-y-1">
        {entries.map((entry) => (
          <EntryRow
            key={entry.id}
            entry={entry}
            list={list}
            locked={locked}
            change={change}
          />
        ))}
      </ul>
      <form onSubmit={(e) => void add(e)} className="mt-2 flex gap-2">
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={MAX_TEXT}
          disabled={full}
          aria-label={`New entry in ${LIST_NAMES[list]}`}
          placeholder={full ? "This list is full" : "Add an entry"}
          className="min-w-0 flex-1 rounded-md border border-ink-700 bg-ink-900 px-2 py-1 text-sm text-ink-100 outline-none focus:border-ember-500"
        />
        <Button
          type="submit"
          size="sm"
          disabled={locked || full || !text.trim()}
        >
          Add
        </Button>
      </form>
    </div>
  );
}

function EntryRow({
  entry,
  list,
  locked,
  change,
}: {
  entry: SafetyEntry;
  list: SafetyList;
  locked: boolean;
  change: (edit: SafetyEdit) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const other = otherList(list);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (
      draft === entry.text ||
      (draft?.trim() &&
        (await change({ do: "edit", id: entry.id, text: draft })))
    )
      setDraft(null);
  }

  if (draft !== null)
    return (
      <li>
        <form onSubmit={(e) => void save(e)} className="flex gap-2">
          <input
            autoFocus
            value={draft}
            maxLength={MAX_TEXT}
            aria-label="Entry"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setDraft(null);
            }}
            className="min-w-0 flex-1 rounded-md border border-ink-700 bg-ink-900 px-2 py-1 text-sm text-ink-100 outline-none focus:border-ember-500"
          />
          <Button type="submit" size="sm" disabled={locked || !draft.trim()}>
            Save
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
            Cancel
          </Button>
        </form>
      </li>
    );
  return (
    <li className="flex items-start gap-1 rounded-md border border-ink-800 bg-ink-900 px-2 py-1">
      <span
        dir="auto"
        className="min-w-0 flex-1 py-0.5 text-sm break-words text-ink-100"
      >
        {entry.text}
      </span>
      <Button
        size="sm"
        variant="ghost"
        disabled={locked}
        aria-label={`Edit ${entry.text}`}
        title="Edit"
        onClick={() => setDraft(entry.text)}
      >
        <Pencil size={13} />
      </Button>
      <Button
        size="sm"
        variant="ghost"
        disabled={locked}
        aria-label={`Move ${entry.text} to ${LIST_NAMES[other]}`}
        title={`Move to ${LIST_NAMES[other]}`}
        onClick={() => void change({ do: "move", id: entry.id, to: other })}
      >
        <ArrowLeftRight size={13} />
      </Button>
      <Button
        size="sm"
        variant="danger"
        disabled={locked}
        aria-label={`Remove ${entry.text}`}
        title="Remove"
        onClick={() => void change({ do: "remove", id: entry.id })}
      >
        <Trash2 size={13} />
      </Button>
    </li>
  );
}
