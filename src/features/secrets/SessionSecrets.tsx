import { useMemo, useState } from "react";

import { Button } from "@/components/Button";
import { useCampaignStore } from "@/stores/campaign-store";

import { LearnDialog } from "./LearnDialog";
import { LearnedRow } from "./LearnedRow";
import { readSecret, secretsOf } from "./secret-model";
import { usePlayers, useSecretsSupported } from "./use-secrets";

/** On a session's page: what came out in it, and recording one more. */
export function SessionSecrets({ sessionId }: { sessionId: string }) {
  const elements = useCampaignStore((s) => s.elements);
  const players = usePlayers();
  const supported = useSecretsSupported();
  const [learning, setLearning] = useState<string | null>(null);
  const secrets = useMemo(() => secretsOf(elements), [elements]);
  const found = secrets.flatMap((secret) =>
    readSecret(secret)
      .learned.filter((entry) => entry.session === sessionId)
      .map((entry) => ({ secret, entry })),
  );
  // Those everyone has already learned leave nothing to record.
  const open = secrets.filter(
    (e) => !readSecret(e).learned.some((entry) => entry.by === "party"),
  );
  if (secrets.length === 0) return null;
  return (
    <div className="mt-5">
      <h2 className="text-[11px] font-semibold uppercase tracking-wider text-ink-500">
        Secrets learned
      </h2>
      {found.length > 0 && (
        <ul className="mt-2 space-y-1.5">
          {found.map(({ secret, entry }) => (
            <LearnedRow
              key={`${secret.id}:${entry.id}`}
              secret={secret}
              entry={entry}
              players={players}
              name
              when={false}
            />
          ))}
        </ul>
      )}
      {supported && open.length > 0 && (
        <PickSecret
          options={open.map((e) => ({ id: e.id, name: e.name }))}
          onPick={setLearning}
        />
      )}
      {learning && (
        <LearnDialog
          secretId={learning}
          session={sessionId}
          close={() => setLearning(null)}
        />
      )}
    </div>
  );
}

function PickSecret({
  options,
  onPick,
}: {
  options: { id: string; name: string }[];
  onPick: (id: string) => void;
}) {
  const [id, setId] = useState("");
  const chosen = options.some((o) => o.id === id) ? id : "";
  return (
    <div className="mt-2 flex gap-2">
      <select
        value={chosen}
        onChange={(e) => setId(e.target.value)}
        aria-label="Secret"
        className="min-w-0 flex-1 rounded-md border border-ink-700 bg-ink-900 px-2 py-1 text-sm text-ink-100 outline-none focus:border-ember-500"
      >
        <option value="">Choose a secret…</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
      <Button
        size="sm"
        variant="ghost"
        disabled={!chosen}
        onClick={() => onPick(chosen)}
      >
        Learned
      </Button>
    </div>
  );
}
