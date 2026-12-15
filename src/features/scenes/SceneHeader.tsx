import { AudioLines, Layers, Radio, Redo2, Save, Undo2 } from "lucide-react";
import type { KeyboardEvent } from "react";
import { Button } from "@/components/Button";
import { choice, icon, title } from "./scene-style";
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
}: {
  workspace: Workspace;
  mobile?: boolean;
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
        "shrink-0 items-center rounded-lg border border-ink-700 bg-ink-950 p-0.5 " +
        (mobile ? "flex" : "hidden @min-[56rem]:flex")
      }
    >
      {(["Scene", "Audio"] as const).map((label) => {
        const sound = label === "Audio";
        const Icon = sound ? AudioLines : Layers;
        return (
          <button
            type="button"
            role="tab"
            key={label}
            aria-selected={audio === sound}
            aria-controls={panelId}
            tabIndex={audio === sound ? 0 : -1}
            disabled={disabled || (sound && !!audioUnavailable)}
            title={sound ? audioUnavailable : undefined}
            className={
              choice +
              " aria-selected:bg-ember-500/15 aria-selected:text-ember-300"
            }
            onKeyDown={navigate}
            onClick={() => change(sound)}
          >
            <Icon size={14} className="@max-[28rem]:hidden" />
            {label}
          </button>
        );
      })}
    </div>
  );
}

export function SceneHeader({
  editor,
  live,
  running,
  compact,
  workspace,
  canSave,
}: {
  editor: Editor;
  live: boolean;
  running: boolean;
  compact: boolean;
  workspace?: Workspace;
  canSave: boolean;
}) {
  const { scene, patch, pending } = editor;
  return (
    <div
      className={
        (compact ? "@max-[56rem]:hidden " : "") +
        "flex shrink-0 flex-wrap items-center gap-2 border-b border-ink-800 bg-ink-900 px-3 py-2 @max-[28rem]:gap-1 @max-[28rem]:px-2"
      }
    >
      <div className="flex w-16 shrink-0 items-center">
        {live ? (
          <span className="flex items-center gap-1 rounded bg-red-500/15 px-2 py-1 text-xs font-semibold text-red-200">
            <Radio size={14} /> Live
          </span>
        ) : (
          <span className={title + (running ? " text-ember-300!" : "")}>
            {running ? "Staged" : "Prepare"}
          </span>
        )}
      </div>
      <input
        aria-label="Scene name · GM only"
        value={scene.name}
        placeholder="Scene name"
        maxLength={160}
        className="min-w-16 flex-1 rounded-md border border-transparent px-2 py-1 font-serif font-semibold hover:border-ink-700 focus:border-ember-400 focus:outline-none"
        onBlur={editor.endBurst}
        onChange={(event) => patch({ name: event.target.value }, "name")}
      />
      {workspace && <WorkspaceTabs workspace={workspace} />}
      <span
        role="status"
        className="w-17 shrink-0 text-right text-[11px] whitespace-nowrap text-ink-300 @max-[22rem]:sr-only"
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
        className={icon}
        disabled={!editor.past.length}
        aria-label="Undo"
        title="Undo"
        onClick={editor.undo}
      >
        <Undo2 size={15} />
      </button>
      <button
        className={icon}
        disabled={!editor.future.length}
        aria-label="Redo"
        title="Redo"
        onClick={editor.redo}
      >
        <Redo2 size={15} />
      </button>
      {!editor.conflict && (
        <Button
          size="sm"
          aria-label="Save scene"
          title="Save scene (Ctrl/Cmd+S)"
          disabled={!canSave}
          onClick={() => void editor.save()}
        >
          <Save size={14} />
          <span className="@max-[24rem]:hidden">
            Save<span className="@max-[28rem]:hidden"> scene</span>
          </span>
        </Button>
      )}
    </div>
  );
}
