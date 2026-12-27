import React from "react";
import "@/index.css";
import { createRoot } from "react-dom/client";
import { UpdateBanner } from "@/features/updates/UpdateBanner";
import { VersionLine } from "@/features/updates/VersionLine";
import { useUpdateStore } from "@/features/updates/updater";

// The update strip and the welcome screen's version line, with no updater.
window.offer = (version, body) =>
  useUpdateStore.setState({
    phase: "available",
    update: { version, body },
    dismissed: false,
  });

createRoot(document.getElementById("board")).render(
  <div className="flex h-full flex-col bg-ink-950 text-ink-100">
    <UpdateBanner />
    <main className="flex-1" />
    <footer className="p-6 text-xs text-ink-400">
      <VersionLine />
    </footer>
  </div>,
);
