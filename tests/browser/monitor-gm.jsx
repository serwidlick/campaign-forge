// A joined GM with a real browser connection to the temporary Rust table.
import "@/index.css";
import { createRoot } from "react-dom/client";
import { NowPlaying } from "@/features/table/NowPlaying";
import { createScreenController } from "@/features/table/screen-controller";
import { setRemoteGm, table } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";

setRemoteGm(true);
// The GM's own copy of a map needs the open campaign, as in the app.
void useCampaignStore.getState().restore();
const controller = createScreenController(table.screen, async () => true);
createRoot(document.getElementById("board")).render(
  <NowPlaying controller={controller} />,
);
void controller.poll();
setInterval(() => void controller.poll(), 500);
