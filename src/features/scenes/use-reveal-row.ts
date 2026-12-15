import { useLayoutEffect, useRef } from "react";

/** Follow selection in the layer stack and session queue, including while
 * the panel is collapsed. scrollIntoView would also move the canvas. */
export function useRevealRow(index: number, id?: string) {
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const rail = list.current;
    const row = rail?.children[index];
    if (!rail || !(row instanceof HTMLElement)) return;
    const reveal = () => {
      if (!rail.clientHeight) return;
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
  }, [index, id]);
  return list;
}
