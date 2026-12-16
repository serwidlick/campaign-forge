import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

// Keep the controls mounted so collapsing a section preserves in-progress
// inputs. The browser handles keyboard access and the open state locally.
export function InspectorSection({
  label,
  value,
  children,
  initiallyOpen = false,
  tools,
  notice,
}: {
  label: string;
  value?: string;
  children: ReactNode;
  initiallyOpen?: boolean;
  tools?: ReactNode;
  notice?: string;
}) {
  return (
    <div className="relative min-w-0">
      <details open={initiallyOpen} aria-label={label} className="min-w-0">
        <summary
          className={
            "flex min-h-7 cursor-pointer list-none items-center gap-1.5 rounded-sm text-[13px] text-ink-200 hover:text-ember-300 focus-visible:outline-2 focus-visible:outline-ember-400 [&::-webkit-details-marker]:hidden" +
            (tools ? " pr-24" : "")
          }
        >
          <ChevronRight
            size={13}
            aria-hidden
            className="shrink-0 text-ink-400 [details[open]>summary>&]:rotate-90"
          />
          <span
            className={
              notice ? "min-w-0 truncate" : "min-w-0 shrink-0 truncate"
            }
            title={label}
          >
            {label}
          </span>
          {/* Folded, a section shows its current value: open only what you need. */}
          {notice ? (
            <span className="ml-auto whitespace-nowrap text-xs text-amber-300">
              {notice}
            </span>
          ) : value ? (
            <span
              className="ml-auto min-w-0 truncate text-xs tabular-nums text-ink-300 [details[open]>summary>&]:hidden"
              title={value}
            >
              {value}
            </span>
          ) : null}
        </summary>
        <div className="min-w-0 space-y-1.5 pb-1.5">{children}</div>
      </details>
      {tools && (
        <div className="absolute right-0 top-0 flex h-7 items-center">
          {tools}
        </div>
      )}
    </div>
  );
}
