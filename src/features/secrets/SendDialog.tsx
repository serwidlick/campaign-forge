import { useMemo, useState } from "react";

import { Button } from "@/components/Button";
import { SceneDialog } from "@/features/scenes/SceneDialog";
import { errorMessage } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";

import { PlayerCopies } from "./PlayerCopies";
import { peopleOf, unsentSecrets, whoLabel } from "./secret-model";
import { usePlayers, usePreviews } from "./use-secrets";

/**
 * Entries recorded without sending them, asked about once: every text that
 * would go out, who would get it, and one button.
 */
export function SendDialog({
  only,
  close,
}: {
  /** One secret; every one with something unsent when missing. */
  only?: string;
  close: () => void;
}) {
  const elements = useCampaignStore((s) => s.elements);
  const editSecret = useCampaignStore((s) => s.editSecret);
  const players = usePlayers();
  const waiting = useMemo(
    () =>
      unsentSecrets(elements).filter(({ secret }) =>
        only ? secret.id === only : true,
      ),
    [elements, only],
  );
  const { previews, error, reload } = usePreviews(
    waiting.map(({ secret, entries }) => ({
      id: secret.id,
      by: peopleOf(entries),
      stamp: secret.updatedAt,
    })),
  );
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const ready = previews?.filter((p) => p.approve).length ?? 0;

  async function send() {
    if (!previews) return;
    setSending(true);
    setFailed(null);
    try {
      for (const [i, { secret, entries }] of waiting.entries()) {
        const approve = previews[i]?.approve;
        if (!approve) continue;
        await editSecret(secret.id, {
          type: "send",
          rows: entries.map((entry) => entry.id),
          approve,
        });
      }
      close();
    } catch (err) {
      setFailed(errorMessage(err));
      reload();
      setSending(false);
    }
  }

  return (
    <SceneDialog title="Send to players" close={close} emergency={null}>
      {waiting.length === 0 && <p>Everything recorded has been sent.</p>}
      <ul className="space-y-4">
        {waiting.map(({ secret, entries }, i) => (
          <li key={secret.id} className="space-y-1.5">
            <p className="text-xs text-ink-300">
              <strong className="text-ink-100">{secret.name}</strong> to{" "}
              {whoLabel(peopleOf(entries), players)}
            </p>
            {previews?.[i] && (
              <PlayerCopies preview={previews[i]} players={players} />
            )}
          </li>
        ))}
      </ul>
      {waiting.length > 0 && !previews && !error && (
        <p role="status" className="text-xs text-ink-500">
          Loading what players will get…
        </p>
      )}
      {(failed ?? error) && (
        <p role="alert" className="text-xs text-red-300">
          {failed ?? error}{" "}
          {error && (
            <button type="button" className="underline" onClick={reload}>
              Try again
            </button>
          )}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={close}>
          {waiting.length ? "Not now" : "Close"}
        </Button>
        {waiting.length > 0 && (
          <Button disabled={ready === 0 || sending} onClick={() => void send()}>
            Send {ready > 1 ? `${ready} secrets` : "it"}
          </Button>
        )}
      </div>
    </SceneDialog>
  );
}
