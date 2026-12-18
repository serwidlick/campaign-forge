import { memo } from "react";
import { useCampaignStore } from "@/stores/campaign-store";
import {
  type createLayerReader,
  frameSize,
  type TurnBoard,
  useLayer,
} from "./editor-layers";
import { InspectorSection } from "./InspectorSection";
import type { Scene, SceneItem, Source } from "./model";
import { frames } from "./placement";
import { turnGrid } from "./turn-board";

const layouts = [
  ["side", "Side panel"],
  ["strip", "Bottom strip"],
  ["card", "Card"],
  ["full", "Full frame"],
] as const;

const EncounterControls = memo(function EncounterControls({
  id,
  board,
  checking,
}: {
  id: string;
  board?: TurnBoard;
  checking: boolean;
}) {
  const encounter = useCampaignStore((s) =>
    s.elements.find((e) => e.id === id && e.type === "encounter"),
  );
  if (!encounter) return null;

  const running = encounter.status === "running";
  const done = encounter.status === "done";
  const round =
    running && typeof encounter.round === "number"
      ? "Round " + encounter.round
      : done
        ? "Finished"
        : "Planned";
  const current =
    board?.current != null ? board.names[board.current] : undefined;
  function turnStatus() {
    if (current) return "Now · " + current;
    if (board) return "No public turn";
    if (checking) return "Checking turn…";
    return "Turn unavailable";
  }
  return (
    <InspectorSection label="Encounter" value={round} initiallyOpen>
      <div className="space-y-1 rounded-md bg-ink-950 px-2.5 py-2">
        <div className="flex items-center justify-between gap-1 text-[11px] tabular-nums text-ink-300">
          <span>{round}</span>
          {board && <span>{board.names.length} public</span>}
        </div>
        {running && (
          <p
            role="status"
            className="truncate font-medium text-ember-300"
            title={current}
          >
            {turnStatus()}
          </p>
        )}
      </div>
      <p className="text-[11px] leading-snug text-ink-400">
        {done
          ? "Reset in Encounters to run again."
          : "Run turns in Now playing or Encounters. Changes affect every TV showing this encounter."}
      </p>
    </InspectorSection>
  );
});

export function ReadingControls({
  item,
  canvas,
  source,
  reader,
}: {
  item: SceneItem;
  canvas: Scene["canvas"];
  source?: Source;
  reader: ReturnType<typeof createLayerReader>;
}) {
  const campaign = useCampaignStore((s) => s.campaign?.id);
  const turns = item.kind === "initiative";
  const { layer } = useLayer(
    reader,
    campaign,
    turns ? "initiative" : "handout",
    source,
  );
  const page = layer && "text" in layer ? layer : undefined;
  const board = layer && "board" in layer ? layer.board : undefined;
  // Keep the full public count in the encounter controls. Measure the
  // canvas projection, which may have shorter names or only a heading.
  const { layer: compact } = useLayer(
    reader,
    campaign,
    "initiative",
    turns && item.compact && !item.hidden ? source : undefined,
    item.annotations,
    true,
  );
  const shown = item.compact ? compact : layer;
  const size = frameSize(canvas, item.rect);
  const grid =
    shown && "board" in shown && shown.board.names.length
      ? turnGrid(shown.board, size.width, size.height)
      : undefined;
  return (
    <>
      {turns && source?.available && !item.hidden && (
        <EncounterControls id={source.id} board={board} checking={!layer} />
      )}
      {item.kind === "handout" && page && (
        <InspectorSection
          label="Public text"
          value={page.wholeBody ? "Whole page" : "Players know"}
        >
          <p className="max-h-36 overflow-auto whitespace-pre-wrap break-words rounded-md bg-ink-950 p-2 text-ink-200">
            {page.text}
          </p>
          <p className="text-ink-400">
            For a long handout, show this layer on its own and preview as pages.
          </p>
        </InspectorSection>
      )}
      {grid && grid.size < 24 && (
        <p className="text-amber-300">
          Small on TV. Enlarge the frame or shorten display names.
        </p>
      )}
    </>
  );
}

/** The frame presets: a selected item's first choice after its source. */
export function LayoutChoice({
  item,
  change,
}: {
  item: SceneItem;
  change: (patch: Partial<SceneItem>) => void;
}) {
  const preset = layouts.find(([key]) =>
    frames[key].every((n, i) => n === item.rect[i]),
  );
  return (
    <div
      role="group"
      aria-label="Layout"
      className="grid grid-cols-2 gap-1.5 text-[13px]"
    >
      {layouts.map(([key, label]) => (
        <button
          type="button"
          key={key}
          className="min-w-0 truncate rounded-[7px] border border-ink-700 px-1 py-1.5 text-ink-200 hover:bg-ink-800 aria-pressed:border-ember-400 aria-pressed:text-ember-300"
          aria-pressed={key === preset?.[0]}
          title={label}
          onClick={() => {
            if (key !== preset?.[0]) change({ rect: [...frames[key]] });
          }}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
