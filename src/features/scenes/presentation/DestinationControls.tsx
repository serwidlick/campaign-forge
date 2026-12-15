import { LoaderCircle, Monitor, MonitorOff, ScanEye } from "lucide-react";
import type { ContextType, Ref } from "react";
import { Button } from "@/components/Button";
import { ScreenTargets } from "@/features/table/ScreenTargets";
import type { ScreenStatus } from "@/lib/types";
import type { SceneScreens } from "../screen-context";

type Connection = NonNullable<ContextType<typeof SceneScreens>>;

export function DestinationControls({
  connection: { controller, hosting, connect },
  status,
  disabled,
}: {
  connection: Connection;
  status: ScreenStatus | null;
  disabled: boolean;
}) {
  if (hosting && status?.screens)
    return (
      <div className="grid min-h-14 min-w-0 items-center">
        <ScreenTargets
          compact
          controller={controller}
          connect={connect}
          disabled={disabled}
        />
      </div>
    );
  const checking = hosting && !status;
  return (
    <div className="flex min-h-14 min-w-0 items-center gap-3">
      <Button
        size="sm"
        variant="ghost"
        className="shrink-0 border border-ink-700"
        onClick={connect}
        disabled={checking}
      >
        <Monitor size={15} />{" "}
        {checking ? "Checking screens…" : "Connect a screen"}
      </Button>
    </div>
  );
}

// Blanking is still available during a pending preview or a status retry.
export function BlankButtons({
  selected,
  count,
  blank,
}: {
  selected?: number;
  count: number;
  blank: (target: number) => void;
}) {
  if (!count) return null;
  const targets = selected ? [selected] : [];
  if (!selected || count > 1) targets.push(0);
  return targets.map((target) => (
    <Button
      key={target ? "selected" : "all"}
      size="sm"
      variant="ghost"
      className="@max-[25rem]:px-1"
      aria-label={target ? "Blank Screen " + target : undefined}
      onClick={() => blank(target)}
    >
      <MonitorOff size={14} className="@max-[25rem]:hidden" />
      {target ? "Blank" : "Blank all"}
    </Button>
  ));
}

export function PreviewButton({
  ref,
  disabled,
  busy,
  pages = false,
  destination,
  review,
}: {
  ref?: Ref<HTMLButtonElement>;
  disabled: boolean;
  busy: boolean;
  pages?: boolean;
  destination?: string;
  review: (trigger: HTMLButtonElement, pages: boolean) => void;
}) {
  const size = pages ? 14 : 15;
  return (
    <Button
      ref={ref}
      className={pages ? undefined : "ml-1 min-w-42 justify-center"}
      size="sm"
      variant={destination && !pages ? "primary" : "ghost"}
      disabled={disabled}
      aria-busy={busy}
      onClick={(event) => review(event.currentTarget, pages)}
    >
      {busy ? (
        <LoaderCircle size={size} className="motion-safe:animate-spin" />
      ) : (
        <ScanEye size={size} />
      )}
      {pages
        ? "Preview as pages"
        : destination
          ? "Preview for " + destination
          : "Private preview"}
    </Button>
  );
}
