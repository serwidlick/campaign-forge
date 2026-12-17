import { AnnotationMode, getDocument, PDFWorker } from "pdfjs-dist";
import Parser from "pdfjs-dist/build/pdf.worker.min.mjs?worker";

// A page is deliberately a snapshot. Retain neither the document nor a
// reference to its path in the campaign. Rendering another page starts fresh.
export async function renderPdfPage(
  file: File,
  pageNumber: number,
  signal: AbortSignal,
) {
  if (!file.size || file.size > 32 * 1024 * 1024)
    throw new Error("Choose a non-empty PDF up to 32 MiB.");
  const data = await file.arrayBuffer();
  signal.throwIfAborted();
  const port = new Parser();
  const worker = PDFWorker.create({ port });
  const task = getDocument({
    data,
    worker,
    // No URL, viewer, XFA forms, document actions or remote asset bases.
    // PDF.js uses embedded data and locally installed substitute fonts.
    useWorkerFetch: false,
    useSystemFonts: true,
    useWasm: false,
    enableXfa: false,
    stopAtErrors: true,
    canvasMaxAreaInBytes: 16 * 1024 * 1024,
    maxImageSize: 16 * 1024 * 1024,
  });
  async function draw() {
    const doc = await task.promise;
    if (doc.numPages > 5000)
      throw new Error("Use a PDF with at most 5,000 pages.");
    const page = await doc.getPage(pageNumber);
    const { width, height } = page.getViewport({ scale: 1 });
    // 3 megapixels leave ample room for a lossless PNG under the Rust
    // picture import limit (16 MiB), even for noisy scans.
    const scale = Math.min(
      2560 / Math.max(width, height),
      Math.sqrt(3_000_000 / (width * height)),
    );
    const viewport = page.getViewport({ scale });
    if (![viewport.width, viewport.height].every((v) => v >= 1 && v < 2561))
      throw new Error("The page dimensions are outside the supported range.");
    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    const job = page.render({
      canvas,
      viewport,
      annotationMode: AnnotationMode.DISABLE,
    });
    signal.addEventListener("abort", () => job.cancel(), { once: true });
    await job.promise;
    return { canvas, count: doc.numPages };
  }
  try {
    return await Promise.race([
      draw(),
      new Promise<never>((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        });
        port.onerror = () =>
          reject(new Error("The PDF reader could not start."));
      }),
    ]);
  } finally {
    // A cancelled or broken worker may never answer destroy().
    const stop = () => {
      worker.destroy();
      port.terminate();
    };
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
    void task
      .destroy()
      .catch(() => {})
      .finally(stop);
  }
}
