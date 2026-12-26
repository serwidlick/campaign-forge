import { useCampaignStore } from "@/stores/campaign-store";

/** How `patch_campaign` refuses a setting that is no longer what we read. */
const REFUSED = "changed elsewhere";

const attempts = new Set<Promise<boolean>>();
let retries: Promise<unknown> = Promise.resolve();

/**
 * Applies one edit to `looseEnds` in `campaign.json`. If another GM changed
 * it first, the same edit goes on top of their copy, once. False when it was
 * not saved; the store has then put the old value back and set its error.
 */
export async function editLooseEnds(
  edit: (raw: unknown) => unknown,
): Promise<boolean> {
  const store = useCampaignStore.getState;
  const opened = store().campaign;
  if (!opened) return false;
  const apply = async () => {
    const { campaign, updateCampaignSettings } = store();
    if (campaign?.id !== opened.id || campaign.path !== opened.path)
      return false;
    return updateCampaignSettings({ looseEnds: edit(campaign.looseEnds) });
  };

  const attempt = apply();
  attempts.add(attempt);
  const saved = await attempt;
  attempts.delete(attempt);
  if (saved) return true;
  const refusal = store().error;
  if (!refusal?.includes(REFUSED)) return false;

  const retry = retries.then(async () => {
    // A later edit still being refused would put its older copy back.
    await Promise.all(attempts);
    await store().reloadCampaignMeta();
    const kept = await apply();
    if (kept && store().error === refusal) store().clearError();
    return kept;
  });
  retries = retry;
  return retry;
}
