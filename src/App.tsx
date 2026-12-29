import { useEffect, useState } from "react";

import { deferredPanel } from "@/components/deferred-panel";
import { CaptureBar } from "@/features/capture/CaptureBar";
import { WelcomeScreen } from "@/features/campaign/WelcomeScreen";
import { InstalledScreen } from "@/features/table/InstalledScreen";
import { PlayerWelcomeScreen } from "@/features/table/PlayerWelcomeScreen";
import { PresenceBar } from "@/features/table/PresenceBar";
import type { ScreenTable } from "@/features/table/ScreenLobby";
import { PauseNotice } from "@/features/safety/PauseNotice";
import { TvWelcomeScreen } from "@/features/table/TvWelcomeScreen";
import { WebJoinScreen } from "@/features/table/WebJoinScreen";
import { UpdateBanner } from "@/features/updates/UpdateBanner";
import { inTauri, isMobile, isTv } from "@/lib/platform";
import { storage } from "@/lib/tauri";
import { usePhone } from "@/lib/use-phone";
import { handleWindowClose } from "@/lib/window-close";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCampaignStore } from "@/stores/campaign-store";
import { useCaptureStore } from "@/stores/capture-store";
import { useTableStore } from "@/stores/table-store";

const BibleScreen = deferredPanel(() =>
  import("@/features/bible/BibleScreen").then((m) => m.BibleScreen),
);
const RemoteGmScreen = deferredPanel(() =>
  import("@/features/table/RemoteGmScreen").then((m) => m.RemoteGmScreen),
);
const TableScreen = deferredPanel(() =>
  import("@/features/table/TableScreen").then((m) => m.TableScreen),
);
// The mobile app on a phone. Nothing else loads these.
const MobileTable = deferredPanel(() =>
  import("@/features/mobile/MobileTable").then((m) => m.MobileTable),
);
const MobileJoin = deferredPanel(() =>
  import("@/features/mobile/MobileJoin").then((m) => m.MobileJoin),
);

export default function App() {
  const campaign = useCampaignStore((s) => s.campaign);
  const restore = useCampaignStore((s) => s.restore);
  const session = useTableStore((s) => s.session);
  const seat = useTableStore((s) => s.seat);
  const restoreTable = useTableStore((s) => s.restore);
  // These draw under the system bars and keep clear of them by themselves.
  const phone = usePhone() && !session?.gm;
  // True for the screen lobby; a table when one was already chosen (on a TV).
  const [asScreen, setAsScreen] = useState<ScreenTable | boolean>(false);

  // On a hot reload the Rust side may still have a campaign open or a table
  // joined; pick them up. The table first: a GM's device shows the hosted
  // campaign, not whatever this machine has open.
  useEffect(() => {
    // The /gm page has no campaign of its own, and its join screen takes up
    // the stored seat. Doing it here as well would race that screen's join.
    if (!inTauri && !isMobile) return;
    void restoreTable().then(() => {
      // The phone app has no campaign of its own to pick up.
      if (!isMobile && !useTableStore.getState().session?.gm) void restore();
    });
  }, [restore, restoreTable]);

  useEffect(() => {
    if (!inTauri || isMobile) return;
    const unlisten = getCurrentWindow().onCloseRequested(handleWindowClose);
    return () => void unlisten.then((stop) => stop());
  }, []);

  // Edits to the campaign folder made elsewhere: a sync client (OneDrive,
  // Google Drive...), another program, a player at the table, or, for a GM
  // at someone's table, anything that changed on the hosting machine.
  useEffect(() => {
    const unlisten = storage.onFilesChanged((changes) => {
      useCaptureStore.getState().filesChanged(changes);
      void useCampaignStore.getState().applyDiskChanges(changes);
    });
    return () => void unlisten.then((stop) => stop());
  }, []);

  // A display has no seat, presence indicators or update banners.
  if (asScreen) {
    if (!session && !campaign)
      return (
        <InstalledScreen
          table={asScreen === true ? undefined : asScreen}
          onExit={() => setAsScreen(false)}
        />
      );
    // A slow restore took over. Don't reopen the TV when that campaign closes.
    setAsScreen(false);
  }

  const joinScreen = () => setAsScreen(true);
  let screen;
  // The phone app only has the player view; the host never makes it a GM.
  if (session?.gm && !isMobile) {
    screen = <RemoteGmScreen />;
  } else if (session) {
    // A new seat for somebody else starts afresh; a restarted host does not.
    screen = phone ? <MobileTable key={seat} /> : <TableScreen key={seat} />;
  } else if (isTv) {
    screen = (
      <TvWelcomeScreen onShowTable={setAsScreen} onEnterAddress={joinScreen} />
    );
  } else if (isMobile) {
    screen = phone ? (
      <MobileJoin onJoinScreen={joinScreen} />
    ) : (
      <PlayerWelcomeScreen onJoinScreen={joinScreen} />
    );
  } else if (campaign) {
    screen = <BibleScreen />;
  } else if (inTauri) {
    screen = <WelcomeScreen onJoinScreen={joinScreen} />;
  } else {
    // A browser on the host's /gm page has no local campaigns or display mode.
    screen = <WebJoinScreen />;
  }

  return (
    <PresenceBar>
      <div
        className={`flex h-full flex-col ${isMobile && !phone ? "mobile-safe-area" : ""}`}
      >
        {!isMobile && <UpdateBanner />}
        <div className="min-h-0 flex-1">{screen}</div>
        <CaptureBar />
      </div>
      <PauseNotice />
    </PresenceBar>
  );
}
