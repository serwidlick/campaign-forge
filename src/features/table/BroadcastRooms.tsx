import { Radio } from "lucide-react";
import { useEffect } from "react";

import { rememberedName } from "@/features/table/player-name";
import type { FoundTable } from "@/lib/types";
import { useTableStore } from "@/stores/table-store";

/**
 * The tables broadcasting on this network, at the foot of the welcome
 * screen: it listens for as long as the screen is open. A broadcast table
 * needs no code, so Join sits down at once under the name this device last
 * used; with no name yet, or if the table asks for something after all,
 * it opens the join card above for that table instead. Networks that block
 * discovery (guest and corporate Wi-Fi) show none; the card's Enter
 * address still works there.
 */
export function BroadcastRooms() {
  const rooms = useTableStore((s) => s.found).filter((t) => !t.screensOnly);
  const picked = useTableStore((s) => s.pickedRoom);
  const pickRoom = useTableStore((s) => s.pickRoom);
  const listenForRooms = useTableStore((s) => s.listenForRooms);
  const join = useTableStore((s) => s.join);
  const joining = useTableStore((s) => s.joining);
  // Not while hosting or seated: then there is no join card to open.
  const listening = useTableStore(
    (s) => s.hosting === null && s.session === null,
  );

  useEffect(() => {
    if (!listening) return;
    return listenForRooms();
  }, [listening, listenForRooms]);

  if (!listening) return null;

  function openForm(room: FoundTable) {
    pickRoom(room);
    document
      .getElementById("join-table")
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  async function quickJoin(room: FoundTable) {
    const name = rememberedName().trim();
    const address = room.addresses[0];
    if (!name || !address) return openForm(room);
    pickRoom(room);
    const ok = await join(address, name, undefined, room.endpoints);
    // Not seated: the card shows why, with the code field if it wants one.
    if (!ok) openForm(room);
  }

  return (
    <section aria-labelledby="broadcast-rooms-title" className="min-w-0">
      <h2
        id="broadcast-rooms-title"
        className="mb-2 flex items-center gap-2 text-xs font-semibold tracking-[0.12em] text-ink-400 uppercase"
      >
        <span className="relative flex h-2 w-2" aria-hidden="true">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-ember-400 opacity-60 motion-reduce:hidden" />
          <span className="relative inline-flex h-2 w-2 rounded-full bg-ember-400" />
        </span>
        Rooms on this network
      </h2>
      {rooms.length === 0 ? (
        <p className="rounded-lg border border-dashed border-ink-800 px-4 py-3 text-[13px] text-ink-500">
          No rooms broadcasting yet. When a GM hosts on this Wi-Fi, their table
          shows up here.
        </p>
      ) : (
        <ul
          aria-live="polite"
          className="divide-y divide-ink-800 overflow-hidden rounded-lg border border-ink-800 bg-ink-900"
        >
          {rooms.map((room) => (
            <li key={room.id} className="flex items-center gap-3 px-4 py-2.5">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-ink-800 text-ink-300">
                <Radio size={15} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm text-ink-100">{room.name}</div>
                <div className="truncate text-xs text-ink-400">
                  {room.system ? `${room.system} · ` : ""}
                  {room.addresses[0] ?? "finding its address…"}
                </div>
              </div>
              <button
                type="button"
                disabled={room.addresses.length === 0 || joining}
                onClick={() => void quickJoin(room)}
                className={`inline-flex h-9 items-center rounded-lg px-4 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50 ${
                  picked?.id === room.id
                    ? "bg-ember-500 font-semibold text-ink-950 hover:brightness-110"
                    : "border border-ink-700 bg-ink-850 text-ink-100 hover:border-ink-500 hover:bg-ink-800"
                }`}
              >
                Join
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
