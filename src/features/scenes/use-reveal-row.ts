import { useLayoutEffect, useRef, type RefObject } from "react";

/** Scroll just the panel, including after it expands. Rows can sit inside
 * a fieldset, provided the scroll panel is their positioning ancestor. */
export function useRevealRow(
  index: number,
  id?: string,
  rows?: RefObject<HTMLElement | null>,
) {
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const rail = list.current;
    const row = (rows ? rows.current : rail)?.children[index];
    if (!rail || !(row instanceof HTMLElement)) return;
    const reveal = () => {
      if (!rail.clientHeight || rail.scrollHeight <= rail.clientHeight) return;
      const top = row.offsetTop;
      const bottom = top + row.offsetHeight;
      if (top < rail.scrollTop) rail.scrollTop = top;
      else if (bottom > rail.scrollTop + rail.clientHeight)
        rail.scrollTop = bottom - rail.clientHeight;
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(rail);
    return () => observer.disconnect();
  }, [index, id, rows]);
  return list;
}
