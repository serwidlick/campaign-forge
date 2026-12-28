import { create } from "zustand";

/**
 * The one-time warning about older hosts, once per campaign on this device:
 * due from the first status the GM sets, until they close it.
 */
type Warning = "due" | "seen";

const key = (campaignId: string) => `cf.questStatusWarning.${campaignId}`;

const useWarnings = create<Record<string, Warning | undefined>>(() => ({}));

function read(campaignId: string, kept: Warning | undefined): Warning | null {
  if (kept) return kept;
  try {
    const stored = localStorage.getItem(key(campaignId));
    return stored === "due" || stored === "seen" ? stored : null;
  } catch {
    return null;
  }
}

function write(campaignId: string, warning: Warning) {
  useWarnings.setState({ [campaignId]: warning });
  try {
    localStorage.setItem(key(campaignId), warning);
  } catch {
    // Without local storage it lasts for this run of the app.
  }
}

/** The GM is setting a status in this campaign. */
export function warnOfOldHosts(campaignId: string) {
  if (!read(campaignId, useWarnings.getState()[campaignId]))
    write(campaignId, "due");
}

export function closeWarning(campaignId: string) {
  write(campaignId, "seen");
}

export function useWarningDue(campaignId: string | undefined): boolean {
  const kept = useWarnings((s) => (campaignId ? s[campaignId] : undefined));
  return !!campaignId && read(campaignId, kept) === "due";
}
