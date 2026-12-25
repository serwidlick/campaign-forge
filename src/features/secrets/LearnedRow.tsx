import { X } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/Button";
import { displayName } from "@/features/sessions/session-model";
import { errorMessage } from "@/lib/tauri";
import type { ElementSummary, PlayerRecord } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";

import {
  readSecret,
  stillCovered,
  whoLabel,
  type LearnedEntry,
} from "./secret-model";
import { useSecretsSupported } from "./use-secrets";

/** How they found out, in the words of the ways to find it. */
function howLabel(
  secret: ElementSummary,
  entry: LearnedEntry,
  elements: ElementSummary[],
): string {
  if (!entry.via) return "Another way";
  const source = readSecret(secret).sources.find((s) => s.id === entry.via);
  return (
    elements.find((e) => e.id === source?.element)?.name ?? "A deleted page"
  );
}

/** One discovery: who, when and how, and taking it back. */
export function LearnedRow({
  secret,
  entry,
  players,
  name = false,
  when = true,
}: {
  secret: ElementSummary;
  entry: LearnedEntry;
  players: PlayerRecord[];
  /** Name the secret, where the row stands away from it. */
  name?: boolean;
  /** Name the session, unless the row is under it. */
  when?: boolean;
}) {
  const elements = useCampaignStore((s) => s.elements);
  const editSecret = useCampaignStore((s) => s.editSecret);
  const navigate = useCampaignStore((s) => s.navigate);
  const supported = useSecretsSupported();
  const [asking, setAsking] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const session = elements.find(
    (e) => e.id === entry.session && e.type === "session",
  );
  const covered = stillCovered(secret, entry.id);

  async function remove() {
    setRemoving(true);
    setError(null);
    try {
      await editSecret(secret.id, { type: "unlearn", row: entry.id });
      setAsking(false);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setRemoving(false);
    }
  }

  return (
    <li className="rounded-md border border-ink-800 bg-ink-900 px-3 py-2 text-sm">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          {name && (
            <button
              type="button"
              onClick={(e) =>
                void navigate(secret.id, { pane: e.ctrlKey || e.metaKey })
              }
              className="block max-w-full truncate text-left text-ink-100 hover:underline"
            >
              {secret.name}
            </button>
          )}
          <span className={name ? "text-xs text-ink-300" : "text-ink-100"}>
            {whoLabel(entry.by, players)}
          </span>
          <span className="block text-[11px] text-ink-500">
            {[
              when &&
                (session
                  ? displayName(session)
                  : entry.session
                    ? "Unknown session"
                    : "No session"),
              howLabel(secret, entry, elements),
              entry.sent ? "On their devices" : "Not sent",
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </div>
        {supported && !asking && (
          <button
            type="button"
            onClick={() => setAsking(true)}
            aria-label={`Remove: learned by ${whoLabel(entry.by, players)}`}
            title="Remove"
            className="rounded p-1 text-ink-500 hover:bg-ink-800 hover:text-ink-200"
          >
            <X size={13} />
          </button>
        )}
      </div>
      {asking && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-ink-300">
          <span className="min-w-0 flex-1 basis-48">
            {covered === null
              ? "Remove this record? Players never received it."
              : covered
                ? "Remove this record? Another entry still lets them open the page."
                : "Take it off their devices? They may already have read it."}
          </span>
          <Button
            size="sm"
            variant="danger"
            autoFocus
            disabled={removing}
            onClick={() => void remove()}
          >
            Remove
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setAsking(false)}>
            Keep
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="mt-1 text-xs text-red-300">
          {error}
        </p>
      )}
    </li>
  );
}
