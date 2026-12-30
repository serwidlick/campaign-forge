import {
  Dices,
  Eye,
  Monitor,
  Presentation,
  Radio,
  ShieldCheck,
  Square,
  Users,
  X,
} from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/Button";
import { SafetyPanel } from "@/features/safety/SafetyPanel";
import { isShared } from "@/features/player/player-model";
import { RollsSection } from "@/features/rolls/RollsSection";
import { inTauri } from "@/lib/platform";
import { errorMessage, table } from "@/lib/tauri";
import type {
  GameRoom,
  GameRules,
  PlayerRecord,
  RosterEntry,
  TablePlayer,
} from "@/lib/types";

import {
  playersOf,
  shortFingerprint,
  onlyPlayerApp,
  withGm,
  withoutDevice,
} from "./players-model";
import { audienceIn, onForPlayers } from "@/features/plugins/plugin-model";
import { useCampaignStore } from "@/stores/campaign-store";
import { useTableStore } from "@/stores/table-store";
import { networkNotice, tableAddresses } from "./table-address";
import { useFreshHostStatus } from "./use-host-status";
import { TableQr } from "./TableQr";

/** Longest GM name the roster shows; it cuts longer ones short anyway. */
const GM_NAME_LIMIT = 40;

/**
 * The GM's hosting controls: start or stop the table, read out the code and
 * address, and see who has joined.
 */
export function HostPanel({
  onClose,
  onPreview,
  onScreen,
  qrChoice,
  setQrChoice,
}: {
  onClose: () => void;
  onPreview: () => void;
  onScreen: () => void;
  qrChoice: string | null;
  setQrChoice: (url: string) => void;
}) {
  const elements = useCampaignStore((s) => s.elements);
  const campaign = useCampaignStore((s) => s.campaign);
  const reloadCampaignMeta = useCampaignStore((s) => s.reloadCampaignMeta);
  const updateCampaignSettings = useCampaignStore(
    (s) => s.updateCampaignSettings,
  );
  const bindDevice = useTableStore((s) => s.bindDevice);
  const registry = playersOf(campaign);
  // Use exactly the registry rendered here as the base for permission edits.
  const savePlayers = (players: PlayerRecord[]) =>
    updateCampaignSettings({ players }, campaign);
  const hosting = useTableStore((s) => s.hosting);
  const hostBusy = useTableStore((s) => s.hostBusy);
  const error = useTableStore((s) => s.error);
  const stopHosting = useTableStore((s) => s.stopHosting);
  const showToPlayers = useTableStore((s) => s.showToPlayers);
  const navigate = useCampaignStore((s) => s.navigate);
  const clearError = useTableStore((s) => s.clearError);
  // This machine is a GM's second device: the table is hosted elsewhere and
  // what we show here is its status, read over the network.
  const remote = useTableStore((s) => s.session?.gm === true);
  const hostAddress = useTableStore((s) => s.session?.address ?? "");

  const [safetyOpen, setSafetyOpen] = useState(false);
  const sharedCount = elements.filter(isShared).length;

  const { nameUrl, browserUrls, browserUrl } = tableAddresses(
    hosting,
    qrChoice,
  );
  const notice = networkNotice(hosting);
  const showing = hosting?.spotlight
    ? elements.find((e) => e.id === hosting.spotlight)
    : undefined;
  // Shown to one person (from their card), or to everyone.
  const showingTo = hosting?.spotlightTo
    ? (hosting.roster.find((r) => r.key === hosting.spotlightTo)?.name ??
      "one person")
    : null;

  useFreshHostStatus();

  if (safetyOpen) return <SafetyPanel onClose={() => setSafetyOpen(false)} />;

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-3 border-b border-ink-800 px-6 py-4">
        <div className="flex-1">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-500">
            Table
          </div>
          <h2 className="mt-0.5 font-serif text-2xl font-semibold text-ink-100">
            {remote
              ? "At the table as GM"
              : hosting
                ? "Hosting a table"
                : "Host a table"}
          </h2>
          <p className="mt-1 text-xs text-ink-400">
            {remote
              ? `The table is hosted by the machine at ${hostAddress}, which keeps the files. You run it from here.`
              : "Players on the same network join from their own Campaign Forge and see what you have shared, live."}
          </p>
        </div>
        <Button variant="ghost" size="sm" onClick={() => setSafetyOpen(true)}>
          <ShieldCheck size={14} /> Safety
        </Button>
        {hosting && (
          <Button variant="ghost" size="sm" onClick={onScreen}>
            <Monitor size={14} /> Manage screens
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={onClose} aria-label="Close">
          <X size={14} />
        </Button>
      </header>

      <div className="flex-1 space-y-8 overflow-y-auto px-6 py-6">
        {error && (
          <div className="flex items-start gap-3 rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200">
            <span className="flex-1">{error}</span>
            <button
              type="button"
              onClick={clearError}
              aria-label="Dismiss"
              className="text-red-300 hover:text-red-100"
            >
              <X size={14} />
            </button>
          </div>
        )}

        {!hosting ? (
          <StartHosting onPreview={onPreview} />
        ) : (
          <>
            {notice && (
              <div
                role="status"
                className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-200"
              >
                <p className="font-semibold">{notice.title}</p>
                {notice.details.map((line) => (
                  <p key={line} className="mt-1 text-xs">
                    {line}
                  </p>
                ))}
              </div>
            )}
            <section>
              <SectionTitle>Tell your players</SectionTitle>
              <div className="flex flex-wrap items-stretch gap-4">
                <div className="rounded-lg border border-ember-500/40 bg-ember-500/10 px-6 py-4">
                  <div className="text-[11px] uppercase tracking-wider text-ember-300/80">
                    Join code
                  </div>
                  <div className="mt-1 font-mono text-4xl font-semibold tracking-[0.3em] text-ember-200">
                    {hosting.code}
                  </div>
                </div>
                <div className="flex-1 rounded-lg border border-ink-800 bg-ink-900 px-5 py-4">
                  <div className="text-[11px] uppercase tracking-wider text-ink-500">
                    If the table does not show up for them
                  </div>
                  {hosting.addresses?.length > 0 ? (
                    <ul className="mt-1 space-y-0.5">
                      {hosting.addresses.map((a) => (
                        <li key={a} className="font-mono text-lg text-ink-100">
                          {a}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-1 text-sm text-ink-400">
                      No network address found. Are you connected to Wi-Fi or a
                      cable?
                    </p>
                  )}
                  <p className="mt-2 text-xs text-ink-500">
                    They type one of these under Join by address.
                  </p>
                </div>
              </div>
              {hosting.announceError && (
                <p className="mt-3 text-xs text-amber-300/90">
                  The table is up but could not be announced on the network (
                  {hosting.announceError}). Players can still join by address.
                </p>
              )}
              {hosting.portChanged && (
                <p role="status" className="mt-3 text-xs text-amber-300/90">
                  The table is back on another port, so the old address no
                  longer works. Anyone playing in a browser has to scan the new
                  QR code below. Players in the app join with the new address
                  {hosting.broadcast ? ", or under Rooms" : ""}.
                </p>
              )}
              {hosting.resumable === false && (
                <p className="mt-3 text-xs text-amber-300/90">
                  This table can’t be resumed after a crash: Campaign Forge
                  could not save what it needs for that. Hosting still works.
                </p>
              )}
              {hosting.resumable !== false &&
                hosting.playersReturn === false && (
                  <p className="mt-3 text-xs text-amber-300/90">
                    After a crash, everyone would have to join again by hand:
                    Campaign Forge can’t use this computer’s credential store,
                    so players’ devices would not recognise the table.
                  </p>
                )}
              <BroadcastToggle />
              <KeepAwakeToggle />
            </section>

            {browserUrl && (
              <section>
                <SectionTitle>Phones and tablets</SectionTitle>
                <div className="flex flex-wrap items-center gap-5 rounded-lg border border-ink-800 bg-ink-900 px-5 py-4">
                  <TableQr
                    url={browserUrl}
                    alt="QR code for the table's web page"
                  />
                  <div className="min-w-0 flex-1 text-sm text-ink-300">
                    <p>
                      Anyone on this Wi-Fi can open the table in a browser, no
                      install needed. Scan the code or type the address, then
                      the name and join code as usual.
                    </p>
                    <p className="mt-2 font-mono text-lg text-ink-100">
                      {browserUrl}
                    </p>
                    {browserUrls.length > 1 && (
                      <label className="mt-2 block text-xs text-ink-400">
                        {nameUrl
                          ? "The name is the same every session. If a phone cannot open it (older Android, guest Wi-Fi), use an address instead:"
                          : "This machine has several addresses. If the code does not open, try another:"}
                        <select
                          value={browserUrl ?? ""}
                          onChange={(e) => setQrChoice(e.target.value)}
                          className="mt-1 block rounded-md border border-ink-700 bg-ink-900 px-2 py-1 font-mono text-sm text-ink-100 outline-none"
                        >
                          {browserUrls.map((u) => (
                            <option key={u} value={u}>
                              {u}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    <p className="mt-2 text-xs text-ink-500">
                      The page reads what is shared, opens maps, pictures and
                      PDFs, and follows Show to players. Editing a character
                      needs the app.
                    </p>
                    <p className="mt-2 text-xs text-ink-500">
                      A web page cannot keep a phone's screen on. Suggest a
                      longer screen timeout, or the Android app, which can.
                    </p>
                    <p className="mt-2 text-xs text-ink-400">
                      Your own laptop, with no install: sit down from its
                      browser on the address above, pair it and press Make GM
                      below, then open{" "}
                      <span className="font-mono text-ink-200">
                        {browserUrl}gm
                      </span>{" "}
                      in the same browser. That page is the whole GM view,
                      working on this machine's files, and turns every other
                      device away.
                    </p>
                  </div>
                </div>
              </section>
            )}

            <section>
              <SectionTitle>
                <Users size={12} className="mr-1 inline" />
                At the table
                <span className="ml-2 font-normal normal-case tracking-normal text-ink-600">
                  {hosting.players.length}
                </span>
              </SectionTitle>
              <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
                <GmNameField
                  value={
                    typeof campaign?.gmName === "string" ? campaign.gmName : ""
                  }
                  onSave={(gmName) =>
                    void updateCampaignSettings(
                      { gmName: gmName || null },
                      campaign,
                    )
                  }
                />
                <PlayerMessagesToggle />
              </div>
              {hosting.players.length === 0 ? (
                <p className="text-sm text-ink-500">
                  Nobody yet. The table is announced as “
                  {useCampaignStore.getState().campaign?.name}”.
                </p>
              ) : (
                <ul className="divide-y divide-ink-800 rounded-md border border-ink-800 bg-ink-900">
                  {hosting.players.map((p) => (
                    <ConnectionRow
                      key={p.token}
                      p={p}
                      registry={registry}
                      onBind={async (playerId, name) => {
                        await bindDevice(p.token, playerId, name);
                        await reloadCampaignMeta();
                      }}
                      onUnpair={(playerId, fingerprint) =>
                        savePlayers(
                          withoutDevice(registry, playerId, fingerprint),
                        )
                      }
                    />
                  ))}
                </ul>
              )}
            </section>

            <section>
              <SectionTitle>
                <Presentation size={12} className="mr-1 inline" />
                {showingTo ? `Showing ${showingTo}` : "Showing everyone"}
              </SectionTitle>
              {showing ? (
                <div className="flex flex-wrap items-center gap-3 rounded-md border border-green-500/40 bg-green-500/10 px-3 py-2 text-sm">
                  <button
                    type="button"
                    onClick={() => void navigate(showing.id)}
                    className="text-green-100 hover:underline"
                  >
                    {showing.name}
                  </button>
                  <span className="text-xs text-green-300/80">
                    {showingTo
                      ? `is offered to ${showingTo} only: they see a bar and choose to look`
                      : "is offered to every player: they see a bar and choose to look"}
                  </span>
                  <span className="flex-1" />
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => void showToPlayers(null)}
                  >
                    Stop showing
                  </Button>
                </div>
              ) : (
                <p className="text-sm text-ink-500">
                  Nothing right now. Open any element and press{" "}
                  <span className="text-ink-300">Show to players</span> in its
                  header to offer it to players.
                </p>
              )}
            </section>

            <RollsSection />

            <MinigamesSection />

            <PlayersSection
              players={registry}
              onSetGm={(id, gm) => void savePlayers(withGm(registry, id, gm))}
              onRemovePlayer={(id) =>
                void savePlayers(registry.filter((p) => p.id !== id))
              }
              onRemoveDevice={(id, fingerprint) =>
                void savePlayers(withoutDevice(registry, id, fingerprint))
              }
            />

            <section>
              <SectionTitle>Sharing</SectionTitle>
              <p className="text-sm text-ink-300">
                {sharedCount} shared{" "}
                {sharedCount === 1 ? "element" : "elements"}. Toggle Shared on
                anything and players see it within a second.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button variant="ghost" onClick={onPreview}>
                  <Eye size={16} /> Preview as a player
                </Button>
                {!remote && (
                  <Button
                    variant="danger"
                    onClick={() => void stopHosting()}
                    disabled={hostBusy}
                  >
                    <Square size={14} /> Stop hosting
                  </Button>
                )}
              </div>
              {remote && (
                <p className="mt-3 text-xs text-ink-500">
                  Only the hosting machine can stop the table. Leave table at
                  the top of the sidebar takes this device back to its own
                  campaigns.
                </p>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );
}

/** One connection at the table, with pairing for devices the GM has not
 *  seen and unpairing (after a confirm) for those already paired. */
function ConnectionRow({
  p,
  registry,
  onBind,
  onUnpair,
}: {
  p: TablePlayer;
  registry: PlayerRecord[];
  onBind: (playerId: string | null, name: string | null) => Promise<void>;
  onUnpair: (playerId: string, fingerprint: string) => Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  // Paired while the player's record still lists this device: the seat
  // keeps its player until the device next checks in, so an unpair shows
  // at once rather than then.
  const fingerprint = p.device?.fingerprint;
  const paired = p.playerId
    ? registry.find(
        (r) =>
          r.id === p.playerId &&
          (!fingerprint ||
            r.devices.some((d) => d.fingerprint === fingerprint)),
      )
    : undefined;
  // The phone app stays a player's, also when its owner is a GM elsewhere.
  const gm = paired?.gm === true && !p.device?.playerApp;
  async function bind(playerId: string | null, name: string | null) {
    setBusy(true);
    try {
      await onBind(playerId, name);
    } finally {
      setBusy(false);
    }
  }
  async function unpair() {
    if (!paired || !p.device) return;
    setBusy(true);
    try {
      await onUnpair(paired.id, p.device.fingerprint);
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  }
  return (
    <li className="flex flex-wrap items-center gap-3 px-3 py-2 text-sm">
      <span
        className={`h-2 w-2 rounded-full ${
          p.online ? "bg-green-400" : "bg-ink-600"
        }`}
      />
      <span className="min-w-0 flex-1">
        <span className="text-ink-100">{p.name}</span>
        <span className="ml-2 text-xs text-ink-500">
          {p.device
            ? `${p.device.label || "device"} · ${shortFingerprint(p.device.fingerprint)}`
            : "browser"}
        </span>
      </span>
      <span className="text-xs text-ink-500">
        {p.online ? "connected" : `last seen ${ago(p.lastSeen)}`}
      </span>
      {paired && p.device && confirming ? (
        <span className="flex items-center gap-1.5">
          <span className="text-xs text-ink-300">
            Unpair this {p.device.label || "device"} from {paired.name}?
          </span>
          <Button
            size="sm"
            variant="danger"
            onClick={() => void unpair()}
            disabled={busy}
            title="It stays at the table for now, and needs the code to join again"
          >
            Unpair
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setConfirming(false)}
            disabled={busy}
          >
            Cancel
          </Button>
        </span>
      ) : paired ? (
        <span className="flex items-center gap-1.5">
          <span
            className={`rounded-full border px-2 py-0.5 text-[11px] ${
              gm
                ? "border-ember-500/40 bg-ember-500/10 text-ember-200"
                : "border-green-500/40 bg-green-500/10 text-green-200"
            }`}
          >
            {gm ? "GM" : "paired"} · {paired.name}
          </span>
          {p.device && (
            <button
              type="button"
              onClick={() => setConfirming(true)}
              className="text-xs text-ink-500 hover:text-red-300"
              title="Unpair this device: it will need the code to join again"
            >
              Unpair
            </button>
          )}
        </span>
      ) : p.device ? (
        <span className="flex items-center gap-1.5">
          <Button
            size="sm"
            onClick={() => void bind(null, p.name)}
            disabled={busy}
            title="Create a player with this name and pair this device to them"
          >
            Pair as new player
          </Button>
          {registry.length > 0 && (
            <select
              value=""
              onChange={(e) => {
                if (e.target.value) void bind(e.target.value, null);
              }}
              disabled={busy}
              className="rounded-md border border-ink-700 bg-ink-900 px-2 py-1 text-xs text-ink-200 outline-none"
              aria-label="Pair with an existing player"
            >
              <option value="">or an existing player…</option>
              {registry.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          )}
        </span>
      ) : (
        <span
          className="text-[11px] text-ink-600"
          title="This browser could not make a device key, so it cannot be paired"
        >
          guest
        </span>
      )}
    </li>
  );
}

/** Every paired player of the campaign and their devices. */
function PlayersSection({
  players,
  onSetGm,
  onRemovePlayer,
  onRemoveDevice,
}: {
  players: PlayerRecord[];
  onSetGm: (id: string, gm: boolean) => void;
  onRemovePlayer: (id: string) => void;
  onRemoveDevice: (id: string, fingerprint: string) => void;
}) {
  return (
    <section>
      <SectionTitle>
        Players
        <span className="ml-2 font-normal normal-case tracking-normal text-ink-600">
          {players.length}
        </span>
      </SectionTitle>
      {players.length === 0 ? (
        <p className="text-sm text-ink-500">
          Nobody paired yet. When someone joins, press{" "}
          <span className="text-ink-300">Pair as new player</span> on their row
          above. Paired devices and browsers never need the code again, and you
          can assign pages and characters to them. Pair your own laptop the same
          way and press <span className="text-ink-300">Make GM</span> to run the
          table from it.
        </p>
      ) : (
        <ul className="divide-y divide-ink-800 rounded-md border border-ink-800 bg-ink-900">
          {players.map((p) => (
            <li key={p.id} className="px-3 py-2 text-sm">
              <div className="flex items-center gap-3">
                <span className="flex-1 text-ink-100">
                  {p.name}
                  {p.gm && (
                    <span className="ml-2 rounded-full border border-ember-500/40 bg-ember-500/10 px-1.5 py-px text-[10px] text-ember-200">
                      GM
                    </span>
                  )}
                </span>
                {p.lastSeen && (
                  <span className="text-xs text-ink-500">
                    last at the table {ago(p.lastSeen)}
                  </span>
                )}
                {(p.gm || !onlyPlayerApp(p)) && (
                  <button
                    type="button"
                    onClick={() => onSetGm(p.id, !p.gm)}
                    aria-pressed={p.gm}
                    className={`text-xs ${
                      p.gm
                        ? "text-ember-300 hover:text-ink-300"
                        : "text-ink-500 hover:text-ember-300"
                    }`}
                    title={
                      p.gm
                        ? "Their devices go back to the player view the moment you click"
                        : "Their computers and browsers get your whole campaign, editable, at the table: for your own laptop while this machine keeps the files"
                    }
                  >
                    {p.gm ? "Revoke GM" : "Make GM"}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onRemovePlayer(p.id)}
                  className="text-xs text-ink-500 hover:text-red-300"
                  title="Remove this player; their devices will need the code again"
                >
                  Remove
                </button>
              </div>
              <ul className="mt-1 space-y-0.5 text-xs text-ink-500">
                {p.devices.map((d) => (
                  <li key={d.fingerprint} className="flex items-center gap-2">
                    <span className="text-ink-400">{d.label || "device"}</span>
                    <span className="font-mono">{d.fingerprint}</span>
                    {d.playerApp && <span>Phone app, player view only</span>}
                    <button
                      type="button"
                      onClick={() => onRemoveDevice(p.id, d.fingerprint)}
                      className="text-ink-600 hover:text-red-300"
                      aria-label={`Forget device ${d.fingerprint}`}
                    >
                      forget
                    </button>
                  </li>
                ))}
                {p.devices.length === 0 && <li>No devices paired.</li>}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** What the GM is called in everyone's roster; saved with the campaign. */
function GmNameField({
  value,
  onSave,
}: {
  value: string;
  onSave: (name: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const [seen, setSeen] = useState(value);
  // Follow a change made elsewhere (another GM device) when not editing.
  if (value !== seen) {
    setSeen(value);
    setDraft(value);
  }
  function commit() {
    const name = draft.trim().slice(0, GM_NAME_LIMIT);
    setDraft(name);
    if (name !== value) onSave(name);
  }
  return (
    <label className="flex items-center gap-2 text-xs text-ink-400">
      Your name at the table
      <input
        value={draft}
        maxLength={GM_NAME_LIMIT}
        placeholder="Game Master"
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
        className="w-40 rounded border border-ink-700 bg-ink-900 px-2 py-1 text-sm text-ink-100 placeholder:text-ink-600"
      />
    </label>
  );
}

/**
 * Whether players may message each other (they can always message the GM,
 * and the GM anyone). Only the hosting machine decides it: a GM's second
 * device does not see the switch.
 */
function PlayerMessagesToggle() {
  const hostingHere = useTableStore((s) => inTauri && s.session === null);
  // Read from the host status, never through the chat snapshot: that would
  // restart the hosting window's message cursor.
  const fromHost = useTableStore(
    (s) => s.hosting?.messageRules?.playersMayMessage,
  );
  const refreshHost = useTableStore((s) => s.refreshHost);
  const [pending, setPending] = useState<boolean | null>(null);
  // Chat is a plugin, off until switched on. Say so here, where the GM
  // looks for it, rather than show a switch that would do nothing.
  const chat = useCampaignStore((s) => audienceIn(s.campaign, "chat"));
  if (!hostingHere || fromHost === undefined) return null;
  if (!onForPlayers(chat)) {
    return (
      <p className="text-xs text-ink-400">
        {chat === "off"
          ? "Chat is switched off, so nobody at the table can send messages."
          : "Chat is on for GMs only, so players cannot send messages."}{" "}
        Choose who has it under Plugins.
      </p>
    );
  }
  const allowed = pending ?? fromHost;
  return (
    <label className="flex items-center gap-2 text-xs text-ink-400">
      <input
        type="checkbox"
        checked={allowed}
        onChange={(e) => {
          const next = e.target.checked;
          setPending(next);
          void table
            .setMessageRules(next)
            .then(() => refreshHost())
            .catch(() => {})
            .finally(() => setPending(null));
        }}
        className="accent-ember-400"
      />
      Players can message each other
    </label>
  );
}

/**
 * Minigames for players while the GM gets set up: one switch for all of
 * them, one per game on offer, and the rooms open right now with a way to
 * close any. Only the hosting machine decides it; the choice is saved with
 * the campaign for the next table.
 */
function MinigamesSection() {
  const hostingHere = useTableStore((s) => inTauri && s.session === null);
  const rules = useTableStore((s) => s.hosting?.gameRules);
  const catalogue = useTableStore((s) => s.hosting?.gameCatalogue);
  const rooms = useTableStore((s) => s.hosting?.gameRooms ?? NO_ROOMS);
  const roster = useTableStore((s) => s.hosting?.roster ?? NO_ONE);
  const refreshHost = useTableStore((s) => s.refreshHost);
  const [pending, setPending] = useState<GameRules | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!hostingHere || !rules || !catalogue) return null;
  const shown = pending ?? rules;

  function save(next: GameRules) {
    setPending(next);
    setError(null);
    void table
      .setGameRules(next.enabled, next.games)
      .then(() => refreshHost())
      .catch((err: unknown) => setError(errorMessage(err)))
      .finally(() => setPending(null));
  }

  const nameOf = (key: string) =>
    roster.find((r) => r.key === key)?.name ?? (key === "host" ? "GM" : "?");

  return (
    <section>
      <SectionTitle>
        <Dices size={12} className="mr-1 inline" />
        Minigames
        {rooms.length > 0 && (
          <span className="ml-2 font-normal normal-case tracking-normal text-ink-600">
            {rooms.length} open
          </span>
        )}
      </SectionTitle>
      <label className="flex items-center gap-2 text-sm text-ink-300">
        <input
          type="checkbox"
          checked={shown.enabled}
          disabled={pending !== null}
          onChange={(e) => save({ ...shown, enabled: e.target.checked })}
          className="accent-ember-400"
        />
        Offer players games while they wait
      </label>
      <p className="mt-1 text-xs text-ink-500">
        {shown.enabled
          ? "Players see a Games button. Games are quick to pick up and drop: switching this off closes every room at once."
          : "Off: players see nothing of this. Switch it on while you set up a scene or sort your notes."}
      </p>
      {shown.enabled && (
        <ul className="mt-3 grid gap-1.5 sm:grid-cols-2">
          {catalogue.map((game) => {
            const on = shown.games.includes(game.id);
            const players =
              game.min === game.max
                ? `${game.min} player${game.min === 1 ? "" : "s"}`
                : `${game.min}–${game.max} players`;
            return (
              <li key={game.id}>
                <label className="flex items-start gap-2 text-sm text-ink-300">
                  <input
                    type="checkbox"
                    checked={on}
                    disabled={pending !== null}
                    onChange={(e) =>
                      save({
                        ...shown,
                        games: e.target.checked
                          ? catalogue
                              .map((g) => g.id)
                              .filter(
                                (id) =>
                                  id === game.id || shown.games.includes(id),
                              )
                          : shown.games.filter((id) => id !== game.id),
                      })
                    }
                    className="mt-0.5 accent-ember-400"
                  />
                  <span className="min-w-0">
                    {game.name}
                    <span className="ml-1.5 text-xs text-ink-500">
                      {players}
                    </span>
                    <span className="block text-xs text-ink-500">
                      {game.blurb}
                    </span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
      {shown.enabled && rooms.length > 0 && (
        <ul className="mt-3 divide-y divide-ink-800 rounded-md border border-ink-800 bg-ink-900">
          {rooms.map((room) => {
            const game = catalogue.find((g) => g.id === room.game);
            const status =
              room.phase === "waiting"
                ? "waiting for players"
                : room.phase === "playing"
                  ? "being played"
                  : "over";
            return (
              <li
                key={room.id}
                className="flex items-center gap-3 px-3 py-2 text-sm"
              >
                <span className="min-w-0 flex-1">
                  <span className="text-ink-200">
                    {game?.name ?? room.game}
                  </span>
                  <span className="ml-2 text-xs text-ink-500">
                    {room.seats.map(nameOf).join(", ")} · {status}
                    {room.watching > 0 && ` · ${room.watching} watching`}
                  </span>
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    void table
                      .closeGameRoom(room.id)
                      .then(() => refreshHost())
                      .catch((err: unknown) => setError(errorMessage(err)))
                  }
                >
                  <X size={12} /> Close
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      {error && <p className="mt-1 text-xs text-amber-300/90">{error}</p>}
    </section>
  );
}

const NO_ROOMS: GameRoom[] = [];
const NO_ONE: RosterEntry[] = [];

/**
 * Whether the table is listed on the network, for players' rooms lists and
 * Find tables, chosen before Start hosting (on by default). Off, players
 * join by address and code as always. Only the hosting machine decides it.
 */
function BroadcastToggle() {
  const hostingHere = useTableStore((s) => inTauri && s.session === null);
  const fromHost = useTableStore((s) => s.hosting?.broadcast);
  const announced = useTableStore((s) => !s.hosting?.announceError);
  const refreshHost = useTableStore((s) => s.refreshHost);
  const [pending, setPending] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!hostingHere || fromHost === undefined || !announced) return null;
  const on = pending ?? fromHost;
  return (
    <div className="mt-3">
      <label className="flex items-center gap-2 text-sm text-ink-300">
        <input
          type="checkbox"
          checked={on}
          disabled={pending !== null}
          onChange={(e) => {
            const next = e.target.checked;
            setPending(next);
            setError(null);
            void table
              .setBroadcast(next)
              .then(() => refreshHost())
              .catch((err: unknown) =>
                setError(err instanceof Error ? err.message : String(err)),
              )
              .finally(() => setPending(null));
          }}
          className="accent-ember-400"
        />
        Broadcast this table on the network
      </label>
      <p className="mt-1 text-xs text-ink-500">
        {on
          ? "Listed under Rooms on this network: anyone on this Wi-Fi can join with one tap, no code. Untick to require the code."
          : "Not listed. Players join with an address above and the join code; anyone already seated stays."}
      </p>
      {error && <p className="mt-1 text-xs text-amber-300/90">{error}</p>}
    </div>
  );
}

/**
 * Whether this computer may go to sleep while it hosts, which would drop
 * every player. A choice of the computer, so a GM's second device does not
 * see it. The system may refuse, and many laptops do on battery.
 */
function KeepAwakeToggle() {
  const hostingHere = useTableStore((s) => inTauri && s.session === null);
  const on = useTableStore((s) => s.keepAwake);
  const set = useTableStore((s) => s.setKeepAwake);
  const hostBusy = useTableStore((s) => s.hostBusy);
  const status = useTableStore((s) => s.hosting?.awake);
  const [busy, setBusy] = useState(false);
  if (!hostingHere) return null;
  return (
    <div className="mt-3">
      <label className="flex items-center gap-2 text-sm text-ink-300">
        <input
          type="checkbox"
          checked={on}
          disabled={busy || hostBusy}
          onChange={(e) => {
            setBusy(true);
            void set(e.target.checked).finally(() => setBusy(false));
          }}
          className="accent-ember-400"
        />
        Keep this computer awake while hosting
      </label>
      <p className="mt-1 text-xs text-ink-500">
        {on
          ? "The display may still turn off. Closing the lid or choosing Sleep still stops the table."
          : "If this computer goes to sleep, every player loses the table until it wakes."}
      </p>
      {on && status?.state === "unavailable" && (
        <p role="status" className="mt-1 text-xs text-amber-300/90">
          This computer did not accept the request to stay awake. Turn off
          automatic sleep in its power settings before you play.
        </p>
      )}
      {on && status?.onBattery && (
        <p role="status" className="mt-1 text-xs text-amber-300/90">
          <strong>Plug in to keep the table running.</strong> On battery, this
          computer may go to sleep anyway.
        </p>
      )}
    </div>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-ink-500">
      {children}
    </h3>
  );
}

function ago(iso: string): string {
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (s < 90) return `${s} s ago`;
  const m = Math.round(s / 60);
  if (m < 90) return `${m} min ago`;
  return `${Math.round(m / 60)} h ago`;
}

/** Use the same consent and backup choices from Table and from Scenes.
 * Screen setup starts unlisted, so connecting a TV needn't advertise a game. */
export function StartHosting({ onPreview }: { onPreview?: () => void }) {
  const remote = useTableStore((s) => s.session?.gm === true);
  const sharedCount = useCampaignStore(
    (s) => s.elements.filter(isShared).length,
  );
  const hostBusy = useTableStore((s) => s.hostBusy);
  const error = useTableStore((s) => s.error);
  const startHosting = useTableStore((s) => s.startHosting);
  const remind = useTableStore((s) => s.remindBeforeHosting);
  const setReminder = useTableStore((s) => s.setBackupReminder);
  const backingUp = useCampaignStore((s) => s.backingUp);
  const backupNotice = useCampaignStore((s) => s.backupNotice);
  // Whether the next table is listed on the network from the start.
  const [broadcast, setBroadcast] = useState(!!onPreview);

  return (
    <section className="space-y-4">
      {!onPreview && error && (
        <p role="alert" className="text-red-300">
          {error}
        </p>
      )}
      {!onPreview && remind && backupNotice && !backingUp && (
        <p role="status" className="text-xs text-amber-200">
          {backupNotice}
        </p>
      )}
      {remote && (
        <p className="text-sm text-amber-200/90">
          The hosting machine has not answered with the table's status yet. If
          it stopped hosting, this device is back to the welcome screen in a
          moment.
        </p>
      )}
      <p className="text-sm text-ink-300">
        {sharedCount === 0
          ? "No campaign pages are shared with players. You can still present to a screen."
          : `${sharedCount} shared ${sharedCount === 1 ? "element" : "elements"} will be visible to players.`}
      </p>
      {!remote && (
        <div>
          <label className="flex items-center gap-2 text-sm text-ink-300">
            <input
              type="checkbox"
              checked={broadcast}
              disabled={hostBusy}
              onChange={(e) => setBroadcast(e.target.checked)}
              className="accent-ember-400"
            />
            Broadcast this table on the network
          </label>
          <p className="mt-1 text-xs text-ink-500">
            {broadcast
              ? "Anyone on this Wi-Fi can join as a player without a code."
              : "The table stays unlisted. Players need the address and room code to join. TVs on this network see its name only while you connect one."}
          </p>
        </div>
      )}
      {!remote && inTauri && (
        <label className="flex items-center gap-2 text-sm text-ink-300">
          <input
            type="checkbox"
            checked={remind}
            disabled={hostBusy || backingUp}
            onChange={(e) => setReminder(e.target.checked)}
            className="accent-ember-400"
          />
          Remind me to back up before hosting on this computer
        </label>
      )}
      <KeepAwakeToggle />
      <div className="flex flex-wrap gap-2">
        {!remote && (
          <Button
            onClick={() =>
              void startHosting(broadcast, remind ? "save" : undefined)
            }
            disabled={hostBusy || backingUp}
          >
            <Radio size={16} />
            {hostBusy
              ? backingUp
                ? "Backing up…"
                : "Starting…"
              : remind
                ? "Back up and host"
                : onPreview
                  ? "Start hosting"
                  : "Start hosting and pair"}
          </Button>
        )}
        {!remote && remind && (
          <Button
            variant="ghost"
            onClick={() => void startHosting(broadcast, "skip")}
            disabled={hostBusy || backingUp}
          >
            Host without backup
          </Button>
        )}
        {onPreview && (
          <Button variant="ghost" onClick={onPreview}>
            <Eye size={16} /> Preview as a player
          </Button>
        )}
      </div>
      {!remote && (
        <p className="text-xs text-ink-500">
          Windows may ask whether to allow Campaign Forge on private networks
          the first time. Say yes, or players cannot reach you. Nothing leaves
          your network.
        </p>
      )}
    </section>
  );
}
