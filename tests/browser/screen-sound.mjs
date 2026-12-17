// Exercise the real Rust host, page CSP, decoder and long poll. Headless
// playback verifies media time and receipts, not physical speaker latency.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

export async function checkSound(first, second, { status, send, receipt }) {
  async function expectSound(target, expected, timeout = 4500) {
    const until = performance.now() + timeout;
    let actual;
    do {
      actual = (await status(target)).soundTest;
      if (actual === expected) return;
      await delay(60);
    } while (performance.now() < until);
    assert.equal(actual, expected, "Screen " + target + " sound");
  }
  const segments = [[], []];
  for (const [index, page] of [first, second].entries()) {
    assert.equal((await status(index + 1)).soundTest, "ready");
    page.on("request", (request) => {
      if (request.url().endsWith("/api/screen/v2/segment"))
        segments[index].push(request.postDataJSON().index);
    });
    await page.evaluate(() => {
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () {
        window.clip = this;
        if (window.blockNext) {
          window.blockNext = false;
          window.blockedAt = performance.now();
          return Promise.reject(new DOMException("Blocked", "NotAllowedError"));
        }
        this.addEventListener(
          "playing",
          () => {
            window.playingAt = performance.timeOrigin + performance.now();
          },
          { once: true },
        );
        return play.call(this);
      };
    });
  }
  let release;
  await second.route("**/api/screen/v2/segment", async (route) => {
    if (!release && route.request().postDataJSON().index === 3) {
      // Delay an already approved reply until after Blank.
      const response = await route.fetch();
      await new Promise((resolve) => {
        release = resolve;
      });
      return route.fulfill({ response });
    }
    return route.continue();
  });
  try {
    await send("testSound", 0);
    await Promise.all([expectSound(1, "playing"), expectSound(2, "playing")]);
    const [a, b] = await Promise.all(
      [first, second].map((page) => page.evaluate(() => window.playingAt)),
    );
    // Loose software limits catch regressions such as waiting a full
    // second before starting or stopping. Speaker alignment is measured
    // separately with the physical displays.
    assert.ok(
      Math.abs(a - b) < 750,
      "test sound starts more than 750 ms apart",
    );
    console.log(
      "Browser playing events were " +
        Math.round(Math.abs(a - b)) +
        " ms apart on loopback.",
    );
    await second.waitForFunction(() => window.clip.currentTime > 1.5);
    assert.ok(release, "fourth transfer still pending");
    const start = performance.now();
    await send("blank", 2);
    await second.waitForFunction(() => window.clip.paused && !window.clip.src);
    const stopped = Math.round(performance.now() - start);
    assert.ok(stopped < 750, "Blank took " + stopped + " ms to stop playback");
    release();
    await receipt(2, "blank");
    await expectSound(1, "finished", 10000);
    assert.deepEqual(segments, [
      [0, 1, 2, 3, 4, 5, 6, 7],
      [0, 1, 2, 3],
    ]);
    assert.equal(
      await second.evaluate(() => window.clip.paused && !window.clip.src),
      true,
    );
    console.log(
      "Sound test finished on Screen 1. Screen 2 stopped during transfer in " +
        stopped +
        " ms after Blank.",
    );

    // Simulate autoplay denial and wait beyond the entire initial buffer.
    // Unlock must skip the gap and join the host timeline.
    segments[1].length = 0;
    await second.evaluate(() => {
      window.blockNext = true;
    });
    await send("testSound", 2);
    await expectSound(2, "blocked");
    // The GM learns about the block on a later poll. Count the four
    // seconds from the TV's attempted start, while the clip is still live.
    await second.waitForFunction(
      () => performance.now() - window.blockedAt >= 4000,
    );
    assert.deepEqual(segments[1], [0, 1, 2]);
    await second.getByRole("button", { name: "Enable sound" }).click();
    await expectSound(2, "playing");
    assert.ok(segments[1][3] >= 4);
    assert.ok(await second.evaluate(() => window.clip.currentTime > 3.8));
    await expectSound(2, "finished");
    console.log(
      "A late sound unlock skipped missed segments and finished on the host timeline.",
    );
  } finally {
    release?.();
  }
}
