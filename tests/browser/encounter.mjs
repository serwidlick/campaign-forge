import assert from "node:assert/strict";
import { mount } from "./harness.mjs";

export async function checkEncounter(page, modules) {
  // The panel lists the secrets its combatants can reveal, and their pages
  // can link out. The scene mocks open nothing.
  await mount(page, "tests/browser/encounter-fixture.jsx", {
    ...modules,
    "@/lib/platform": `${modules["@/lib/platform"]};
      export const openExternal=()=>{};`,
  });
  await page.setViewportSize({ width: 920, height: 800 });
  await page.goto("http://127.0.0.1/");
  const show = (name) =>
    page.getByRole("checkbox", { name: "Show on screen for " + name });
  const label = (name) => page.getByLabel("Display name for " + name);
  const readSaved = () => page.evaluate(() => window.saveEncounter());

  assert.equal(await show("Count").isChecked(), true);
  assert.equal(await label("Count").inputValue(), "Masked rider");
  assert.equal(
    await page
      .getByText(/linked page is missing|share the encounter with everyone/i)
      .count(),
    0,
  );
  assert.equal(await show("Guard").isChecked(), false);
  assert.ok(await label("Guard").isEnabled());
  await show("Guard").check();
  await page.getByText("The linked page is missing or protected.").waitFor();
  assert.equal(await label("Guard").inputValue(), "");
  assert.equal(await label("Guard").getAttribute("placeholder"), "Guard");
  await label("Guard").fill("   ");
  assert.equal(await label("Guard").inputValue(), "");
  await label("Guard").fill("Gatekeeper");
  await show("Guard").uncheck();
  assert.equal(await label("Guard").inputValue(), "Gatekeeper");
  const hidden = (await readSaved()).combatants[1];
  assert.equal(hidden.showOnScreen, false);
  assert.equal(hidden.screenName, "");
  await show("Guard").check();
  assert.equal(await label("Guard").inputValue(), "Gatekeeper");
  assert.equal((await readSaved()).combatants[1].screenName, "Gatekeeper");
  await show("Count").uncheck();
  await show("Scout").check();
  await page.getByText(/This combatant is hidden or restricted/).waitFor();
  await show("Scout").uncheck();

  await page.getByLabel("Add a combatant").fill("Sailor");
  await page.getByRole("button", { name: /Sailor.*one-off/ }).click();
  assert.equal(await show("Sailor").isChecked(), false);
  // Preparing an alias must not publish an initial or even change the file.
  const beforeAlias = await readSaved();
  await label("Sailor").fill("Harbour master");
  assert.equal(await show("Sailor").isChecked(), false);
  assert.deepEqual(await readSaved(), beforeAlias);
  // One button ticks everyone. The alias typed above goes out with it, and a
  // restricted combatant stays as it was.
  const all = page.getByRole("button", { name: "Show all on screen" });
  await all.click();
  const everyone = await readSaved();
  assert.deepEqual(
    everyone.combatants.map((c) => [c.name, c.showOnScreen, c.screenName]),
    [
      ["Count", true, "Masked rider"],
      ["Guard", true, "Gatekeeper"],
      ["Scout", false, ""],
      ["Sailor", true, "Harbour master"],
    ],
  );
  assert.ok(await all.isDisabled());
  // A disguise keeps the portrait of the page behind it off the TV.
  const masked = page.getByText(/The portrait stays off the TV/);
  await masked.waitFor();
  await label("Count").fill("Count 2");
  assert.equal(await masked.count(), 0);
  await show("Count").uncheck();
  await show("Sailor").uncheck();
  assert.equal(await label("Sailor").inputValue(), "Harbour master");
  await label("Sailor").press("Tab");
  assert.ok(
    await show("Sailor").evaluate((box) => box === document.activeElement),
  );
  await show("Sailor").check();
  const saved = await readSaved();
  const [count, guard, scout, sailor] = saved.combatants;
  assert.equal(saved.shared, false);
  assert.equal(count.element, "private-character");
  assert.equal(count.showOnScreen, false);
  assert.equal(count.screenName, "");
  assert.equal(count.hp, 17);
  assert.equal(count.notes, "Private");
  assert.equal(guard.showOnScreen, true);
  assert.equal(guard.name, "Guard");
  assert.equal(guard.initiative, 12);
  assert.equal(scout.hidden, true);
  assert.deepEqual(scout.audience, ["seat-1"]);
  assert.equal(sailor.showOnScreen, true);
  assert.equal(sailor.screenName, "Harbour master");
  assert.equal(sailor.name, "Sailor");
  assert.equal(saved.turn, 0);
  assert.equal(saved.round, 3);

  await page.addInitScript((data) => {
    window.initialEncounter = data;
  }, saved);
  await page.reload();
  assert.equal(await show("Count").isChecked(), false);
  assert.equal(await label("Count").inputValue(), "");
  assert.equal(await show("Guard").isChecked(), true);
  assert.equal(await label("Guard").inputValue(), "Gatekeeper");
  assert.equal(await show("Sailor").isChecked(), true);
  assert.equal(await label("Sailor").inputValue(), "Harbour master");
  await label("Sailor").fill("");
  assert.equal(await label("Sailor").inputValue(), "");
  assert.equal(await label("Sailor").getAttribute("placeholder"), "Sailor");
  const cleared = (await readSaved()).combatants[3];
  assert.equal(cleared.showOnScreen, true);
  assert.equal(cleared.screenName, "");
  const hp = page.getByLabel("Hit points", { exact: true }).first();
  await hp.fill("-21");
  await hp.press("Enter");
  assert.equal(await hp.inputValue(), "-4");
  await hp.focus();
  await hp.blur();
  assert.equal(await hp.inputValue(), "-4");
  const afterBlur = await readSaved();
  assert.equal(afterBlur.combatants[0].hp, -4);
  // Deliberately retyping the displayed number is still a damage edit.
  await hp.fill("");
  await hp.fill("-4");
  await hp.press("Enter");
  assert.equal(await hp.inputValue(), "-8");
  await hp.fill("+25");
  await hp.press("Enter");
  assert.equal(await hp.inputValue(), "17");
  if (process.env.CF_SCENE_SHOTS)
    await page.screenshot({
      path: "src-tauri/target/encounter-turn-order.png",
    });
  console.log(
    "Turn order preserves opt-ins, optional display names and private combatant data across reloads",
  );
}
