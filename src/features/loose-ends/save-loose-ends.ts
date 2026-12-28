import { editSetting } from "@/features/campaign/edit-setting";
import { errorMessage } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";

/** Applies one edit to `looseEnds`. False when it was not saved; the store
 *  then has the old value back, and its error says why. */
export async function editLooseEnds(
  edit: (raw: unknown) => unknown,
): Promise<boolean> {
  const store = useCampaignStore.getState;
  const opened = store().campaign;
  try {
    await editSetting("looseEnds", edit);
    return true;
  } catch (e) {
    const { campaign, setError } = store();
    // A campaign opened since then has nothing to do with it.
    if (opened && campaign?.id === opened.id && campaign.path === opened.path)
      setError(errorMessage(e));
    return false;
  }
}
