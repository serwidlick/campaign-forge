import { Eye, EyeOff, Plus, Waypoints } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/Button";
import { itemId } from "@/features/scenes/scene-id";
import { kindById, type Element, type ElementSummary } from "@/lib/types";
import {
  holdPageForm,
  shownElement,
  useCampaignStore,
} from "@/stores/campaign-store";
import { useTableStore } from "@/stores/table-store";

import { RelationForm } from "./RelationForm";
import {
  hasRelations,
  heldBack,
  incomingRelations,
  readRelations,
  relationTarget,
  removeRelation,
  writeRelation,
  type Relation,
  type RelationDraft,
  type RelationTarget,
} from "./relation-model";

const CHANGED =
  "This relation changed while you were editing it. Cancel and open it again.";

/**
 * How this page is related to others, from both ends. Rows stored here can
 * be edited; one stored on another page is edited there, so each row has a
 * single owner and saves like any other edit of that page.
 */
export function RelationsSection({ element }: { element: Element }) {
  const elements = useCampaignStore((s) => s.elements);
  const trash = useCampaignStore((s) => s.trash);
  const navigate = useCampaignStore((s) => s.navigate);
  const saveElement = useCampaignStore((s) => s.saveElement);
  const reloadElement = useCampaignStore((s) => s.reloadElement);
  // An older host would send the private rows to players.
  const supported = useTableStore(
    (s) => !s.session || s.session.info.relationsV1 === true,
  );
  const [editing, setEditing] = useState<Relation | "new" | null>(null);
  const [removing, setRemoving] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const add = useRef<HTMLButtonElement>(null);

  const list = readRelations(element);
  const incoming = useMemo(
    () => incomingRelations(elements, element.id),
    [elements, element.id],
  );
  const pages = useMemo(
    () => new Map(elements.map((page) => [page.id, page])),
    [elements],
  );
  const first = useMemo(() => !hasRelations(elements), [elements]);

  // A change from elsewhere must not throw the half-filled form away. The
  // save then meets the version check like any other edit.
  const formOpen = editing !== null;
  const id = element.id;
  useEffect(() => {
    if (!formOpen) return;
    const release = holdPageForm(id);
    return () => {
      release();
      // Back to where the form was opened, now that it is enabled again.
      const from = opener.current;
      if (from?.isConnected) from.focus();
    };
  }, [formOpen, id]);

  function open(relation: Relation | "new", from: HTMLElement) {
    opener.current = from;
    setNotice(null);
    setRemoving(null);
    setEditing(relation);
  }

  function cancel() {
    setEditing(null);
    // Catch up with anything the open form kept out. The hold ends with
    // this render.
    setTimeout(() => {
      if (shownElement(useCampaignStore.getState(), id))
        void reloadElement(id, true);
    }, 0);
  }

  const latest = () =>
    shownElement(useCampaignStore.getState(), id)?.relations ??
    element.relations;

  function save(draft: RelationDraft): string | null {
    const relations = writeRelation(
      latest(),
      draft,
      editing === "new" ? null : editing,
      itemId,
    );
    if (!relations) return CHANGED;
    setEditing(null);
    void saveElement(id, { relations });
    return null;
  }

  function remove(relation: Relation) {
    setRemoving(null);
    const removed = removeRelation(latest(), relation);
    if (!removed) {
      setNotice(CHANGED);
      return;
    }
    add.current?.focus();
    void saveElement(id, removed);
  }

  const nothing =
    list.rows.length === 0 && list.unreadable === 0 && incoming.length === 0;
  if (!supported && nothing) return null;
  const go = (page: string) => (event: React.MouseEvent) =>
    void navigate(page, { pane: event.ctrlKey || event.metaKey });

  function form(relation: Relation | null, targetName: string) {
    return (
      <RelationForm
        element={element}
        elements={elements}
        editing={relation}
        targetName={targetName}
        warnHosts={first}
        onSave={save}
        onCancel={cancel}
      />
    );
  }

  return (
    <section
      aria-label="Relations"
      className="mx-auto mt-12 max-w-3xl border-t border-ink-800 pt-4 text-xs"
    >
      <div className="mb-1.5 flex flex-wrap items-center gap-2">
        <h3 className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-ink-500">
          <Waypoints size={12} /> Relations
        </h3>
        {supported && (
          <Button
            ref={add}
            size="sm"
            variant="ghost"
            disabled={!list.writable || formOpen}
            onClick={(event) => open("new", event.currentTarget)}
          >
            <Plus size={12} /> Add relation
          </Button>
        )}
      </div>
      {!supported && (
        <p className="mb-2 text-ink-500">
          Update Campaign Forge on the computer hosting this campaign to change
          relations.
        </p>
      )}
      {editing === "new" && form(null, "")}
      <ul className="space-y-1">
        {list.rows.map((relation) => {
          const target = relationTarget(relation, id, pages, trash);
          return (
            <li key={relation.index}>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="text-ink-400">{relation.label}</span>
                <TargetPage target={target} onOpen={go} />
                <SharingNote
                  shared={relation.shared}
                  reason={heldBack(relation, element, target)}
                />
                {supported && (
                  <span className="ml-auto flex gap-1">
                    {removing === relation.index ? (
                      <>
                        <Button
                          size="sm"
                          variant="danger"
                          autoFocus
                          onClick={() => remove(relation)}
                          onKeyDown={(event) =>
                            event.key === "Escape" && setRemoving(null)
                          }
                        >
                          Remove for good
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setRemoving(null);
                            add.current?.focus();
                          }}
                        >
                          Keep
                        </Button>
                      </>
                    ) : (
                      <>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={formOpen}
                          onClick={(event) =>
                            open(relation, event.currentTarget)
                          }
                          aria-label={`Edit relation: ${relation.label} ${nameOf(target)}`}
                        >
                          Edit
                        </Button>
                        <Button
                          size="sm"
                          variant="danger"
                          disabled={formOpen}
                          onClick={() => {
                            setNotice(null);
                            setRemoving(relation.index);
                          }}
                          aria-label={`Remove relation: ${relation.label} ${nameOf(target)}`}
                        >
                          Remove
                        </Button>
                      </>
                    )}
                  </span>
                )}
              </div>
              {editing !== null &&
                editing !== "new" &&
                editing.index === relation.index &&
                form(relation, nameOf(target))}
            </li>
          );
        })}
        {incoming.map(({ source, relation }) => (
          <li
            key={`${source.id} ${relation.index}`}
            className="flex flex-wrap items-center gap-x-2 gap-y-1"
          >
            {relation.inverse ? (
              <>
                <span className="text-ink-400">{relation.inverse}</span>
                <PageButton page={source} onOpen={go} />
              </>
            ) : (
              <>
                <PageButton page={source} onOpen={go} />
                <span className="text-ink-400">{relation.label} this page</span>
              </>
            )}
            <SharingNote
              shared={relation.shared}
              reason={heldBack(
                relation,
                source,
                { state: "open", page: element },
                "target",
              )}
            />
            <span className="ml-auto flex items-center gap-1 text-ink-500">
              from {source.name}’s page
              <Button
                size="sm"
                variant="ghost"
                onClick={go(source.id)}
                title="Click to open here · Ctrl+click to open beside"
              >
                Edit there
              </Button>
            </span>
          </li>
        ))}
      </ul>
      {list.unreadable > 0 && (
        <p className="mt-1.5 text-amber-200">
          {list.writable
            ? `${list.unreadable} relation${list.unreadable === 1 ? "" : "s"} could not be read. The file keeps ${list.unreadable === 1 ? "it" : "them"} as written.`
            : "The relations in this file are not a list, so they could not be read. Correct the file to add more."}
        </p>
      )}
      {notice && (
        <p role="alert" className="mt-1.5 text-red-300">
          {notice}
        </p>
      )}
    </section>
  );
}

function nameOf(target: RelationTarget): string {
  switch (target.state) {
    case "open":
      return target.page.name;
    case "deleted":
      return target.name;
    case "self":
      return "This page";
    case "missing":
      return "Missing page";
  }
}

type Open = (page: string) => (event: React.MouseEvent) => void;

function TargetPage({
  target,
  onOpen,
}: {
  target: RelationTarget;
  onOpen: Open;
}) {
  if (target.state === "open")
    return <PageButton page={target.page} onOpen={onOpen} />;
  return (
    <span className="px-2 py-1 text-ink-500">
      {nameOf(target)}
      {target.state === "deleted" && " · recently deleted"}
    </span>
  );
}

function PageButton({ page, onOpen }: { page: ElementSummary; onOpen: Open }) {
  return (
    <button
      type="button"
      onClick={onOpen(page.id)}
      title="Click to open here · Ctrl+click to open beside"
      className="rounded-md bg-ink-850 px-2 py-1 text-ink-200 hover:bg-ink-800 hover:text-ink-100"
    >
      {page.name}
      <span className="ml-1.5 text-ink-500">{kindById(page.type).label}</span>
    </button>
  );
}

function SharingNote({
  shared,
  reason,
}: {
  shared: boolean;
  reason: string | null;
}) {
  if (reason) return <span className="text-amber-200">{reason}</span>;
  return shared ? (
    <span className="flex items-center gap-1 text-ember-200">
      <Eye size={12} /> Players can see this
    </span>
  ) : (
    <span className="flex items-center gap-1 text-ink-500">
      <EyeOff size={12} /> Private
    </span>
  );
}
