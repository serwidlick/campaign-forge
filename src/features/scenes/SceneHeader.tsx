import {
  EyeOff,
  MoreHorizontal,
  Radio,
  Redo2,
  Save,
  TriangleAlert,
  Undo2,
  WifiOff,
} from "lucide-react";
import { useContext, type KeyboardEvent, type ReactNode } from "react";
import { NowPlaying } from "@/features/table/NowPlaying";
import { BlankControl, EmergencyStop } from "./EmergencyBlank";
import { SceneMenu } from "./SceneMenu";
import { SceneScreens } from "./screen-context";
import { icon } from "./scene-style";
import type { useScenes } from "./use-scenes";

type Editor = ReturnType<typeof useScenes>;

function saveStatus(editor: Editor) {
  if (editor.offline) return "Host offline";
  if (editor.loading) return "Loading…";
  if (editor.pending) return "Saving…";
  if (editor.liveOnly) return "Live only";
  if (editor.conflict) return "Conflict";
  if (editor.saved) return "Saved";
  return editor.dirty ? "Unsaved" : "Private draft";
}

export type WorkspaceName = "Scene" | "Audio" | "Cues";
export interface Workspace {
  active: WorkspaceName;
  showAudio: boolean;
  showCues: boolean;
  cuesUnavailable?: string;
  panelId: string;
  change: (name: WorkspaceName) => void;
  disabled: boolean;
  audioUnavailable?: string;
}

export function WorkspaceTabs({
  workspace,
  mobile = false,
  obscured = false,
}: {
  workspace: Workspace;
  mobile?: boolean;
  obscured?: boolean;
}) {
  const {
    active,
    change,
    panelId,
    disabled,
    audioUnavailable,
    cuesUnavailable,
  } = workspace;
  const tabs: { name: WorkspaceName; unavailable?: string }[] = [
    { name: "Scene" },
  ];
  if (workspace.showAudio)
    tabs.push({ name: "Audio", unavailable: audioUnavailable });
  if (workspace.showCues)
    tabs.push({ name: "Cues", unavailable: cuesUnavailable });
  function navigate(event: KeyboardEvent<HTMLButtonElement>) {
    const enabled = tabs.filter((t) => !t.unavailable);
    const index = enabled.findIndex((t) => t.name === active);
    let next: number;
    switch (event.key) {
      case "Home":
        next = 0;
        break;
      case "End":
        next = enabled.length - 1;
        break;
      case "ArrowRight":
        next = (index + 1) % enabled.length;
        break;
      case "ArrowLeft":
        next = (index + enabled.length - 1) % enabled.length;
        break;
      default:
        return;
    }
    event.preventDefault();
    event.currentTarget.parentElement
      ?.querySelectorAll<HTMLButtonElement>("button:enabled")
      [next]?.focus();
    change(enabled[next]!.name);
  }
  return (
    <div
      role="tablist"
      aria-label="Scene workspace"
      className={
        "shrink-0 items-center rounded-lg border border-ink-700 p-[3px] " +
        (mobile ? "flex" : "hidden @min-[56rem]:flex")
      }
    >
      {tabs.map(({ name: label, unavailable }) => {
        return (
          <button
            type="button"
            role="tab"
            key={label}
            aria-selected={!obscured && active === label}
            aria-controls={panelId}
            tabIndex={active === label ? 0 : -1}
            disabled={disabled || !!unavailable}
            title={unavailable}
            className="rounded-[5px] px-2 @min-[65rem]:px-3 py-1 text-[13px] font-medium text-ink-300 hover:text-ink-100 disabled:cursor-not-allowed disabled:opacity-40 aria-selected:bg-ember-500/15 aria-selected:text-ember-300"
            onKeyDown={navigate}
            onClick={() => change(label)}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Now playing, Stop all audio and Blank: the same three controls, in the same
 * place, whatever the editor is doing. Nothing here takes focus on its own.
 */
export function SafetyGroup() {
  const connection = useContext(SceneScreens);
  if (!connection) return null;
  const { controller } = connection;
  return (
    <div
      role="group"
      aria-label="Screen safety"
      className="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-2 text-[13px] @max-[28rem]:flex-nowrap @max-[28rem]:gap-1"
    >
      <NowPlaying controller={controller} persistent />
      <EmergencyStop controller={controller} outline persistent />
      <BlankControl controller={controller} />
    </div>
  );
}

export function SceneHeader({
  editor,
  live,
  workspace,
  canSave,
  resolveConflict,
  options,
}: {
  editor: Editor;
  live: boolean;
  workspace?: Workspace;
  canSave: boolean;
  resolveConflict: () => void;
  /** The scene options menu's items. */
  options: ReactNode;
}) {
  const { scene, patch, offline, conflict } = editor;
  const ActionIcon = conflict ? TriangleAlert : offline ? WifiOff : Save;
  const action = conflict ? "Resolve conflict" : "Save scene";
  return (
    <header className="flex min-h-[46px] shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-ink-800 px-4 py-2 text-[13px] @max-[28rem]:gap-x-1 @max-[28rem]:px-2 @min-[46rem]:flex-nowrap">
      <div className="flex min-w-0 flex-auto items-center gap-x-3 @max-[28rem]:gap-x-1 @max-[46rem]:basis-full">
        {/* Reserve two lines for “Editing privately” even when a wider
            system font wraps it. Switching to Live must not move the map. */}
        <div className="flex w-8 shrink-0 items-center justify-center text-xs @min-[60rem]:min-h-8 @min-[60rem]:w-22 @min-[60rem]:justify-start">
          {live ? (
            <span className="flex items-center gap-1 rounded bg-red-500/15 px-1 py-0.5 font-semibold text-red-200 @min-[60rem]:px-2">
              <Radio size={13} aria-hidden className="@max-[60rem]:hidden" />{" "}
              Live
            </span>
          ) : (
            <span className="text-ink-300" title="Editing privately">
              <EyeOff size={14} aria-hidden className="@min-[60rem]:hidden" />
              <span className="@max-[60rem]:sr-only">Editing privately</span>
            </span>
          )}
        </div>
        <input
          aria-label="Scene name · GM only"
          value={scene.name}
          title={scene.name}
          placeholder="Scene name"
          maxLength={160}
          className="min-w-0 max-w-[22rem] flex-1 truncate @max-[28rem]:text-[15px] rounded-md border border-transparent px-1 py-0.5 font-serif text-[17px] font-bold text-ink-100 placeholder:text-ink-500 hover:border-ink-700 focus:border-ember-400 focus:outline-none"
          onBlur={editor.endBurst}
          onChange={(event) => patch({ name: event.target.value }, "name")}
        />
        {workspace && <WorkspaceTabs workspace={workspace} />}
        <div className="flex shrink-0 items-center gap-1 @max-[28rem]:gap-0">
          {/* On the smallest screens the Save icon shows the state. */}
          <span
            role="status"
            title={
              offline
                ? "Keep this draft open. Saving and preview will return after reconnection."
                : undefined
            }
            className={
              "mr-1 w-18 text-right text-xs whitespace-nowrap @max-[23rem]:sr-only " +
              (offline || conflict ? "text-amber-300" : "text-ink-300")
            }
          >
            {saveStatus(editor)}
          </span>
          <button
            type="button"
            className={icon + " p-1"}
            disabled={!editor.past.length}
            aria-label="Undo"
            title="Undo · Ctrl+Z"
            onClick={editor.undo}
          >
            <Undo2 size={16} />
          </button>
          <button
            type="button"
            className={icon + " p-1"}
            disabled={!editor.future.length}
            aria-label="Redo"
            title="Redo · Ctrl+Y"
            onClick={editor.redo}
          >
            <Redo2 size={16} />
          </button>
          <button
            type="button"
            aria-label={action}
            title={
              conflict
                ? action
                : offline
                  ? "Reconnect to save this draft"
                  : "Save scene · Ctrl+S"
            }
            disabled={!conflict && !canSave}
            className="ml-1 flex h-[26px] w-20 shrink-0 items-center justify-center rounded-[7px] bg-ember-500 text-xs font-semibold text-ink-900 hover:bg-ember-400 disabled:cursor-not-allowed disabled:bg-transparent disabled:text-ink-500 @max-[64rem]:w-7"
            onClick={conflict ? resolveConflict : () => void editor.save()}
          >
            <ActionIcon
              size={15}
              aria-hidden
              className="hidden @max-[64rem]:block"
            />
            <span className="@max-[64rem]:hidden">
              {conflict ? "Resolve" : "Save scene"}
            </span>
          </button>
          <SceneMenu
            label="Scene options"
            className={icon + " p-1"}
            trigger={<MoreHorizontal size={17} aria-hidden />}
          >
            {options}
          </SceneMenu>
        </div>
      </div>
      <SafetyGroup />
    </header>
  );
}
