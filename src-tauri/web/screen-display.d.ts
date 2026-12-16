export function createDisplayMarks(window: Window): {
  receive(sample: unknown, received: number): void;
  clear(): void;
  resize(): void;
};
