import React from "react";
import "@/index.css";
import { createRoot } from "react-dom/client";
import { UpdateBanner } from "@/features/updates/UpdateBanner";
import { VersionLine } from "@/features/updates/VersionLine";
import { useUpdateStore } from "@/features/updates/updater";
import { PlayerWelcomeScreen } from "@/features/table/PlayerWelcomeScreen";
import { TvWelcomeScreen } from "@/features/table/TvWelcomeScreen";
import { isMobile, isTv } from "@/lib/platform";
import { installTvNavigation } from "@/lib/tv-navigation";
import { useTableStore } from "@/stores/table-store";

// The update strip and the welcome screen's version line, with no updater.
window.offer = (version, body) =>
  useUpdateStore.setState({
    phase: "available",
    update: { version, body },
    dismissed: false,
  });

// The Android app's first screens, with no table on the network.
useTableStore.setState({ found: [], listenForRooms: () => () => {} });
if (isTv) {
  document.documentElement.dataset.tv = "";
  installTvNavigation();
}
const mobile = (
  <div className="mobile-safe-area h-full bg-ink-950">
    {isTv ? (
      <TvWelcomeScreen onShowTable={() => {}} onEnterAddress={() => {}} />
    ) : (
      <PlayerWelcomeScreen onJoinScreen={() => {}} />
    )}
  </div>
);
const desktop = (
  <div className="flex h-full flex-col bg-ink-950 text-ink-100">
    <UpdateBanner />
    <main className="flex-1" />
    <footer className="p-6 text-xs text-ink-400">
      <VersionLine />
    </footer>
  </div>
);
createRoot(document.getElementById("board")).render(
  isMobile ? mobile : desktop,
);
