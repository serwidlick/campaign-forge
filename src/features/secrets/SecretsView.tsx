import { KeyRound, X } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";

import { Button } from "@/components/Button";
import { displayName } from "@/features/sessions/session-model";
import type { ElementSummary } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";

import { LearnedRow } from "./LearnedRow";
import {
  fragile,
  isSecret,
  learnedBySession,
  learnersIn,
  notKnownYet,
  openWays,
  secretsOf,
  stateLabel,
  unsentSecrets,
} from "./secret-model";
import { SendDialog } from "./SendDialog";
import { usePlayers, useSecretsSupported } from "./use-secrets";

const TABS = [
  ["unknown", "Not known yet"],
  ["fragile", "Fragile"],
  ["learned", "Learned"],
] as const;

/**
 * Every secret at once: what a player still does not know, what is about to
 * be lost, and what came out in which session. Worked out from the list of
 * elements, without reading a file.
 */
export function SecretsView({ onClose }: { onClose: () => void }) {
  const elements = useCampaignStore((s) => s.elements);
  const players = usePlayers();
  const people = useMemo(() => learnersIn(players), [players]);
  const supported = useSecretsSupported();
  const [tab, setTab] = useState<(typeof TABS)[number][0]>("unknown");
  const [player, setPlayer] = useState("");
  const [sending, setSending] = useState(false);
  const total = secretsOf(elements).length;
  const unreadable = elements.filter(isSecret).length - total;
  const unsent = unsentSecrets(elements).length;
  const who = people.find((p) => p.id === player);

  let content: ReactNode;
  if (tab === "unknown") {
    const list = notKnownYet(elements, who?.id ?? null);
    content = (
      <>
        <label className="block text-[11px] text-ink-400">
          What does this player not know?
          <select
            value={who?.id ?? ""}
            onChange={(e) => setPlayer(e.target.value)}
            className="mt-1 block w-64 max-w-full rounded-md border border-ink-700 bg-ink-900 px-2 py-1 text-sm text-ink-100 outline-none focus:border-ember-500"
          >
            <option value="">Anyone</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <SecretRows
          list={list}
          empty={
            who ? `${who.name} knows every secret.` : "Every secret is out."
          }
          detail={(e) =>
            `${stateLabel(e, players)} · ${waysLabel(openWays(e, elements).length)}`
          }
        />
      </>
    );
  } else if (tab === "fragile") {
    const list = fragile(elements);
    content = (
      <>
        <p className="text-xs text-ink-400">
          Secrets nobody has learned, with at most one open way to find them.
        </p>
        <SecretRows
          list={list.map((f) => f.secret)}
          empty="Every unlearned secret has two ways or more."
          detail={(e) => {
            const ways = list.find((f) => f.secret === e)?.ways ?? [];
            const page = elements.find((p) => p.id === ways[0]);
            return page ? `One way: ${page.name}` : "No way to find this";
          }}
        />
      </>
    );
  } else {
    const groups = learnedBySession(elements);
    content = groups.length ? (
      groups.map((group) => (
        <section key={group.id ?? ""}>
          <h2 className="text-[11px] font-semibold uppercase tracking-wider text-ink-500">
            {group.session
              ? displayName(group.session)
              : group.id
                ? "Unknown session"
                : "No session"}
          </h2>
          <ul className="mt-2 space-y-1.5">
            {group.found.map(({ secret, entry }) => (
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
        </section>
      ))
    ) : (
      <Empty>Nobody has learned a secret yet.</Empty>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <header className="border-b border-ink-800 px-6 py-4">
        <div className="flex items-start gap-3">
          <h1 className="flex flex-1 items-center gap-2 font-serif text-2xl font-semibold text-ink-100">
            <KeyRound size={20} className="text-ember-400" /> Secrets
          </h1>
          <Button
            size="sm"
            variant="ghost"
            onClick={onClose}
            aria-label="Close secrets"
          >
            <X size={14} />
          </Button>
        </div>
        <div role="group" aria-label="Show" className="mt-3 flex gap-1">
          {TABS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={tab === id}
              onClick={() => setTab(id)}
              className={`rounded-md px-2.5 py-1 text-xs transition-colors ${
                tab === id
                  ? "bg-ink-700/60 text-ink-100"
                  : "text-ink-300 hover:bg-ink-800"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </header>
      <div className="flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto max-w-3xl space-y-5">
          {supported && unsent > 0 && (
            <div className="flex flex-wrap items-center gap-3 rounded-md border border-ember-500/30 bg-ember-500/10 px-3 py-2 text-xs text-ember-100">
              <span className="min-w-0 flex-1 basis-56">
                {unsent === 1
                  ? "One secret was recorded as learned but players never received it."
                  : `${unsent} secrets were recorded as learned but players never received them.`}
              </span>
              <Button size="sm" onClick={() => setSending(true)}>
                Review and send
              </Button>
            </div>
          )}
          {total === 0 ? (
            <Empty>
              No secrets yet. Create one with New: something the party can find
              out, and the pages that can give it away.
            </Empty>
          ) : (
            content
          )}
          {unreadable > 0 && (
            <p className="text-xs text-ink-500">
              {unreadable} more {unreadable === 1 ? "was" : "were"} written by a
              newer version of Campaign Forge.
            </p>
          )}
        </div>
      </div>
      {sending && <SendDialog close={() => setSending(false)} />}
    </div>
  );
}

function waysLabel(ways: number): string {
  return ways === 0
    ? "No way to find this"
    : ways === 1
      ? "One way"
      : `${ways} ways`;
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="py-6 text-center text-sm text-ink-500">{children}</p>;
}

function SecretRows({
  list,
  empty,
  detail,
}: {
  list: ElementSummary[];
  empty: string;
  detail: (secret: ElementSummary) => string;
}) {
  const navigate = useCampaignStore((s) => s.navigate);
  if (list.length === 0) return <Empty>{empty}</Empty>;
  return (
    <ul className="space-y-1.5">
      {list.map((e) => (
        <li key={e.id}>
          <button
            type="button"
            onClick={(event) =>
              void navigate(e.id, { pane: event.ctrlKey || event.metaKey })
            }
            title="Click to open · Ctrl+click to open beside"
            className="w-full rounded-md border border-ink-800 bg-ink-900 px-3 py-2 text-left hover:bg-ink-800"
          >
            <span className="block truncate text-sm text-ink-100">
              {e.name}
            </span>
            <span className="block text-[11px] text-ink-500">{detail(e)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
