import { sameJson } from "@/features/factions/clock-model";
import { isSettingChanged, type CampaignMeta } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";

const store = useCampaignStore.getState;

export function openCampaign(): CampaignMeta {
  const { campaign } = store();
  if (!campaign) throw new Error("The campaign was closed.");
  return campaign;
}

export function sameCampaign(opened: CampaignMeta): CampaignMeta {
  const { campaign } = store();
  if (campaign?.id !== opened.id || campaign.path !== opened.path)
    throw new Error("The campaign was closed.");
  return campaign;
}

/** Moves the store's error to whoever asked, who shows it in place. */
export function takeError(): string {
  const { error, clearError } = store();
  if (error) clearError();
  return error ?? "The change could not be saved.";
}

const attempts = new Set<Promise<boolean>>();
let retries: Promise<unknown> = Promise.resolve();

/**
 * Applies one edit to a setting in `campaign.json`. When it was refused
 * because somebody else changed the setting first, the edit is worked out
 * once more on their copy; it throws there if the part it is about is what
 * they changed. Throws what went wrong when nothing was saved.
 */
export async function editSetting(
  key: "clocks" | "looseEnds" | "worldReview",
  edit: (raw: unknown, campaign: CampaignMeta) => unknown,
): Promise<void> {
  const opened = openCampaign();
  const apply = async () => {
    const campaign = sameCampaign(opened);
    const next = edit(campaign[key], campaign);
    return (
      sameJson(next, campaign[key]) ||
      store().updateCampaignSettings({ [key]: next })
    );
  };
  const attempt = apply();
  attempts.add(attempt);
  try {
    if (await attempt) return;
  } finally {
    attempts.delete(attempt);
  }
  const problem = takeError();
  if (!isSettingChanged(problem)) throw new Error(problem);
  const retry = retries.then(async () => {
    // A later edit still being refused would put its older copy back.
    await Promise.allSettled(attempts);
    await store().reloadCampaignMeta();
    if (!(await apply())) throw new Error(takeError());
  });
  retries = retry.catch(() => undefined);
  await retry;
}
