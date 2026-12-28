import { useEffect, useState, type RefObject } from "react";

import safetyStylesheet from "@/lib/table-safety.css?url";
import {
  mountTableSafety,
  safetyWords,
  type TableSafety,
  type TableSafetyElement,
} from "@/lib/table-safety.js";

/** What the phone's headers show of the safety tools. */
export interface PhoneSafety {
  /** Pause can be pressed, or the table is paused already. */
  pausable: boolean;
  paused: boolean;
  /** Something everyone should read, along the top. */
  notice: string | null;
  /** The GM asked the table something this person has not answered. */
  asked: boolean;
  /** The host gives this device the agreed list. */
  listed: boolean;
  press: () => void;
  showList: () => void;
  answer: () => void;
}

/** What a `TableSafety` paints on. */
interface Node {
  setControl(control: TableSafety | null): void;
  paint(): void;
}

function look(safety: TableSafety): PhoneSafety | null {
  const { pause, round } = safety;
  if (!pause.frame) return null;
  return {
    pausable: pause.paused || pause.frame.pauseEnabled,
    paused: pause.paused,
    notice: pause.paused
      ? safetyWords.PAUSED_TITLE
      : pause.resumed
        ? safetyWords.RESUMED
        : round.error && !round.id
          ? round.error
          : null,
    asked: round.id !== null && round.phase !== "sent",
    listed: pause.frame.listed,
    press: () => pause.press(),
    showList: () => pause.showList(),
    answer: () => round.show(true),
  };
}

function same(a: PhoneSafety | null, b: PhoneSafety | null) {
  return (
    a?.pausable === b?.pausable &&
    a?.paused === b?.paused &&
    a?.notice === b?.notice &&
    a?.asked === b?.asked &&
    a?.listed === b?.listed &&
    !a === !b
  );
}

/**
 * The table's safety tools on a phone. The shared `<table-safety>` element
 * keeps the dialogs, their words and their promises; its bar is hidden, and
 * the phone's own headers show what the bar would. Null until the host has
 * the tools.
 */
export function usePhoneSafety(
  safety: TableSafety | null,
  host: RefObject<HTMLElement | null>,
): PhoneSafety | null {
  const [shown, setShown] = useState<PhoneSafety | null>(null);
  useEffect(() => {
    const parent = host.current;
    if (!parent || !safety) return;
    const element = mountTableSafety({
      parent,
      stylesheet: safetyStylesheet,
      back: true,
    });
    const dialogs = element as unknown as Node;
    const read = () => {
      const next = look(safety);
      setShown((last) => (same(last, next) ? last : next));
    };
    const node: Node = {
      setControl(control) {
        dialogs.setControl(control);
        read();
      },
      paint() {
        dialogs.paint();
        read();
      },
    };
    safety.attach(node as unknown as TableSafetyElement);
    return () => {
      safety.detach();
      element.remove();
      setShown(null);
    };
  }, [safety, host]);
  return shown;
}
