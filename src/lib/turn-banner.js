/**
 * What `turn-alert.js` has to say, on the page: the banner at the top and the
 * button with this device's choices. Shared by the app and the phone page
 * the host serves, so it is plain DOM. Names only ever go in as text.
 */

/** How long after typing ends before the page may move: a tap that takes the
 *  focus away must still land on what was under it. */
const RELEASE_MS = 300;

const TYPING =
  "textarea, select, input:not([type=checkbox], [type=radio], [type=button])";

function typing() {
  const node = document.activeElement;
  return !!node && (node.isContentEditable || node.matches(TYPING));
}

function make(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  if (tag === "button") node.type = "button";
  return node;
}

/**
 * Mounts the banner in `parent` and returns what removes it. It takes a row
 * of its own, except while something is being typed: then its row keeps the
 * height it had and the banner lies over what follows, so the text never
 * moves. It never takes the focus.
 */
export function mountTurnBanner({ parent, alerts, onOpen }) {
  const slot = make("div", "cft-slot");
  const said = make("p", "cft-said");
  said.setAttribute("role", "status");
  const banner = make("div", "cft-banner");
  const open = make("button", "cft-open");
  const close = make("button", "cft-close", "×");
  close.setAttribute("aria-label", "Hide this alert");
  banner.append(open, close);
  slot.append(said, banner);

  let release = null;
  const letGo = () => {
    clearTimeout(release);
    release = setTimeout(() => {
      if (!typing()) slot.style.removeProperty("height");
    }, RELEASE_MS);
  };
  const paint = () => {
    const alert = alerts.alert;
    if (!typing()) slot.style.removeProperty("height");
    else if (!slot.style.height) slot.style.height = slot.offsetHeight + "px";
    banner.hidden = !alert;
    banner.classList.toggle("cft-up", alert?.kind === "up");
    const text = alert?.text ?? "";
    if (said.textContent === text) return;
    said.textContent = text;
    open.textContent = text;
    open.title = text && "Open the encounter";
  };
  open.addEventListener("click", () => {
    if (alerts.alert) onOpen(alerts.alert.encounter);
  });
  close.addEventListener("click", () => alerts.dismiss());

  parent.append(slot);
  document.addEventListener("focusout", letGo);
  const stop = alerts.onChange(paint);
  paint();
  return () => {
    stop();
    clearTimeout(release);
    document.removeEventListener("focusout", letGo);
    slot.remove();
  };
}

/** Mounts the bell and its dialog in `parent`; returns what removes them. */
export function mountTurnSettings({ parent, alerts, before = null }) {
  const button = make("button", "cft-bell");
  button.title = "Turn alerts";
  button.setAttribute("aria-label", "Turn alerts");
  button.setAttribute("aria-haspopup", "dialog");
  const ns = "http://www.w3.org/2000/svg";
  const icon = document.createElementNS(ns, "svg");
  icon.setAttribute("viewBox", "0 0 24 24");
  icon.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute(
    "d",
    "M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.9 1.9 0 0 0 3.4 0",
  );
  icon.append(path);
  button.append(icon);

  const dialog = make("dialog", "cft-dialog");
  const title = make("h2", "", "Turn alerts");
  title.id = "cft-title";
  dialog.setAttribute("aria-labelledby", title.id);
  const choice = (name, label, help) => {
    const row = make("label", "cft-choice");
    const box = make("input");
    box.type = "checkbox";
    box.addEventListener("change", () =>
      alerts.setPrefs({ [name]: box.checked }),
    );
    const words = make("span");
    words.append(make("strong", "", label), make("span", "cft-help", help));
    row.append(box, words);
    return { row, box, name };
  };
  const choices = [
    choice(
      "show",
      "Tell me when it’s my turn",
      "A banner says when your character is up or next, on every page.",
    ),
    choice(
      "buzz",
      "Buzz this device",
      "For turns, messages and games. iPhone browsers can’t buzz.",
    ),
  ];
  const done = make("button", "cft-done", "Done");
  done.addEventListener("click", () => dialog.close());
  dialog.append(title, ...choices.map((c) => c.row), done);
  dialog.addEventListener("close", () => dialog.remove());

  button.addEventListener("click", () => {
    for (const { box, name } of choices) box.checked = alerts.prefs[name];
    document.body.append(dialog);
    dialog.showModal();
  });
  parent.insertBefore(button, before);
  return () => {
    dialog.remove();
    button.remove();
  };
}
