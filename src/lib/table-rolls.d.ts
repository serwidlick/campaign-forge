import type { RollResult, TableChange, TableCommand } from "./types";

type Send = (
  command: TableCommand,
) => boolean | Promise<boolean | void | undefined>;

export class TableRollsElement extends HTMLElement {}

export function mountTableRolls(options: {
  parent: Element;
  stylesheet?: string;
}): TableRollsElement;

/** How a total came about, or "" when the total says it all. */
export function workings(result: RollResult): string;

/** The roll requests of one joined table; see table-rolls.js. */
export class TableRolls {
  constructor(options: { send: Send; buzz?: (kind: string) => void });
  receive(frame: TableChange): void;
  connected(online: boolean): void;
  attach(node: TableRollsElement): void;
  detach(): void;
  dispose(): void;
}
