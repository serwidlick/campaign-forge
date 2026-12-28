import { Plus } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/Button";
import { newId } from "@/features/templates/dnd5e-model";
import { rulesOf } from "@/features/templates/rulesets";
import { audienceIn } from "@/features/plugins/plugin-model";
import type { StashChange, StashView } from "@/lib/stash-types";
import { errorMessage, stash as stashApi } from "@/lib/tauri";
import { flushCampaignSaves, useCampaignStore } from "@/stores/campaign-store";
import { useStashStore } from "@/stores/stash-store";

import { StashClaims } from "./StashClaims";
import { StashEntryForm } from "./StashEntryForm";
import { StashEntryRow } from "./StashEntryRow";
import { useStashHost } from "./stash-host";
import { NEW_ENTRY, unitsIn } from "./stash-model";
import { AREA, FIELD, LABEL } from "./styles";

/** Runs one change. Resolves to whether it was made; the reason it was not
 *  is on screen. `sheets` saves the GM's open pages first. `made` finds the
 *  change in the stash when only its answer was lost. */
export type RunChange = (
  change: () => Promise<StashView>,
  sheets?: boolean,
  made?: (view: StashView) => boolean,
) => Promise<boolean>;

/** The GM's side of the party stash, in the Plugins screen. */
export function StashEditor() {
  const view = useStashStore((s) => s.view);
  const loadError = useStashStore((s) => s.error);
  const campaign = useCampaignStore((s) => s.campaign);
  const supported = useStashHost();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState<string | null>(null);

  if (!supported)
    return (
      <p className="text-sm text-ink-400">
        The hosting GM’s app is older than the party stash. Update it to use the
        stash from here.
      </p>
    );
  if (!view || view.campaignId !== campaign?.id)
    return (
      <p
        className="text-sm text-ink-400"
        role={loadError ? "alert" : undefined}
      >
        {loadError ?? "Loading the party stash…"}
      </p>
    );

  const run: RunChange = async (change, sheets = false, made) => {
    if (busy) return false;
    setBusy(true);
    setError(null);
    try {
      // The host writes to a sheet: what is still being typed goes first.
      if (sheets && !(await flushCampaignSaves()))
        throw "Some of your pages aren’t saved yet. Sort those out first.";
      useStashStore.getState().show(await change());
      return true;
    } catch (err) {
      setError(errorMessage(err));
      // What changed elsewhere is the likely reason, so show it.
      await useStashStore.getState().load();
      const now = useStashStore.getState();
      if (now.error || !now.view || !made?.(now.view)) return false;
      setError(null);
      return true;
    } finally {
      setBusy(false);
    }
  };
  const edit = (change: StashChange) =>
    run(() => stashApi.edit(view.campaignId, change));

  const audience = audienceIn(campaign, "party-stash");
  const generic = rulesOf(campaign) === "generic";
  const locked = busy || view.readOnly;
  return (
    <div className="space-y-5 text-sm [overflow-wrap:anywhere]">
      <p className="text-xs text-ink-400">
        {audience === "gm"
          ? "Only GMs have the stash now. Players see nothing of it, offered or not."
          : "Everyone seated at the table sees what you offer, guests too. What you prepare stays with you."}
      </p>
      {view.readOnly && (
        <Notice>
          A newer version of Campaign Forge wrote this stash. Update this app to
          change it.
        </Notice>
      )}
      {view.copies.length > 0 && (
        <Notice>
          There is another file beside party.md in the stash folder:{" "}
          {view.copies.join(", ")}. A sync program may have made it from an edit
          on another device. Only party.md counts, so check whether the other
          one has something you need.
        </Notice>
      )}
      {view.problems.length > 0 && (
        <Notice>
          Parts of party.md can’t be read. Players don’t see those.
          <ul className="mt-1 list-disc pl-5">
            {view.problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </Notice>
      )}
      {error && (
        <p
          role="alert"
          className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-red-200"
        >
          {error}
        </p>
      )}

      <StashClaims view={view} generic={generic} locked={locked} run={run} />

      <section aria-label="What is in it" className="space-y-2">
        {view.entries.length === 0 && adding === null && (
          <p className="text-ink-500">
            Nothing in it yet. What you add starts as prepared: players see it
            once you offer it.
          </p>
        )}
        <ul className="divide-y divide-ink-800">
          {view.entries.map((entry) => (
            <StashEntryRow
              key={entry.id}
              entry={entry}
              view={view}
              generic={generic}
              locked={locked}
              run={run}
              edit={edit}
            />
          ))}
        </ul>
        {adding !== null ? (
          <StashEntryForm
            start={NEW_ENTRY}
            units={view.units}
            locked={locked}
            submit="Add"
            onCancel={() => setAdding(null)}
            onSave={async (fields) => {
              // The same ID until it is there, so a lost answer adds one.
              if (await edit({ kind: "add", id: adding, fields }))
                setAdding(null);
            }}
          />
        ) : (
          <Button
            size="sm"
            variant="ghost"
            disabled={locked}
            onClick={() => setAdding(newId())}
          >
            <Plus size={13} /> Add something
          </Button>
        )}
      </section>

      <section aria-label="Stash settings" className="space-y-3">
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            checked={view.approval}
            disabled={locked}
            onChange={(e) =>
              void edit({
                kind: "settings",
                expected: { approval: view.approval },
                fields: { approval: e.target.checked },
              })
            }
            className="mt-0.5"
          />
          <span>
            Ask me first
            <span className="block text-xs text-ink-400">
              A player’s claim waits until you approve it. Until then nothing is
              set aside for them.
            </span>
          </span>
        </label>
        <Units
          key={view.units.join()}
          view={view}
          generic={generic}
          locked={locked}
          onSave={(units) =>
            edit({
              kind: "settings",
              expected: { units: view.units },
              fields: { units },
            })
          }
        />
        <Notes
          key={view.notes}
          view={view}
          locked={locked}
          onSave={(text) => edit({ kind: "notes", expected: view.notes, text })}
        />
      </section>
    </div>
  );
}

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-md border border-ember-500/40 bg-ember-500/10 px-3 py-2 text-ember-200">
      {children}
    </div>
  );
}

function Units({
  view,
  generic,
  locked,
  onSave,
}: {
  view: StashView;
  generic: boolean;
  locked: boolean;
  onSave: (units: string[]) => Promise<boolean>;
}) {
  const [text, setText] = useState(view.units.join(", "));
  const units = unitsIn(text);
  const changed = units.join() !== view.units.join();
  return (
    <div>
      <label className={LABEL}>
        Coins, separated by commas
        <input
          value={text}
          disabled={locked}
          onChange={(e) => setText(e.target.value)}
          className={`mt-1 block w-full ${FIELD}`}
        />
      </label>
      {!generic && (
        <p className="mt-1 text-xs text-ink-500">
          Character sheets hold pp, gp, ep, sp and cp. Other coins can be shown
          here but not given to a character.
        </p>
      )}
      {changed && (
        <Button
          size="sm"
          className="mt-2"
          disabled={locked || !units.length}
          onClick={() => void onSave(units)}
        >
          Save coins
        </Button>
      )}
    </div>
  );
}

function Notes({
  view,
  locked,
  onSave,
}: {
  view: StashView;
  locked: boolean;
  onSave: (text: string) => Promise<boolean>;
}) {
  const start = view.notes.trim();
  const [text, setText] = useState(start);
  return (
    <div>
      <label className={LABEL}>
        Your notes about the stash (Markdown, never shown to players)
        <textarea
          value={text}
          rows={3}
          disabled={locked}
          onChange={(e) => setText(e.target.value)}
          className={`mt-1 block w-full ${AREA}`}
        />
      </label>
      {text.trim() !== start && (
        <Button
          size="sm"
          className="mt-2"
          disabled={locked}
          onClick={() => void onSave(text)}
        >
          Save notes
        </Button>
      )}
    </div>
  );
}
