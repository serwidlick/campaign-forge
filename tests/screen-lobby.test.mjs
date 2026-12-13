import assert from "node:assert/strict";
import test from "node:test";
import { Children, createElement, isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadModule } from "./load-module.mjs";

// The table store also imports player presence custom elements.
globalThis.HTMLElement = class {};
const { JoinTable } = await loadModule("/src/features/table/JoinTable.tsx");
const { ScreenLobby } = await loadModule("/src/features/table/ScreenLobby.tsx");

function find(view, predicate) {
  if (!isValidElement(view)) return;
  if (predicate(view)) return view.props;
  for (const child of Children.toArray(view.props.children)) {
    const props = find(child, predicate);
    if (props) return props;
  }
}

test("the welcome card offers a separate way into screen mode", (t) => {
  const onJoinScreen = t.mock.fn();
  let shortcut;
  function Inspect() {
    const view = JoinTable({ title: "Join a table", onJoinScreen });
    shortcut = find(view, ({ props }) =>
      Children.toArray(props.children).includes("Join as screen"),
    );
    return view;
  }
  const html = renderToStaticMarkup(createElement(Inspect));
  assert.match(html, /Enter address/);
  assert.match(html, /Find tables/);
  assert.equal(shortcut.type, "button");
  assert.equal(shortcut.disabled, false);
  shortcut.onClick();
  assert.equal(onJoinScreen.mock.callCount(), 1);
});

test("the screen lobby accepts the GM's address or screen link and keeps the port and HTTPS", (t) => {
  const tables = [];
  const onExit = t.mock.fn();
  let form, lobby;
  function Inspect() {
    const view = ScreenLobby({
      onSelect: (table) => tables.push(table),
      onExit,
    });
    lobby = view.props;
    form = find(view, ({ type }) => type === "form");
    return view;
  }
  const html = renderToStaticMarkup(createElement(Inspect));
  assert.doesNotMatch(html, /Your name|Join code|Sit down/);
  t.mock.method(
    globalThis,
    "FormData",
    class {
      constructor(form) {
        return form;
      }
    },
  );
  for (const address of [
    "192.168.1.10:51234",
    " forge.local/screen ",
    "https://gm.lan:9443/screen/",
    "000714",
    "file:///screen",
    "http://user:pass@host/",
    "http://bad_host/",
    "http://gm.lan/gm",
    "https://gm.lan/screen?code=123456",
  ]) {
    form.onSubmit({
      preventDefault() {},
      currentTarget: new Map([["address", address]]),
    });
  }
  assert.deepEqual(tables, [
    { address: "http://192.168.1.10:51234" },
    { address: "http://forge.local" },
    { address: "https://gm.lan:9443" },
  ]);
  const back = { focus: t.mock.fn() };
  const address = { focus: t.mock.fn() };
  const currentTarget = { querySelectorAll: () => [back, address] };
  lobby.onKeyDown({
    key: "ArrowDown",
    target: back,
    currentTarget,
    preventDefault() {},
  });
  assert.equal(address.focus.mock.callCount(), 1);
  lobby.onKeyDown({ key: "Escape" });
  assert.equal(onExit.mock.callCount(), 1);
});
