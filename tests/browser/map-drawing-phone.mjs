/* global console, document, getComputedStyle, sessionStorage, window */
// The GM's drawings on the page the host serves to phones, on a shared map
// and on an encounter's board, in a real browser. Set DRAWING_SHOTS to a
// folder to keep pictures.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { launchBrowser } from "./harness.mjs";

const file = (name) =>
  readFileSync(new URL("../../" + name, import.meta.url), "utf8");
const SHEET =
  '<svg xmlns="http://www.w3.org/2000/svg" width="700" height="490"><rect width="700" height="490" fill="#f3ead7"/></svg>';
const grid = { size: 70, offsetX: 0, offsetY: 0, color: "#000000" };
const color = "#aa3311";
// As the host sends them: `Shape::value` in table/share/drawing.rs.
const drawings = [
  { kind: "wall", points: "70,70 350,70 350,210", color, width: 12 },
  { kind: "rect", points: "280,420 70,280", color, width: 4, fill: true },
  { kind: "ellipse", points: "420,70 630,210", color, width: 4, fill: true },
  { kind: "area", points: "420,280 630,280 525,420", color, width: 4 },
  { kind: "stroke", points: "20,20 40,460", color, width: 6 },
  // What a later version might send, or a broken file.
  { kind: "star", points: "0,0 700,490", color, width: 4 },
  { kind: "wall", points: "0,0 what", color, width: 4 },
  { kind: "wall", points: "10,480 690,480", color: "url(#x)", width: 4 },
  null,
];
const PAGES = [
  {
    id: "cellar",
    name: "The Cellar",
    type: "map",
    image: "assets/maps/sheet.svg",
    width: 700,
    height: 490,
    grid,
    drawings,
  },
  {
    id: "ambush",
    name: "Ambush",
    type: "encounter",
    status: "running",
    turn: 0,
    combatants: [{ id: "a", name: "Rat", pos: [4, 4] }],
    board: {
      image: "assets/maps/sheet.svg",
      width: 700,
      height: 490,
      grid,
      drawings: drawings.slice(0, 1),
    },
  },
  {
    id: "plain",
    name: "Plain Sheet",
    type: "map",
    image: "assets/maps/sheet.svg",
    width: 700,
    height: 490,
  },
].map((page) => ({ tags: [], links: [], version: "1", ...page }));

const browser = await launchBrowser();
const failures = [];
try {
  const tab = await browser.newPage({ viewport: { width: 375, height: 740 } });
  tab.setDefaultTimeout(10000);
  tab.on("pageerror", (error) => failures.push(error.message));
  await tab.addInitScript((pages) => {
    sessionStorage.setItem("cf.token", "seat");
    sessionStorage.setItem("cf.name", "Tam");
    sessionStorage.setItem("cf.playerId", "tam");
    const versions = Object.fromEntries(pages.map((e) => [e.id, e.version]));
    const delta = {
      reset: true,
      removed: [],
      upserts: pages,
      versions,
      scheme: 1,
    };
    const frames = [{ version: 1, gm: false, spotlightSeq: 0, delta }];
    window.next = () =>
      frames.length ? Promise.resolve(frames.shift()) : new Promise(() => {});
  }, PAGES);
  await tab.route("**/*", (route) => {
    const { pathname } = new URL(route.request().url());
    const send = (contentType, body) => route.fulfill({ contentType, body });
    if (pathname === "/")
      return send("text/html", file("src-tauri/web/player.html"));
    if (/^\/(marked\.umd|nacl-fast\.min|purify\.min)\.js$/.test(pathname))
      return send("text/javascript", file("src-tauri/web" + pathname));
    if (/^\/(read-marks|text-search)\.js$/.test(pathname))
      return send("text/javascript", file("src/lib" + pathname));
    if (pathname === "/real-live.js")
      return send("text/javascript", file("src/lib/table-live.js"));
    if (pathname === "/table-live.js")
      return send(
        "text/javascript",
        `export * from "/real-live.js";
         export const tableSocket = () => ({ close() {}, next: window.next });`,
      );
    if (pathname === "/api/table")
      return route.fulfill({
        json: { name: "The Salt Road", liveProtocol: "table.ws.v1" },
      });
    if (pathname === "/api/live/ticket")
      return route.fulfill({ json: { ticket: "t" } });
    if (pathname.endsWith("sheet.svg")) return send("image/svg+xml", SHEET);
    const page = PAGES.find((e) => pathname === "/api/elements/" + e.id);
    if (page) return route.fulfill({ json: { ...page, body: "" } });
    return route.abort();
  });
  await tab.goto("http://127.0.0.1/");

  const open = async (name) => {
    await tab.locator("#list button").filter({ hasText: name }).first().click();
    await tab.waitForFunction(
      () => document.querySelector(".map img")?.getBoundingClientRect().width,
    );
  };
  const shot = (name) =>
    process.env.DRAWING_SHOTS &&
    tab.locator(".map").screenshot({
      path: path.join(process.env.DRAWING_SHOTS, name + ".png"),
    });

  await open("The Cellar");
  const seen = await tab.evaluate(() => {
    const box = (node) => {
      const { x, y, width, height } = node.getBoundingClientRect();
      return [x, y, width, height].map(Math.round);
    };
    const svg = document.querySelector(".map .drawings");
    return {
      picture: box(document.querySelector(".map img")),
      drawn: box(svg),
      order: [...svg.parentNode.children].map(
        (n) => n.getAttribute("class") || n.localName,
      ),
      passes: getComputedStyle(svg).pointerEvents,
      shapes: [...svg.children].map((n) => {
        const b = n.getBBox();
        return {
          box: [b.x, b.y, b.width, b.height].map(Math.round),
          fill: n.getAttribute("fill"),
          stroke: n.getAttribute("stroke"),
          width: n.getAttribute("stroke-width"),
        };
      }),
    };
  });
  assert.deepEqual(seen.drawn, seen.picture);
  assert.deepEqual(seen.order.slice(0, 3), ["img", "drawings", "grid"]);
  assert.equal(seen.passes, "none");
  const shape = (box, width, fill = "none", stroke = color) => ({
    box,
    fill,
    stroke,
    width: String(width),
  });
  assert.deepEqual(seen.shapes, [
    shape([70, 70, 280, 140], 12),
    shape([70, 280, 210, 140], 4, color),
    shape([420, 70, 210, 140], 4, color),
    shape([420, 280, 210, 140], 4),
    shape([20, 20, 20, 440], 6),
    shape([10, 480, 680, 0], 4, "none", "#2b2b2b"),
  ]);
  await shot("phone-map");

  // Zooming keeps the drawing on the picture.
  const before = seen.picture[2];
  await tab.locator(".map .zoom button").last().click();
  assert.ok(
    await tab.evaluate(
      (before) =>
        document.querySelector(".map img").getBoundingClientRect().width >
        before,
      before,
    ),
  );
  assert.ok(
    await tab.evaluate(() => {
      const [a, b] = [".map img", ".map .drawings"].map((s) =>
        document.querySelector(s).getBoundingClientRect(),
      );
      return Math.abs(a.width - b.width) < 1 && Math.abs(a.x - b.x) < 1;
    }),
  );

  await tab.locator("#back").click();
  await open("Ambush");
  assert.equal(await tab.locator(".map .drawings path").count(), 1);
  assert.equal(await tab.locator(".map .token").count(), 1);
  await shot("phone-board");
  await tab.locator("#back").click();
  await open("Plain Sheet");
  assert.equal(await tab.locator(".map .drawings").count(), 0);
  assert.deepEqual(failures, []);
  console.log("Drawings passed on the phone page.");
} finally {
  await browser.close();
}
