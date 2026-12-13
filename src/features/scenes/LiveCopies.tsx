import { useStore } from "zustand";
import { Button } from "@/components/Button";
import type { createScreenController } from "@/features/table/screen-controller";
import { sceneCommand } from "@/lib/tauri";
import type { ScreenStatus, ScreenSummary } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";
import { duplicate, type Scene } from "./model";

export function LiveCopies({
  status,
  controller,
  disabled,
  saveCopy,
}: {
  status: ScreenStatus;
  controller: ReturnType<typeof createScreenController>;
  disabled: boolean;
  saveCopy?: (scene: Scene) => Promise<boolean>;
}) {
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const saving = useStore(controller.state, (s) => s.busy === "preserve");
  const saved = useStore(controller.state, (s) => s.preserved);
  const screens = status.screens?.filter((s) => s.phase === "connected") ?? [];
  const targets = screens.filter(
    (s) => !status.target || status.target === s.target,
  );
  // Offer one copy per disappearing layout, including a group replacement.
  const lost = targets.filter(
    (s, i) =>
      s.variant &&
      !targets.slice(0, i).some((t) => t.variant === s.variant) &&
      !screens.some(
        (t) =>
          !targets.includes(t) &&
          t.variant === s.variant &&
          t.display === "showing",
      ),
  );

  async function save(s: ScreenSummary) {
    if (!s.variant || !campaignId) return;
    await controller.preserve(status, s, async (copy) => {
      if (saveCopy) return saveCopy(copy);
      await sceneCommand({
        action: "save",
        campaignId,
        scene: duplicate(copy, copy.order + 1),
      });
      return true;
    });
  }

  return (
    <>
      {lost.map((s) => (
        <div key={s.target} className="text-amber-200">
          {s.variant && saved.includes(s.variant) ? (
            <span role="status" className="text-green-300">
              A copy of “{s.title}” was saved to Scenes this session.
            </span>
          ) : (
            <>
              Replacing Screen {s.target} will remove the last live copy of “
              {s.title}”.
            </>
          )}
          <Button
            size="sm"
            variant="ghost"
            disabled={disabled || saving || s.display !== "showing"}
            onClick={() => void save(s)}
          >
            {s.variant && saved.includes(s.variant)
              ? "Save another copy"
              : "Save as new scene"}
          </Button>
        </div>
      ))}
      {saving && <span role="status">Saving live copy…</span>}
    </>
  );
}
