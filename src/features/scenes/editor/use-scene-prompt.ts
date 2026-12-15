import { useLayoutEffect, useRef, useState } from "react";

type Answer = "save" | "discard" | "stay";
interface Prompt {
  title: string;
  message: string;
  destructive?: string;
  copy?: boolean;
  save?: boolean;
  resolve: (answer: Answer) => void;
}

export function useScenePrompt() {
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const asking = useRef<Prompt["resolve"] | null>(null);

  // A stale dialog must never settle a newer decision. Closing the editor
  // cancels any operation still waiting for an answer.
  useLayoutEffect(
    () => () => {
      asking.current?.("stay");
      asking.current = null;
    },
    [],
  );

  function ask(question: Omit<Prompt, "resolve">) {
    if (asking.current) return Promise.resolve<Answer>("stay");
    return new Promise<Answer>((resolve) => {
      asking.current = resolve;
      setPrompt({
        ...question,
        resolve(answer) {
          if (asking.current !== resolve) return;
          asking.current = null;
          setPrompt(null);
          resolve(answer);
        },
      });
    });
  }

  return { prompt, ask, asking };
}
