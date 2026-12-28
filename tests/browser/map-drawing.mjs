// A battle map made from nothing: a blank sheet, then walls, a room and a
// GM-only mark drawn with a real pointer, and what a player's board shows.
import assert from "node:assert/strict";
import { mount } from "./harness.mjs";

const stubs = {
  "@/stores/table-store":
    "import {create} from 'zustand';export const useTableStore=create(()=>({})),useTableRoster=()=>[];",
  "@/lib/tauri": `export const table={},captures={},isRemoteGm=()=>false,sceneCommand=async()=>({}),errorMessage=e=>e.message||String(e);
    export const storage={
      async readAsset(){return window.picture();},
      async readElement(){return structuredClone(window.current());},
      async saveElement(input){return window.saveMap(input);},
      async importMapImageBytes(id,data){return window.importBytes(id,data);},
      async listElements(){return [window.current()];},
      async onFilesChanged(){return ()=>{};}
    };`,
  "@tauri-apps/api/webview":
    "export const getCurrentWebview=()=>({onDragDropEvent:async()=>()=>{}});",
  "@/lib/platform":
    "export const inTauri=false,isMobile=false,pickFile=async()=>null;",
};

export async function checkMapDrawing(browser, shot) {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => {
    console.error(e);
    errors.push(e.message);
  });
  page.setDefaultTimeout(5000);
  const button = (name) =>
    page.getByRole("button", { name, exact: true }).first();
  const saved = () => page.evaluate(() => window.current());
  const drawn = async (count) => {
    await page.waitForFunction(
      (n) => (window.current().drawings ?? []).length === n,
      count,
    );
    return (await saved()).drawings;
  };
  // Where a point of the picture is on screen, on the GM's map.
  const gm = page.locator(".leaflet-cf-drawings-pane svg").first();
  const at = async (x, y) => {
    const box = await gm.boundingBox();
    const map = await saved();
    return [
      box.x + (x / map.width) * box.width,
      box.y + (y / map.height) * box.height,
    ];
  };
  const drag = async (from, to) => {
    await page.mouse.move(...(await at(...from)));
    await page.mouse.down();
    for (let step = 1; step <= 8; step++)
      await page.mouse.move(
        ...(await at(
          from[0] + ((to[0] - from[0]) * step) / 8,
          from[1] + ((to[1] - from[1]) * step) / 8 + (step % 2 ? 7 : 0),
        )),
      );
    await page.mouse.move(...(await at(...to)));
    await page.mouse.up();
  };
  try {
    await mount(page, "tests/browser/map-drawing-fixture.jsx", stubs);
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.goto("http://127.0.0.1/");

    // ---- A blank sheet with a grid to match ----
    await button("Blank map").click();
    await page.getByLabel("Squares across").fill("400");
    await page.getByText("That map is too large").waitFor();
    assert.ok(await button("Create blank map").isDisabled());
    await page.getByLabel("Squares across").fill("10");
    await page.getByLabel("Squares down").fill("6");
    await page.getByLabel("Square size (px)").fill("50");
    await button("Slate paper").click();
    await button("Create blank map").click();
    await page.waitForFunction(() => !!window.current().image);
    let map = await saved();
    assert.deepEqual(
      [map.image, map.width, map.height, map.grid],
      [
        "assets/maps/map.png",
        500,
        300,
        { size: 50, offsetX: 0, offsetY: 0, color: "#ffffff" },
      ],
    );
    await gm.waitFor({ state: "attached" });
    console.log("A blank map is a plain picture of whole squares with a grid");

    // ---- A wall, corner by corner, snapped to the grid ----
    const wall = button("Wall: click each corner");
    assert.equal(await wall.getAttribute("aria-pressed"), "true");
    await page.mouse.click(...(await at(53, 46)));
    await page.mouse.click(...(await at(246, 54)));
    await page.mouse.dblclick(...(await at(254, 147)));
    let rows = await drawn(1);
    assert.deepEqual(
      { ...rows[0], id: "" },
      {
        id: "",
        kind: "wall",
        points: "50,50 250,50 250,150",
        color: "#2b2b2b",
        width: 6,
      },
    );
    assert.match(rows[0].id, /^[\da-f]{8}$/);

    // ---- A filled room, dragged ----
    await button("Rectangle: drag a room").click();
    await page.getByLabel("Fill").check();
    await button("Draw in colour #3f7fbf").click();
    await button("Thin").click();
    await drag([302, 98], [399, 203]);
    rows = await drawn(2);
    assert.deepEqual(
      { ...rows[1], id: "" },
      {
        id: "",
        kind: "rect",
        points: "300,100 400,200",
        color: "#3f7fbf",
        width: 3,
        fill: true,
      },
    );

    // ---- The GM is told who sees the next shape ----
    const status = page.getByRole("status");
    await status.getByText("Not shown to players yet").waitFor();
    await page.evaluate(() => window.share());
    await status.getByText("Live to players").waitFor();

    // ---- A freehand mark only the GM sees ----
    await button("Freehand: drag to draw").click();
    await page.getByLabel("GM only").check();
    await status.getByText("Drawing for your eyes only").waitFor();
    // The choice is kept for this map, so reopening the tools keeps it.
    assert.equal(
      await page.evaluate(() => localStorage.getItem("cf.draw.gm-only.map")),
      "1",
    );
    await drag([60, 220], [220, 260]);
    rows = await drawn(3);
    assert.equal(rows[2].kind, "stroke");
    assert.equal(rows[2].hidden, true);
    assert.equal(rows[2].fill, undefined, "a line is never filled");
    const stroke = rows[2].points.split(" ");
    assert.ok(stroke.length >= 3 && stroke.length <= 12, rows[2].points);
    assert.equal(stroke[0], "60,220");

    const shapes = (svg) =>
      svg.evaluate((node) =>
        [...node.querySelectorAll("polyline,rect,ellipse,polygon")].map(
          (shape) => shape.tagName + (shape.hasAttribute("opacity") ? "?" : ""),
        ),
      );
    assert.deepEqual(await shapes(gm), ["polyline", "rect", "polyline?"]);
    const player = page
      .getByTestId("player")
      .locator(".leaflet-cf-drawings-pane svg");
    await player.waitFor({ state: "attached" });
    await page.waitForFunction(
      () =>
        document.querySelectorAll(
          "[data-testid=player] .leaflet-cf-drawings-pane svg g > *",
        ).length === 2,
    );
    assert.deepEqual(await shapes(player), ["polyline", "rect"]);
    // The map's card on a player's Home crops the picture to fill its box.
    // The drawings have to be cropped with it.
    const home = page
      .getByTestId("home")
      .getByRole("button", { name: "Open the map Cellar" })
      .locator("svg");
    await home.waitFor({ state: "attached" });
    assert.deepEqual(await shapes(home), ["polyline", "rect"]);
    const off = await home.evaluate(async (svg) => {
      const picture = svg.parentElement.querySelector("img");
      await picture.decode();
      const { left, top, width, height } = picture.getBoundingClientRect();
      const { naturalWidth: w, naturalHeight: h } = picture;
      const scale = Math.max(width / w, height / h);
      const at = svg.querySelector("rect").getScreenCTM();
      return Math.max(
        Math.abs(at.a - scale) * w,
        Math.abs(at.d - scale) * h,
        Math.abs(at.e - left - (width - w * scale) / 2),
        Math.abs(at.f - top - (height - h * scale) / 2),
      );
    });
    assert.ok(off < 1, "the drawings are " + off + "px off the picture");
    console.log(
      "Walls snap to the grid, rooms fill, and a GM-only mark never reaches the player's board or Home",
    );
    if (shot) await page.screenshot({ path: shot, fullPage: true });

    // ---- Measuring counts squares ----
    await button("Measure").click();
    await page.mouse.click(...(await at(25, 25)));
    await page.mouse.click(...(await at(175, 125)));
    await page.getByText("3 squares", { exact: true }).first().waitFor();
    await button("Draw: walls, rooms and terrain").click();
    assert.equal(await page.getByLabel("GM only").isChecked(), true);

    // ---- A finger drags a shape like a mouse does ----
    await button("Ellipse: drag a round shape").click();
    await page.getByLabel("GM only").uncheck();
    await status.getByText("Live to players").waitFor();
    const [fx, fy] = await at(400, 200);
    const [tx, ty] = await at(500, 250);
    await page.evaluate(
      async ([fx, fy, tx, ty]) => {
        const map = document.querySelector(".leaflet-container");
        // One event a frame, as a finger sends them.
        const touch = async (type, clientX, clientY) => {
          map.dispatchEvent(
            new PointerEvent(type, {
              pointerType: "touch",
              pointerId: 7,
              isPrimary: true,
              bubbles: true,
              cancelable: true,
              clientX,
              clientY,
            }),
          );
          await new Promise((next) => requestAnimationFrame(next));
        };
        await touch("pointerdown", fx, fy);
        await touch("pointermove", (fx + tx) / 2, (fy + ty) / 2);
        await touch("pointermove", tx, ty);
        await touch("pointerup", tx, ty);
      },
      [fx, fy, tx, ty],
    );
    rows = await drawn(4);
    assert.equal(rows[3].kind, "ellipse");
    assert.equal(rows[3].points, "400,200 500,250");
    assert.equal(rows[3].hidden, undefined);

    // ---- Letting go while still moving keeps the whole shape ----
    // Every event in one go, before the screen has been drawn again.
    const flick = (from, via, to) =>
      Promise.all([from, via, to].map((p) => at(...p))).then((path) =>
        page.evaluate((path) => {
          const map = document.querySelector(".leaflet-container");
          const send = (type, [clientX, clientY]) =>
            map.dispatchEvent(
              new PointerEvent(type, {
                pointerType: "mouse",
                pointerId: 1,
                isPrimary: true,
                bubbles: true,
                cancelable: true,
                clientX,
                clientY,
              }),
            );
          send("pointerdown", path[0]);
          send("pointermove", path[1]);
          send("pointerup", path[2]);
        }, path),
      );
    await flick([50, 200], [70, 210], [150, 300]);
    assert.equal((await drawn(5))[4].points, "50,200 150,300");
    await button("Freehand: drag to draw").click();
    await flick([300, 20], [340, 60], [380, 20]);
    assert.equal((await drawn(6))[5].points, "300,20 340,60 380,20");
    // A press that goes nowhere is not a line.
    await flick([300, 20], [300, 20], [300, 20]);
    for (const left of [5, 4]) {
      await button("Undo").click();
      await drawn(left);
    }

    // ---- Undo takes back this sitting's work, an erase included ----
    const kinds = () => saved().then((map) => map.drawings.map((r) => r.kind));
    await button("Erase: click a drawing").click();
    await page.mouse.click(...(await at(350, 150)));
    await drawn(3);
    assert.deepEqual(await kinds(), ["wall", "stroke", "ellipse"]);
    await button("Undo").click();
    rows = await drawn(4);
    assert.deepEqual(await kinds(), ["wall", "rect", "stroke", "ellipse"]);
    assert.equal(rows[1].points, "300,100 400,200", "back where it was");
    assert.equal(rows[1].fill, true);
    for (const left of [3, 2, 1]) {
      await button("Undo").click();
      await drawn(left);
    }
    assert.deepEqual(await kinds(), ["wall"]);
    // A drawing from before the map was opened is never undone.
    await page.evaluate(() =>
      window.older({ id: "old", kind: "wall", points: "0,0 50,0" }),
    );
    await drawn(2);
    await button("Undo").click();
    await drawn(1);
    assert.equal((await saved()).drawings[0].id, "old");
    assert.equal(await button("Undo").isDisabled(), true);

    page.once("dialog", (dialog) => dialog.accept());
    await button("Clear").click();
    await drawn(0);
    assert.deepEqual(await shapes(gm), []);
    assert.deepEqual(await shapes(player), []);
    await button("Undo").click();
    await drawn(1);
    assert.deepEqual(errors, []);
    console.log(
      "A finger draws; undo reverses this sitting's drawing, erasing and clearing only",
    );
  } finally {
    await page.close();
  }
}
