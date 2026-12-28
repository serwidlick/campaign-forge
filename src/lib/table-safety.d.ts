import type { TableCommand, TableChange } from "./types";

type Send = (
  command: TableCommand,
) => boolean | Promise<boolean | void | undefined>;

export type SafetyPanel =
  "confirm" | "offline" | "unsure" | "off" | "paused" | "list";

export interface PauseControl {
  /** The host's latest word; null while it has sent none. */
  readonly frame: TableChange["safety"] | null;
  panel: SafetyPanel | null;
  online: boolean;
  resumed: boolean;
  readonly paused: boolean;
  press(): void;
  confirm(): void;
  dismiss(): void;
  showList(): void;
}

export interface RoundControl {
  id: string | null;
  phase: "none" | "writing" | "sending" | "sent";
  shown: boolean;
  error: string | null;
  draft: string[];
  submit(): void;
  show(on: boolean): void;
}

export class TableSafetyElement extends HTMLElement {
  tv: boolean;
  back: boolean;
}

export function mountTableSafety(options: {
  parent: Element;
  stylesheet?: string;
  tv?: boolean;
  back?: boolean;
  docked?: boolean;
}): TableSafetyElement;

export const WAIT_FOR_PAUSE: number;

/** The safety tools of one joined table; see table-safety.js. */
export class TableSafety {
  constructor(options: { send: Send });
  readonly pause: PauseControl;
  readonly round: RoundControl;
  receive(frame: TableChange): void;
  connected(online: boolean): void;
  attach(node: TableSafetyElement): void;
  detach(): void;
  dispose(): void;
}

export const safetyWords: {
  PAUSED_TITLE: string;
  PAUSED_GM: string;
  RESUMED: string;
};
