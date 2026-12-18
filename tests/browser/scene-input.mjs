import { openTvCopy } from "./scene-harness.mjs";
// Opt-in compositor proxy. A changed frame must really move before a sample
// can count. Two animation callbacks allow an intervening paint opportunity.
// All times are from the page's monotonic clock, never cross-process stamps.
import assert from "node:assert/strict";

export async function measure({ open, page, button, canvas }) {
  for (const count of [1, 2, 8]) {
    const times = [];
    for (let round = 0; round < 3; round++) {
      await open(1400, "drag&count=" + count);
      await openTvCopy(page, button);
      const tile = button("The ferry", canvas);
      const box = await tile.boundingBox();
      await page.mouse.move(box.x + 20, box.y + 20);
      await page.mouse.down();
      await tile.evaluate((element) => {
        window.paintTimes = [];
        element.addEventListener(
          "pointermove",
          (event) => {
            if (!event.buttons) return;
            const start = performance.now();
            const x = element.getBoundingClientRect().x;
            requestAnimationFrame(() =>
              requestAnimationFrame(() => {
                if (Math.abs(element.getBoundingClientRect().x - x) > 0.5)
                  window.paintTimes.push(performance.now() - start);
              }),
            );
          },
          { capture: true },
        );
      });
      await page.mouse.move(box.x + 125, box.y + 20, { steps: 60 });
      await page.mouse.move(box.x + 20, box.y + 20, { steps: 60 });
      await page.mouse.up();
      await page.waitForFunction(() => window.paintTimes.length >= 40);
      const values = await page.evaluate(() => window.paintTimes);
      times.push(...values);
      assert.ok(
        await page.evaluate(
          () =>
            !window.actions.some((c) =>
              ["editLive", "updateLive", "show"].includes(c.action),
            ),
        ),
      );
    }
    times.sort((a, b) => a - b);
    const ms = (f) => times[Math.ceil(times.length * f) - 1].toFixed(1);
    console.log(
      "INPUT",
      count,
      "displays in status ·",
      times.length,
      "samples · median/p95",
      ms(0.5) + "/" + ms(0.95),
      "ms",
    );
  }
}
