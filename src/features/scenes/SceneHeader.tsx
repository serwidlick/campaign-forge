import { MoreHorizontal, Radio, Redo2, Save, Undo2 } from "lucide-react";
import { useContext, type KeyboardEvent, type ReactNode } from "react";
import { NowPlaying } from "@/features/table/NowPlaying";
import { BlankControl, EmergencyStop } from "./EmergencyBlank";
import { SceneMenu } from "./SceneMenu";
import { SceneScreens } from "./screen-context";
import { icon } from "./scene-style";
import type { useScenes } from "./use-scenes";

type Editor = ReturnType<typeof useScenes>;

export interface Workspace {
  audio: boolean;
  panelId: string;
  change: (audio: boolean) => void;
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
  const { audio, change, panelId, disabled, audioUnavailable } = workspace;
  function navigate(event: KeyboardEvent<HTMLButtonElement>) {
    let next: boolean;
    switch (event.key) {
      case "Home":
        next = false;
        break;
      case "End":
        next = true;
        break;
      case "ArrowLeft":
      case "ArrowRight":
        next = !audio;
        break;
      default:
        return;
    }
    event.preventDefault();
    if (next && audioUnavailable) return;
    const tabs = event.currentTarget.parentElement?.querySelectorAll("button");
    tabs?.[Number(next)]?.focus();
    change(next);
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
      {(["Scene", "Audio"] as const).map((label) => {
        const sound = label === "Audio";
        return (
          <button
            type="button"
            role="tab"
            key={label}
            aria-selected={!obscured && audio === sound}
            aria-controls={panelId}
            tabIndex={audio === sound ? 0 : -1}
            disabled={disabled || (sound && !!audioUnavailable)}
            title={sound ? audioUnavailable : undefined}
            className="rounded-[5px] px-3 py-1 text-[13px] text-ink-300 hover:text-ink-100 disabled:cursor-not-allowed disabled:opacity-40 aria-selected:bg-ember-500/15 aria-selected:font-semibold aria-selected:text-ember-300"
            onKeyDown={navigate}
            onClick={() => change(sound)}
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
  compact,
  workspace,
  canSave,
  options,
}: {
  editor: Editor;
  live: boolean;
  compact: boolean;
  workspace?: Workspace;
  canSave: boolean;
  /** The scene options menu's items. */
  options: ReactNode;
}) {
  const { scene, patch, pending } = editor;
  return (
    <header className="flex min-h-[46px] shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-ink-800 px-4 py-2 text-[13px] @max-[28rem]:gap-x-1 @max-[28rem]:px-2 @min-[23rem]:@max-[28rem]:flex-nowrap @min-[46rem]:flex-nowrap">
      {/* A narrow inspector keeps the safety controls and hides the rest. */}
      <div
        className={
          (compact ? "@max-[56rem]:hidden " : "") +
          "flex min-w-0 flex-auto items-center gap-x-3 @max-[28rem]:gap-x-1 @max-[23rem]:basis-full @min-[28rem]:@max-[46rem]:basis-full"
        }
      >
        {live ? (
          <span className="flex shrink-0 items-center gap-1 rounded bg-red-500/15 px-2 py-0.5 text-xs font-semibold text-red-200 @max-[28rem]:px-1">
            <Radio size={13} aria-hidden className="@max-[28rem]:hidden" /> Live
          </span>
        ) : (
          <span className="shrink-0 text-xs text-ink-300 @max-[60rem]:sr-only">
            Editing privately
          </span>
        )}
        <input
          aria-label="Scene name · GM only"
          value={scene.name}
          placeholder="Scene name"
          maxLength={160}
          className="min-w-0 max-w-[22rem] flex-1 truncate @max-[28rem]:text-[15px] rounded-md border border-transparent px-1 py-0.5 font-serif text-[17px] font-bold text-ink-100 placeholder:text-ink-500 hover:border-ink-700 focus:border-ember-400 focus:outline-none"
          onBlur={editor.endBurst}
          onChange={(event) => patch({ name: event.target.value }, "name")}
        />
        {workspace && <WorkspaceTabs workspace={workspace} />}
        <div className="flex shrink-0 items-center gap-1 @max-[28rem]:gap-0">
          {/* On a phone Save scene's own state stands in for the word. */}
          <span
            role="status"
            className="mr-1 text-xs whitespace-nowrap text-ink-300 @max-[28rem]:sr-only"
          >
            {editor.loading
              ? "Loading…"
              : pending
                ? "Saving…"
                : editor.liveOnly
                  ? "Live only"
                  : editor.conflict
                    ? "Conflict"
                    : editor.saved
                      ? "Saved"
                      : editor.dirty
                        ? "Unsaved"
                        : "Private draft"}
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
          {!editor.conflict && (
            <button
              type="button"
              aria-label="Save scene"
              title="Save scene · Ctrl+S"
              disabled={!canSave}
              className="ml-1 h-[26px] shrink-0 rounded-[7px] bg-ember-500 px-2.5 text-xs font-semibold text-ink-900 hover:bg-ember-400 disabled:cursor-not-allowed disabled:bg-transparent disabled:font-normal disabled:text-ink-500 @max-[28rem]:px-1.5"
              onClick={() => void editor.save()}
            >
              <Save
                size={15}
                aria-hidden
                className="hidden @max-[28rem]:block"
              />
              <span className="@max-[28rem]:hidden">Save scene</span>
            </button>
          )}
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
