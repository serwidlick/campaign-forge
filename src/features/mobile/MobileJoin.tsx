import { getVersion } from "@tauri-apps/api/app";
import {
  ChevronRight,
  Keyboard,
  Monitor,
  Palette,
  X,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";

import appIcon from "@/assets/icon.png";
import { NAME_KEY, rememberedName } from "@/features/table/player-name";
import { WhatsNewButton } from "@/features/updates/WhatsNewButton";
import { deviceIdentity } from "@/lib/tauri";
import type { DeviceIdentity, FoundTable } from "@/lib/types";
import { useTableStore } from "@/stores/table-store";

import { codeAsked, rememberCodeAsked } from "./code-asked";
import { firstField } from "./first-field";
import { Sheet } from "./Sheet";
import { FIELD, ICON_BUTTON, PRIMARY, QUIET } from "./styles";
import { ThemeSheet } from "./ThemeSheet";
import { codeGiven } from "./use-code-check";
import { usePhoneLook } from "./use-phone-look";

/** Nothing found after this long: say what could be wrong. */
const PATIENCE_MS = 8000;
const CODE_LENGTH = 6;

/**
 * The way in, on a phone: the tables on this Wi-Fi, found without asking. The
 * first time at a table a sheet asks for the GM's code, which also decides who
 * sees the agreed lines and veils. After that a tap sits down under the name
 * this phone last used.
 */
export function MobileJoin({ onJoinScreen }: { onJoinScreen: () => void }) {
  usePhoneLook();
  const rooms = useTableStore((s) => s.found).filter((t) => !t.screensOnly);
  const listenForRooms = useTableStore((s) => s.listenForRooms);
  const join = useTableStore((s) => s.join);
  const joining = useTableStore((s) => s.joining);
  const notice = useTableStore((s) => s.notice);
  const clearNotice = useTableStore((s) => s.clearNotice);
  const clearError = useTableStore((s) => s.clearError);
  // The table being joined, or "address" for one that has to be typed.
  const [form, setForm] = useState<FoundTable | "address" | null>(null);
  const [trying, setTrying] = useState<string | null>(null);
  const [theme, setTheme] = useState(false);
  const [late, setLate] = useState(false);
  const [version, setVersion] = useState<string | null>(null);

  useEffect(() => listenForRooms(), [listenForRooms]);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), PATIENCE_MS);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => {
    getVersion()
      .then(setVersion)
      .catch(() => setVersion(null));
  }, []);

  function ask(next: FoundTable | "address") {
    clearError();
    setForm(next);
  }

  async function sitDown(room: FoundTable) {
    const name = rememberedName().trim();
    const address = room.addresses[0];
    if (!name || !address || !codeAsked(room)) return ask(room);
    setTrying(room.id);
    codeGiven(false);
    // Not seated: the sheet says why, and asks for the code.
    if (!(await join(address, name, undefined, room.endpoints))) setForm(room);
    setTrying(null);
  }

  const status =
    rooms.length > 0
      ? `${rooms.length} ${rooms.length === 1 ? "game" : "games"} on this Wi-Fi. Still looking.`
      : late
        ? "No game found yet. Is the GM hosting, and are you on the same Wi-Fi?"
        : "Looking for games on this Wi-Fi…";

  return (
    <div className="phone">
      <main className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pb-[calc(var(--phone-bottom)+8px)]">
        <Rings />
        <h1 className="mx-1.5 my-0 font-serif text-[34px] leading-[1.15] font-semibold">
          Find your table
        </h1>
        <p role="status" className="mx-1.5 mt-2 mb-5 text-ink-300">
          {status}
        </p>
        {notice && (
          <div className="mb-3 flex items-center gap-1 rounded-[20px] bg-ink-800 py-1 pr-1 pl-[18px]">
            <p role="status" className="min-w-0 flex-1 py-2 text-[15px]">
              {notice}
            </p>
            <button
              type="button"
              aria-label="Dismiss"
              onClick={clearNotice}
              className={ICON_BUTTON}
            >
              <X size={20} />
            </button>
          </div>
        )}
        <ul className="flex flex-col gap-2">
          {rooms.map((room) => (
            <li key={room.id}>
              <button
                type="button"
                disabled={room.addresses.length === 0 || joining}
                onClick={() => void sitDown(room)}
                className="flex min-h-20 w-full items-center gap-3.5 rounded-3xl bg-ink-850 px-[18px] py-3 text-left"
              >
                <span className="min-w-0 flex-1">
                  <span className="block font-serif text-xl leading-tight font-semibold [overflow-wrap:anywhere]">
                    {room.name}
                  </span>
                  <span className="block text-sm text-ink-300">
                    {trying === room.id
                      ? "Sitting down…"
                      : room.addresses.length === 0
                        ? "Finding its address…"
                        : (room.system ?? "No system set")}
                  </span>
                </span>
                <ChevronRight
                  size={22}
                  aria-hidden
                  className="shrink-0 text-ink-300"
                />
              </button>
            </li>
          ))}
        </ul>
        <span className="min-h-5 flex-1" />
        <Line
          icon={Keyboard}
          label="Type the GM’s address"
          onClick={() => ask("address")}
        />
        <Line
          icon={Monitor}
          label="Use this device as a screen"
          onClick={onJoinScreen}
        />
        <Line icon={Palette} label="Theme" onClick={() => setTheme(true)} />
        <footer className="mx-1.5 mt-2 flex items-center justify-between text-sm text-ink-300">
          <span>Campaign Forge {version ?? ""}</span>
          <WhatsNewButton className="-mr-2 min-h-12 px-2 font-medium text-ember-300" />
        </footer>
      </main>
      {form && (
        <JoinSheet
          room={form === "address" ? null : form}
          onClose={() => {
            setForm(null);
            clearError();
          }}
        />
      )}
      {theme && <ThemeSheet onClose={() => setTheme(false)} />}
    </div>
  );
}

/** The app's icon, sending out rings: it is looking. */
function Rings() {
  return (
    <div className="phone-rings relative -mx-4 shrink-0 overflow-hidden">
      <svg
        aria-hidden
        viewBox="0 0 390 330"
        fill="none"
        className="absolute inset-0 h-full w-full stroke-ember-500 stroke-[1.5]"
        preserveAspectRatio="xMidYMid slice"
      >
        <circle cx="195" cy="182" r="74" opacity="0.55" />
        <circle cx="195" cy="182" r="112" opacity="0.36" />
        <circle cx="195" cy="182" r="156" opacity="0.22" />
        <circle cx="195" cy="182" r="206" opacity="0.12" />
      </svg>
      <img
        src={appIcon}
        alt="Campaign Forge"
        width={88}
        height={88}
        draggable={false}
        className="absolute top-[55.2%] left-1/2 -translate-1/2"
      />
    </div>
  );
}

function Line({
  icon: Icon,
  label,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex min-h-14 w-full shrink-0 items-center gap-4 px-1.5 text-left font-medium"
    >
      <Icon size={22} aria-hidden className="shrink-0 text-ink-300" />
      {label}
    </button>
  );
}

function JoinSheet({
  room,
  onClose,
}: {
  /** Null: the player types where the table is. */
  room: FoundTable | null;
  onClose: () => void;
}) {
  const join = useTableStore((s) => s.join);
  const joining = useTableStore((s) => s.joining);
  const error = useTableStore((s) => s.error);
  // Sent back here without leaving: the table may not be in the list.
  const [address, setAddress] = useState(
    () => useTableStore.getState().lostSeat?.address ?? "",
  );
  const [name, setName] = useState(rememberedName);
  const [code, setCode] = useState("");
  // What the player still has to give, as the sheet opens.
  const [first] = useState(() =>
    !room && !address ? "address" : name ? "code" : "name",
  );
  const [device, setDevice] = useState<DeviceIdentity | null>(null);
  useEffect(() => {
    deviceIdentity()
      .then(setDevice)
      .catch(() => setDevice(null));
  }, []);
  const target = room ? (room.addresses[0] ?? "") : address.trim();
  const named = target !== "" && name.trim() !== "";
  // Part of a code is a wrong one, and a table that lets anyone in would say
  // nothing of it. Of a table in the list, going without has its own button.
  const ready =
    named && (code.length === CODE_LENGTH || (!room && code === ""));

  async function sitDown(withCode: string | undefined) {
    if (!named || joining) return;
    try {
      localStorage.setItem(NAME_KEY, name.trim());
    } catch {
      /* no storage; fine */
    }
    codeGiven(withCode !== undefined);
    if (!(await join(target, name.trim(), withCode, room?.endpoints))) return;
    const table = room ?? useTableStore.getState().session?.info;
    if (table) rememberCodeAsked(table);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (ready) void sitDown(code || undefined);
  }

  const label = "block pt-4 text-[15px] text-ink-200 first:pt-1";
  return (
    <Sheet
      title={room ? `Join ${room.name}` : "Join a table"}
      onClose={onClose}
    >
      {() => (
        <form onSubmit={submit}>
          {!room && (
            <label className={label}>
              The GM’s address
              <input
                ref={firstField}
                value={address}
                onChange={(event) => setAddress(event.target.value)}
                placeholder="192.168.1.20:51234"
                inputMode="url"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                className={`${FIELD} mt-1.5 h-[60px] text-lg`}
              />
            </label>
          )}
          <label className={label}>
            Your name
            <input
              ref={first === "name" ? firstField : undefined}
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="As the GM knows you"
              autoComplete="name"
              className={`${FIELD} mt-1.5 h-[60px] text-lg`}
            />
          </label>
          <label className={label}>
            Code from the GM
            <input
              ref={first === "code" ? firstField : undefined}
              value={code}
              onChange={(event) =>
                setCode(
                  event.target.value.replace(/\D/g, "").slice(0, CODE_LENGTH),
                )
              }
              inputMode="numeric"
              autoComplete="off"
              placeholder="6 digits"
              className={`${FIELD} mt-1.5 h-[72px] text-[32px] font-medium tracking-[0.32em] placeholder:text-xl placeholder:tracking-normal`}
            />
          </label>
          {error && (
            <p
              role="alert"
              className="mt-3 rounded-2xl bg-ink-700 px-4 py-3 text-[15px]"
            >
              {error}
            </p>
          )}
          <p className="mt-3 mb-5 text-sm leading-normal text-ink-300">
            With the code you also see the lines and veils this table agreed on.
            Once the GM pairs this phone with you, you don’t need it.
            {device?.fingerprint && (
              <>
                {" "}
                They see it as {device.label},{" "}
                <span className="font-mono">{device.fingerprint}</span>.
              </>
            )}
          </p>
          <div className="phone-submit flex gap-2">
            {room && (
              <button
                type="button"
                aria-label="Skip the code and sit down"
                disabled={!named || joining}
                onClick={() => void sitDown(undefined)}
                className={`${QUIET} min-h-[60px] rounded-[30px]`}
              >
                Skip
              </button>
            )}
            <button
              type="submit"
              disabled={!ready || joining}
              className={`${PRIMARY} min-h-[60px] flex-1 rounded-[30px] text-[17px]`}
            >
              {joining ? "Sitting down…" : "Sit down"}
            </button>
          </div>
        </form>
      )}
    </Sheet>
  );
}
