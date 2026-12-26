import { useId, type MouseEvent, type ReactNode } from "react";

import { displayName } from "@/features/sessions/session-model";
import type { ElementSummary } from "@/lib/types";

/** Opens a page, beside the current one when `pane` is set. */
export type Open = (id: string, pane: boolean) => void;

/** The parts Prep and Loose ends are both built from. */
export function Section({
  title,
  count,
  action,
  children,
}: {
  title: string;
  count?: number;
  action?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="space-y-3">
      <div className="flex items-baseline justify-between gap-3 border-b border-ink-800 pb-2">
        <h2
          id={id}
          className="shrink-0 text-[11px] font-semibold uppercase tracking-wider text-ink-300"
        >
          {title}
          {count ? (
            <span className="ml-2 font-normal text-ink-600">{count}</span>
          ) : null}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="text-sm text-ink-500">{children}</p>;
}

export function PageLink({
  page,
  onOpen,
  label,
}: {
  page: ElementSummary;
  onOpen: Open;
  /** Shown instead of the page's name, inside a sentence. */
  label?: string;
}) {
  return (
    <button
      type="button"
      onClick={(e: MouseEvent) => onOpen(page.id, e.ctrlKey || e.metaKey)}
      title="Click to open · Ctrl+click to open beside"
      className={`min-w-0 max-w-full truncate text-left text-ember-300 hover:underline ${label ? "" : "text-sm"}`}
    >
      {label ?? displayName(page)}
    </button>
  );
}
