// The join screen of the GM's browser page signs in by itself as the page
// opens, but not after the page has lost its table.
import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { loadModule } from "./load-module.mjs";
import { find, mount } from "./react-probe.mjs";

// The table store imports the game and presence custom elements.
globalThis.HTMLElement = class {};
globalThis.window = Object.assign(globalThis, { devicePixelRatio: 1 });
globalThis.location = { host: "192.168.1.20" };
const [{ useTableStore }, { WebJoinScreen }, { UNPROVEN, web }] =
  await loadModule([
    "/src/stores/table-store.ts",
    "/src/features/table/WebJoinScreen.tsx",
    "/src/lib/web-table.ts",
  ]);

/** Opens the screen with `notice` and returns its joins and its button.
 *  `doubt` is why the page should not trust the computer that answers. */
async function open(t, notice, doubt = null) {
  web.hostDoubt = async () => doubt;
  const joins = [];
  let view;
  await mount(
    t,
    () => (view = WebJoinScreen()),
    () =>
      useTableStore.setState({
        notice,
        error: null,
        restore: async () => {},
        join: async (...args) => joins.push(args) > 0,
      }),
  );
  return { joins, button: () => find(view, (props) => props.onClick) };
}

test("the page joins by itself as it opens", async (t) => {
  const { joins } = await open(t, null);
  assert.deepEqual(joins, [["192.168.1.20", "GM"]]);
});

test("after losing its table the page waits for the GM", async (t) => {
  const { joins, button } = await open(
    t,
    "It could not be shown to be the GM.",
  );
  assert.deepEqual(joins, []);
  await act(async () => button().props.onClick());
  assert.deepEqual(joins, [["192.168.1.20", "GM"]]);
});

test("the page does not join a computer that may not be the GM's", async (t) => {
  const { joins, button } = await open(t, null, UNPROVEN);
  assert.deepEqual(joins, []);
  assert.equal(useTableStore.getState().error, UNPROVEN);
  await act(async () => button().props.onClick());
  assert.equal(joins.length, 1, "told so, the GM may join it");
});

test("trying again after another loss still checks who answers", async (t) => {
  const { joins, button } = await open(t, "The GM ended the table.", UNPROVEN);
  await act(async () => button().props.onClick());
  assert.deepEqual(joins, []);
  assert.equal(useTableStore.getState().error, UNPROVEN);
});
