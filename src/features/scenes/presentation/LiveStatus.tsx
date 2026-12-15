import { LoaderCircle, MousePointer2, Radio } from "lucide-react";
import type { ReactNode, Ref } from "react";
import { Button } from "@/components/Button";
import type { createScreenController } from "@/features/table/screen-controller";
import { liveRestriction } from "@/features/table/screen-status";
import type { ScreenStatus, ScreenSummary } from "@/lib/types";
import { LiveTools } from "../LiveTools";

type Controller = ReturnType<typeof createScreenController>;

export function EditLiveButton({
  status,
  targets,
  label,
  disabled,
  opening,
  edit,
}: {
  status: ScreenStatus;
  targets: ScreenSummary[];
  label: string;
  disabled: boolean;
  opening: boolean;
  edit: (trigger: HTMLButtonElement) => void;
}) {
  if (
    status.display !== "showing" ||
    targets.some((s) => s.sceneId == null || s.display !== "showing")
  )
    return null;
  const restricted = liveRestriction(status);
  if (restricted)
    return <span className="max-w-64 text-amber-300">{restricted}</span>;
  const title = status.target ? targets[0]?.title : undefined;
  return (
    <Button
      size="sm"
      variant="ghost"
      disabled={disabled}
      aria-busy={opening}
      title={
        title
          ? "Edit “" + title + "” live on " + label
          : "Start broadcasting visible edits to " + label
      }
      onClick={(event) => edit(event.currentTarget)}
    >
      {opening ? (
        <LoaderCircle size={14} className="motion-safe:animate-spin" />
      ) : (
        <Radio size={14} />
      )}{" "}
      Edit live
    </Button>
  );
}

type Status = { label: string; sending: boolean };

export function CompactLiveStatus({
  label,
  sending,
  children,
  stop,
}: Status & { children: ReactNode; stop: () => void }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-1 p-1 @min-[56rem]:hidden">
      <span className="font-semibold text-red-200">
        Live · {label}
        {sending ? " · Sending…" : ""}
      </span>
      {children}
      <Button size="sm" variant="ghost" onClick={() => stop()}>
        Stop live
      </Button>
    </div>
  );
}

export function LiveStatus({
  ref,
  label,
  sending,
  moving,
}: Status & { ref: Ref<HTMLDivElement>; moving?: boolean }) {
  return (
    <div
      ref={ref}
      tabIndex={-1}
      role="status"
      className="flex min-h-14 min-w-0 flex-wrap content-center items-center gap-x-3 gap-y-1"
    >
      <span className="flex shrink-0 items-center gap-2 font-semibold text-red-200">
        <Radio size={16} /> Live on {label}
      </span>
      <span className="flex items-center gap-1.5 text-ink-200">
        <span
          aria-hidden="true"
          className={
            "size-1.5 shrink-0 rounded-full " +
            (sending ? "bg-amber-300" : "bg-green-300")
          }
        />
        {sending ? (
          "Sending changes…"
        ) : (
          <span>
            {moving ? "Moving" : "Confirmed"}
            <span className="@min-[56rem]:@max-[65rem]:sr-only">
              {moving
                ? " · Full quality on release"
                : " · Visible edits go straight to the screen."}
            </span>
          </span>
        )}
      </span>
    </div>
  );
}

export function LiveActions({
  controller,
  label,
  marks,
  pointer,
}: {
  controller: Controller;
  label: string;
  marks?: boolean;
  pointer: boolean;
}) {
  return (
    <>
      {marks && <LiveTools controller={controller} />}
      <Button
        size="sm"
        variant={pointer ? "primary" : "ghost"}
        className="justify-center @min-[25rem]:min-w-30"
        aria-pressed={pointer}
        aria-label="Show pointer"
        title={"Show your pointer over the scene on " + label}
        onClick={controller.togglePointer}
      >
        <MousePointer2 size={14} />
        <span className="@max-[25rem]:sr-only">
          {pointer ? "Pointer on" : "Show pointer"}
        </span>
      </Button>
    </>
  );
}
