import { EditorContent, useEditor } from "@tiptap/react";
import {
  ArrowRight,
  ArrowLeft,
  ChevronDown,
  Dices,
  Eye,
  EyeOff,
  Presentation,
  Trash2,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
} from "react";

import { Button } from "@/components/Button";
import {
  ELEMENT_FAMILIES,
  CREATABLE_KINDS,
  ELEMENT_KINDS,
  elementIdFromHref,
  kindById,
  type Element,
  type ElementSummary,
  RANDOM_TABLE_KIND,
} from "@/lib/types";
import {
  registerBlockInsert,
  registerEditorFlush,
  useCampaignStore,
  type ElementPatch,
} from "@/stores/campaign-store";
import {
  PLAYERS_HEADING,
  playerSectionStatus,
  isShared,
} from "@/features/player/player-model";
import { applySourceEdit, needsMarkdownSource } from "./markdown-source";
import { PortraitPicker } from "@/features/images/PortraitPicker";
import { CanReveal } from "@/features/secrets/CanReveal";
import { holdsSecret, isSecret } from "@/features/secrets/secret-model";
import { useSecretsSupported } from "@/features/secrets/use-secrets";
import { AudiencePicker } from "@/features/table/AudiencePicker";
import { audienceOf, playersOf } from "@/features/table/players-model";
import { useTableStore } from "@/stores/table-store";

import {
  ElementMention,
  filterMentionItems,
  type MentionKeyHandler,
  type MentionState,
} from "./element-mention";
import { storage, errorMessage } from "@/lib/tauri";
import {
  appendPlayerSection,
  matchesSharedDraft,
  shareDraft,
} from "./player-section";
import { editorExtensions } from "./editor-extensions";
import {
  insertIntoEditor,
  insertIntoSource,
  type Placing,
} from "./insert-block";
import { ImportedProperties } from "@/features/import/ImportedProperties";
import { MentionPopup } from "./MentionPopup";
import { RelationsSection } from "./RelationsSection";
import { PageLinkPicker } from "./PageLinkPicker";
import { RollOnTable } from "@/features/tables/RollOnTable";

const AUTOSAVE_MS = 600;

interface Props {
  element: Element;
  /** Kind-specific controls rendered between the header and the body. One
   *  that depends on the body is given the text as typed, saved or not. */
  panel?: React.ReactNode | ((body: string) => React.ReactNode);
  /** Wraps the Markdown text area, given as children, in an editor of its
   *  own. It changes the same draft, so autosave and conflicts still apply. */
  BodyEditor?: ComponentType<{
    body: string;
    onChange: (body: string) => void;
    children: React.ReactNode;
  }>;
}

function getMentionItems(query: string): ElementSummary[] {
  return filterMentionItems(useCampaignStore.getState().elements, query);
}

/**
 * Edits one element. Mount with `key={element.id}` so the editor is rebuilt
 * when the selection changes; the component owns a debounced autosave and
 * flushes it on unmount.
 */
export function ElementEditor({ element, panel, BodyEditor }: Props) {
  const saveElement = useCampaignStore((s) => s.saveElement);
  const setEditing = useCampaignStore((s) => s.setEditing);
  const saveState = useCampaignStore((s) => s.saveStates[element.id]);
  const conflict = useCampaignStore((s) => s.conflicts[element.id] === true);
  const resolveConflict = useCampaignStore((s) => s.resolveConflict);
  const deleteElement = useCampaignStore((s) => s.deleteElement);
  const changeElementKind = useCampaignStore((s) => s.changeElementKind);
  const navigate = useCampaignStore((s) => s.navigate);
  const elements = useCampaignStore((s) => s.elements);
  const campaign = useCampaignStore((s) => s.campaign);
  const registry = playersOf(campaign);
  const audience = audienceOf(element);

  const [name, setName] = useState(element.name);
  const [tagsText, setTagsText] = useState(element.tags.join(", "));
  const [status, setStatus] = useState<"saved" | "dirty" | "saving">("saved");
  const [mention, setMention] = useState<MentionState | null>(null);
  /**
   * The trash button asks once, in place, before deleting. Keyed by element
   * so switching elements drops the question on its own.
   */
  const [confirmingFor, setConfirmingFor] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const confirmingDelete = confirmingFor === element.id;
  const setConfirmingDelete = (on: boolean) =>
    setConfirmingFor(on ? element.id : null);
  const [linkMode, setLinkMode] = useState(false);
  const protectedMap = "fog" in element;
  const shared = isShared(element);
  // Only what is learned reaches players, and only from the secret's panel.
  const secret = holdsSecret(element);
  const secretsSupported = useSecretsSupported();
  const fogSupported = useTableStore(
    (s) => !s.session || s.session.info.mapFogV1 === true,
  );
  const lockedFog = protectedMap && (!fogSupported || element.type !== "map");

  const hosting = useTableStore((s) => s.hosting);
  const showToPlayers = useTableStore((s) => s.showToPlayers);
  const showing = hosting?.spotlight === element.id;
  // Shown to one person from their card, rather than to everyone.
  const showingTo =
    showing && hosting?.spotlightTo
      ? (hosting.roster.find((r) => r.key === hosting.spotlightTo)?.name ??
        "one person")
      : null;
  const [playersSection, setPlayersSection] = useState(() =>
    playerSectionStatus(element.body),
  );

  // A plain mutable holder, not a React ref: it is handed to the Tiptap
  // extension at construction time, which the hooks lint forbids for refs.
  const [mentionKeysRef] = useState<{ current: MentionKeyHandler | null }>(
    () => ({ current: null }),
  );
  /** The body as it stands in the editor, ahead of the saved one. */
  const [draftBody, setDraftBody] = useState(element.body);
  const pending = useRef<ElementPatch>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flush = useCallback(async () => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    const patch = pending.current;
    pending.current = {};
    if (Object.keys(patch).length === 0) {
      setEditing(element.id, false);
      return;
    }
    setStatus("saving");
    // The store counts the save as in flight from this call on, so the edit
    // is never unaccounted for when a change from elsewhere arrives.
    const saving = saveElement(element.id, patch);
    setEditing(element.id, false);
    await saving;
    setStatus((s) => (Object.keys(pending.current).length > 0 ? s : "saved"));
  }, [saveElement, setEditing, element.id]);

  const queue = useCallback(
    (patch: ElementPatch) => {
      if (patch.body !== undefined) {
        setPlayersSection(playerSectionStatus(patch.body));
        setDraftBody(patch.body);
      }
      pending.current = { ...pending.current, ...patch };
      setEditing(element.id, true);
      setStatus("dirty");
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), AUTOSAVE_MS);
    },
    [flush, setEditing, element.id],
  );

  async function changeSharing(
    mode: "private" | "publish" | "audience",
    ids: string[],
  ) {
    if (lockedFog || secret) return false;
    if (!protectedMap) {
      await shareDraft(
        queue,
        mode === "audience" ? shared : mode === "publish",
        ids,
        flush,
      );
      return true;
    }
    try {
      if (mode === "publish" && shared) {
        await flush();
        return true;
      }
      await useCampaignStore
        .getState()
        .saveFog(
          element.id,
          mode === "private"
            ? { operation: mode }
            : { operation: mode, audience: ids },
        );
      return true;
    } catch (error) {
      useCampaignStore.getState().setError(errorMessage(error));
      return false;
    }
  }

  async function handleShow() {
    if (showing) {
      await showToPlayers(null);
      return;
    }
    if (audience === null) return;
    const body = pending.current.body ?? element.body;
    if (!(await changeSharing("publish", audience))) return;
    const state = useCampaignStore.getState();
    if (
      state.conflicts[element.id] ||
      state.saveStates[element.id] === "failed"
    )
      return;
    try {
      const saved = await storage.readElement(element.id);
      if (!matchesSharedDraft(saved, body, audience)) {
        state.setError(
          "Check the saved page and recipients before showing it. They differ from the latest draft.",
        );
        return;
      }
      await showToPlayers(element.id);
    } catch (error) {
      state.setError(errorMessage(error));
    }
  }

  /** Throw away typing not yet saved, then load the other version. */
  async function takeTheirs() {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    pending.current = {};
    setEditing(element.id, false);
    await resolveConflict(element.id, "theirs");
  }

  async function keepMine() {
    await flush();
    await resolveConflict(element.id, "mine");
    setStatus("saved");
  }

  useEffect(() => registerEditorFlush(flush), [flush]);
  // Also flush when switching views without changing selection.
  useEffect(() => () => void flush(), [flush]);

  // Ctrl/Cmd held turns element links into clickable links.
  useEffect(() => {
    const update = (e: KeyboardEvent) => setLinkMode(e.ctrlKey || e.metaKey);
    const clear = () => setLinkMode(false);
    window.addEventListener("keydown", update);
    window.addEventListener("keyup", update);
    window.addEventListener("blur", clear);
    return () => {
      window.removeEventListener("keydown", update);
      window.removeEventListener("keyup", update);
      window.removeEventListener("blur", clear);
    };
  }, []);

  const [sourceBody, setSource] = useState(() =>
    needsMarkdownSource(element.body) ? element.body : null,
  );
  // The rich editor cannot start a table, so a random table always opens as
  // source, even while it has none.
  const source =
    sourceBody ?? (element.type === RANDOM_TABLE_KIND ? draftBody : null);
  const sourceField = useRef<HTMLTextAreaElement>(null);
  // Until the GM puts a caret in the body, results go below their own text.
  const caretPlaced = useRef(false);
  const [rollingOn, setRollingOn] = useState(false);
  // A random table's own page has a Roll panel already.
  const canRollOn =
    element.type !== RANDOM_TABLE_KIND &&
    elements.some((e) => e.type === RANDOM_TABLE_KIND);
  function updateSource(body: string) {
    setSource(body);
    queue({ body });
  }

  // The body as the editor last wrote it. Opening a page rewrites nothing:
  // only a change to this text is an edit worth saving.
  const written = useRef<string | null>(null);
  const [extensions] = useState(() => [
    ...editorExtensions(),
    ElementMention.configure({
      getItems: getMentionItems,
      onStateChange: setMention,
      keyHandler: mentionKeysRef,
    }),
  ]);
  const editor = useEditor({
    extensions,
    content: sourceBody === null ? element.body : "",
    contentType: "markdown",
    editorProps: {
      attributes: { class: "tiptap", spellcheck: "true" },
      handleClick: (_view, _pos, event) => {
        // Ctrl/Cmd+click opens beside; Alt+click opens here; plain click edits.
        const pane = event.ctrlKey || event.metaKey;
        if (!pane && !event.altKey) return false;
        const anchor = (event.target as HTMLElement | null)?.closest("a");
        const id = elementIdFromHref(anchor?.getAttribute("href"));
        if (!id) return false;
        event.preventDefault();
        void navigate(id, { pane });
        return true;
      },
    },
    onFocus: () => {
      caretPlaced.current = true;
    },
    onCreate: ({ editor }) => {
      written.current = editor.getMarkdown();
    },
    onUpdate: ({ editor }) => {
      const body = editor.getMarkdown();
      if (body === written.current) return;
      written.current = body;
      queue({ body });
    },
  });

  const inSource = source !== null;
  const insertMarkdown = useCallback(
    (block: string, placing: Placing) => {
      // The page is on its way out, so nothing more would be saved.
      if (deleting) return "failed";
      const placed = caretPlaced.current;
      if (!inSource)
        return editor
          ? insertIntoEditor(editor, block, placed, placing)
          : "failed";
      return sourceField.current
        ? insertIntoSource(sourceField.current, block, placed, placing)
        : "failed";
    },
    [editor, inSource, deleting],
  );
  // Blocks from outside the editor stay out of the players' part.
  useEffect(
    () =>
      registerBlockInsert(element.id, (block) => {
        const outcome = insertMarkdown(block, "private");
        return outcome === "private" || outcome === "public"
          ? "inserted"
          : outcome;
      }),
    [element.id, insertMarkdown],
  );

  const { linksTo, linkedFrom } = useMemo(() => {
    const byId = new Map(elements.map((e) => [e.id, e]));
    const linksTo = element.links
      .map((id) => byId.get(id))
      .filter((e): e is ElementSummary => Boolean(e));
    const linkedFrom = elements.filter(
      (e) => e.id !== element.id && e.links.includes(element.id),
    );
    return { linksTo, linkedFrom };
  }, [elements, element.id, element.links]);

  function handleTagsBlur() {
    const tags = tagsText
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
    queue({ tags });
  }

  /** Existing prose must stay outside the new player section. */
  function insertPlayersSection() {
    if (source !== null) {
      updateSource(
        source +
          "\n\n## " +
          PLAYERS_HEADING +
          (secret ? "\n" : "\n\nWhat the party has learned so far.\n"),
      );
      return;
    }
    if (!editor) return;
    appendPlayerSection(editor, secret);
    editor.commands.focus("end");
  }

  /** At the top, so it stays above any Players know section. */
  function insertImportedProperties(yaml: string) {
    const text = yaml.replace(/\r\n?/g, "\n").trimEnd();
    const fenced = /^[ \t]*`{3,}/m.test(text);
    if (source !== null || (editor && fenced)) {
      const fence = "`".repeat(
        Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)),
      );
      updateSource(
        fence +
          "yaml\n" +
          text +
          "\n" +
          fence +
          "\n\n" +
          (source ?? editor?.getMarkdown() ?? ""),
      );
      return;
    }
    editor?.commands.insertContentAt(0, {
      type: "codeBlock",
      attrs: { language: "yaml" },
      content: [{ type: "text", text }],
    });
  }

  async function handleDelete() {
    setConfirmingDelete(false);
    // Don't accept fresh typing after the final flush on a slow host.
    setDeleting(true);
    try {
      await deleteElement(element.id);
    } finally {
      setDeleting(false);
    }
  }

  const sourceEditor = source !== null && (
    <div className="space-y-2">
      <PageLinkPicker field={sourceField} />
      <label className="block space-y-2">
        <span className="block text-xs text-ink-400">
          Markdown source preserves formatting the rich editor cannot display.
        </span>
        <textarea
          ref={sourceField}
          value={source.replace(/\r\n?/g, "\n")}
          aria-label="Markdown source"
          onFocus={() => {
            caretPlaced.current = true;
          }}
          onChange={(event) =>
            updateSource(applySourceEdit(source, event.target.value))
          }
          rows={Math.max(15, Math.min(60, source.split("\n").length + 2))}
          className="w-full resize-y rounded border border-ink-700 bg-ink-900 p-3 font-mono text-sm leading-relaxed text-ink-100 focus:border-ember-500 focus:outline-none"
        />
      </label>
    </div>
  );

  // Clicking anywhere else drops the question.
  useEffect(() => {
    if (!confirmingDelete) return;
    const cancel = () => setConfirmingFor(null);
    window.addEventListener("pointerdown", cancel);
    return () => window.removeEventListener("pointerdown", cancel);
  }, [confirmingDelete]);

  return (
    <div className="flex h-full flex-col" inert={deleting} aria-busy={deleting}>
      <header className="flex items-start gap-4 border-b border-ink-800 px-6 py-4">
        <PortraitPicker element={element} />
        <div className="min-w-0 flex-1">
          <KindPicker
            kind={element.type}
            secrets={secretsSupported}
            onChange={(kind) => void changeElementKind(element.id, kind)}
          />
          <input
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              queue({ name: e.target.value });
            }}
            className="mt-0.5 w-full bg-transparent font-serif text-2xl font-semibold text-ink-100 outline-none"
            aria-label="Element name"
          />
          <input
            value={tagsText}
            onChange={(e) => setTagsText(e.target.value)}
            onBlur={handleTagsBlur}
            placeholder="tags, comma, separated"
            className="mt-1 w-full bg-transparent text-xs text-ink-400 outline-none placeholder:text-ink-600"
            aria-label="Tags"
          />
        </div>
        <div className="flex items-center gap-2">
          {secret ? (
            <span className="flex items-center gap-1 px-2 py-1 text-[11px] text-ink-400">
              <EyeOff size={13} /> Secret
            </span>
          ) : (
            <button
              type="button"
              disabled={audience === null || lockedFog}
              onClick={() => {
                if (audience !== null)
                  void changeSharing(shared ? "private" : "publish", audience);
              }}
              aria-pressed={shared}
              title={
                audience === null
                  ? "Choose recipients below before sharing."
                  : protectedMap
                    ? shared
                      ? "Stop sharing the revealed map with players and screens."
                      : "Share the revealed map with the selected players."
                    : shared
                      ? "Stop sharing this page on player devices. Manage TV displays in Scenes."
                      : "Share this page on player devices. You can also show it in Scenes while it stays private."
              }
              className={`flex items-center gap-1 rounded-md px-2 py-1 text-[11px] transition-colors ${
                shared
                  ? "bg-ember-500/25 text-ember-200"
                  : "text-ink-400 hover:bg-ink-800 hover:text-ink-200"
              }`}
            >
              {shared ? <Eye size={13} /> : <EyeOff size={13} />}
              {shared ? "Shared" : "Private"}
            </button>
          )}
          {hosting && (showing || (!secret && audience !== null)) && (
            <button
              type="button"
              disabled={!showing && lockedFog}
              onClick={() => void handleShow()}
              aria-pressed={showing}
              title={
                showingTo
                  ? `${showingTo} has been offered this. Click to stop showing it.`
                  : showing
                    ? "Players have been offered this. Click to stop showing it."
                    : shared
                      ? "Offer this page to its audience"
                      : "Share this page and offer it to its audience"
              }
              className={`flex items-center gap-1 rounded-md px-2 py-1 text-[11px] transition-colors ${
                showing
                  ? "bg-green-500/20 text-green-300"
                  : "text-ink-400 hover:bg-ink-800 hover:text-ink-200"
              }`}
            >
              <Presentation size={13} />
              {showingTo
                ? `Showing ${showingTo}`
                : showing
                  ? "Showing"
                  : shared
                    ? "Show to players"
                    : "Share and show"}
            </button>
          )}
          <span className="text-[11px] text-ink-500">
            {conflict ? (
              "Unsaved"
            ) : saveState === "failed" ? (
              <button
                type="button"
                className="text-red-300 underline"
                onClick={() => void saveElement(element.id, {})}
              >
                Save failed · Retry
              </button>
            ) : status === "dirty" ? (
              "Unsaved"
            ) : status === "saving" || saveState === "saving" ? (
              "Saving…"
            ) : (
              "Saved"
            )}
          </span>
          {confirmingDelete ? (
            <span
              className="flex items-center gap-1 rounded-md border border-red-500/40 bg-red-500/10 py-0.5 pl-2 pr-0.5 text-[11px] text-red-200"
              onPointerDown={(e) => e.stopPropagation()}
            >
              Move to Recently deleted?
              <Button
                variant="danger"
                size="sm"
                autoFocus
                onClick={handleDelete}
                onKeyDown={(e) =>
                  e.key === "Escape" && setConfirmingDelete(false)
                }
              >
                Delete
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setConfirmingDelete(false)}
              >
                Keep
              </Button>
            </span>
          ) : (
            <Button
              variant="danger"
              size="sm"
              onClick={() => setConfirmingDelete(true)}
              aria-label="Delete element"
              title="Delete (restorable from Recently deleted for 30 days)"
            >
              <Trash2 size={14} />
            </Button>
          )}
        </div>
      </header>

      {conflict && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-amber-500/30 bg-amber-500/10 px-6 py-2 text-xs text-amber-100"
        >
          <span className="min-w-0 flex-1">
            This page was changed somewhere else (another device, a sync client
            or another program) while you were editing. Your changes are kept
            here but not saved yet.
          </span>
          <Button size="sm" variant="ghost" onClick={() => void takeTheirs()}>
            Load their version
          </Button>
          <Button size="sm" variant="primary" onClick={() => void keepMine()}>
            Keep mine
          </Button>
        </div>
      )}

      <div
        className={`flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-6 py-1.5 text-[11px] ${shared ? "border-ember-500/20 bg-ember-500/5 text-ember-200/90" : "border-ink-800 text-ink-400"}`}
      >
        {secret ? (
          <span>
            {isSecret(element)
              ? "Private. Only players recorded as having learned it get a page."
              : "This page stays private because it was a secret. Change its kind back to Secret to manage that."}
          </span>
        ) : lockedFog ? (
          <span>
            Use a compatible GM app and the original map type to manage
            protected sharing.
          </span>
        ) : (
          <AudiencePicker
            shared={shared}
            players={registry}
            value={audience}
            onChange={(ids) => void changeSharing("audience", ids)}
          />
        )}
        {(!secret || isSecret(element)) && (
          <>
            <span className="text-ember-500/50">·</span>
            {playersSection === "check" ? (
              <span>
                Check the headings in Preview. Use one clear{" "}
                <strong>{PLAYERS_HEADING}</strong> heading outside lists, quotes
                and code.
              </span>
            ) : playersSection === "section" ? (
              <span>
                Found a <strong>{PLAYERS_HEADING}</strong> section. Check
                Preview to see what players receive.
              </span>
            ) : (
              <>
                {secret
                  ? "There is no text for players yet."
                  : shared
                    ? "Players may see the whole body."
                    : "Sharing may reveal the whole body."}
                <button
                  type="button"
                  onClick={insertPlayersSection}
                  className="rounded px-1.5 py-0.5 text-ember-100 underline decoration-ember-500/60 hover:bg-ember-500/15"
                >
                  Add a {PLAYERS_HEADING} section
                </button>
              </>
            )}
          </>
        )}
      </div>

      <div className="flex-1 overflow-y-auto px-8 py-6">
        {!isSecret(element) && (
          <div className="mx-auto mb-8 max-w-3xl empty:hidden">
            <CanReveal pages={[element.id]} />
          </div>
        )}
        {panel && (
          <div className="mx-auto mb-8 max-w-3xl">
            {typeof panel === "function" ? panel(draftBody) : panel}
          </div>
        )}
        <div className={`mx-auto max-w-3xl ${linkMode ? "link-mode" : ""}`}>
          {source === null ? (
            <EditorContent editor={editor} />
          ) : BodyEditor ? (
            <BodyEditor body={source} onChange={updateSource}>
              {sourceEditor}
            </BodyEditor>
          ) : (
            sourceEditor
          )}
        </div>

        <RelationsSection element={element} />
        <ImportedProperties
          id={element.id}
          // Everything outside a Players know section goes out with a shared
          // page, so there is no private place to copy to without one.
          canCopy={!shared || playersSection === "section"}
          onCopy={insertImportedProperties}
        />

        {(linksTo.length > 0 || linkedFrom.length > 0) && (
          <aside className="mx-auto mt-12 max-w-3xl border-t border-ink-800 pt-4">
            <LinkList
              title="Links to"
              icon={<ArrowRight size={12} />}
              items={linksTo}
              onOpen={(id, pane) => void navigate(id, { pane })}
            />
            <LinkList
              title="Linked from"
              icon={<ArrowLeft size={12} />}
              items={linkedFrom}
              onOpen={(id, pane) => void navigate(id, { pane })}
            />
          </aside>
        )}
      </div>

      {rollingOn && canRollOn && (
        <RollOnTable
          insert={(block) => insertMarkdown(block, "caret")}
          close={() => setRollingOn(false)}
        />
      )}

      <footer className="flex items-center justify-between gap-3 border-t border-ink-800 px-6 py-1.5 text-[11px] text-ink-600">
        <span className="font-mono">{element.path}</span>
        {canRollOn && (
          <button
            type="button"
            aria-expanded={rollingOn}
            onClick={() => setRollingOn((open) => !open)}
            title="Roll on a random table without leaving this page"
            className="ml-auto flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-ink-300 hover:bg-ink-800 hover:text-ink-100"
          >
            <Dices size={12} /> Roll on…
          </button>
        )}
        <span>
          Type @ to link · Ctrl+click opens beside · Alt+click opens here
        </span>
      </footer>

      {mention && (
        <MentionPopup state={mention} keyHandlerRef={mentionKeysRef} />
      )}
    </div>
  );
}

/**
 * The small kind label over the name, which is also how an element becomes
 * another kind: pick one and the file's `type` is rewritten and the file
 * moved to that kind's folder. The id, body, tags and every other field stay,
 * so links keep working and a wrong pick is undone by picking again.
 */
function KindPicker({
  kind,
  secrets,
  onChange,
}: {
  kind: string;
  /** Whether the host keeps secrets; an older one could reveal them. */
  secrets: boolean;
  onChange: (kind: string) => void;
}) {
  const known = ELEMENT_KINDS.some((k) => k.id === kind);
  return (
    <label
      className="group inline-flex cursor-pointer items-center gap-0.5 text-[11px] font-semibold uppercase tracking-wider text-ink-500 hover:text-ink-300"
      title="Change what kind of element this is. The file moves to that kind's folder; its id, body and fields stay."
    >
      <select
        value={kind}
        onChange={(e) => {
          if (e.target.value !== kind) onChange(e.target.value);
        }}
        aria-label="Element kind"
        className="cursor-pointer appearance-none bg-transparent font-semibold uppercase tracking-wider outline-none focus-visible:text-ember-300"
      >
        {!known && <option value={kind}>{kind}</option>}
        {ELEMENT_FAMILIES.map((family) => (
          <optgroup key={family.id} label={family.label}>
            {CREATABLE_KINDS.filter(
              (k) =>
                k.family === family.id &&
                (k.id !== "secret" || secrets || kind === "secret"),
            ).map((k) => (
              <option key={k.id} value={k.id}>
                {k.label}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      <ChevronDown
        size={11}
        className="opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
      />
    </label>
  );
}

function LinkList({
  title,
  icon,
  items,
  onOpen,
}: {
  title: string;
  icon: React.ReactNode;
  items: ElementSummary[];
  onOpen: (id: string, pane: boolean) => void;
}) {
  if (items.length === 0) return null;
  return (
    <div className="mb-3">
      <div className="mb-1.5 flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-ink-500">
        {icon} {title}
      </div>
      <ul className="flex flex-wrap gap-1.5">
        {items.map((e) => (
          <li key={e.id}>
            <button
              type="button"
              onClick={(ev) => onOpen(e.id, ev.ctrlKey || ev.metaKey)}
              title="Click to open here · Ctrl+click to open beside"
              className="rounded-md bg-ink-850 px-2 py-1 text-xs text-ink-200 hover:bg-ink-800 hover:text-ink-100"
            >
              {e.name}
              <span className="ml-1.5 text-ink-500">
                {kindById(e.type).label}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
