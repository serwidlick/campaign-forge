export function countdownText(ms: number): string;
export function countdownStyle(style?: {
  align?: string;
  placement?: string;
}): import("react").CSSProperties;
export function createDisplayMarks(window: Window): {
  receive(sample: unknown, received: number): void;
  clear(): void;
  resize(): void;
};
