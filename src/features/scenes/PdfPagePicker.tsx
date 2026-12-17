import { ChevronLeft, ChevronRight, FileUp } from "lucide-react";
import pdfLicense from "pdfjs-dist/LICENSE?raw";
import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { Button } from "@/components/Button";
import { sceneCommand, errorMessage } from "@/lib/tauri";
import type { Media } from "./model";
import { choice, field } from "./scene-style";

const full = { left: 0, right: 0, top: 0, bottom: 0 };
const opposite = {
  left: "right",
  right: "left",
  top: "bottom",
  bottom: "top",
} as const;

interface Page {
  canvas: HTMLCanvasElement;
  count: number;
  number: number;
  file: File;
  src: string;
}

function crop(canvas: HTMLCanvasElement, edges: typeof full) {
  const { width, height } = canvas;
  const x = Math.ceil((edges.left * width) / 100);
  const y = Math.ceil((edges.top * height) / 100);
  const tile = document.createElement("canvas");
  tile.width = Math.max(0, width - x - Math.ceil((edges.right * width) / 100));
  tile.height = Math.max(
    0,
    height - y - Math.ceil((edges.bottom * height) / 100),
  );
  const ctx = tile.getContext("2d");
  if (!ctx || !tile.width || !tile.height)
    throw new Error("Choose a larger part of this page.");
  // No transform, scaling or clipping mask. Only approved source pixels
  // exist in the PNG, even when the image is reframed after import.
  ctx.drawImage(canvas, -x, -y);
  const src = tile.toDataURL("image/png");
  const prefix = "data:image/png;base64,";
  const maxEncodedLength = Math.ceil((16 * 1024 * 1024) / 3) * 4;
  if (!src.startsWith(prefix) || src.length - prefix.length > maxEncodedLength)
    throw new Error("This crop could not be prepared. Choose a smaller area.");
  return src;
}

export function PdfPagePicker({
  campaignId,
  refresh,
  onAdd,
}: {
  campaignId: string;
  refresh: () => Promise<void>;
  onAdd: (imageId: string) => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const [page, setPage] = useState<Page>();
  const [pending, setPending] = useState("1");
  const [edges, setEdges] = useState(full);
  const [preview, setPreview] = useState("");
  const [decoded, setDecoded] = useState(false);
  const [zoom, setZoom] = useState(false);
  const [name, setName] = useState("");
  const [imported, setImported] = useState<Media>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const render = useRef<AbortController | null>(null);
  const add = useRef(onAdd);
  useLayoutEffect(() => {
    add.current = onAdd;
  });
  useLayoutEffect(
    () => () => {
      render.current?.abort();
      render.current = null;
    },
    [campaignId],
  );

  async function load(file: File, number: number) {
    render.current?.abort();
    const job = new AbortController();
    render.current = job;
    setError("");
    setPage(undefined);
    setPreview("");
    setImported(undefined);
    setBusy(true);
    setPending(String(number));
    setEdges(full);
    const timeout = window.setTimeout(() => job.abort(), 30_000);
    try {
      const { renderPdfPage } = await import("./pdf-raster");
      const result = await renderPdfPage(file, number, job.signal);
      if (render.current !== job) return;
      setPage({ ...result, file, number, src: result.canvas.toDataURL() });
      setName("PDF page " + number);
    } catch (err) {
      if (render.current === job)
        setError(
          job.signal.aborted
            ? "Rendering took too long. Try a smaller PDF."
            : err instanceof Error && err.name === "PasswordException"
              ? "Choose an unlocked PDF."
              : "Cannot open this page. Choose a readable PDF up to 32 MiB and 5,000 pages.",
        );
    } finally {
      clearTimeout(timeout);
      if (render.current === job) setBusy(false);
    }
  }

  function review() {
    if (!page) return;
    try {
      setError("");
      setDecoded(false);
      setZoom(false);
      setPreview(crop(page.canvas, edges));
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  // Import creates a file even if inspection or approval subsequently fails.
  // Keep its identity for this review and recheck the exact crop on every retry.
  async function savePicture(job: AbortController) {
    const data = preview.split(",")[1];
    let picture = imported;
    if (!picture) {
      picture = await sceneCommand<Media>({
        action: "import",
        campaignId,
        name: name.trim(),
        data,
      });
      if (render.current !== job) return;
      setImported(picture);
    }
    const stored = await sceneCommand<{ data: string; revision: string }>({
      action: "inspect",
      campaignId,
      id: picture.id,
    });
    if (render.current !== job) return;
    if (stored.data !== data || stored.revision !== picture.revision)
      throw new Error(
        "The imported picture changed. Review it again in Media.",
      );
    if (picture.approved) return picture;
    const result = await sceneCommand<Media>({
      action: "approve",
      campaignId,
      id: picture.id,
      revision: picture.revision,
      approved: true,
    });
    if (render.current !== job) return;
    if (!result.approved || result.id !== picture.id)
      throw new Error("Check the imported picture in Media.");
    setImported(result);
    return result;
  }

  async function approve() {
    const job = render.current;
    if (!job || !decoded || !preview || busy) return;
    setBusy(true);
    setError("");
    try {
      let result;
      try {
        result = await savePicture(job);
      } finally {
        if (render.current === job) await refresh();
      }
      if (result && render.current === job) add.current(result.id);
    } catch (err) {
      if (render.current === job) setError(errorMessage(err));
    } finally {
      if (render.current === job) setBusy(false);
    }
  }

  const start = useRef<{ x: number; y: number } | null>(null);
  function point(e: PointerEvent<HTMLDivElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    const percent = (n: number) =>
      Math.round(Math.min(100, Math.max(0, n * 100)));
    return {
      x: percent((e.clientX - box.left) / box.width),
      y: percent((e.clientY - box.top) / box.height),
    };
  }

  const changed = page && Number(pending) !== page.number;
  return (
    <div className="flex min-w-0 flex-col gap-2 text-xs text-ink-300">
      {!preview && (
        <>
          <input
            ref={picker}
            className="hidden"
            type="file"
            accept="application/pdf,.pdf"
            aria-label="PDF file"
            onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = "";
              if (file) void load(file, 1);
            }}
          />
          <div className="flex flex-wrap items-center justify-between gap-1">
            <Button
              size="sm"
              variant={page ? "ghost" : "primary"}
              disabled={busy}
              onClick={() => picker.current?.click()}
            >
              <FileUp size={15} />
              {page ? "Change PDF" : "Choose PDF"}
            </Button>
            <span>Private · 32 MiB max</span>
          </div>
          {!page && !busy && (
            <>
              <p>
                Pick a local PDF and crop one page. Only the image you approve
                goes into the campaign. It stays the same if the PDF changes.
              </p>
              <details className="text-ink-400">
                <summary className="cursor-pointer">
                  PDF.js · Apache License 2.0
                </summary>
                <pre
                  tabIndex={0}
                  className="mt-1 max-h-40 select-text overflow-auto whitespace-pre-wrap"
                >
                  {pdfLicense}
                </pre>
              </details>
            </>
          )}
          {page && (
            <>
              <form
                className="flex flex-wrap items-center gap-1"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (changed) void load(page.file, Number(pending));
                }}
              >
                <button
                  className={choice}
                  aria-label="Previous PDF page"
                  type="button"
                  disabled={page.number === 1}
                  onClick={() => void load(page.file, page.number - 1)}
                >
                  <ChevronLeft size={14} />
                </button>
                <label className="flex items-center gap-1">
                  Page
                  <input
                    className={field + " w-16!"}
                    aria-label="PDF page number"
                    type="number"
                    required
                    min={1}
                    max={page.count}
                    value={pending}
                    onChange={(e) => setPending(e.target.value)}
                  />
                  of {page.count}
                </label>
                <button
                  className={choice}
                  aria-label="Next PDF page"
                  type="button"
                  disabled={page.number === page.count}
                  onClick={() => void load(page.file, page.number + 1)}
                >
                  <ChevronRight size={14} />
                </button>
                {changed && (
                  <Button size="sm" type="submit">
                    Go
                  </Button>
                )}
              </form>
              <div
                className="relative mx-auto touch-none overflow-hidden bg-ink-950 cursor-crosshair"
                style={{
                  width:
                    "min(100%, " +
                    (32 * page.canvas.width) / page.canvas.height +
                    "dvh)",
                  aspectRatio: page.canvas.width / page.canvas.height,
                }}
                onPointerDown={(e) => {
                  if (!e.isPrimary || e.button !== 0) return;
                  start.current = point(e);
                  e.currentTarget.setPointerCapture(e.pointerId);
                }}
                onPointerMove={(e) => {
                  const a = start.current;
                  if (!a || !e.currentTarget.hasPointerCapture(e.pointerId))
                    return;
                  const b = point(e);
                  if (a.x !== b.x && a.y !== b.y)
                    setEdges({
                      top: Math.min(a.y, b.y),
                      left: Math.min(a.x, b.x),
                      bottom: 100 - Math.max(a.y, b.y),
                      right: 100 - Math.max(a.x, b.x),
                    });
                }}
                onLostPointerCapture={() => {
                  start.current = null;
                }}
              >
                <img
                  className="pointer-events-none w-full select-none"
                  alt={"Private page " + page.number}
                  src={page.src}
                />
                <span
                  className="pointer-events-none absolute shadow-[0_0_0_100vmax_rgb(0_0_0/65%)] ring-2 ring-ember-400 ring-inset"
                  style={{
                    inset:
                      [edges.top, edges.right, edges.bottom, edges.left].join(
                        "% ",
                      ) + "%",
                  }}
                />
              </div>
              <p>Drag a box or trim each edge by percentage.</p>
              <div className="grid grid-cols-2 gap-x-3 gap-y-1">
                {(["left", "right", "top", "bottom"] as const).map((edge) => (
                  <label
                    key={edge}
                    className="grid grid-cols-[2.2rem_1fr_2rem] items-center gap-1"
                  >
                    <span className="capitalize">{edge}</span>
                    <input
                      aria-label={"Trim " + edge}
                      className="w-full accent-ember-400"
                      type="range"
                      min={0}
                      max={99 - edges[opposite[edge]]}
                      value={edges[edge]}
                      onChange={(e) =>
                        setEdges({ ...edges, [edge]: Number(e.target.value) })
                      }
                    />
                    <span className="text-right tabular-nums">
                      {edges[edge]}%
                    </span>
                  </label>
                ))}
              </div>
              <div className="flex flex-wrap justify-between gap-1">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setEdges(full)}
                >
                  Reset crop
                </Button>
                <Button size="sm" disabled={!!changed} onClick={review}>
                  Review crop
                </Button>
              </div>
            </>
          )}
        </>
      )}
      {preview && (
        <>
          <p>
            Players can see everything in this image. Check for private details
            that were hidden by annotations or form fields in the PDF.
          </p>
          <div className="max-h-[34dvh] overflow-auto rounded bg-ink-950">
            <img
              alt="Picture to approve"
              src={preview}
              className={
                zoom ? "max-w-none" : "mx-auto max-h-[34dvh] object-contain"
              }
              onLoad={() => setDecoded(true)}
              onError={() => setError("Unable to preview this crop.")}
            />
          </div>
          <button
            type="button"
            className={choice + " self-start"}
            onClick={() => setZoom(!zoom)}
          >
            {zoom ? "Fit preview" : "Actual size"}
          </button>
          <label>
            Picture name
            <input
              value={name}
              maxLength={160}
              disabled={busy || !!imported}
              className={field}
              onChange={(e) => setName(e.currentTarget.value)}
            />
          </label>
          <div className="flex flex-wrap justify-between gap-2">
            {imported ? (
              <span className="self-center text-ink-400">Saved in Media</span>
            ) : (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  setPreview("");
                  setError("");
                }}
              >
                Back to crop
              </Button>
            )}
            <Button
              size="sm"
              disabled={busy || !decoded || !name.trim()}
              onClick={() => void approve()}
            >
              {imported?.approved ? "Add picture" : "Approve and add"}
            </Button>
          </div>
        </>
      )}
      {busy && (
        <p role="status">{preview ? "Saving picture…" : "Rendering page…"}</p>
      )}
      {error && (
        <p role="alert" className="text-amber-200">
          {error}
        </p>
      )}
    </div>
  );
}
