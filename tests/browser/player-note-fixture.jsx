import React from "react";
import "@/index.css";
import { createRoot } from "react-dom/client";
import { MobileTable } from "@/features/mobile/MobileTable";
import { TableScreen } from "@/features/table/TableScreen";
import { table } from "@/lib/tauri";
import { usePhone } from "@/lib/use-phone";
import { useTableStore } from "@/stores/table-store";

// The joined player's window and its store. The test is the host.
function Player() {
  const session = useTableStore((s) => s.session);
  const phone = usePhone();
  // As App.tsx has it.
  if (!session) return null;
  return phone ? <MobileTable /> : <TableScreen />;
}
table.join = async (address, name) => ({
  address,
  playerName: name,
  playerId: "tam",
  gm: false,
  info: { name: "The Salt Road", version: 1, players: [] },
});
table.leave = async () => {};
table.discoverStop = async () => {};
table.nextEvent = () => window.hostNext();
table.fetchElement = () => window.hostRead();
table.updateNote = (_id, input) => window.hostSave(input);

void useTableStore.getState().join("host", "Tam");
createRoot(document.getElementById("board")).render(
  <div className="flex min-h-0 flex-1 flex-col bg-ink-950 text-ink-100">
    <div className="min-h-0 flex-1">
      <Player />
    </div>
  </div>,
);
