import { useState } from "react";
import { createRoot } from "react-dom/client";
import "@/index.css";
import { InstalledScreen } from "@/features/table/InstalledScreen";
import { ScreenControls } from "@/features/table/ScreenControls";
import { TvWelcomeScreen } from "@/features/table/TvWelcomeScreen";
import { table } from "@/lib/tauri";
import { installTvNavigation } from "@/lib/tv-navigation";
import { useTableStore } from "@/stores/table-store";

// Tables on the network, and what their GMs do. The real screens and the real
// receiver page run against these answers. One is unlisted, and one is gone
// but still announced, so it never answers.
const names = {
  harbour: "Night Harbour",
  mill: "Old Mill",
  gone: "Sunken Keep",
};
const gm = (window.gm = { open: [], state: "pending", asks: [], refused: [] });
table.discover = async () =>
  Object.entries(names).map(([id, name], n) => ({
    id,
    name,
    system: "D&D 5e",
    addresses: [`${id}.local:80`],
    endpoints: [`192.168.1.${n + 10}:80`],
    screensOnly: id === "mill",
  }));
table.discoverStop = async () => {};

function reply(data, status = 200) {
  const body = new TextEncoder().encode(JSON.stringify(data));
  const bytes = new Uint8Array(7 + body.length);
  new DataView(bytes.buffer).setUint16(0, status);
  bytes.set(body, 7);
  return bytes.buffer;
}
table.screenRequest = async (address, _endpoints, action, body) => {
  const id = address.split(".")[0];
  if (id === "gone") return new Promise(() => {});
  if (action === "preflight")
    return reply({ playbackRevision: 3, joinable: gm.open.includes(id) });
  if (action === "pair") {
    gm.asks.push({ id, body });
    gm.open = [];
    gm.state = "pending";
    return reply({ token: "tv", phrase: "Amber 0042", target: 1 });
  }
  if (body.leave) return reply({ state: "closed", revision: 9 });
  await new Promise((done) => setTimeout(done, 100));
  if (gm.state === "closed")
    return reply({ state: "closed", revision: 9, reason: gm.reason });
  return reply({ state: gm.state, revision: gm.state === "pending" ? 1 : 2 });
};

// The GM's window at the same table: what it is told, and what it sends.
const screen = { target: 1, revision: 1, phase: "idle", display: "offline" };
gm.sent = [];
table.screen = async (input) => {
  if (input.action !== "status") gm.sent.push(input.action);
  if (input.action === "open") screen.phase = "pairing";
  if (input.action === "allow") screen.phase = "connected";
  if (gm.asked && screen.phase === "pairing") screen.phase = "pending";
  return {
    ...screen,
    epoch: "host",
    phrase: screen.phase === "pending" ? "Amber 0042" : null,
    screens: screen.phase === "idle" ? [] : [{ ...screen }],
    expiredTargets: [],
  };
};
gm.host = {
  port: 80,
  code: "003002",
  addresses: ["192.168.1.10:80"],
  hostName: "forge.local",
};
table.hostStatus = async () => structuredClone(gm.host);
function Gm() {
  const [open, setOpen] = useState(true);
  const [qrChoice, setQrChoice] = useState(null);
  const host = useTableStore((s) => s.hosting);
  return (
    <ScreenControls
      pairOnOpen
      open={open}
      setOpen={setOpen}
      onOpenScenes={async () => true}
      host={host}
      qrChoice={qrChoice}
      setQrChoice={setQrChoice}
    />
  );
}

function Tv() {
  const [chosen, setChosen] = useState();
  if (chosen)
    return (
      <InstalledScreen table={chosen} onExit={() => setChosen(undefined)} />
    );
  return (
    <div className="mobile-safe-area h-full bg-ink-950">
      <TvWelcomeScreen onShowTable={setChosen} onEnterAddress={() => {}} />
    </div>
  );
}
const isGm = location.search === "?gm";
if (isGm) {
  useTableStore.setState({ hosting: structuredClone(gm.host) });
} else {
  document.documentElement.dataset.tv = "";
  installTvNavigation();
}
createRoot(document.getElementById("board")).render(isGm ? <Gm /> : <Tv />);
