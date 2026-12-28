/* global console, document, window */
// The phone's own screens while the GM's computer crashes and the table is
// resumed: the player stays on their page with what they typed, and a device
// that was taken off the table hears why.
import assert from "node:assert/strict";
import { app, browser, failures, phone } from "./mobile-app.mjs";

try {
  const at = async () => {
    const seated = await app(phone, "?seated");
    await seated.getByRole("heading", { name: "The party" }).waitFor();
    // Every screen that shows from here on, however briefly.
    await seated.evaluate(() => {
      window.shown = new Set();
      const look = () => {
        for (const h of document.querySelectorAll("h1, h2"))
          window.shown.add(h.textContent);
        if (!document.querySelector(".phone")) window.shown.add("no phone");
      };
      new window.MutationObserver(look).observe(document.body, {
        childList: true,
        subtree: true,
      });
    });
    return seated;
  };
  const crash = (seated) =>
    seated.evaluate(() => {
      window.failure = "lost the GM";
      window.drop();
    });
  // The app asks again a few seconds after it lost the host.
  const resume = (seated, change = {}) =>
    seated.waitForFunction((change) => {
      try {
        Object.assign(window, { failure: null, ...change });
        window.lose();
        return true;
      } catch {
        return false;
      }
    }, change);
  const gmLost = (seated) => seated.getByText(/^Lost the GM/);
  const tabOf = (seated, name) =>
    seated
      .getByRole("navigation", { name: "Main" })
      .getByRole("button", { name: new RegExp("^" + name) });
  const stayed = async (seated) => {
    const shown = await seated.evaluate(() => [...window.shown]);
    assert.ok(!shown.includes("Find your table"), shown.join());
    assert.ok(!shown.includes("no phone"), "the phone's screens stayed");
  };
  // The GM may have made this player a GM meanwhile: the app has no such
  // screen, so nothing about the page may change.
  const noteTaker = async () => {
    const seated = await at();
    await tabOf(seated, "Notes").click();
    await seated.getByText("What Ivel is hiding").click();
    const words = seated.getByLabel("Note", { exact: true });
    await words.fill("Half a thought");
    await seated.getByText("Saved", { exact: true }).waitFor();
    await crash(seated);
    await gmLost(seated).waitFor();
    await words.fill("Half a thought about the salt");
    await seated.getByText("Not saved").waitFor();
    await resume(seated, { rejoin: { gm: true } });
    await gmLost(seated).waitFor({ state: "detached" });
    assert.equal(await words.inputValue(), "Half a thought about the salt");
    await seated.getByRole("button", { name: "Retry" }).click();
    await seated.getByText("Saved", { exact: true }).waitFor();
    const saved = await seated.evaluate(() => window.saved.at(-1).input.body);
    assert.match(saved, /about the salt/);
    await stayed(seated);
    await seated.context().close();
  };
  const fighter = async () => {
    const seated = await at();
    await tabOf(seated, "Character").click();
    const hp = (now) =>
      seated.getByRole("button", {
        name: new RegExp(`^Hit points ${now} of 38`),
      });
    await hp(31).click();
    await crash(seated);
    await gmLost(seated).waitFor();
    for (const key of ["7", "Damage"])
      await seated.getByRole("button", { name: key, exact: true }).click();
    await hp(24).waitFor();
    await seated.getByRole("button", { name: /try again|retry/i }).waitFor();
    await resume(seated);
    await gmLost(seated).waitFor({ state: "detached" });
    await hp(24).waitFor();
    await seated.getByRole("button", { name: /try again|retry/i }).click();
    await seated.waitForFunction(() => window.saved.length === 1);
    await hp(24).waitFor();
    await stayed(seated);
    await seated.context().close();
  };
  // Somebody else now: nothing of the last one stays, and nothing goes out.
  const somebodyElse = async () => {
    const seated = await at();
    await tabOf(seated, "Notes").click();
    await seated.getByText("What Ivel is hiding").click();
    await crash(seated);
    await seated.getByLabel("Note", { exact: true }).fill("Priya's secret");
    await seated.getByText("Not saved").waitFor();
    await resume(seated, {
      rejoin: { playerId: "p-kofi", playerName: "Kofi" },
    });
    await seated.getByRole("heading", { name: "The party" }).waitFor();
    await seated.waitForTimeout(1000);
    assert.equal(await seated.evaluate(() => window.saved.length), 0);
    await seated.context().close();
  };
  // Taken off the table, before the crash or since: out, and told why.
  const removed = async () => {
    for (const [change, why] of [
      [{ host: { run: "one", table: "ashen" } }, /session has ended/],
      [
        { rejoin: { refused: "the GM took this device off the table" } },
        /took this device off the table/,
      ],
    ]) {
      const seated = await at();
      await resume(seated, change);
      await seated.getByRole("heading", { name: "Find your table" }).waitFor();
      await seated.getByText(why).waitFor();
      await seated.getByRole("button", { name: /Type the GM/ }).click();
      if (change.rejoin)
        assert.equal(
          await seated.getByLabel(/address/).inputValue(),
          "192.168.1.20:51234",
        );
      await seated.context().close();
    }
  };
  await Promise.all([noteTaker(), fighter()]);
  await Promise.all([somebodyElse(), removed()]);

  assert.deepEqual(failures, []);
  console.log("The phone app came back to a resumed table.");
} finally {
  await browser.close();
}
