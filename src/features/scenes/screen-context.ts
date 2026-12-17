import { createContext } from "react";
import { createScreenController } from "@/features/table/screen-controller";
import { table } from "@/lib/tauri";
import { flushCampaignSaves } from "@/stores/campaign-store";

export function makeScreenController() {
  return createScreenController(table.screen, () => {
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return flushCampaignSaves();
  });
}

export const SceneScreens = createContext<{
  controller: ReturnType<typeof makeScreenController>;
  hosting: boolean;
  offline?: boolean;
  connect: () => void;
  openSource?: (id: string) => void;
} | null>(null);
