import { KeyRound } from "lucide-react";
import { useMemo, useState } from "react";

import { Button } from "@/components/Button";
import { useCampaignStore } from "@/stores/campaign-store";

import { LearnDialog } from "./LearnDialog";
import { revealsOf, stateLabel, type Reveal } from "./secret-model";
import { usePlayers, useSecretsSupported } from "./use-secrets";

/**
 * For the GM: the secrets that can come out through these pages, each with
 * who knows it already. On the page of a witness, and in an encounter for
 * everyone who takes part.
 */
export function CanReveal({
  pages,
  named = false,
  session,
}: {
  pages: string[];
  /** Say which page each one comes from. */
  named?: boolean;
  session?: string;
}) {
  const elements = useCampaignStore((s) => s.elements);
  const navigate = useCampaignStore((s) => s.navigate);
  const players = usePlayers();
  const supported = useSecretsSupported();
  const [learning, setLearning] = useState<Reveal | null>(null);
  const reveals = useMemo(() => revealsOf(elements, pages), [elements, pages]);
  if (reveals.length === 0) return null;
  return (
    <section
      aria-label="Can reveal"
      className="rounded-lg border border-ink-800 bg-ink-900/60 p-4"
    >
      <h2 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-500">
        <KeyRound size={12} /> Can reveal
        <span className="font-normal normal-case tracking-normal">
          only you see this
        </span>
      </h2>
      <ul className="mt-2 space-y-1.5">
        {reveals.map((reveal) => {
          const { secret, source } = reveal;
          return (
            <li
              key={`${secret.id}:${source.id}`}
              className="flex items-start gap-3 rounded-md border border-ink-800 bg-ink-900 px-3 py-2"
            >
              <div className="min-w-0 flex-1">
                <button
                  type="button"
                  onClick={(e) =>
                    void navigate(secret.id, { pane: e.ctrlKey || e.metaKey })
                  }
                  title="Click to open here · Ctrl+click to open beside"
                  className="block max-w-full truncate text-left text-sm text-ink-100 hover:underline"
                >
                  {secret.name}
                </button>
                <span className="block text-[11px] text-ink-500">
                  {[
                    named &&
                      elements.find((e) => e.id === source.element)?.name,
                    stateLabel(secret, players),
                    source.closed && "Closed",
                    source.note,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </div>
              {supported && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setLearning(reveal)}
                >
                  Learned
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {learning && (
        <LearnDialog
          secretId={learning.secret.id}
          via={learning.source.id}
          session={session}
          close={() => setLearning(null)}
        />
      )}
    </section>
  );
}
