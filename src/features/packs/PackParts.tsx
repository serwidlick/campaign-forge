import { X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { Button } from "@/components/Button";
import { formatBytes } from "@/features/documents/document-model";
import { adventurePack, errorMessage } from "@/lib/tauri";
import type { ImportProgress, PackView } from "@/lib/types";
import {
  SIDE,
  usePackStore,
  type PackSide,
  type PackWork,
} from "@/stores/pack-store";

/** The frame both pack panels share: title, error line and content. */
export function PackFrame({
  side,
  icon,
  title,
  restart,
  onClose,
  children,
}: {
  side: PackSide;
  icon: ReactNode;
  title: string;
  /** What the button that starts again says, when there is one. */
  restart?: { label: string; onClick: () => void };
  onClose: () => void;
  children: ReactNode;
}) {
  const error = usePackStore((s) => s.error);
  const work = usePackStore((s) => s.work);
  const clearError = usePackStore((s) => s.clearError);
  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-2 border-b border-ink-800 px-4 py-2">
        {icon}
        <h2 className="text-sm font-semibold">{title}</h2>
        <span className="flex-1" />
        {restart && !work && (
          <Button size="sm" variant="ghost" onClick={restart.onClick}>
            {restart.label}
          </Button>
        )}
        <button
          type="button"
          onClick={onClose}
          title="Close"
          aria-label="Close"
          className="rounded-md p-1.5 text-ink-400 hover:bg-ink-800 hover:text-ink-200"
        >
          <X size={14} />
        </button>
      </header>
      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 border-b border-red-500/30 bg-red-500/10 px-4 py-2 text-xs text-red-200"
        >
          <span className="flex-1 break-words">{error}</span>
          <button type="button" onClick={clearError} aria-label="Dismiss">
            <X size={14} />
          </button>
        </div>
      )}
      <div className="flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto max-w-4xl">
          {!work ? (
            children
          ) : SIDE[work] === side ? (
            <Working work={work} />
          ) : (
            <p role="status" className="py-12 text-center text-sm text-ink-300">
              {side === "export"
                ? "A pack is being imported. You can make yours when it is done."
                : "A pack is being made. You can import one when it is done."}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

const PHASES: Record<ImportProgress["phase"], string> = {
  scanning: "Checking every file",
  comparing: "Reading the pack",
  copying: "Preparing pages and pictures",
  writing: "Preparing pages",
  saving: "Saving",
};

const STARTS: Record<PackWork, string> = {
  building: "Starting",
  saving: "Choose where to save the pack",
  opening: "Choose a pack",
  importing: "Starting",
};

function Working({ work }: { work: PackWork }) {
  const progress = usePackStore((s) => s.progress);
  const cancel = usePackStore((s) => s.cancel);
  return (
    <section className="flex flex-col items-center gap-4 py-12 text-sm text-ink-300">
      <p role="status">{progress ? PHASES[progress.phase] : STARTS[work]}…</p>
      {progress && progress.total > 0 && (
        <progress
          max={progress.total}
          value={progress.done}
          aria-label={PHASES[progress.phase]}
          className="w-64 accent-ember-500"
        />
      )}
      <Button
        variant="ghost"
        onClick={cancel}
        disabled={progress?.phase === "saving"}
      >
        Cancel
      </Button>
      {work === "importing" && progress?.phase !== "saving" && (
        <p className="text-xs text-ink-500">
          Nothing has been written to the campaign yet.
        </p>
      )}
    </section>
  );
}

/** Text fetched when it is first shown, exactly as the file has it. */
export function FileText({
  label,
  load,
}: {
  label: string;
  /** Keep its identity while the text stays the same. */
  load: () => Promise<string>;
}) {
  const [shown, setShown] = useState<{ text?: string; error?: string }>({});
  useEffect(() => {
    let current = true;
    load()
      .then((text) => current && setShown({ text }))
      .catch((e: unknown) => current && setShown({ error: errorMessage(e) }));
    return () => {
      current = false;
    };
  }, [load]);
  if (shown.error)
    return (
      <p role="alert" className="text-red-200">
        {shown.error}
      </p>
    );
  if (shown.text === undefined) return <p role="status">Loading…</p>;
  return (
    <pre
      tabIndex={0}
      aria-label={label}
      className="max-h-96 overflow-auto rounded bg-ink-950 p-3 font-mono text-xs break-words whitespace-pre-wrap text-ink-200"
    >
      {shown.text}
    </pre>
  );
}

async function readText(token: string, path: string) {
  return new TextDecoder().decode(await adventurePack.file(token, path));
}

const TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  mp4: "video/mp4",
  m4a: "audio/mp4",
};
/** A larger film is not loaded whole just to look at it. */
const MAX_PLAYED = 64 * 1024 * 1024;

/** The pictures, PDFs and recordings in a pack, each with its size. */
export function PackFiles({ pack }: { pack: PackView }) {
  const [open, setOpen] = useState<string | null>(null);
  if (pack.files.length === 0) return null;
  return (
    <section className="space-y-2">
      <h4 className="text-sm font-semibold">
        Pictures and other files ({pack.files.length})
      </h4>
      <ul className="space-y-1 text-xs text-ink-300">
        {pack.files.map((file) => {
          const type =
            file.bytes <= MAX_PLAYED
              ? TYPES[file.path.split(".").pop() ?? ""]
              : undefined;
          const text = file.path.endsWith(".txt");
          return (
            <li
              key={file.path}
              className="rounded-lg border border-ink-800 bg-ink-900/60 px-3 py-2"
            >
              <div className="flex flex-wrap items-center gap-3">
                <span className="min-w-0 flex-1 truncate">
                  {file.name && `${file.name} · `}
                  <span className="font-mono">{file.path}</span>
                </span>
                <span className="text-ink-500">
                  {file.size && `${file.size[0]} × ${file.size[1]} · `}
                  {formatBytes(file.bytes)}
                </span>
                {(type || text) && (
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-expanded={open === file.path}
                    aria-label={`Show ${file.path}`}
                    onClick={() =>
                      setOpen(open === file.path ? null : file.path)
                    }
                  >
                    {open === file.path ? "Hide" : "Show"}
                  </Button>
                )}
              </div>
              {open === file.path &&
                (type ? (
                  <PackMedia token={pack.token} path={file.path} type={type} />
                ) : (
                  <PackText token={pack.token} path={file.path} />
                ))}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** One text file of the open pack. */
export function PackText({ token, path }: { token: string; path: string }) {
  const [load] = useState(() => () => readText(token, path));
  return <FileText label={path} load={load} />;
}

function PackMedia({
  token,
  path,
  type,
}: {
  token: string;
  path: string;
  type: string;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let made: string | null = null;
    let current = true;
    adventurePack
      .file(token, path)
      .then((bytes) => {
        if (!current) return;
        made = URL.createObjectURL(new Blob([bytes], { type }));
        setUrl(made);
      })
      .catch((e: unknown) => current && setError(errorMessage(e)));
    return () => {
      current = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [token, path, type]);
  if (error) return <p role="alert">{error}</p>;
  if (!url) return <p role="status">Loading…</p>;
  if (type === "video/mp4")
    return (
      <video
        src={url}
        aria-label={path}
        controls
        disablePictureInPicture
        disableRemotePlayback
        className="mt-2 max-h-80 max-w-full rounded"
      />
    );
  if (type === "audio/mp4")
    return <audio src={url} aria-label={path} controls className="mt-2" />;
  return (
    <img
      src={url}
      alt={path}
      className="mt-2 max-h-80 max-w-full rounded object-contain"
    />
  );
}

/** Who made the pack, what it is and on what terms. */
export function PackCover({ pack }: { pack: PackView }) {
  return (
    <div className="space-y-2 text-sm text-ink-300">
      <h3 className="text-base font-semibold break-words text-ink-100">
        {pack.title}
      </h3>
      <p className="text-xs text-ink-400">
        {pack.author ? `By ${pack.author} · ` : ""}Release {pack.release} ·{" "}
        {formatBytes(pack.bytes)}
      </p>
      {pack.description && (
        <p className="break-words whitespace-pre-wrap">{pack.description}</p>
      )}
      {pack.contentNotes.length > 0 && (
        <p>
          <span className="text-ink-100">Content notes:</span>{" "}
          {pack.contentNotes.join(", ")}
        </p>
      )}
      <p className="break-words whitespace-pre-wrap">
        <span className="text-ink-100">Terms:</span>{" "}
        {pack.terms || "The author gave no licence or terms."}
      </p>
    </div>
  );
}

export function Notes({ items }: { items: string[] }) {
  if (items.length === 0) return null;
  return (
    <ul className="space-y-1 text-xs text-amber-200">
      {items.map((item) => (
        <li key={item} className="break-words">
          {item}
        </li>
      ))}
    </ul>
  );
}
