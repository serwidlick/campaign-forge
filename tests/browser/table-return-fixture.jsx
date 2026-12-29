import React from "react";
import "@/index.css";
import { createRoot } from "react-dom/client";
import { ResumeTable } from "@/features/table/ResumeTable";
import { useCampaignStore } from "@/stores/campaign-store";
import { useTableStore } from "@/stores/table-store";

// The GM's offer to resume, with the host's answer left to the test.
useCampaignStore.setState({ campaign: { id: "salt", name: "The Salt Road" } });
useTableStore.setState({
  findGoneTable: async () => {},
  gone: {
    startedAt: new Date().toISOString(),
    lastSeen: new Date().toISOString(),
  },
  resumeHosting: async () => {
    if (window.fails) {
      useTableStore.setState({ error: "no free port" });
      return false;
    }
    useTableStore.setState({ gone: null });
    return true;
  },
  forgetGoneTable: async () => useTableStore.setState({ gone: null }),
});
window.offerAgain = (gone) => useTableStore.setState({ gone, error: null });
createRoot(document.getElementById("board")).render(
  <div className="flex h-full flex-col bg-ink-950 text-ink-100">
    <ResumeTable onResumed={() => (window.resumed = true)} />
    <main className="flex-1" />
  </div>,
);
