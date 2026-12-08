/**
 * The little the boards need to build DOM without a framework. Text only
 * ever goes in as text, never as markup.
 */

/** `el("button", { class: "x", onclick }, "label", child, ...)`. Attribute
 *  values that are functions become listeners (`onclick`); `null`, `false`
 *  and `undefined` attributes are left off; children may be strings, nodes,
 *  arrays or nothing. */
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs ?? {})) {
    if (value == null || value === false) continue;
    if (name.startsWith("on") && typeof value === "function") {
      node.addEventListener(name.slice(2), value);
    } else if (name === "class") {
      node.className = value;
    } else if (name === "style") {
      applyStyle(node, value);
    } else if (name === "dataset") {
      Object.assign(node.dataset, value);
    } else if (value === true) {
      node.setAttribute(name, "");
    } else {
      node.setAttribute(name, String(value));
    }
  }
  append(node, children);
  return node;
}

/**
 * Sets inline styles ("--cols: 7; color: red") through the CSSOM rather
 * than a `style` attribute: the phone page's Content Security Policy
 * allows only its own stylesheets, which blocks style attributes but not
 * `style.setProperty`. Custom properties go through unchanged.
 */
function applyStyle(node, value) {
  for (const rule of String(value).split(";")) {
    const at = rule.indexOf(":");
    if (at < 0) continue;
    const property = rule.slice(0, at).trim();
    const setting = rule.slice(at + 1).trim();
    if (property && setting) node.style.setProperty(property, setting);
  }
}

export function append(node, children) {
  for (const child of children) {
    if (child == null || child === false) continue;
    if (Array.isArray(child)) append(node, child);
    else if (typeof child === "string" || typeof child === "number") {
      node.appendChild(document.createTextNode(String(child)));
    } else node.appendChild(child);
  }
  return node;
}

/** An SVG element with attributes (no listeners; boards attach their own). */
export function svg(tag, attrs = {}, ...children) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [name, value] of Object.entries(attrs ?? {})) {
    if (value == null || value === false) continue;
    if (name.startsWith("on") && typeof value === "function") {
      node.addEventListener(name.slice(2), value);
    } else node.setAttribute(name, String(value));
  }
  append(node, children);
  return node;
}

/** Replaces everything in `node` with `children`. */
export function fill(node, ...children) {
  node.replaceChildren();
  return append(node, children);
}

/** The seat's colour: the palette the roster bubbles use, by seat order,
 *  so the same seat has the same colour on every device. */
export const SEAT_COLOURS = Object.freeze([
  "#e69a57",
  "#4f9bdc",
  "#3fb77a",
  "#d75fa5",
  "#9b7bea",
  "#e0c14a",
]);

export function seatColour(seat) {
  return SEAT_COLOURS[seat % SEAT_COLOURS.length];
}
