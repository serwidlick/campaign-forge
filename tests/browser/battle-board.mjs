// The GM's battle map with a real mouse: put a waiting character on it, move
// one that stands there, and drag the combatants into another order.
import assert from "node:assert/strict";
import { launchBrowser, mount } from "./harness.mjs";

const stubs = {
  "@/stores/table-store":
    "import {create} from 'zustand';export const useTableStore=create(()=>({})),useTableRoster=()=>[];",
  "@/lib/tauri": `export const table={},rolls={},captures={},isRemoteGm=()=>false,sceneCommand=async()=>({}),errorMessage=e=>e.message||String(e);
    export const storage={
      async readAsset(){return window.picture();},
      async readElement(){return window.read();},
      async saveElement(input){return window.save(input);},
      async listElements(){return [];},
      async onFilesChanged(){return ()=>{};}
    };`,
  "@tauri-apps/api/webview":
    "export const getCurrentWebview=()=>({onDragDropEvent:async()=>()=>{}});",
  "@/lib/platform":
    "export const inTauri=false,isMobile=false,isTv=false,openExternal=()=>{},pickFile=async()=>null;",
};

const browser = await launchBrowser();
try {
  const page = await browser.newPage({
    viewport: { width: 1100, height: 1300 },
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(5000);
  await mount(page, "tests/browser/battle-board-fixture.jsx", stubs);
  await page.goto("http://127.0.0.1/");

  const tokens = page.locator(".leaflet-cf-tokens-pane svg");
  const waiting = page.getByRole("button", { name: "+ Tam" });
  const lifted = page.locator("[data-drag-preview]:not([hidden])");
  const fighters = async () =>
    (await page.evaluate(() => window.read())).combatants;
  const places = async () =>
    Object.fromEntries((await fighters()).map((c) => [c.id, c.pos]));
  const middle = async (thing) => {
    const box = await thing.boundingBox();
    return [box.x + box.width / 2, box.y + box.height / 2];
  };
  const carry = async (from, to) => {
    await page.mouse.move(...from);
    await page.mouse.down();
    await page.mouse.move(...to, { steps: 8 });
  };
  await tokens.nth(1).waitFor();
  const square = (await tokens.first().boundingBox()).width;
  // Where a square of the map is, counted from Mira, who stands on 2, 1.
  const origin = await middle(tokens.first());
  const at = (x, y) => [
    origin[0] + (x - 2) * square,
    origin[1] + (y - 1) * square,
  ];

  // What is drawn around a point of the window.
  const look = ([x, y]) =>
    page.screenshot({
      clip: { x: x - 15, y: y - 6, width: 30, height: 12 },
      animations: "disabled",
    });

  // A character that waits beside the map is dropped on a square.
  const empty = await look(at(4, 2));
  await carry(await middle(waiting), at(4, 2));
  await lifted.getByText("+ Tam").waitFor();
  // The copy that follows the pointer is drawn over the map, not behind it.
  const over = await look(at(4, 2));
  assert.ok(!over.equals(empty), "the dragged character is behind the map");
  await page.mouse.up();
  await tokens.nth(2).waitFor();
  assert.deepEqual(await places(), { mira: [2, 1], wolf: [6, 3], tam: [4, 2] });
  assert.equal(await lifted.count(), 0);

  // One that is on the map is dragged to another square.
  await carry(at(4, 2), at(7, 4));
  await page.mouse.up();
  assert.deepEqual((await places()).tam, [7, 4]);

  // Nothing happens beside the map or after Escape. A click still places it.
  const off = page.getByRole("button", { name: "Take Tam off the map" });
  await off.click();
  const heading = await middle(page.getByText("Battle map", { exact: true }));
  await carry(await middle(waiting), heading);
  await page.mouse.up();
  assert.equal((await places()).tam, undefined);
  await carry(await middle(waiting), at(4, 2));
  await page.keyboard.press("Escape");
  await page.mouse.up();
  assert.equal(await lifted.count(), 0);
  assert.equal((await places()).tam, undefined);
  await waiting.click();
  await off.waitFor();
  assert.ok((await places()).tam);
  console.log("Characters are dragged onto the battle map and around it");

  // Combatants are dragged into another order. The line shows the place.
  const order = async () => (await fighters()).map((c) => c.id).join(" ");
  const rows = page.locator("[data-sort-row]");
  const grip = (n) => middle(rows.nth(n).locator("[data-sort-handle]"));
  const edge = async (n, below) => {
    const box = await rows.nth(n).boundingBox();
    return [box.x + 12, below ? box.y + box.height - 4 : box.y + 4];
  };
  await rows.first().getByLabel("Notes").fill("Lookout");
  await carry(await grip(0), await edge(1, true));
  await rows.nth(1).locator("span.bg-ember-400").waitFor();
  await page.mouse.up();
  assert.equal(await order(), "wolf mira tam");
  // A note that was still being typed is saved with the new order.
  assert.equal((await fighters())[1].notes, "Lookout");
  await carry(await grip(2), await edge(0, false));
  await page.mouse.up();
  assert.equal(await order(), "tam wolf mira");
  await carry(await grip(0), await edge(2, true));
  await page.keyboard.press("Escape");
  await page.mouse.up();
  assert.equal(await order(), "tam wolf mira");
  assert.deepEqual(errors, []);
  console.log("Combatants are dragged into order, and Escape cancels");
} finally {
  await browser.close();
}
