import assert from "node:assert/strict";

// Synthetic document. First page red. Second page green and blue with
// a red stamp over the blue half, a URI action and private metadata.
function twoPages() {
  const stream = (ops, extra = "") =>
    "<< " +
    extra +
    " /Length " +
    ops.length +
    " >>\nstream\n" +
    ops +
    "\nendstream";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /MediaBox [0 0 200 100] >>",
    "<< /Type /Page /Parent 2 0 R /Resources <<>> /Contents 5 0 R >>",
    "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 11 0 R >> >> /Contents 6 0 R /Annots [7 0 R 8 0 R] >>",
    stream("1 0 0 rg 0 0 200 100 re f"),
    stream(
      "0 1 0 rg 0 0 100 100 re f 0 0 1 rg 100 0 100 100 re f BT /F1 12 Tf 10 20 Td (GM) Tj ET",
    ),
    "<< /Type /Annot /Subtype /Stamp /Rect [100 0 200 100] /AP << /N 9 0 R >> >>",
    "<< /Type /Annot /Subtype /Link /Rect [100 0 200 100] /A << /S /URI /URI (https://example.invalid/private) >> >>",
    stream(
      "1 0 0 rg 0 0 100 100 re f",
      "/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Resources <<>>",
    ),
    "<< /Title (Secret appendix) >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.7\n";
  const rows = ["0000000000 65535 f "];
  for (const [i, object] of objects.entries()) {
    rows.push(String(pdf.length).padStart(10, "0") + " 00000 n ");
    pdf += i + 1 + " 0 obj\n" + object + "\nendobj\n";
  }
  const start = pdf.length;
  pdf +=
    "xref\n0 " +
    rows.length +
    "\n" +
    rows.join("\n") +
    "\ntrailer\n<< /Root 1 0 R /Info 10 0 R /Size " +
    rows.length +
    " >>\nstartxref\n" +
    start +
    "\n%%EOF\n";
  return Buffer.from(pdf);
}

export async function checkPdfPage({ page, open, button }) {
  await open(897, "media&items");
  const dialog = page.getByRole("dialog");
  const external = [];
  const record = (request) => {
    if (
      /^https?:/.test(request.url()) &&
      !request.url().startsWith("http://127.0.0.1/")
    )
      external.push(request.url());
  };
  page.on("request", record);
  await page.evaluate(() => {
    window.pdfCalls = [];
    const pictures = new Map();
    window.pictureList = [];
    const original = window.project;
    window.project = async (input) => {
      const { action, name, id, revision, approved } = input;
      if (!["import", "inspect", "approve"].includes(action))
        return original(input);
      window.pdfCalls.push(input);
      if (action === "import") {
        // Each import creates another real record, even for identical bytes.
        const picture = {
          id: "snapshot-" + (pictures.size + 1),
          name,
          approved: false,
          revision: "original",
        };
        pictures.set(picture.id, input.data);
        window.pictureList.push(picture);
        return { ...picture };
      }
      const picture = window.pictureList.find((item) => item.id === id);
      if (!picture) throw Error("Picture missing");
      if (action === "inspect") {
        if (window.pdfFault === "inspect") throw Error("Inspection failed");
        if (window.pdfFault === "wait")
          await new Promise((resolve) => {
            window.finishInspection = resolve;
          });
        return {
          data: window.pdfFault === "bytes" ? "other" : pictures.get(id),
          revision:
            window.pdfFault === "revision" ? "edited" : picture.revision,
        };
      }
      if (!approved || revision !== picture.revision)
        throw Error("Unexpected approval");
      if (window.pdfFault === "approve") throw Error("Approval failed");
      Object.assign(picture, { approved: true, revision: "approved" });
      return { ...picture };
    };
  });
  await button("Add item").click();
  await button("PDF page", dialog).click();
  const choose = (buffer) =>
    dialog.getByLabel("PDF file").setInputFiles({
      name: "Private appendix.pdf",
      mimeType: "application/pdf",
      buffer,
    });
  await choose(Buffer.from("invalid"));
  await dialog.getByText(/Cannot open this page/).waitFor({ timeout: 12000 });
  await choose(twoPages());
  await dialog.getByAltText("Private page 1").waitFor({ timeout: 12000 });
  await dialog.getByLabel("PDF page number").fill("2");
  assert.equal(await button("Review crop", dialog).isEnabled(), false);
  await button("Go", dialog).click();
  await dialog.getByAltText("Private page 2").waitFor({ timeout: 12000 });
  await dialog.getByLabel("Trim left").press("End");
  for (let n = 0; n < 49; n++)
    await dialog.getByLabel("Trim left").press("ArrowLeft");
  await button("Review crop", dialog).click();
  const preview = dialog.getByAltText("Picture to approve");
  const png = await preview.evaluate(async (img) => {
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0);
    const bytes = ctx.getImageData(0, 0, c.width, c.height).data;
    let bad = 0;
    for (let i = 0; i < bytes.length; i += 4)
      if (
        bytes[i] ||
        bytes[i + 1] ||
        bytes[i + 2] !== 255 ||
        bytes[i + 3] !== 255
      )
        bad++;
    return {
      width: c.width,
      height: c.height,
      bad,
      data: img.src.split(",")[1],
    };
  });
  assert.ok(
    png.height > 800 && png.width === png.height,
    "right half of page two",
  );
  assert.equal(
    png.bad,
    0,
    "only blue pixels remain, no annotation, neighbour or off-crop pixels",
  );
  assert.equal(await page.evaluate(() => window.pdfCalls.length), 0);
  const attempt = async (fault, message) => {
    await page.evaluate((mode) => (window.pdfFault = mode), fault);
    await button("Approve and add", dialog).click();
    if (message) await dialog.getByText(message).waitFor();
  };
  await attempt("bytes", /imported picture changed/);
  assert.ok(await dialog.getByLabel("Picture name").isDisabled());
  await attempt("inspect", "Inspection failed");
  await attempt("revision", /imported picture changed/);
  assert.deepEqual(
    await page.evaluate(() => window.pdfCalls.map((c) => c.action)),
    ["import", "inspect", "inspect", "inspect"],
  );
  await attempt("approve", "Approval failed");
  await attempt(null);
  await dialog.waitFor({ state: "hidden" });
  const calls = await page.evaluate(() => window.pdfCalls);
  assert.deepEqual(
    calls.slice(4).map((c) => c.action),
    ["inspect", "approve", "inspect", "approve"],
  );
  assert.equal(calls[0].data, png.data);
  assert.equal(calls[0].name, "PDF page 2");
  assert.ok(calls.slice(1).every((call) => call.id === "snapshot-1"));
  assert.equal(await page.evaluate(() => window.pictureList.length), 1);
  assert.doesNotMatch(
    JSON.stringify(calls),
    /Secret appendix|Private appendix/,
  );
  await button("Save scene").click();
  await page.waitForFunction(() => window.lastSavedScene);
  const item = await page.evaluate(() => window.lastSavedScene.items.at(-1));
  assert.equal(item.kind, "image");
  assert.equal(item.sourceId, "snapshot-1");

  // Closing a pending picker must never approve its private import or add it.
  await button("Add item").click();
  await button("PDF page", dialog).click();
  await choose(twoPages());
  await dialog.getByAltText("Private page 1").waitFor({ timeout: 12000 });
  await button("Review crop", dialog).click();
  await attempt("wait");
  await page.waitForFunction(() => !!window.finishInspection);
  await button("Close", dialog).click();
  await dialog.waitFor({ state: "hidden" });
  await page.evaluate(() => window.finishInspection());
  await page.evaluate(() => new Promise(requestAnimationFrame));
  assert.ok(await button("Save scene").isDisabled(), "draft stayed untouched");
  assert.deepEqual(
    await page.evaluate(() => window.pictureList.map((p) => p.approved)),
    [true, false],
  );
  assert.deepEqual(
    await page.evaluate(
      (n) => window.pdfCalls.slice(n).map((c) => c.action),
      calls.length,
    ),
    ["import", "inspect"],
  );
  page.off("request", record);
  assert.deepEqual(external, []);
  console.log(
    "PDF · cropped PNG, changed bytes and revisions refused, single import across retries and no approval after dismissal",
  );
}
