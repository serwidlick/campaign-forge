import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { TextSearch, textQuery } from "../src/lib/text-search.js";

const pages = (...ids) => ids.map((id) => ({ id }));
const hit = (id) => ({ id, type: "lore", name: id, excerpt: "the " + id });

/** A search box whose clock and host the test drives. */
function box(t) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const asked = [];
  const search = new TextSearch((query) => {
    const answer = Promise.withResolvers();
    asked.push({ query, ...answer });
    return answer.promise;
  });
  return {
    search,
    asked,
    wait: (ms) => t.mock.timers.tick(ms),
    async answer(...ids) {
      asked.at(-1).resolve(ids.map(hit));
      await setImmediate();
    },
    async refuse(message) {
      asked.at(-1).reject(message);
      await setImmediate();
    },
    found: () => search.state.matches.map((m) => m.id),
  };
}

test("only words the host accepts are asked for", () => {
  assert.equal(textQuery(" a "), null);
  assert.equal(textQuery("  lamp   oil "), "lamp oil");
  assert.equal(textQuery("🧙"), null);
  assert.equal(textQuery("é".repeat(100)), "é".repeat(100));
  assert.equal(textQuery("é".repeat(101)), null);
});

test("it asks once after a pause, and only for the last words", async (t) => {
  const b = box(t);
  b.search.list(pages("a", "b"));
  for (const typed of ["l", "la", "lam", "lamp"]) {
    b.search.type(typed);
    b.wait(100);
  }
  assert.equal(b.search.state.status, "searching");
  assert.equal(b.asked.length, 0);
  b.wait(300);
  assert.deepEqual(
    b.asked.map((a) => a.query),
    ["lamp"],
  );
  // More is typed while the host works: one question at a time.
  b.search.type("lamp oil");
  b.wait(1000);
  assert.equal(b.asked.length, 1);
  await b.answer("a");
  assert.deepEqual(b.found(), []);
  b.wait(0);
  assert.equal(b.asked[1].query, "lamp oil");
  await b.answer("b", "unlisted");
  assert.deepEqual(b.found(), ["b"]);
  assert.equal(b.search.state.status, "done");
  b.search.type("l");
  assert.deepEqual(b.search.state, { matches: [], status: "idle" });
});

test("an answer that comes after its page was withdrawn or changed is dropped", async (t) => {
  const b = box(t);
  const [a, , c] = pages("a", "b", "c");
  const [oldB] = pages("b");
  b.search.list([a, oldB, c]);
  b.search.type("lamp");
  b.wait(300);
  // While the host works, "a" is withdrawn and "b" is sent again.
  const [newB] = pages("b");
  b.search.list([newB, c]);
  await b.answer("a", "b", "c");
  assert.deepEqual(b.found(), ["c"]);
  // It asks again, to say what holds now.
  b.wait(1500);
  await b.answer("b", "c");
  assert.deepEqual(b.found(), ["b", "c"]);

  // A later change takes the excerpt away at once, before any answer.
  b.search.list([c]);
  assert.deepEqual(b.found(), ["c"]);
  b.search.list([c]);
  b.wait(1500);
  assert.equal(b.asked.length, 3);
});

test("told to wait, it tries again; a failure is said and mended by the next list", async (t) => {
  const b = box(t);
  b.search.list(pages("a"));
  b.search.type("lamp");
  b.wait(300);
  await b.refuse(Error("SEARCH_BUSY"));
  assert.equal(b.search.state.status, "searching");
  b.wait(1000);
  // The app's commands reject with plain text.
  await b.refuse("SEARCH_BUSY");
  b.wait(1000);
  assert.equal(b.asked.length, 3);
  await b.refuse("could not reach the table");
  assert.equal(b.search.state.status, "failed");
  b.wait(60000);
  assert.equal(b.asked.length, 3);
  b.search.list(pages("a"));
  b.wait(1500);
  await b.answer("a");
  assert.equal(b.search.state.status, "done");
});

test("a closed box asks nothing more, and can be used again", async (t) => {
  const b = box(t);
  b.search.list(pages("a"));
  b.search.type("lamp");
  b.search.stop();
  b.wait(5000);
  assert.equal(b.asked.length, 0);
  b.search.type("lamp");
  b.wait(300);
  b.search.stop();
  await b.answer("a");
  assert.deepEqual(b.search.state, { matches: [], status: "idle" });
});
