/** Instant, themed tips in place of the browser's `title` tooltip
 *  (hover-tip.js). */
export class HoverTips {
  constructor(
    root: Document | ShadowRoot,
    layer: Element | ShadowRoot,
    area: () => { left: number; top: number; right: number; bottom: number },
    options?: { titles?: boolean },
  );
  refresh(): void;
  hide(): void;
  destroy(): void;
}
