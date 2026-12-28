import { useEffect, type RefObject } from "react";

/** What decides where a textarea breaks its lines. */
const SAME = [
  "font",
  "letterSpacing",
  "wordSpacing",
  "tabSize",
  "lineHeight",
  "overflowWrap",
  "wordBreak",
  "padding",
] as const;

/** Where the line with the caret ends, in a textarea's whole text. A textarea
 *  does not say, so its text up to there is measured in a copy. */
function caretBottom(area: HTMLTextAreaElement): number {
  const style = getComputedStyle(area);
  const copy = document.createElement("div");
  for (const name of SAME) copy.style[name] = style[name];
  Object.assign(copy.style, {
    position: "absolute",
    visibility: "hidden",
    boxSizing: "border-box",
    width: `${area.clientWidth}px`,
    whiteSpace: "pre-wrap",
    paddingBottom: "0",
  });
  // Something on the last line, or an empty one has no height.
  copy.textContent = area.value.slice(0, area.selectionEnd) + "\u200b";
  document.body.append(copy);
  const bottom = copy.offsetHeight;
  copy.remove();
  return bottom;
}

/**
 * Keeps the line being written in sight when the box around it changes: the
 * keyboard comes up, or a line appears along the top. The browser scrolls to
 * the caret for a key pressed, not for that.
 */
export function useCaretInView(ref: RefObject<HTMLTextAreaElement | null>) {
  useEffect(() => {
    const area = ref.current;
    if (!area) return;
    const watch = new ResizeObserver(() => {
      if (document.activeElement !== area) return;
      const bottom = caretBottom(area);
      const top = bottom - parseFloat(getComputedStyle(area).lineHeight);
      if (bottom > area.scrollTop + area.clientHeight)
        area.scrollTop = bottom - area.clientHeight;
      else if (top < area.scrollTop) area.scrollTop = top;
    });
    watch.observe(area);
    return () => watch.disconnect();
  }, [ref]);
}
