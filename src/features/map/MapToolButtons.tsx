/** An icon button in a map toolbar: pressed while its tool is in hand. */
export function ToolButton({
  active,
  onClick,
  label,
  disabled,
  children,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
      aria-pressed={active}
      className={`rounded-md p-1.5 transition-colors disabled:opacity-30 ${
        active
          ? "bg-ember-500/25 text-ember-200"
          : "text-ink-300 hover:bg-ink-800"
      }`}
    >
      {children}
    </button>
  );
}

/** One choice in a row of joined buttons. */
export function SegmentButton({
  active,
  onClick,
  disabled,
  children,
}: {
  active: boolean;
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={active}
      className={`px-2.5 py-1 disabled:opacity-40 ${
        active
          ? "bg-ember-500/25 text-ember-200"
          : "text-ink-300 hover:bg-ink-800"
      }`}
    >
      {children}
    </button>
  );
}
