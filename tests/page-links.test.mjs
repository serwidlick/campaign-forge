import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadModule } from "./load-module.mjs";
import { find, mount } from "./react-probe.mjs";

// The player's map and presence elements look for a browser as they load.
// These tests draw neither, so this only has to get them loaded.
const node = () => ({ style: {}, setAttribute() {}, appendChild() {} });
const browser = {
  window: globalThis,
  document: {
    documentElement: node(),
    createElement: node,
    createElementNS: node,
  },
  devicePixelRatio: 1,
  HTMLElement: class {},
  customElements: { define() {}, get() {} },
};
Object.assign(globalThis, browser);
const [{ PlayerScreen }, { AgentPane }, { useAgentStore }, { store }] =
  await loadModule([
    "/src/features/player/PlayerScreen.tsx",
    "/src/features/agent/AgentPane.tsx",
    "/src/stores/agent-store.ts",
    "/tests/store-fixture.mjs",
  ]);
for (const key of Object.keys(browser)) delete globalThis[key];

const QUEST = "11111111-1111-4111-8111-111111111111";
const MIRA = "22222222-2222-4222-8222-222222222222";
const HIDDEN = "33333333-3333-4333-8333-333333333333";
const body = [
  `[Mira](cf://element/${MIRA})`,
  `[Secret](cf://element/${HIDDEN})`,
  "[Malformed](cf://element/nope)",
  "[Script](javascript:alert(1))",
  "[Site](https://example.com/)",
  "![A map of the keep](https://pictures.example/keep.png?seen=secret)",
].join("\n\n");

/** What a component returns, run where its hooks work. */
function output({ type, props }) {
  let tree;
  renderToStaticMarkup(
    createElement(() => {
      tree = type(props);
      return null;
    }),
  );
  return tree;
}

/** The rendered link with this text, from the view's own Markdown. */
function link(view, text) {
  const markdown = find(output(view), (p) => p.remarkPlugins);
  return output(
    find(output(markdown), (p) => "href" in p && p.children === text),
  );
}

function assertSafeLinks(html) {
  assert.match(html, /<button[^>]*class="element-chip"[^>]*>Mira<\/button>/);
  assert.match(html, /<a href="">Malformed<\/a>/);
  assert.match(html, /<a href="">Script<\/a>/);
  assert.match(html, /<a href="https:\/\/example\.com\/">Site<\/a>/);
  // A picture is never fetched: its address could carry what the page says.
  assert.match(html, /<span>A map of the keep<\/span>/);
  assert.ok(!html.includes("<img"));
  assert.ok(!html.includes("pictures.example"));
}

test("a page link in the player reader opens the page, and a hidden page stays plain text", async (t) => {
  const pages = [
    { id: QUEST, type: "quest", name: "Find Mira", body },
    { id: MIRA, type: "character", name: "Mira", body: "A ranger." },
  ].map((page) => ({ tags: [], links: [], ...page }));
  const source = {
    elements: pages,
    readElement: async (id) => pages.find((page) => page.id === id),
    readAsset: async () => new ArrayBuffer(0),
  };
  let screen;
  await mount(
    t,
    () => {
      screen = PlayerScreen({ source, title: "Table", exitLabel: "Leave" });
    },
    () => {
      globalThis.window.matchMedia = () =>
        Object.assign(new globalThis.EventTarget(), { matches: false });
    },
  );
  const reader = () => find(screen, (p) => p.element && p.onOpen);
  await act(async () => find(screen, (p) => p.onOpen).props.onOpen(QUEST));
  assert.equal(reader().props.element.id, QUEST);

  const html = renderToStaticMarkup(reader());
  assertSafeLinks(html);
  assert.match(html, /<span>Secret<\/span>/);
  assert.ok(!html.includes(HIDDEN));

  await act(async () => link(reader(), "Mira").props.onClick());
  assert.equal(reader().props.element.id, MIRA);
});

test("a page link in an assistant reply opens the page", (t) => {
  const navigate = t.mock.fn();
  // Server rendering reads each store's initial state.
  t.mock.method(store.getInitialState(), "navigate", navigate);
  const agent = useAgentStore.getInitialState();
  const before = { ...agent };
  t.after(() => Object.assign(agent, before));
  Object.assign(agent, {
    ready: true,
    hasApiKey: true,
    messages: [
      { id: "reply", role: "assistant", parts: [{ kind: "text", text: body }] },
    ],
  });
  const pane = createElement(AgentPane, { onClose() {} });
  assertSafeLinks(renderToStaticMarkup(pane));

  const reply = find(output(pane), (p) => p.message);
  link(reply, "Mira").props.onClick({ ctrlKey: false, metaKey: false });
  link(reply, "Mira").props.onClick({ ctrlKey: true, metaKey: false });
  assert.deepEqual(
    navigate.mock.calls.map((call) => call.arguments),
    [
      [MIRA, { pane: false }],
      [MIRA, { pane: true }],
    ],
  );
});

test("the desktop app loads pictures only from itself", () => {
  const { csp } = JSON.parse(readFileSync("src-tauri/tauri.conf.json")).app
    .security;
  const sources = /(?:^|;)\s*img-src ([^;]*)/.exec(csp)[1].trim().split(/\s+/);
  assert.deepEqual(sources, ["'self'", "data:", "blob:"]);
});
