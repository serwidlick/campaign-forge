import { getVersion } from "@tauri-apps/api/app";
import { useEffect, useState } from "react";

import { useUpdateStore } from "./updater";
import { WhatsNewPanel } from "./WhatsNewPanel";

/** "Campaign Forge 0.1.0 · What's new · Check for updates", for the footer. */
export function VersionLine() {
  const [reading, setReading] = useState(false);
  const [version, setVersion] = useState<string | null>(null);
  const phase = useUpdateStore((s) => s.phase);
  const upToDate = useUpdateStore((s) => s.upToDate);
  const error = useUpdateStore((s) => s.error);
  const update = useUpdateStore((s) => s.update);
  const check = useUpdateStore((s) => s.check);

  useEffect(() => {
    getVersion()
      .then(setVersion)
      .catch(() => setVersion(null));
  }, []);

  const status =
    phase === "checking"
      ? "Checking…"
      : phase === "error" && error
        ? `Could not check: ${error}`
        : update
          ? `${update.version} is available`
          : upToDate
            ? "Up to date"
            : null;

  return (
    <span>
      Campaign Forge {version ?? ""}
      {" · "}
      <button
        type="button"
        onClick={() => setReading(true)}
        className="text-ink-300 hover:text-ember-300"
      >
        What’s new
      </button>
      {reading && <WhatsNewPanel close={() => setReading(false)} />}
      {" · "}
      <button
        type="button"
        onClick={() => void check({ manual: true })}
        disabled={phase === "checking"}
        className="text-ink-300 hover:text-ember-300 disabled:opacity-60"
      >
        Check for updates
      </button>
      {status && <span className="ml-2">{status}</span>}
    </span>
  );
}
