import type { TheoryAnswer, TheoryEdit, TheoryFrame } from "./board.js";

interface Page {
  id: string;
  name: string;
}

/** The theory board on the phone page the host serves. */
export class TheoryPage {
  constructor(options: {
    host: HTMLElement;
    send(board: string | null, edit: TheoryEdit | null): Promise<TheoryAnswer>;
    pages(): readonly Page[];
    kindOf(page: Page): string;
    open(id: string): void;
    onChange(on: boolean): void;
  });
  receive(frame: {
    gm?: boolean;
    plugins?: readonly { id: string }[];
    theories?: TheoryFrame;
    delta?: { reset: boolean };
  }): void;
  connected(on: boolean): void;
  render(): void;
  pinButton(id: string): HTMLButtonElement;
  dispose(): void;
}
