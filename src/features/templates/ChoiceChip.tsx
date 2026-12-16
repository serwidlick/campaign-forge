import type { ReactNode } from "react";

export function ChoiceChip({
  active,
  strong,
  locked,
  onClick,
  title,
  value,
  children,
}: {
  active: boolean;
  strong?: boolean;
  locked?: boolean;
  onClick?: () => void;
  title?: string;
  value?: string;
  children: ReactNode;
}) {
  const layout =
    value === undefined
      ? "px-2 py-0.5"
      : "flex min-w-0 items-center justify-between gap-2 px-2.5 py-1 text-left";
  const tone = strong
    ? "border-ember-400 bg-ember-500/30 text-ember-100"
    : active
      ? "border-ember-500/60 bg-ember-500/15 text-ember-200"
      : locked
        ? "border-ink-800 text-ink-600"
        : "border-ink-700 text-ink-400 hover:border-ink-500 hover:text-ink-200";
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-pressed={active}
      disabled={locked}
      className={`rounded-full border text-[11px] transition-colors disabled:cursor-default ${layout} ${tone}`}
    >
      {value === undefined ? (
        children
      ) : (
        <>
          <span className="min-w-0 truncate">{children}</span>
          <span className="shrink-0 font-mono">{value}</span>
        </>
      )}
    </button>
  );
}
