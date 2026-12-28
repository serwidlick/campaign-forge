import { X } from "lucide-react";

import { SkippedFilesNotice } from "@/components/SkippedFilesNotice";
import { SettingRecovery } from "@/features/campaign/SettingSaveControls";
import { useCampaignStore } from "@/stores/campaign-store";

export function ErrorBanner() {
  const error = useCampaignStore((s) => s.error);
  const clearError = useCampaignStore((s) => s.clearError);
  const retry = useCampaignStore((s) => s.failedNavigation);
  const navigate = useCampaignStore((s) => s.navigate);
  const draft = useCampaignStore((s) => s.unsavedSettings[0]);
  const resolve = useCampaignStore((s) => s.resolveSetting);
  if (!error && !draft) return <SkippedFilesNotice />;
  return (
    <>
      <SkippedFilesNotice />
      <div
        role="alert"
        className="flex items-start gap-3 border-b border-red-500/30 bg-red-500/10 px-4 py-2 text-sm text-red-200"
      >
        <span className="flex-1 break-words">
          {draft && `Unsaved ${draft.key} changes from a closed panel. `}
          {error}
        </span>
        {!draft && retry && retry.message === error && (
          <button
            type="button"
            className="shrink-0 underline"
            onClick={() => void navigate(retry.id, { pane: retry.pane })}
          >
            Retry opening page
          </button>
        )}
        {draft ? (
          <SettingRecovery
            retry={() => resolve(draft, "retry")}
            discard={() => void resolve(draft, "discard")}
          />
        ) : (
          <button
            type="button"
            onClick={clearError}
            aria-label="Dismiss"
            className="rounded p-0.5 hover:bg-red-500/20"
          >
            <X size={16} />
          </button>
        )}
      </div>
    </>
  );
}
