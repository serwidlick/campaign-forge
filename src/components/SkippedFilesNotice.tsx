import { useState } from "react";
import { X } from "lucide-react";

import { useCampaignStore } from "@/stores/campaign-store";

/** Files the campaign could not read. They are left alone on disk and kept
 *  out of every list, so the GM is told once which ones to look at. */
export function SkippedFilesNotice() {
  const files = useCampaignStore((s) => s.skippedFiles);
  const dismissed = useCampaignStore((s) => s.skippedDismissed);
  const dismiss = useCampaignStore((s) => s.dismissSkippedFiles);
  const [open, setOpen] = useState(false);
  if (files.length === 0 || JSON.stringify(files) === dismissed) return null;
  const count = files.length === 1 ? "1 file" : `${files.length} files`;
  return (
    <div
      role="status"
      className="flex items-start gap-3 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-sm text-amber-100"
    >
      <div className="min-w-0 flex-1">
        <span>
          {count} in the campaign folder could not be read and{" "}
          {files.length === 1 ? "was" : "were"} left out. Nothing was changed on
          disk.{" "}
        </span>
        <button
          type="button"
          className="underline"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? "Hide files" : "Show files"}
        </button>
        {open && (
          <ul className="mt-1 max-h-40 space-y-0.5 overflow-y-auto text-xs">
            {files.map((file) => (
              <li key={file.path} className="break-words">
                <span className="font-mono">{file.path}</span>: {file.reason}
              </li>
            ))}
          </ul>
        )}
      </div>
      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss"
        className="shrink-0 rounded p-0.5 hover:bg-amber-500/20"
      >
        <X size={16} />
      </button>
    </div>
  );
}
