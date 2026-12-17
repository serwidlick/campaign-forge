import { ChevronDown, LoaderCircle, Monitor } from "lucide-react";
import { useRef, type ContextType, type Ref } from "react";
import { Button } from "@/components/Button";
import { ScreenTargets } from "@/features/table/ScreenTargets";
import type { ScreenStatus } from "@/lib/types";
import { MenuItem, MenuNote, SceneMenu } from "../SceneMenu";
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
      <div className="grid min-h-9 min-w-0 items-center @min-[56rem]:min-h-[50px]">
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
    <div className="flex min-h-9 min-w-0 items-center gap-3 @min-[56rem]:min-h-[50px]">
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

/**
 * Preview, with its other ways to preview behind the arrow. Its name says
 * where Show would go; the bar's highlighted destination says it visibly.
 */
export function PreviewControl({
  ref,
  disabled,
  busy,
  destination,
  pages,
  pagesReason,
  review,
}: {
  ref?: Ref<HTMLButtonElement>;
  disabled: boolean;
  busy: boolean;
  destination?: string;
  /** Present when the scene can be shown as pages on the destination. */
  pages?: { busy: boolean; disabled: boolean };
  pagesReason?: string;
  review: (trigger: HTMLButtonElement, pages: boolean) => void;
}) {
  const main = useRef<HTMLButtonElement>(null);
  const primary = !!destination;
  const tone = primary
    ? "bg-ember-500 font-semibold text-ink-900 enabled:hover:bg-ember-400 disabled:bg-ink-700 disabled:text-ink-400"
    : "border border-ink-700 text-ink-100 enabled:hover:bg-ink-800 disabled:text-ink-500";
  return (
    <div className="flex h-8 shrink-0 items-stretch text-[13px]">
      <button
        type="button"
        ref={(node) => {
          main.current = node;
          if (typeof ref === "function") return ref(node);
          if (ref) ref.current = node;
        }}
        className={
          "relative flex w-24 items-center justify-center rounded-l-[7px] disabled:cursor-not-allowed @max-[26rem]:w-20 @max-[26rem]:pl-1.5 " +
          tone +
          (primary ? "" : " border-r-0")
        }
        aria-label={
          destination ? "Preview for " + destination : "Private preview"
        }
        title={
          destination
            ? "Preview privately, then show on " + destination
            : "Preview privately"
        }
        disabled={disabled}
        aria-busy={busy}
        onClick={(event) => review(event.currentTarget, false)}
      >
        {busy && (
          <LoaderCircle
            size={12}
            aria-hidden
            className="absolute left-1 motion-safe:animate-spin"
          />
        )}
        Preview
      </button>
      <SceneMenu
        label="More ways to preview"
        className={
          "flex items-center rounded-r-[7px] border-l px-2 disabled:cursor-not-allowed " +
          // The arrow still opens its list, but matches a disabled Preview.
          (primary && disabled
            ? "bg-ink-700 text-ink-400 hover:bg-ink-800"
            : tone) +
          (primary ? " border-ink-900/30" : "")
        }
        trigger={<ChevronDown size={12} aria-hidden />}
      >
        <MenuItem
          disabled={!pages || pages.disabled}
          aria-busy={pages?.busy}
          onClick={() => {
            if (main.current) review(main.current, true);
          }}
        >
          {pages?.busy && (
            <LoaderCircle
              size={14}
              aria-hidden
              className="motion-safe:animate-spin"
            />
          )}
          Preview as pages
        </MenuItem>
        {!pages && (
          <MenuNote>
            {pagesReason ??
              "For one handout or text layer, with a screen selected."}
          </MenuNote>
        )}
      </SceneMenu>
    </div>
  );
}
