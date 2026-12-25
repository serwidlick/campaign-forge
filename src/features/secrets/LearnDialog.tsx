import { useId, useMemo, useRef, useState } from "react";

import { Button } from "@/components/Button";
import { SceneDialog } from "@/features/scenes/SceneDialog";
import { itemId } from "@/features/scenes/scene-id";
import {
  bySessionNumber,
  displayName,
} from "@/features/sessions/session-model";
import { rowId } from "@/lib/row-id";
import { errorMessage } from "@/lib/tauri";
import type { Learners, SecretPreview } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";

import { PlayerCopies } from "./PlayerCopies";
import { covers, learnersIn, likelySession, readSecret } from "./secret-model";
import { usePlayers, usePreviews } from "./use-secrets";

const FIELD =
  "mt-1 block w-full rounded-md border border-ink-700 bg-ink-900 px-2 py-1.5 text-sm text-ink-100 outline-none focus:border-ember-500";

/**
 * "Learned": who found it out, when and how. It shows exactly what those
 * players will get, and the button sends that and nothing else.
 */
export function LearnDialog({
  secretId,
  via: startVia,
  session: startSession,
  close,
}: {
  secretId: string;
  /** The way to find it this was opened from. */
  via?: string;
  /** The session page this was opened from. */
  session?: string;
  close: () => void;
}) {
  const elements = useCampaignStore((s) => s.elements);
  const editSecret = useCampaignStore((s) => s.editSecret);
  const players = usePlayers();
  const people = useMemo(() => learnersIn(players), [players]);
  const secret = elements.find((e) => e.id === secretId);
  const record = useMemo(() => readSecret(secret ?? {}), [secret]);
  const sessions = useMemo(
    () => elements.filter((e) => e.type === "session").sort(bySessionNumber),
    [elements],
  );

  const [everyone, setEveryone] = useState(false);
  const [chosen, setChosen] = useState<string[]>([]);
  const [session, setSession] = useState(
    () => startSession ?? likelySession(elements) ?? "",
  );
  const [via, setVia] = useState(startVia ?? "");
  const [show, setShow] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const group = useId();
  /** One row per choice: pressing the button again after a lost answer
   *  repeats the same request instead of recording it twice. */
  const requests = useRef(new Map<string, string>());

  const partyKnows = record.learned.some((entry) => entry.by === "party");
  const by: Learners = everyone
    ? "party"
    : people.filter((p) => chosen.includes(p.id)).map((p) => p.id);
  const ready = by === "party" || by.length > 0;
  const asked = ready ? [{ id: secretId, by, stamp: secret?.updatedAt }] : [];
  const { previews, error: previewError, reload } = usePreviews(asked);
  const preview: SecretPreview | undefined = previews?.[0];
  const approve = (show && preview?.approve) || undefined;

  async function record_() {
    setSaving(true);
    setError(null);
    const choice = { by, session: session || undefined, via: via || undefined };
    const key = JSON.stringify(choice);
    let row = requests.current.get(key);
    if (!row) requests.current.set(key, (row = rowId()));
    try {
      await editSecret(secretId, { type: "learn", row, ...choice, approve });
      close();
    } catch (err) {
      setError(errorMessage(err));
      // The text may be what changed. Show it again before another try.
      reload();
      setSaving(false);
    }
  }

  return (
    <SceneDialog
      title={`Learned: ${secret?.name ?? "secret"}`}
      close={close}
      emergency={null}
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready && !saving) void record_();
        }}
      >
        <fieldset className="space-y-1">
          <legend className="text-[11px] text-ink-400">Who learned it?</legend>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              checked={everyone}
              disabled={partyKnows}
              onChange={(e) => setEveryone(e.target.checked)}
              className="mt-1 accent-ember-500"
              aria-describedby={`${group}-everyone`}
            />
            <span>
              Everyone at the table
              <span
                id={`${group}-everyone`}
                className="block text-[11px] text-ink-500"
              >
                {partyKnows
                  ? "Already recorded."
                  : "Also guests, and players who join later."}
              </span>
            </span>
          </label>
          {people.map((p) => {
            const known = record.learned.filter((e) => covers(e, p.id));
            return (
              <label key={p.id} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={everyone || chosen.includes(p.id)}
                  disabled={everyone || known.length > 0}
                  onChange={(e) =>
                    setChosen((ids) =>
                      e.target.checked
                        ? [...ids, p.id]
                        : ids.filter((id) => id !== p.id),
                    )
                  }
                  className="accent-ember-500"
                />
                <span>{p.name}</span>
                {known.length > 0 && (
                  <span className="text-[11px] text-ink-500">
                    {known.some((e) => e.sent)
                      ? "already knows"
                      : "recorded, not sent"}
                  </span>
                )}
              </label>
            );
          })}
          <AddPlayer onAdded={(id) => setChosen((ids) => [...ids, id])} />
        </fieldset>

        <label className="block text-[11px] text-ink-400">
          When?
          <select
            value={session}
            onChange={(e) => setSession(e.target.value)}
            className={FIELD}
          >
            <option value="">No session</option>
            {sessions.map((s) => (
              <option key={s.id} value={s.id}>
                {displayName(s)}
              </option>
            ))}
          </select>
        </label>

        <label className="block text-[11px] text-ink-400">
          How?
          <select
            value={via}
            onChange={(e) => setVia(e.target.value)}
            className={FIELD}
          >
            <option value="">Another way</option>
            {record.sources.map((source) => (
              <option key={source.id} value={source.id}>
                {elements.find((e) => e.id === source.element)?.name ??
                  "Deleted page"}
                {source.note ? ` (${source.note})` : ""}
              </option>
            ))}
          </select>
        </label>

        {ready && (
          <div className="space-y-2">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={show}
                onChange={(e) => setShow(e.target.checked)}
                className="accent-ember-500"
              />
              Show it on their devices
            </label>
            {show &&
              (preview ? (
                <PlayerCopies preview={preview} players={players} />
              ) : previewError ? (
                <p role="alert" className="text-xs text-red-300">
                  Could not load what players would get: {previewError}{" "}
                  <button type="button" className="underline" onClick={reload}>
                    Try again
                  </button>
                </p>
              ) : (
                <p role="status" className="text-xs text-ink-500">
                  Loading what players will get…
                </p>
              ))}
          </div>
        )}

        {error && (
          <p role="alert" className="text-xs text-red-300">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button
            type="submit"
            disabled={!ready || saving || (show && !preview)}
          >
            {approve ? "Record and show" : "Record only"}
          </Button>
        </div>
      </form>
    </SceneDialog>
  );
}

/** For a player who has never sat down at this table with a device. */
function AddPlayer({ onAdded }: { onAdded: (id: string) => void }) {
  const addPlayer = useCampaignStore((s) => s.addPlayer);
  const [name, setName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const request = useRef({ name: "", id: "" });
  if (name === null)
    return (
      <Button size="sm" variant="ghost" onClick={() => setName("")}>
        Add a player by name
      </Button>
    );
  async function add() {
    const wanted = (name ?? "").trim();
    if (!wanted || saving) return;
    if (request.current.name !== wanted)
      request.current = { name: wanted, id: itemId() };
    const { id } = request.current;
    setSaving(true);
    setError(null);
    try {
      await addPlayer(id, wanted);
      onAdded(id);
      setName(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }
  return (
    <div>
      <div className="flex items-center gap-2">
        <input
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            // Not the form around it.
            e.preventDefault();
            void add();
          }}
          placeholder="Player’s name"
          aria-label="Player’s name"
          className="min-w-0 flex-1 rounded-md border border-ink-700 bg-ink-900 px-2 py-1 text-sm outline-none focus:border-ember-500"
        />
        <Button
          size="sm"
          disabled={!name.trim() || saving}
          onClick={() => void add()}
        >
          Add
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setName(null)}>
          Cancel
        </Button>
      </div>
      {error && (
        <p role="alert" className="mt-1 text-xs text-red-300">
          {error}
        </p>
      )}
    </div>
  );
}
