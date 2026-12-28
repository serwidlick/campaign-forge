import type { TurnAlerts } from "./turn-alert";

export function mountTurnBanner(options: {
  parent: Element;
  alerts: TurnAlerts;
  onOpen: (encounter: string) => void;
}): () => void;

export function mountTurnSettings(options: {
  parent: Element;
  alerts: TurnAlerts;
  before?: Element | null;
}): () => void;
