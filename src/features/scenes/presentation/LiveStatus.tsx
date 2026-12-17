import { LoaderCircle, Radio } from "lucide-react";
import type { Ref } from "react";
import { Button } from "@/components/Button";
import { liveRestriction } from "@/features/table/screen-status";
import type { ScreenStatus, ScreenSummary } from "@/lib/types";

export function EditLiveButton({
  status,
  targets,
  label,
  disabled,
  opening,
  retrying,
  edit,
}: {
  status: ScreenStatus;
  targets: ScreenSummary[];
  label: string;
  disabled: boolean;
  opening: boolean;
  retrying: boolean;
  edit: (trigger: HTMLButtonElement) => void;
}) {
  if (
    status.display !== "showing" ||
    targets.some((s) => s.sceneId == null || s.display !== "showing")
  )
    return null;
  const restricted = liveRestriction(status);
  if (restricted)
    return retrying ? null : (
      // Three lines is all the action row reserves. A wider system font
      // would wrap to a fourth and push the canvas up, so clamp and keep
      // the full sentence in the tooltip.
      <span
        className="line-clamp-3 max-w-64 text-amber-300 leading-[14px]"
        title={restricted}
      >
        {restricted}
      </span>
    );
  const title = status.target ? targets[0]?.title : undefined;
  return (
    <Button
      size="sm"
      variant="ghost"
      className="relative h-8 w-24 shrink-0 justify-center rounded-[7px] text-[13px] font-normal"
      disabled={disabled}
      aria-busy={opening}
      title={
        title
          ? "Edit “" + title + "” live on " + label
          : "Start broadcasting visible edits to " + label
      }
      onClick={(event) => edit(event.currentTarget)}
    >
      {opening && (
        <LoaderCircle
          size={14}
          aria-hidden
          className="absolute left-1 motion-safe:animate-spin"
        />
      )}
      Edit live
    </Button>
  );
}

type Status = { label: string; sending: boolean; held?: string };

export function CompactLiveStatus({
  label,
  sending,
  held,
  stop,
}: Status & { stop: () => void }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-1 p-1 @min-[56rem]:hidden">
      <span
        className="flex items-center gap-2 font-semibold text-red-200"
        role="status"
        aria-label={`Live · ${label}${held ? " · " + held : sending ? " · Sending…" : ""}`}
      >
        Live · {label}
        <LiveIndicator sending={sending} held={held} />
        {held && <span className="text-amber-300">Not sent</span>}
      </span>
      <Button size="sm" variant="ghost" onClick={() => stop()}>
        Stop live
      </Button>
    </div>
  );
}

function LiveIndicator({ sending, held }: Pick<Status, "sending" | "held">) {
  return (
    <span
      aria-hidden
      title={held ?? (sending ? "Sending changes…" : "Confirmed")}
      className={
        "size-1.5 shrink-0 rounded-full " +
        (held || sending
          ? "bg-amber-300 motion-safe:animate-pulse"
          : "bg-green-300")
      }
    />
  );
}

export function LiveStatus({
  ref,
  label,
  sending,
  held,
  moving,
}: Status & { ref: Ref<HTMLDivElement>; moving?: boolean }) {
  return (
    <div
      ref={ref}
      tabIndex={-1}
      role="status"
      className="flex min-h-9 min-w-0 items-center gap-3 @min-[56rem]:min-h-[50px]"
    >
      <span className="flex shrink-0 items-center gap-2 font-semibold text-red-200">
        <Radio size={16} /> Live on {label}
      </span>
      <span className="flex items-center gap-1.5 text-ink-200">
        <LiveIndicator sending={sending} held={held} />
        {held ? (
          <span className="text-amber-300">{held}</span>
        ) : (
          <>
            <span className="sr-only">
              {sending ? "Sending changes…" : "Confirmed"}
            </span>
            {moving ? "Full quality on release" : "Players see your edits"}
          </>
        )}
      </span>
    </div>
  );
}
