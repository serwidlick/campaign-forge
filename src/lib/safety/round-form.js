/** The form of **Ask the table** (`round.js`), as nodes for the dialog. */

import { el } from "../games/dom.js";
import { MAX_TEXT, ROUND_LEAD, ROUND_TITLE, roundPrivacy } from "./round.js";

/** `heading(text)` makes the dialog's title; `later` folds the form away. */
export function roundForm(round, canPause, heading) {
  if (round.phase === "sent") {
    return [
      heading("Sent"),
      el(
        "p",
        {},
        "The GM sees everyone’s entries together, in random order, once the round closes.",
      ),
      el(
        "div",
        { class: "cfs-actions" },
        el(
          "button",
          {
            type: "button",
            class: "cfs-btn",
            onclick: () => round.show(false),
          },
          "Close",
        ),
      ),
    ];
  }
  const busy = round.phase === "sending";
  return [
    heading(ROUND_TITLE),
    el("p", {}, ROUND_LEAD),
    el("p", { class: "cfs-muted" }, roundPrivacy(canPause)),
    el(
      "div",
      { class: "cfs-fields" },
      round.draft.map((text, i) => {
        const input = el("input", {
          type: "text",
          class: "cfs-input",
          maxlength: MAX_TEXT,
          autocomplete: "off",
          "aria-label": `Entry ${i + 1}`,
          placeholder: i === 0 ? "One thing on each line" : null,
          disabled: busy,
          oninput: () => (round.draft[i] = input.value),
        });
        input.value = text;
        return input;
      }),
    ),
    round.error && el("p", { class: "cfs-error", role: "alert" }, round.error),
    el(
      "div",
      { class: "cfs-actions" },
      el(
        "button",
        { type: "button", class: "cfs-btn", onclick: () => round.show(false) },
        "Later",
      ),
      el(
        "button",
        {
          type: "button",
          class: "cfs-btn cfs-primary",
          disabled: busy,
          onclick: () => round.submit(),
        },
        busy ? "Sending…" : "Send",
      ),
    ),
  ];
}
