/* global document, process, window */
// A host newer than the app offers a game the app has no board for:
// node tests/browser/games-without-a-board.mjs
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { launchBrowser } from "./harness.mjs";

const lib = (path) => new URL("../../src/lib" + path, import.meta.url);
const browser = await launchBrowser();
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });

// The files the host serves, by the same addresses.
await page.route("**/*", (route) => {
  const { pathname } = new URL(route.request().url());
  if (pathname === "/")
    return route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><meta name=viewport content='width=device-width'><body style='background:#0e0f13'>",
    });
  if (!/\.(js|css)$/.test(pathname) || !existsSync(lib(pathname)))
    return route.fulfill({ status: 404, body: "" });
  return route.fulfill({
    contentType: pathname.endsWith("js") ? "text/javascript" : "text/css",
    body: readFileSync(lib(pathname), "utf8"),
  });
});
await page.goto("http://127.0.0.1/");
await page.evaluate(async () => {
  const { TableGames, mountTableGames } = await import("/table-games.js");
  const games = new TableGames({ send: () => true });
  games.attach(
    mountTableGames({ stylesheet: "/table-games.css", parent: document.body }),
  );
  games.connected(true);
  window.open_ = (id) => games.open(id);
  window.rooms = (rooms) =>
    games.receive({
      you: "guest:me",
      epoch: 1,
      roster: [
        { key: "guest:me", name: "Ann", role: "guest", state: "active" },
        { key: "player:bo", name: "Bo", role: "player", state: "active" },
      ],
      games: {
        rules: { enabled: true, games: ["noughts", "chess"] },
        catalogue: [
          {
            id: "noughts",
            name: "Noughts & Crosses",
            blurb: "",
            min: 2,
            max: 2,
          },
          { id: "chess", name: "Chess", blurb: "A long one.", min: 2, max: 2 },
        ],
        rooms,
      },
    });
});

const NOTE = /This game needs a newer version/;
const room = (over) => ({
  id: "r1",
  game: "chess",
  creator: "player:bo",
  seats: ["player:bo"],
  phase: "waiting",
  watching: 0,
  seq: 1,
  updatedAt: 1,
  ...over,
});
const show = (rooms, open) =>
  page.evaluate(
    ([rooms, open]) => {
      window.rooms(rooms);
      window.open_(open);
    },
    [rooms, open],
  );
const button = (name, within = page) =>
  within.getByRole("button", { name, exact: true });

// The list: the game is there, with the reason where its button would be.
await show([room(), room({ id: "r2", game: "noughts" })], null);
const offered = (name) => page.locator(".game-card", { hasText: name });
await offered("Chess").waitFor();
assert.equal(await button("New game", offered("Noughts")).count(), 1);
assert.equal(await button("New game", offered("Chess")).count(), 0);
assert.equal(await offered("Chess").getByText(NOTE).count(), 1);

// Its open room: to look at, not to join.
const opened = (name) => page.locator(".room-card", { hasText: name });
assert.equal(await button("Join", opened("Noughts")).count(), 1);
assert.equal(await button("Join", opened("Chess")).count(), 0);
assert.equal(await button("Watch", opened("Chess")).count(), 1);
assert.equal(await opened("Chess").getByText(NOTE).count(), 1);
assert.equal(await opened("Noughts").getByText(NOTE).count(), 0);
if (process.env.SCREENSHOT)
  await page.screenshot({ path: `${process.env.SCREENSHOT}-list.png` });

// The room itself, and a finished one with this person's seat in it.
await show([room()], "r1");
await page.locator(".board").waitFor();
assert.equal(await button("Join").count(), 0);
assert.equal(await page.getByText(NOTE).count(), 1);
if (process.env.SCREENSHOT)
  await page.screenshot({ path: `${process.env.SCREENSHOT}-room.png` });
const seats = ["guest:me", "player:bo"];
const over = { seats, phase: "over", outcome: { kind: "draw" }, state: {} };
await show([room({ ...over, seq: 2 })], "r1");
await button("Done").waitFor();
assert.equal(await button("Play again").count(), 0);

// A game it can draw keeps all of them.
await show([room({ ...over, id: "r3", game: "noughts" })], "r3");
await button("Play again").waitFor();
assert.equal(await page.getByText(NOTE).count(), 0);

await browser.close();
process.stdout.write("A game without a board is shown, and not played.\n");
