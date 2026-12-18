import { getDocument, PDFWorker, Util } from "pdfjs-dist";
import Parser from "pdfjs-dist/build/pdf.worker.min.mjs?worker";
import { pageEvidence, type Evidence, type Glyph } from "./character-draft";

export interface CharacterPage {
  page: number;
  image: string;
  evidence: Evidence[];
  warning: string;
}
export async function digest(bytes: ArrayBuffer) {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

// Local only. PDF.js resolves inherited AcroForm names and values on each
// page. Keep form data apart from the raster used for opt-in scan help.
export async function inspectCharacter(
  bytes: ArrayBuffer,
  signal: AbortSignal,
) {
  if (!bytes.byteLength || bytes.byteLength > 32 * 1024 * 1024)
    throw new Error("Choose a PDF up to 32 MiB.");
  const hash = await digest(bytes);
  signal.throwIfAborted();
  const port = new Parser();
  const worker = PDFWorker.create({ port });
  const task = getDocument({
    data: bytes,
    worker,
    useWorkerFetch: false,
    useSystemFonts: true,
    useWasm: false,
    enableXfa: false,
    stopAtErrors: true,
    canvasMaxAreaInBytes: 16 * 1024 * 1024,
    maxImageSize: 16 * 1024 * 1024,
  });
  async function inspect() {
    const doc = await task.promise;
    if (doc.numPages > 20)
      throw new Error("Choose a character sheet of at most 20 pages.");
    const pages: CharacterPage[] = [];
    let chars = 0,
      count = 0,
      imageSize = 0;
    for (let n = 1; n <= doc.numPages; n++) {
      signal.throwIfAborted();
      const page = await doc.getPage(n);
      const { width, height } = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({
        scale: Math.min(
          1550 / Math.max(width, height),
          Math.sqrt(1_500_000 / (width * height)),
        ),
      });
      if (![viewport.width, viewport.height].every((v) => v >= 1 && v < 1551))
        throw new Error("Unsupported page size.");
      const widgets: Evidence[] = [],
        glyphs: Glyph[] = [];
      const warnings: string[] = [];
      try {
        const annotations: unknown[] = await page.getAnnotations({
          intent: "display",
        });
        for (const raw of annotations) {
          const a = raw as Record<string, unknown>;
          if (!a.fieldName || a.subtype !== "Widget" || a.password) continue;
          // Convert both corners so the bounds also work on rotated pages.
          let position;
          if (Array.isArray(a.rect) && a.rect.length === 4) {
            const [x1, y1] = viewport.convertToViewportPoint(
              a.rect[0],
              a.rect[1],
            );
            const [x2, y2] = viewport.convertToViewportPoint(
              a.rect[2],
              a.rect[3],
            );
            position = {
              x: Math.min(x1, x2),
              y: Math.min(y1, y2),
              width: Math.abs(x2 - x1),
              height: Math.abs(y2 - y1),
            };
          }
          const name = String(a.fieldName).split(".").at(-1)!;
          const value = Array.isArray(a.fieldValue)
            ? a.fieldValue.join(", ")
            : String(a.fieldValue ?? "");
          if (a.radioButton && a.buttonValue !== value) continue;
          const printable = a.checkBox
            ? value === "Off" || !value
              ? "Off"
              : "Yes"
            : value;
          chars += name.length + printable.length;
          widgets.push({
            page: n,
            name,
            origin: String(a.fieldName),
            value: printable,
            ...position,
          });
        }
      } catch {
        warnings.push("Some form fields could not be read.");
      }
      try {
        const content = await page.getTextContent();
        for (const item of content.items) {
          if (!("str" in item) || !item.str.trim()) continue;
          const [, , , , x, y] = Util.transform(
            viewport.transform,
            item.transform,
          );
          chars += item.str.length;
          glyphs.push({
            text: item.str.trim(),
            x,
            y,
            width: item.width * viewport.scale,
            height: item.height * viewport.scale,
          });
        }
      } catch {
        warnings.push("Some printed text could not be read.");
      }
      count += widgets.length + glyphs.length;
      if (
        chars > 300_000 ||
        count > 18_000 ||
        widgets.length > 2000 ||
        glyphs.length > 3500
      )
        throw new Error(
          "Too much page data. Choose a smaller PDF or enter the sheet manually.",
        );
      if (!widgets.length && !glyphs.length)
        warnings.push(
          "Image or empty page. Enter details by hand or opt in to scan help.",
        );
      let image = "";
      const canvas = document.createElement("canvas");
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      try {
        signal.throwIfAborted();
        const job = page.render({ canvas, viewport });
        const cancel = () => job.cancel();
        signal.addEventListener("abort", cancel, { once: true });
        try {
          await job.promise;
        } finally {
          signal.removeEventListener("abort", cancel);
        }
        image = canvas.toDataURL("image/jpeg", 0.88);
      } catch {
        warnings.push("Preview unavailable. Check this page in the original.");
      } finally {
        canvas.width = canvas.height = 0;
        page.cleanup();
      }
      signal.throwIfAborted();
      imageSize += image.length;
      if (imageSize > 28_000_000)
        throw new Error(
          "Page previews exceed the memory limit. Choose a smaller PDF.",
        );
      pages.push({
        page: n,
        image,
        evidence: pageEvidence(n, glyphs, widgets),
        warning: warnings.join(" "),
      });
    }
    return { hash, pages };
  }
  try {
    return await Promise.race([
      inspect(),
      new Promise<never>((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        });
        port.onerror = () =>
          reject(new Error("The PDF reader could not start."));
      }),
    ]);
  } finally {
    const stop = () => {
      worker.destroy();
      port.terminate();
    };
    if (signal.aborted) stop();
    else
      void task
        .destroy()
        .catch(() => {})
        .finally(stop);
  }
}
