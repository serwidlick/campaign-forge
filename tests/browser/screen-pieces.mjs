// Draw a picture from pieces with a real browser's canvas and compare it
// with the same picture drawn in one go. Run alone, or by display-parity.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { launchBrowser } from "./harness.mjs";
import { withPieces } from "../piece-picture.mjs";

const source = readFileSync(
  new URL("../../src-tauri/web/screen-pieces.js", import.meta.url),
  "utf8",
);

export async function checkPieces(browser) {
  const page = await browser.newPage();
  try {
    const [still, sheet] = await page.evaluate(async () => {
      const png = async (width, height, draw) => {
        const canvas = new OffscreenCanvas(width, height);
        draw(canvas.getContext("2d"));
        const bytes = await (await canvas.convertToBlob()).arrayBuffer();
        return Array.from(new Uint8Array(bytes));
      };
      return Promise.all([
        png(1600, 900, (context) => {
          const colors = context.createLinearGradient(0, 0, 1600, 900);
          colors.addColorStop(0, "#4a6b3f");
          colors.addColorStop(1, "#1b2a55");
          context.fillStyle = colors;
          context.fillRect(0, 0, 1600, 900);
        }),
        png(200, 120, (context) => {
          // A round token with a soft edge, and a see-through mark.
          context.fillStyle = "#d9822b";
          context.beginPath();
          context.arc(50, 50, 48.3, 0, 7);
          context.fill();
          context.fillStyle = "#ffffff66";
          context.fillRect(100, 0, 100, 120);
        }),
      ]);
    });
    const layout = {
      tag: "one",
      sprites: [
        [1, 0, 0, 100, 100],
        [2, 100, 0, 100, 120],
      ],
      items: [
        [2, 190, 180],
        [1, 200, 200, 1],
        [1, 900, 500, 2],
        [0, 950, 0, 650, 900],
      ],
    };
    const bundle = withPieces(Buffer.from(still), layout, Buffer.from(sheet));
    const result = await page.evaluate(
      async ({ source, bundle, still, sheet, first }) => {
        const url = "data:text/javascript," + encodeURIComponent(source);
        const { openPieces, piecesIn } = await import(url);
        const image = async (bytes) => {
          const image = new Image();
          const blob = new Blob([new Uint8Array(bytes)], { type: "image/png" });
          image.src = URL.createObjectURL(blob);
          await image.decode();
          return [image, blob];
        };
        const [[whole], [sprites], [shown, blob]] = await Promise.all(
          [still, sheet, bundle].map(image),
        );
        const pixels = (canvas) =>
          canvas.getContext("2d").getImageData(0, 0, 1600, 900).data;
        // Draw the expected picture without the module that is under test.
        const expected = (items) => {
          const canvas = new OffscreenCanvas(1600, 900);
          const context = canvas.getContext("2d");
          context.drawImage(whole, 0, 0);
          for (const [id, x, y, w, h] of items) {
            if (!id) context.drawImage(whole, x, y, w, h, x, y, w, h);
            else {
              const [left, wide, high] =
                id === 1 ? [0, 100, 100] : [100, 100, 120];
              context.drawImage(sprites, left, 0, wide, high, x, y, wide, high);
            }
          }
          return pixels(canvas);
        };
        const furthest = (a, b) => {
          let most = 0;
          for (let i = 0; i < a.length; i++)
            most = Math.max(most, Math.abs(a[i] - b[i]));
          return most;
        };
        const stage = await openPieces(
          window,
          shown,
          await piecesIn(blob),
          () => true,
        );
        document.body.append(stage.canvas);
        const items = [
          [2, 890, 480],
          [1, 640, 200, 1],
          [1, 900, 500, 2],
          [0, 950, 0, 650, 900],
        ];
        const before = furthest(pixels(stage.canvas), expected(first));
        await stage.receive({ tag: "two", items });
        // The mark is on its new place while the token still slides there.
        const places = [];
        const end = expected(items);
        let after;
        const start = performance.now();
        do {
          await new Promise(requestAnimationFrame);
          const now = pixels(stage.canvas);
          let left = 0;
          while (left < 1600 && now[(250 * 1600 + left) * 4] < 200) left++;
          places.push(left);
          after = furthest(now, end);
        } while (after && performance.now() - start < 2000);
        return { before, after, places, tag: stage.tag };
      },
      {
        source,
        bundle: Array.from(bundle),
        still,
        sheet,
        first: layout.items,
      },
    );
    assert.equal(result.before, 0);
    assert.equal(result.after, 0, "a slide must end on the exact picture");
    assert.equal(result.tag, "two");
    const { places } = result;
    assert.ok(places.every((x, i) => !i || x >= places[i - 1]));
    assert.ok(
      places.some((x) => x > 210 && x < 630),
      "The token never slid: " + places,
    );
  } finally {
    await page.close();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const browser = await launchBrowser();
  try {
    await checkPieces(browser);
    console.log("Pieces match the whole picture");
  } finally {
    await browser.close();
  }
}
