import { Link } from "lucide-react";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";

import { Button } from "@/components/Button";
import { useCampaignStore } from "@/stores/campaign-store";

import { filterMentionItems, type MentionKeyHandler } from "./element-mention";
import { MentionPopup } from "./MentionPopup";
import { insertPageLink, pageLink } from "./page-link";

/**
 * The `@` picker for Markdown source: searches pages by name and types the
 * chosen link at the text area's caret, which it keeps while unfocused.
 */
export function PageLinkPicker({
  field,
  cell,
}: {
  field: RefObject<HTMLTextAreaElement | null>;
  /** For fields that hold a table cell: whether one has had the caret. */
  cell?: boolean;
}) {
  const elements = useCampaignStore((s) => s.elements);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [active, setActive] = useState<string>();
  const [keys] = useState<{ current: MentionKeyHandler | null }>(() => ({
    current: null,
  }));
  const button = useRef<HTMLButtonElement>(null);
  const placed = useRef(false);
  const listId = useId();
  const items = useMemo(
    () => (open ? filterMentionItems(elements, query) : []),
    [open, elements, query],
  );

  // An untouched text area reports a caret at the very top.
  useEffect(() => {
    const area = field.current;
    const place = () => {
      placed.current = true;
    };
    area?.addEventListener("focus", place);
    return () => area?.removeEventListener("focus", place);
  }, [field]);

  function close() {
    setOpen(false);
    setQuery("");
    setRect(null);
  }

  return (
    <div className="flex items-center gap-2">
      <Button
        ref={button}
        variant="ghost"
        size="sm"
        disabled={cell === false}
        title={cell === false ? "Put the caret in a cell first" : undefined}
        aria-expanded={open}
        // Keep the search box focused, so its blur does not close it first.
        onMouseDown={(e) => open && e.preventDefault()}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <Link size={13} /> Insert page link
      </Button>
      {open && (
        <input
          autoFocus
          value={query}
          role="combobox"
          aria-label="Page to link"
          aria-autocomplete="list"
          aria-expanded={rect !== null}
          aria-controls={listId}
          aria-activedescendant={active}
          placeholder="Find a page"
          onFocus={(e) => setRect(e.currentTarget.getBoundingClientRect())}
          onBlur={close}
          onChange={(e) => {
            setRect(e.currentTarget.getBoundingClientRect());
            setQuery(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              close();
              button.current?.focus();
            } else if (e.key !== "Tab" && keys.current?.(e.nativeEvent)) {
              e.preventDefault();
            }
          }}
          className="w-64 rounded-md border border-ink-700 bg-ink-900 px-2 py-1 text-xs text-ink-100 outline-none placeholder:text-ink-600 focus:border-ember-500"
        />
      )}
      {open && rect && (
        <MentionPopup
          listId={listId}
          onActive={setActive}
          keyHandlerRef={keys}
          state={{
            items,
            query,
            rect,
            command: (item) => {
              close();
              if (field.current)
                insertPageLink(
                  field.current,
                  pageLink(item),
                  cell || placed.current,
                );
            },
          }}
        />
      )}
    </div>
  );
}
