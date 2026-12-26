import type { TextMatch } from "./types";

/** What the host accepts, in characters. */
export const MIN_QUERY: number;
export const MAX_QUERY: number;
/** The words to ask for, or null when there are too few or too many. */
export function textQuery(query: string): string | null;

export interface TextSearchState {
  matches: TextMatch[];
  /** "idle" while there is nothing to search for. */
  status: "idle" | "searching" | "done" | "failed";
}

/** One search box's questions to the host about the text of shared pages. */
export class TextSearch {
  constructor(ask: (query: string) => Promise<TextMatch[]>);
  /** A new object after each change. */
  readonly state: TextSearchState;
  /** Calls back after every change to `state`; returns how to stop. */
  onChange(listener: () => void): () => void;
  /** What is typed in the search box now. */
  type(query: string): void;
  /** The pages listed now. */
  list(elements: readonly { id: string }[]): void;
  /** Nothing more is asked until something is typed again. */
  stop(): void;
}
