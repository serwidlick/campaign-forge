import type { PlayerPoll, PollView, TableChange, TableCommand } from "./types";

export function letterOf(index: number): string;
export function tally(poll: PollView): {
  text: string;
  votes: number;
  percent: number;
  won: boolean;
}[];
export function turnout(
  poll: Pick<PollView, "open" | "voted" | "voters">,
): string;

export class TablePoll {
  constructor(options: {
    send: (
      command: TableCommand,
    ) => boolean | Promise<boolean | void | undefined>;
  });
  readonly poll: PlayerPoll | null;
  receive(frame: Pick<TableChange, "epoch" | "poll">): void;
  connected(on: boolean): void;
  attach(parent: Element): void;
  detach(): void;
  dispose(): void;
  vote(option: number): void;
}
