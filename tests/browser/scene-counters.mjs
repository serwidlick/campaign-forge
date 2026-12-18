import { openTvCopy } from "./scene-harness.mjs";
import assert from "node:assert/strict";

export async function checkCounters({ page, open, button, canvas }) {
  const dialog = page.getByRole("dialog");
  const inspector = page.getByRole("complementary", {
    name: "Scene inspector",
  });
  const add = async (name) => {
    await button("Add item").click();
    await button(name, dialog).click();
    await button("Add", dialog).click();
    await dialog.waitFor({ state: "hidden" });
  };
  await open(390, "media&items&privateSources");
  await add("Progress tracker");
  // In a short selected frame the badge would cover the public label.
  const badge = canvas.getByText("Progress tracker · Progress", {
    exact: true,
  });
  await badge.waitFor({ state: "attached" });
  assert.ok(await badge.isHidden());
  await canvas.getByText("0 / 6", { exact: true }).waitFor();
  await page.setViewportSize({ width: 1400, height: 820 });
  await badge.waitFor();
  const label = inspector.getByLabel("Public label");
  await label.fill("Find the keys");
  await inspector.getByLabel("Target", { exact: true }).fill("3");
  await button("Increase progress", inspector).click();
  await canvas.getByText("1 / 3", { exact: true }).waitFor();
  await inspector.getByLabel("Lock frame · keep content editable").check();
  assert.ok(await button("Side panel", inspector).isDisabled());
  await button("Increase progress", inspector).click();
  await canvas.getByText("2 / 3", { exact: true }).waitFor();
  const target = inspector.getByLabel("Target", { exact: true });
  await target.selectText();
  await target.pressSequentially("12");
  await target.press("Enter");
  await canvas.getByText("2 / 12", { exact: true }).waitFor();
  await target.fill("1");
  await target.press("Escape");
  assert.equal(await target.inputValue(), "12");
  await button("Reset progress", inspector).click();
  await canvas.getByText("0 / 12", { exact: true }).waitFor();
  await add("Countdown");
  const duration = inspector.getByLabel("Countdown seconds");
  await duration.fill("0");
  assert.equal(await duration.getAttribute("aria-invalid"), "true");
  await duration.blur();
  assert.equal(await duration.inputValue(), "60");
  await duration.fill("95");
  await duration.press("Control+s");
  await page.waitForFunction(() =>
    window.lastSavedScene?.items.some(
      (i) => i.kind === "countdown" && i.durationSeconds === 95,
    ),
  );
  await canvas.getByText(/0?1:35/).waitFor();
  await add("World date");
  await canvas.getByText("7 Hammer 1492 DR").waitFor();
  await inspector.getByLabel("Calendar display").selectOption("festival");
  await canvas.getByText(/Lantern festival/).waitFor();
  await add("Dice result");
  await inspector.getByLabel("Number of dice").selectOption("2");
  await inspector.getByLabel("Die type").selectOption("8");
  await button("Roll privately", inspector).click();
  await canvas.getByText("Ready to roll").waitFor();
  const privateRoll = await inspector.getByText(/^Private · /).innerText();
  const total = Number(privateRoll.split(" = ")[1]);
  assert.ok(total >= 2 && total <= 16);
  await button("Use result in scene", inspector).click();
  await canvas.getByText("2d8").waitFor();
  assert.equal(
    await canvas.getByText(String(total), { exact: true }).count(),
    1,
  );
  await button("Save scene").click();
  await page.waitForFunction(() =>
    window.lastSavedScene?.items.some((i) => i.kind === "dice" && i.dice),
  );
  const saved = await page.evaluate(() => window.lastSavedScene.items);
  assert.equal(saved.find((i) => i.kind === "countdown").durationSeconds, 95);
  assert.equal(saved.find((i) => i.kind === "date").sourceId, "festival");
  assert.ok(saved.find((i) => i.kind === "progress").frameLocked);
  assert.equal(
    saved.find((i) => i.kind === "dice").dice.values.reduce((a, b) => a + b),
    total,
  );
  await button("Clear result", inspector).click();
  await canvas.getByText("Ready to roll").waitFor();
  // A private roll stays off the TV even if the GM changes the frame and
  // presents the draft. Only the explicitly applied result may be sent.
  await open(1400);
  await openTvCopy(page, button);
  await add("Dice result");
  await button("Roll privately", inspector).click();
  const firstRoll = await inspector.getByText(/^Private · /).innerText();
  await button("Side panel", inspector).click();
  await button("Preview for Screen 1").click();
  await button(/^(Update|Show) on Screen 1/, dialog).click();
  await dialog.waitFor({ state: "hidden" });
  const shows = () =>
    page.evaluate(() =>
      window.actions
        .filter((c) => c.action === "show")
        .map((c) => c.scene.items),
    );
  const [first] = await shows();
  assert.ok(first.some((i) => i.kind === "dice" && i.rect[0] > 0.6));
  assert.equal(first.find((i) => i.kind === "dice").dice, undefined);
  await button("Use result in scene", inspector).click();
  await add("Progress tracker");
  await button("Increase progress", inspector).click();
  assert.equal((await shows()).length, 1);
  assert.equal(
    await page.evaluate(() =>
      window.actions.some((c) => ["editLive", "updateLive"].includes(c.action)),
    ),
    false,
  );
  await button("Preview for Screen 1").click();
  await button(/^(Update|Show) on Screen 1/, dialog).click();
  await dialog.waitFor({ state: "hidden" });
  const [, second] = await shows();
  assert.equal(
    second.find((i) => i.kind === "dice").dice.values[0],
    Number(firstRoll.split(" = ")[1]),
  );
  assert.equal(second.find((i) => i.kind === "progress").progress.value, 1);
  await open(1280, "media&items");
  await button("Add item").click();
  await button("Turn order", dialog).click();
  await button("At the harbour", dialog).click();
  assert.equal(await button("Start encounter", inspector).count(), 0);
  await page.evaluate(() => window.fixtureTurn("start"));
  const board = button("At the harbour", canvas);
  const compact = inspector.getByLabel(/Compact · current/);
  const warning = inspector.getByText(/^Small on TV/);
  const height = inspector.getByLabel("Height %", { exact: true });
  // This frame fits two names at a readable size but not all four.
  await inspector.getByText("Position and size", { exact: true }).click();
  await inspector.getByLabel("Width %", { exact: true }).fill("15");
  await height.fill("14");
  await warning.waitFor();
  await compact.check();
  await board.getByText("Mira", { exact: true }).waitFor();
  await board.getByText("Masked rider", { exact: true }).waitFor();
  assert.doesNotMatch(await board.textContent(), /Tavi|Scout/);
  await inspector.getByText("4 public", { exact: true }).waitFor();
  assert.ok(await warning.isHidden());
  await compact.uncheck();
  await warning.waitFor();
  await compact.check();
  await warning.waitFor({ state: "hidden" });
  await page.evaluate(() => window.fixtureTurn("next"));
  await board.getByText("Tavi", { exact: true }).waitFor();
  assert.doesNotMatch(await board.textContent(), /Mira|Scout/);
  // A shallower frame needs a warning even in compact mode. The next
  // turn is private, so the canvas then shows just the heading.
  await height.fill("8");
  await warning.waitFor();
  await page.evaluate(() => window.fixtureTurn("next"));
  await board.getByText("Turn order", { exact: true }).waitFor();
  await inspector.getByText("4 public", { exact: true }).waitFor();
  assert.ok(await warning.isHidden());
  assert.doesNotMatch(
    await board.textContent(),
    /Mira|Masked rider|Tavi|Scout/,
  );
}
