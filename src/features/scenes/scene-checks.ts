import { createContext, useEffect, useMemo, useState } from "react";
import { frameSize, projectionRetryDelay } from "./editor-layers";
import { errorMessage, sceneCommand } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";
import { newScene, type FrameStyle, type Scene, type SceneItem } from "./model";

export type LayerIssue = { itemId: string; code: string; message: string };
export type CheckedLayout = {
  itemId: string;
  align?: FrameStyle["align"];
  cellPx?: number;
  wholeBody?: boolean;
};
type Report = { issues: LayerIssue[]; layouts: CheckedLayout[] };
export type CheckState = Report & {
  pending?: boolean;
  problem?: string;
  retry?: () => void;
};
const empty: Report = { issues: [], layouts: [] };
export const SceneChecks = createContext<CheckState>(empty);

export function needsLayout(item: SceneItem) {
  return (
    !item.hidden &&
    ["text", "handout", "battle", "initiative"].includes(item.kind)
  );
}

// Only send the affected layers and their real canvas to the GM command.
// No private notes, track information or scene file mutation is needed.
export async function checkLayers(
  campaignId: string,
  canvas: Scene["canvas"],
  items: SceneItem[],
) {
  const result = await sceneCommand<Report>({
    action: "checkScene",
    campaignId,
    scene: { ...newScene(), canvas, items },
  });
  if (
    !Array.isArray(result?.issues) ||
    !Array.isArray(result.layouts) ||
    !items.every(
      (item) =>
        result.layouts.some((layout) => layout.itemId === item.id) ||
        result.issues.some(
          (issue) => issue.itemId === item.id && issue.message,
        ),
    )
  ) {
    throw Error("Incomplete layer check. Update the host and reopen Scenes.");
  }
  return result;
}

// Panning cannot change a battle grid's scale. Likewise the source and
// annotations determine whether a picture can be used at any crop. Keep
// those checks available throughout a camera gesture.
function layoutInput(item: SceneItem) {
  if (item.kind === "battle" && item.view)
    return { ...item, view: { ...item.view, center: [0.5, 0.5] } };
  if (!needsLayout(item)) return { ...item, rect: [0, 0, 1, 1], view: null };
  return item;
}

type Entry = { key: string; report: Report };
type Result = {
  scope: object;
  entries: Entry[];
  failed?: { request: object; message: string };
};

export function useSceneChecks(
  scene: Scene,
  supported: boolean | undefined,
  offline: boolean,
  origin: Scene | null,
  audience: string,
  artVersion: number,
): CheckState {
  const campaign = useCampaignStore((s) => s.campaign?.id);
  const elements = useCampaignStore((s) => s.elements);
  const [result, setResult] = useState<Result>();
  const [attempt, retry] = useState(0);
  const scope = useMemo(
    () => ({
      campaign,
      elements,
      origin,
      audience,
      artVersion,
      offline,
      supported,
      attempt,
      id: scene.id,
    }),
    [
      campaign,
      elements,
      origin,
      audience,
      artVersion,
      offline,
      supported,
      attempt,
      scene.id,
    ],
  );
  // Private pictures already have an approved editor projection. Live
  // changes, including Undo, also need a source check before publication.
  const key = JSON.stringify([
    scene.canvas,
    scene.items
      .filter((i) => !i.hidden && (origin || needsLayout(i)))
      .map(layoutInput),
  ]);
  const request = useMemo(() => {
    const [canvas, items] = JSON.parse(key) as [Scene["canvas"], SceneItem[]];
    return {
      scope,
      canvas,
      rows: items.map((item) => ({
        item,
        // Translation can reuse the fitted result if both rounded edges
        // still produce the same tile size. The host receives the real rect.
        key: JSON.stringify([
          canvas,
          { ...item, rect: frameSize(canvas, item.rect, 0) },
        ]),
      })),
    };
  }, [scope, key]);
  const entries = result?.scope === scope ? result.entries : [];
  const missing = request.rows.some(
    (row) => !entries.some((e) => e.key === row.key),
  );
  const failure =
    result?.failed?.request === request ? result.failed.message : undefined;
  useEffect(() => {
    if (!missing || failure || offline || !supported || !campaign) return;
    let active = true;
    const cached = result?.scope === scope ? result.entries : [];
    const rows = request.rows.filter(
      (row) => !cached.some((e) => e.key === row.key),
    );
    let timer = window.setTimeout(() => void run(0), 45);
    async function run(retry: number) {
      try {
        const report = await checkLayers(
          campaign!,
          request.canvas,
          rows.map((r) => r.item),
        );
        if (!active) return;
        const next = request.rows.map(
          ({ key, item }) =>
            cached.find((e) => e.key === key) ?? {
              key,
              report: {
                issues: report.issues.filter((i) => i.itemId === item.id),
                layouts: report.layouts.filter((i) => i.itemId === item.id),
              },
            },
        );
        setResult({ scope, entries: next });
      } catch (error) {
        if (!active) return;
        const message = errorMessage(error);
        // A live draft can outlast both render slots being busy. Back off
        // until this check is superseded or the host has capacity again.
        const delay = projectionRetryDelay(
          message,
          retry,
          scope.origin ? Infinity : 3,
        );
        if (delay) timer = window.setTimeout(() => void run(retry + 1), delay);
        else
          setResult({ scope, entries: cached, failed: { request, message } });
      }
    }
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [request, scope, result, campaign, missing, failure, offline, supported]);

  if (!request.rows.length) return empty;
  const reports = request.rows.flatMap(
    (row) => entries.find((e) => e.key === row.key)?.report ?? [],
  );
  const problem = offline
    ? "Reconnect to check visible layers."
    : supported === false
      ? "Update the host and reopen Scenes to check these layers."
      : failure;
  return {
    issues: reports.flatMap((r) => r.issues),
    layouts: reports.flatMap((r) => r.layouts),
    pending: missing && !problem,
    problem,
    retry: failure ? () => retry((n) => n + 1) : undefined,
  };
}
