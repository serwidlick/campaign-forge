import {
  ArrowRight,
  FileImage,
  Film,
  ImagePlus,
  Lock,
  Radio,
  Search,
} from "lucide-react";
import { lazy, Suspense, useState } from "react";

import { Button } from "@/components/Button";

import { useCampaignStore } from "@/stores/campaign-store";
import { useLayer, type createLayerReader } from "./editor-layers";
import { SceneDialog } from "./SceneDialog";
import { SourceReadiness } from "./EncounterReadiness";
import { LayerIcon } from "./SceneLayers";
import {
  labels,
  isWidget,
  maxItems,
  placeholderAction,
  searchByName,
  type Kind,
  type SceneItem,
  type Source,
  type Sources,
} from "./model";
import { emptySlot } from "./placement";
import { choice, field, title } from "./scene-style";

const PdfPagePicker = lazy(async () => ({
  default: (await import("./PdfPagePicker")).PdfPagePicker,
}));

const sourceInfo = {
  map: {
    heading: "Maps",
    hint: "Choose a map with artwork. Only shared details appear. Fogged maps need a published reveal for everyone.",
  },
  image: {
    heading: "Pictures",
    hint: "Use a picture from your screen library or import a new one.",
  },
  portrait: {
    heading: "Portraits",
    hint: "A portrait shows the artwork only. The page can stay private.",
  },
  handout: {
    heading: "Campaign pages",
    hint: "The TV shows the page title and Players know section, even for private pages. Without that section, review the entire body before showing it.",
  },
  initiative: {
    heading: "Encounters",
    hint: (
      <>
        In <strong>Encounters → Turn order</strong>, tick{" "}
        <strong>Show on screen</strong> for each name. Optional display names
        only affect TVs. The encounter and linked pages can stay private.
      </>
    ),
  },
  battle: {
    heading: "Encounters with a battle map",
    hint: (
      <>
        In <strong>Encounters → Battle map</strong>, choose a map with a grid
        without fog and place the tokens. A token shows a letter only for names
        ticked <strong>Show on screen</strong>.
      </>
    ),
  },
};

export function ItemPicker({
  keepFraming,
  setKeepFraming,
  sceneChecks,
  reader,
  item,
  sources,
  choose,
  close,
  pictures,
  problem,
  live,
  video,
  videoReason,
  full,
  pdf,
}: {
  pdf?: { campaignId: string; refresh: () => Promise<void> };
  problem?: string;
  live?: boolean;
  item?: SceneItem;
  sources: Sources;
  reader: ReturnType<typeof createLayerReader>;
  choose: (kind: Kind, id?: string, text?: string) => void;
  keepFraming: boolean;
  setKeepFraming: (keep: boolean) => void;
  close: () => void;
  pictures: () => void;
  video?: () => void;
  videoReason?: string;
  sceneChecks?: boolean;
  full?: boolean;
}) {
  const [kind, setKind] = useState<Kind | "pdf">(item?.kind ?? "map");
  const [caption, setCaption] = useState("");
  const pickerTitle = item
    ? (placeholderAction(item) ?? "Swap item")
    : "Add item";
  const videoOnly = full && !item;
  const slot = item && emptySlot(item);
  const broadcasting = live && !item?.hidden;
  return (
    <SceneDialog title={pickerTitle} close={close}>
      {problem && (
        <p role="alert" className="text-amber-200">
          {problem}
        </p>
      )}
      {broadcasting && (
        <p className="flex items-center gap-2 text-xs text-red-200">
          <Radio size={14} className="shrink-0" />
          {kind === "text"
            ? "Choosing Add sends this caption live."
            : "Selecting a source updates the live scene."}
        </p>
      )}
      <div className="flex flex-col gap-3 sm:flex-row">
        {!slot && (
          <div
            role="group"
            aria-label="Item type"
            className="grid grid-cols-3 gap-1 sm:flex sm:w-36 sm:shrink-0 sm:flex-col"
          >
            {!videoOnly &&
              (Object.keys(labels) as Kind[]).map((type) => {
                return (
                  <button
                    type="button"
                    className={
                      choice + " min-h-9 px-1! sm:justify-start sm:px-2!"
                    }
                    key={type}
                    aria-pressed={kind === type}
                    onClick={() => setKind(type)}
                  >
                    <LayerIcon kind={type} />
                    {labels[type]}
                  </button>
                );
              })}
            {!videoOnly && (
              <button
                type="button"
                className={choice + " min-h-9 sm:justify-start"}
                aria-pressed={kind === "pdf"}
                onClick={() => setKind("pdf")}
              >
                <FileImage size={15} /> PDF page
              </button>
            )}
            {!video && !item && videoReason && (
              <p className="col-span-full px-1.5 pt-1 text-[11px] leading-4 text-ink-400">
                {videoReason}
              </p>
            )}
            {video && !item && (
              <button
                className={
                  choice +
                  " col-span-full min-h-9 border border-ink-700 sm:mt-1 sm:justify-start"
                }
                type="button"
                onClick={video}
              >
                <Film size={15} />
                Video
                <ArrowRight className="sm:ml-auto" size={13} />
              </button>
            )}
          </div>
        )}
        {videoOnly ? (
          <p className="text-sm text-ink-300">
            All {maxItems} foreground layers are in use. You can still add
            videos behind them.
          </p>
        ) : (
          <div className="flex min-h-72 min-w-0 flex-1 flex-col gap-2">
            {kind === "pdf" ? (
              pdf && !live ? (
                <Suspense fallback={<p role="status">Opening PDF reader…</p>}>
                  <PdfPagePicker {...pdf} onAdd={(id) => choose("image", id)} />
                </Suspense>
              ) : (
                <p className="text-sm text-ink-300">
                  Import a PDF page on the campaign computer outside Edit live.
                </p>
              )
            ) : isWidget(kind) ? (
              <div className="my-auto space-y-3 rounded-lg border border-ink-700 bg-ink-900 p-4">
                <h3 className="flex items-center gap-2 font-medium text-ink-100">
                  <LayerIcon kind={kind} />
                  {labels[kind]}
                </h3>
                <p className="text-sm leading-6 text-ink-300">
                  {
                    {
                      progress:
                        "Set a public label and target. Advance or reset the counter from the inspector during play.",
                      countdown:
                        "Save a timer above the scene. Set its duration here, then start, pause or reset it in Now playing.",
                      date: "Show today in your campaign calendar or count days to an event. Choose the event in the inspector.",
                      dice: "Roll privately in the inspector. Only the dice and total you explicitly choose will appear in the scene.",
                    }[kind]
                  }
                </p>
                <Button onClick={() => choose(kind)}>
                  {broadcasting ? "Add live" : "Add"}
                </Button>
              </div>
            ) : kind === "text" ? (
              <>
                <label className="flex flex-1 flex-col gap-2">
                  <span className={title}>New caption</span>
                  <textarea
                    data-scene-focus
                    aria-label="New caption"
                    className={field + " flex-1"}
                    rows={4}
                    maxLength={4096}
                    value={caption}
                    placeholder="Write what the players will see"
                    onChange={(e) => setCaption(e.target.value)}
                  />
                </label>
                <p className="text-xs text-ink-300">
                  Use plain text without links or file paths.
                </p>
                <div className="flex items-center justify-end gap-2">
                  <Button variant="ghost" onClick={close}>
                    Cancel
                  </Button>
                  <Button
                    onClick={() => choose("text", undefined, caption)}
                    disabled={!caption.trim()}
                  >
                    Add
                  </Button>
                </div>
              </>
            ) : (
              <SourcePicker
                sceneChecks={sceneChecks}
                key={kind}
                reader={reader}
                kind={kind}
                entries={sources[kind]}
                currentId={item?.kind === kind ? item.sourceId : undefined}
                broadcasting={broadcasting}
                pictures={pictures}
                keepFraming={keepFraming}
                setKeepFraming={setKeepFraming}
                select={(id) => choose(kind, id)}
              />
            )}
          </div>
        )}
      </div>
    </SceneDialog>
  );
}

function PicturePreview({
  reader,
  kind,
  source,
}: {
  reader: ReturnType<typeof createLayerReader>;
  kind: "portrait" | "image";
  source: Source;
}) {
  const campaign = useCampaignStore((s) => s.campaign?.id);
  // Share the approved projection with the canvas. Only the focused choice
  // is read, so opening a long list never fetches the whole library.
  const { layer } = useLayer(reader, campaign, kind, source);
  return layer && "src" in layer ? (
    <img
      className="size-14 shrink-0 rounded bg-ink-950 object-contain"
      src={layer.src}
      alt={source.name}
    />
  ) : (
    <span className="grid size-14 shrink-0 place-items-center rounded bg-ink-950 text-center text-[11px]">
      {layer ? "No preview" : "Loading…"}
    </span>
  );
}

function SourcePicker({
  keepFraming,
  setKeepFraming,
  sceneChecks,
  reader,
  kind,
  entries,
  currentId,
  broadcasting,
  pictures,
  select,
}: {
  sceneChecks?: boolean;
  kind: keyof Sources;
  reader: ReturnType<typeof createLayerReader>;
  entries: Sources[keyof Sources];
  currentId?: string | null;
  broadcasting?: boolean;
  pictures: () => void;
  select: (id: string) => void;
  keepFraming: boolean;
  setKeepFraming: (keep: boolean) => void;
}) {
  const [search, setSearch] = useState("");
  const [hideUnavailable, setHideUnavailable] = useState(false);
  const [preview, setPreview] = useState(currentId);
  const hasUnavailable = entries.some((source) => !source.available);
  const list = searchByName(
    hideUnavailable ? entries.filter((source) => source.available) : entries,
    search,
  );
  const picture = kind === "image" || kind === "portrait";
  const candidate =
    picture && list.find((source) => source.id === preview && source.available);
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-1">
        <span className={title} aria-live="polite">
          {sourceInfo[kind].heading} · {list.length}
        </span>
        {hasUnavailable && (
          <label className="flex items-center gap-1.5 text-xs text-ink-300">
            <input
              type="checkbox"
              className="accent-ember-400"
              checked={hideUnavailable}
              onChange={(e) => setHideUnavailable(e.target.checked)}
            />
            Hide unavailable
          </label>
        )}
      </div>
      <div className="relative">
        <Search
          size={15}
          className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-ink-400"
        />
        <input
          type="search"
          data-scene-focus
          aria-label="Find a source"
          placeholder="Search by name"
          className={field + " pl-8!"}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>
      <div className="min-h-20 flex-1 basis-0 overflow-auto overscroll-contain rounded-md border border-ink-700">
        {!list.length && (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-2 text-center text-xs text-ink-300">
            <LayerIcon kind={kind} />
            {search.trim()
              ? "No matches"
              : hideUnavailable && hasUnavailable
                ? "No sources available for screens"
                : "No " + sourceInfo[kind].heading.toLowerCase() + " yet"}
          </div>
        )}
        {list.map((source) => {
          const current = currentId === source.id;
          return (
            <button
              key={source.id}
              type="button"
              disabled={broadcasting && !source.available}
              aria-current={current}
              className="flex w-full items-center gap-2 border-b border-ink-800 px-2.5 py-2.5 text-left last:border-0 hover:bg-ink-800 disabled:cursor-not-allowed disabled:opacity-55 aria-[current=true]:bg-ember-500/10"
              onPointerEnter={() => setPreview(source.id)}
              onFocus={() => setPreview(source.id)}
              onClick={() => select(source.id)}
            >
              <LayerIcon kind={kind} />
              <span className="min-w-0 flex-1 truncate" title={source.name}>
                {source.name}
              </span>
              {!source.available && (
                <span className="flex items-center gap-1 text-xs text-amber-300">
                  <Lock size={12} />
                  {kind === "image" ? "Private" : "Protected"}
                </span>
              )}
              {current && (
                <span className="text-xs text-ember-300">Current</span>
              )}
            </button>
          );
        })}
      </div>
      {(kind === "battle" || kind === "initiative") && (
        <SourceReadiness
          kind={kind}
          source={list.find((s) => s.id === preview)}
          supported={sceneChecks}
        />
      )}
      {picture && (
        <div className="flex min-h-14 items-center gap-2 text-xs text-ink-300">
          {candidate && (
            <PicturePreview reader={reader} kind={kind} source={candidate} />
          )}
          <div className="min-w-0 space-y-1">
            <p className="truncate">
              {candidate
                ? candidate.name
                : "Focus an approved picture to preview it."}
            </p>
            {currentId && (
              <label className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  className="accent-ember-400"
                  checked={keepFraming}
                  onChange={(e) => setKeepFraming(e.target.checked)}
                />
                Keep framing
              </label>
            )}
          </div>
        </div>
      )}
      {kind === "image" && (
        <Button
          size="sm"
          variant="ghost"
          className="justify-center border border-ink-700"
          onClick={pictures}
        >
          <ImagePlus size={14} /> Import or review pictures
        </Button>
      )}
      <p className="text-xs text-ink-300">{sourceInfo[kind].hint}</p>
      {hasUnavailable && !hideUnavailable && (
        <p className="text-xs text-amber-300">
          Locked items are for drafts only.
        </p>
      )}
    </>
  );
}
