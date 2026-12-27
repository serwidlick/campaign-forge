import "@/lib/turn-alert.css";

import { useEffect, useRef } from "react";

import type { TurnAlerts } from "@/lib/turn-alert.js";
import { mountTurnBanner, mountTurnSettings } from "@/lib/turn-banner.js";

/** "You're up, Bram", over whatever the player has open. The banner is the
 *  phone page's own (src/lib/turn-banner.js). */
export function TurnBanner({
  alerts,
  onOpen,
}: {
  alerts: TurnAlerts;
  onOpen: (encounter: string) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const parent = host.current;
    if (parent) return mountTurnBanner({ parent, alerts, onOpen });
  }, [alerts, onOpen]);
  return <div ref={host} className="relative z-10 shrink-0" />;
}

/** The bell: this device's choices for turn alerts and buzzing. */
export function TurnSettings({ alerts }: { alerts: TurnAlerts }) {
  const host = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const parent = host.current;
    if (parent) return mountTurnSettings({ parent, alerts });
  }, [alerts]);
  return (
    <span
      ref={host}
      className="inline-flex [&>button]:cursor-pointer [&>button]:rounded-md [&>button]:p-1 [&>button]:text-ink-400 [&>button]:hover:bg-ink-800 [&>button]:hover:text-ink-200"
    />
  );
}
