import { act, Children, createElement, isValidElement } from "react";
import { createRoot } from "react-dom/client";

// Mount a hook or a renderless inspector with React's real state and layout
// effects. No DOM elements, browser, campaign files or host are needed.
export async function mount(t, inspect, setup, wrap = (child) => child) {
  const original = Object.getOwnPropertyDescriptors(globalThis);
  globalThis.window = Object.assign(new globalThis.EventTarget(), {
    crypto: globalThis.crypto,
    HTMLIFrameElement: class {},
  });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(
    Object.assign(new globalThis.EventTarget(), {
      nodeType: 1,
      tagName: "DIV",
      ownerDocument: new globalThis.EventTarget(),
    }),
  );
  t.after(async () => {
    await act(() => root.unmount());
    for (const key of ["window", "IS_REACT_ACT_ENVIRONMENT"]) {
      if (original[key]) Object.defineProperty(globalThis, key, original[key]);
      else delete globalThis[key];
    }
  });
  await setup?.();
  function Probe(props) {
    inspect(props);
    return null;
  }
  const render = (props) =>
    act(async () =>
      root.render(props ? wrap(createElement(Probe, props)) : null),
    );
  await render({});
  return render;
}

export function find(view, predicate) {
  if (!isValidElement(view)) return;
  if (predicate(view.props)) return view;
  for (const child of Children.toArray(view.props.children)) {
    const result = find(child, predicate);
    if (result) return result;
  }
}
