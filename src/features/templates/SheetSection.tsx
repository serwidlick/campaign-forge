import { Plus } from "lucide-react";
import type { Sheet5e } from "./dnd5e-model";
export type Update = (fn: (s: Sheet5e) => Sheet5e) => void;

export const FIELD =
  "rounded-md border border-ink-700 bg-ink-900 px-2 py-1 text-sm text-ink-100 outline-none placeholder:text-ink-600 focus:border-ember-500";
export const SMALL = `${FIELD} w-full min-w-0 py-0.5 text-xs`;
export const ICON_BTN =
  "flex h-7 w-7 shrink-0 items-center justify-center justify-self-end rounded text-ink-600 hover:bg-ink-800 hover:text-red-300";

export const TEXT_BUTTON =
  "rounded border border-ink-700 px-2 py-1 text-xs text-ink-300 hover:bg-ink-800 hover:text-ink-100 disabled:opacity-50";

export function Section({
  title,
  count,
  right,
  open = true,
  children,
}: {
  title: string;
  count?: number;
  right?: React.ReactNode;
  open?: boolean;
  children: React.ReactNode;
}) {
  return (
    <details
      open={open}
      className="rounded-lg border border-ink-800 bg-ink-900/60"
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-[11px] font-semibold tracking-wider text-ink-500 uppercase select-none [&::-webkit-details-marker]:hidden">
        <span>{title}</span>
        {count !== undefined && count > 0 && (
          <span className="font-normal normal-case tracking-normal text-ink-600">
            {count}
          </span>
        )}
        <span className="flex-1" />
        {right}
      </summary>
      <div className="space-y-2 px-3 pb-3">{children}</div>
    </details>
  );
}

export function AddButton({
  onClick,
  label,
}: {
  onClick: () => void;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      data-edit-only
      className="inline-flex items-center gap-1 rounded-md border border-ink-700 px-2 py-1 text-xs text-ink-300 hover:bg-ink-800 hover:text-ink-100"
    >
      <Plus size={12} /> {label}
    </button>
  );
}
