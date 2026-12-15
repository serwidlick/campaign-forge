import { FileImage } from "lucide-react";

import { formatBytes } from "@/features/documents/document-model";
import { Detail, details, PrivateNote } from "./ClipPreview";
import type { Media } from "./model";

/** A picture: its private preview, details and screen approval. */
export function PictureDetail({
  picture,
  src,
  manage,
  usedIn,
  restoredMissing,
  canApprove,
  decoded,
  failed,
  approve,
}: {
  picture: Media;
  /** The decoded picture for this revision, once read. */
  src?: string;
  manage: boolean;
  usedIn: string;
  /** Recently deleted scenes use it: deleting leaves them a gap. */
  restoredMissing: boolean;
  canApprove: boolean;
  decoded: () => void;
  failed: () => void;
  approve: () => void;
}) {
  return (
    <>
      <header className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <FileImage size={18} aria-hidden className="shrink-0 text-ink-300" />
        <h3
          className="min-w-0 truncate text-[15px] font-semibold text-ink-100"
          title={picture.name}
        >
          {picture.name}
        </h3>
        {picture.size !== undefined && (
          <span className="ml-auto text-xs tabular-nums text-ink-300">
            {formatBytes(picture.size)} original
          </span>
        )}
      </header>
      <div className="grid gap-4 @min-[30rem]/detail:grid-cols-[15.5rem_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-1.5">
          {src ? (
            <img
              key={picture.revision}
              className="h-44 w-full rounded-lg bg-ink-950 object-contain"
              alt={picture.name}
              onLoad={decoded}
              onError={failed}
              src={src}
            />
          ) : (
            <div className="flex h-44 items-center justify-center rounded-lg bg-ink-950 text-ink-400">
              <FileImage size={36} aria-hidden />
            </div>
          )}
          <PrivateNote />
        </div>
        <dl className={details}>
          {manage && picture.size !== undefined && (
            <Detail term="Source">
              {picture.name}
              <span className="block tabular-nums text-ink-400">
                {formatBytes(picture.size)}
              </span>
            </Detail>
          )}
          <Detail term="Used in">{usedIn}</Detail>
          <Detail term="Screens">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                className="accent-ember-400"
                checked={picture.approved}
                disabled={!picture.approved && !canApprove}
                onChange={approve}
              />
              Available for screens
            </label>
            <span className="mt-1 block text-ink-400">
              Removing access or deleting the picture clears screens using it.
            </span>
          </Detail>
        </dl>
      </div>
      {restoredMissing && (
        <p className="text-xs text-amber-200">
          If you delete this picture, it will be missing from restored scenes.
        </p>
      )}
    </>
  );
}
