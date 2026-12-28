// Only the Node fixture controls the campaign. Each independent browser
// joins the real screen page with the temporary room code, or by pressing Join.
/* global fetch, AbortSignal */
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

import { playbackRevision } from "../../src-tauri/web/playback-revision.js";

export function screenClient({ origin, token, code }) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  async function gm(command, input) {
    const result = await fetch(origin + "/api/gm/call", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + token,
      },
      redirect: "error",
      signal: AbortSignal.timeout(10000),
      body: JSON.stringify({
        command,
        args: {
          input: { playbackRevision, ...input },
        },
      }),
    });
    if (!result.ok)
      throw Error(
        (input.action ?? command) +
          " failed (" +
          result.status +
          ") " +
          (await result.text()),
      );
    return result.json();
  }
  const status = (target) => {
    assert.ok(Number.isInteger(target));
    return gm("table_screen", { action: "status", target });
  };
  async function send(action, target, input = {}, seen) {
    assert.ok(Number.isInteger(target));
    const { epoch, revision } = seen ?? (await status(target));
    return gm("table_screen", { action, target, epoch, revision, ...input });
  }
  async function receipt(target, display) {
    for (let retry = 0; retry < 80; retry++) {
      const current = await status(target);
      if (current.display === display && current.dimensions) return current;
      await delay(50);
    }
    throw Error("No " + display + " receipt from Screen " + target);
  }
  async function connect(page, target, withCode = true) {
    await send("open", target);
    if (withCode) {
      await page.getByLabel("Room code").fill(code);
      await page.getByRole("button", { name: "Connect", exact: true }).click();
    } else await page.getByRole("button", { name: "Join this table" }).click();
    await page.locator("#phrase").waitFor();
    const pending = await status(target);
    assert.equal(pending.phase, "pending");
    assert.equal(await page.locator("#phrase").innerText(), pending.phrase);
    await send("allow", target, {}, pending);
    await page.locator("#idle").waitFor();
    return receipt(target, "blank");
  }
  return { gm, status, send, receipt, connect };
}
