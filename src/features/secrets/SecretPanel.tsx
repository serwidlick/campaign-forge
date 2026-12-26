import { Plus, Search, X } from "lucide-react";
import { useMemo, useState } from "react";

import { Button } from "@/components/Button";
import { filterMentionItems } from "@/features/bible/element-mention";
import { useCampaignStore } from "@/stores/campaign-store";
import { rowId } from "@/lib/row-id";
import { errorMessage } from "@/lib/tauri";
import { kindById, type Element, type SecretOp } from "@/lib/types";

import { LearnDialog } from "./LearnDialog";
import { LearnedRow } from "./LearnedRow";
import {
  holdsSecret,
  openWays,
  readSecret,
  unsentEntries,
  type SecretSource,
} from "./secret-model";
import { SendDialog } from "./SendDialog";
import { usePlayers, useSecretsSupported } from "./use-secrets";

const FIELD =
  "rounded-md border border-ink-700 bg-ink-900 px-2 py-1 text-sm text-ink-100 outline-none focus:border-ember-500 disabled:opacity-60";
const HEADING =
  "text-[11px] font-semibold uppercase tracking-wider text-ink-500";

/**
 * Above a secret's text: what players call it, where it can be learned and
 * who has learned it. Learning is the only way to show it to anybody.
 */
export function SecretPanel({ element }: { element: Element }) {
  const elements = useCampaignStore((s) => s.elements);
  const editSecret = useCampaignStore((s) => s.editSecret);
  const players = usePlayers();
  const supported = useSecretsSupported();
  const record = useMemo(() => readSecret(element), [element]);
  const [error, setError] = useState<string | null>(null);
  const [learning, setLearning] = useState(false);
  const [sending, setSending] = useState(false);
  const canEdit = supported && record.readable;
  const ways = openWays(element, elements).length;
  const unsent = unsentEntries(element).length;
  const sent = record.learned.some((entry) => entry.sent && entry.by !== null);

  async function change(op: SecretOp): Promise<boolean> {
    setError(null);
    try {
      await editSecret(element.id, op);
      return true;
    } catch (err) {
      setError(errorMessage(err));
      return false;
    }
  }

  return (
    <section
      aria-label="Secret"
      className="space-y-5 rounded-lg border border-ink-800 bg-ink-900/60 p-4"
    >
      <UpdateNotice />
      {!supported && (
        <p className="text-xs text-amber-200">
          The computer hosting this campaign runs an older version. Update it to
          change this secret or record who learned it.
        </p>
      )}
      {supported && !record.readable && (
        <p className="text-xs text-amber-200">
          A newer version of Campaign Forge wrote this secret. It stays private.
          Update to change it.
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-red-300">
          {error}
        </p>
      )}

      <TitleField
        key={record.title}
        title={record.title}
        disabled={!canEdit}
        onSave={(title) => change({ type: "setTitle", title })}
      />

      <div>
        <h2 className={HEADING}>
          Ways to find it
          <span className="ml-2 font-normal normal-case tracking-normal">
            {ways === 0
              ? "none open"
              : ways === 1
                ? "only one open"
                : `${ways} open`}
          </span>
        </h2>
        {record.sources.length > 0 && (
          <ul className="mt-2 space-y-1.5">
            {record.sources.map((source) => (
              <SourceRow
                key={`${source.id}:${source.note}`}
                source={source}
                disabled={!canEdit}
                onChange={change}
              />
            ))}
          </ul>
        )}
        {canEdit && (
          <AddSource
            exclude={element.id}
            onAdd={(id, row) => change({ type: "putSource", row, element: id })}
          />
        )}
      </div>

      <div>
        <div className="flex items-center justify-between gap-2">
          <h2 className={HEADING}>Learned</h2>
          {canEdit && (
            <Button size="sm" onClick={() => setLearning(true)}>
              Learned
            </Button>
          )}
        </div>
        {record.learned.length === 0 ? (
          <p className="mt-2 text-sm text-ink-600">Nobody knows this yet.</p>
        ) : (
          <ul className="mt-2 space-y-1.5">
            {record.learned.map((entry) => (
              <LearnedRow
                key={entry.id}
                secret={element}
                entry={entry}
                players={players}
              />
            ))}
          </ul>
        )}
        {canEdit && unsent > 0 && (
          <Button
            size="sm"
            variant="ghost"
            className="mt-2"
            onClick={() => setSending(true)}
          >
            Review and send {unsent} not sent
          </Button>
        )}
        {sent && (
          <p className="mt-2 text-xs text-ink-400">
            Players have this page. Changes to its title for players and to the{" "}
            <strong>Players know</strong> section reach them as you type.
          </p>
        )}
      </div>

      {learning && (
        <LearnDialog secretId={element.id} close={() => setLearning(false)} />
      )}
      {sending && (
        <SendDialog only={element.id} close={() => setSending(false)} />
      )}
    </section>
  );
}

/** Shown on every secret until the GM has read it, once per campaign. */
function UpdateNotice() {
  const campaign = useCampaignStore((s) => s.campaign);
  const key = `cf.secretNotice.${campaign?.id ?? ""}`;
  const [read, setRead] = useState(() => {
    try {
      return localStorage.getItem(key) === "1";
    } catch {
      return false;
    }
  });
  if (read) return null;
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-3 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-100"
    >
      <span className="min-w-0 flex-1 basis-56">
        Update every computer that hosts this campaign. On an older version,
        sharing a secret page reveals everything in it.
      </span>
      <Button
        size="sm"
        variant="ghost"
        onClick={() => {
          setRead(true);
          try {
            localStorage.setItem(key, "1");
          } catch {
            /* it shows again next time */
          }
        }}
      >
        Understood
      </Button>
    </div>
  );
}

function TitleField({
  title,
  disabled,
  onSave,
}: {
  title: string;
  disabled: boolean;
  onSave: (title: string) => Promise<boolean>;
}) {
  const [text, setText] = useState(title);
  return (
    <label className="block text-[11px] text-ink-400">
      Title for players
      <input
        value={text}
        maxLength={200}
        disabled={disabled}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          if (text.trim() !== title) void onSave(text);
        }}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        placeholder="What the clue is called on their devices"
        className={`mt-1 block w-full ${FIELD}`}
      />
      <span className="mt-1 block">
        They never see the name of this page, its tags or anything outside the
        Players know section.
      </span>
    </label>
  );
}

function SourceRow({
  source,
  disabled,
  onChange,
}: {
  source: SecretSource;
  disabled: boolean;
  onChange: (op: SecretOp) => Promise<boolean>;
}) {
  const elements = useCampaignStore((s) => s.elements);
  const navigate = useCampaignStore((s) => s.navigate);
  const page = elements.find((e) => e.id === source.element);
  const [note, setNote] = useState(source.note);
  const name = page?.name ?? "Deleted page";
  return (
    <li
      className={`rounded-md border border-ink-800 bg-ink-900 px-3 py-2 ${source.closed ? "opacity-60" : ""}`}
    >
      <div className="flex items-center gap-2 text-sm">
        {page ? (
          <button
            type="button"
            onClick={(e) =>
              void navigate(page.id, { pane: e.ctrlKey || e.metaKey })
            }
            title="Click to open here · Ctrl+click to open beside"
            className="min-w-0 truncate text-left text-ink-100 hover:underline"
          >
            {name}
          </button>
        ) : (
          <span className="text-ink-500">{name}</span>
        )}
        {page && (
          <span className="shrink-0 text-[11px] text-ink-500">
            {kindById(page.type).label}
          </span>
        )}
        <span className="flex-1" />
        <label
          className="flex shrink-0 items-center gap-1 text-[11px] text-ink-400"
          title="This way is gone: the witness died or the ledger burned"
        >
          <input
            type="checkbox"
            checked={source.closed}
            disabled={disabled}
            onChange={(e) =>
              void onChange({
                type: "putSource",
                row: source.id,
                closed: e.target.checked,
              })
            }
            className="accent-ember-500"
          />
          Closed
        </label>
        {!disabled && (
          <button
            type="button"
            onClick={() =>
              void onChange({ type: "removeSource", row: source.id })
            }
            aria-label={`Remove ${name}`}
            title="Remove"
            className="rounded p-1 text-ink-500 hover:bg-ink-800 hover:text-ink-200"
          >
            <X size={13} />
          </button>
        )}
      </div>
      <input
        value={note}
        disabled={disabled}
        maxLength={2000}
        onChange={(e) => setNote(e.target.value)}
        onBlur={() => {
          if (note.trim() !== source.note)
            void onChange({ type: "putSource", row: source.id, note });
        }}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        placeholder="Private note, e.g. if pressed about the tide tables"
        aria-label={`Note for ${name}`}
        className="mt-1 w-full bg-transparent text-xs text-ink-300 outline-none placeholder:text-ink-600"
      />
    </li>
  );
}

function AddSource({
  exclude,
  onAdd,
}: {
  exclude: string;
  onAdd: (element: string, row: string) => Promise<boolean>;
}) {
  const elements = useCampaignStore((s) => s.elements);
  const [query, setQuery] = useState("");
  /** Kept until it is saved, so a second press repeats the same request. */
  const [request, setRequest] = useState({ element: "", row: "" });
  const hits = useMemo(
    () =>
      query.trim()
        ? filterMentionItems(
            // Another secret is no place to find this one, and its name
            // would stand in the way of the pages that are.
            elements.filter((e) => e.id !== exclude && !holdsSecret(e)),
            query,
          )
        : [],
    [elements, exclude, query],
  );
  async function add(element: string) {
    const next =
      request.element === element ? request : { element, row: rowId() };
    setRequest(next);
    if (!(await onAdd(element, next.row))) return;
    setRequest({ element: "", row: "" });
    setQuery("");
  }
  return (
    <div className="mt-2">
      <div className="flex items-center gap-2 rounded-md border border-ink-700 bg-ink-900 px-2 py-1 focus-within:border-ember-500">
        <Search size={13} className="shrink-0 text-ink-500" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setQuery("");
            if (e.key === "Enter" && hits[0]) void add(hits[0].id);
          }}
          placeholder="Add the page of someone or something that can reveal it…"
          aria-label="Add a way to find it"
          className="w-full bg-transparent text-sm text-ink-100 outline-none placeholder:text-ink-600"
        />
      </div>
      {hits.length > 0 && (
        <ul className="mt-1 rounded-md border border-ink-700 bg-ink-900 py-1">
          {hits.map((e) => (
            <li key={e.id}>
              <button
                type="button"
                onClick={() => void add(e.id)}
                className="flex w-full items-center gap-2 px-2.5 py-1 text-left text-sm hover:bg-ink-800"
              >
                <Plus size={13} className="shrink-0 text-ink-500" />
                <span className="min-w-0 flex-1 truncate">{e.name}</span>
                <span className="text-[11px] text-ink-500">
                  {kindById(e.type).label}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
