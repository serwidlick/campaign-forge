import { ChevronDown, VolumeX } from "lucide-react";
import { MenuItem, SceneMenu } from "./SceneMenu";
import { useContext } from "react";
import { useStore } from "zustand";
import { SceneScreens } from "./screen-context";
import {
  screenAudience,
  soundTestRunning,
} from "@/features/table/screen-status";
import { Button } from "@/components/Button";
import { EmergencyWarnings } from "@/features/table/EmergencyWarnings";

/** `outline` draws red-edged buttons after a divider, as Media's header does. */
export function EmergencyBlank({ outline = false }: { outline?: boolean }) {
  const controller = useContext(SceneScreens)?.controller;
  return controller ? (
    <>
      <BlankTargets controller={controller} outline={outline} />
      <div className="order-last flex max-h-[30dvh] min-w-0 basis-full flex-col items-center gap-2 overflow-y-auto empty:hidden">
        <EmergencyWarnings controller={controller} />
      </div>
    </>
  ) : null;
}

const outlined =
  "inline-flex h-[30px] shrink-0 items-center whitespace-nowrap rounded-[7px] border border-red-800/80 px-[11px] text-red-300 hover:bg-red-500/10 @max-[28rem]:px-2";
// A phone-width header keeps the button but shows its icon alone.
const stopLabel = (
  <>
    <VolumeX size={15} aria-hidden className="hidden @max-[28rem]:block" />
    <span className="@max-[28rem]:sr-only">Stop all audio</span>
  </>
);

type Props = Pick<
  NonNullable<React.ContextType<typeof SceneScreens>>,
  "controller"
>;

/**
 * `compact` is the filled "Stop all audio" of Now playing.
 * `persistent` keeps the outlined button in place, disabled, while nothing
 * plays: the Scenes safety bar never moves.
 */
export function EmergencyStop({
  controller,
  compact = false,
  outline = false,
  persistent = false,
}: Props & { compact?: boolean; outline?: boolean; persistent?: boolean }) {
  const status = useStore(controller.state, (s) => s.status);
  const { screens } = screenAudience(status);
  const canStop =
    status &&
    screens.some((s) => s.playback || s.pendingPlayback || soundTestRunning(s));
  // Keep Blank all in its own position when audio starts or ends.
  if (compact)
    return (
      <button
        type="button"
        disabled={!canStop}
        className="shrink-0 rounded-[7px] bg-red-700 px-3 py-[5px] font-semibold text-white enabled:hover:bg-red-600 disabled:bg-ink-800 disabled:text-ink-400"
        title={
          canStop
            ? "Stop all audio · Ctrl+Shift+M"
            : "No audio is playing on a screen"
        }
        aria-label="Stop all audio"
        onClick={() => {
          if (canStop) void controller.stopAudio(status);
        }}
      >
        Stop all audio
      </button>
    );
  if (!canStop)
    return persistent ? (
      <button
        type="button"
        disabled
        className={outlined + " cursor-not-allowed opacity-50"}
        title="No audio is playing on a screen"
      >
        {stopLabel}
      </button>
    ) : null;
  if (outline)
    return (
      <button
        type="button"
        className={outlined}
        title="Stop all audio · Ctrl+Shift+M"
        onClick={() => void controller.stopAudio(status)}
      >
        {stopLabel}
      </button>
    );
  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      className="shrink-0 text-red-200"
      title="Stop all audio · Ctrl+Shift+M"
      aria-label="Stop all audio"
      onClick={() => void controller.stopAudio(status)}
    >
      <VolumeX size={14} className="hidden sm:block" />
      <span>Stop all audio</span>
    </Button>
  );
}

/**
 * The Scenes safety bar's Blank: one press blanks the selected destination,
 * the arrow lists every screen. The list opens with focus on itself, never on
 * a blank action.
 */
export function BlankControl({ controller }: Props) {
  const status = useStore(controller.state, (s) => s.status);
  const { screens, targets } = screenAudience(status);
  const single = status?.target ? targets[0] : undefined;
  const none = !status || !screens.length;
  const edge = none ? "border-ink-700" : "border-red-800/80";
  return (
    <div
      className={
        "flex h-[30px] shrink-0 items-stretch rounded-[7px] border " +
        edge +
        (none ? " text-ink-500" : " text-red-300")
      }
    >
      <button
        type="button"
        className="w-15 rounded-l-[6px] pl-1 whitespace-nowrap tabular-nums enabled:hover:bg-red-500/10 disabled:cursor-not-allowed"
        aria-label={single ? "Blank Screen " + single.target : "Blank all"}
        title={
          none
            ? "No screens connected"
            : single
              ? "Blank Screen " + single.target
              : "Blank every screen"
        }
        disabled={none}
        onClick={() => {
          if (status) void controller.blank(status, single?.target ?? 0);
        }}
      >
        Blank{!none && (single ? " " + single.target : " all")}
      </button>
      <SceneMenu
        label="Blank a screen"
        safe
        disabled={none}
        title={none ? "No screens connected" : "Choose a screen to blank"}
        className={
          "flex items-center rounded-r-[6px] border-l pr-2 pl-1 enabled:hover:bg-red-500/10 disabled:cursor-not-allowed " +
          edge
        }
        trigger={<ChevronDown size={12} aria-hidden />}
      >
        {screens.map((screen) => (
          <MenuItem
            key={screen.target}
            className="text-red-300"
            onClick={() => {
              if (status) void controller.blank(status, screen.target);
            }}
          >
            Blank Screen {screen.target}
          </MenuItem>
        ))}
        {screens.length > 1 && (
          <MenuItem
            className="text-red-300"
            onClick={() => {
              if (status) void controller.blank(status, 0);
            }}
          >
            Blank all
          </MenuItem>
        )}
      </SceneMenu>
    </div>
  );
}

function BlankTargets({ controller, outline }: Props & { outline: boolean }) {
  const status = useStore(controller.state, (s) => s.status);
  const { screens, targets } = screenAudience(status);
  if (!status || !screens.length) return null;
  const single = status.target && targets[0];
  if (outline)
    return (
      <div className="flex flex-wrap items-center gap-2.5 max-sm:order-4">
        <span
          aria-hidden
          className="mx-1 h-[22px] w-px bg-ink-700 max-sm:hidden"
        />
        {single ? (
          <button
            type="button"
            className={outlined}
            onClick={() => void controller.blank(status, single.target)}
          >
            Blank {single.target}
          </button>
        ) : null}
        <button
          type="button"
          className={outlined}
          onClick={() => void controller.blank(status, 0)}
        >
          Blank all screens
        </button>
        <EmergencyStop controller={controller} outline />
      </div>
    );
  return (
    <div className="flex flex-wrap gap-1">
      {single ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => void controller.blank(status, single.target)}
        >
          Blank {single.target}
        </Button>
      ) : null}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => void controller.blank(status, 0)}
      >
        Blank all screens
      </Button>
      <EmergencyStop controller={controller} />
    </div>
  );
}
