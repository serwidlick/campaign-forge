import { useEffect, useState } from "react";

import type { TableInfo } from "@/lib/types";

import { forgetCodeAsked, rememberCodeAsked } from "./code-asked";

/** Whether the player gave a code for the seat they have now. */
let given = false;

/** Before every join, for the table's screen to check the answer. */
export function codeGiven(yes: boolean) {
  given = yes;
}

/**
 * A table that lets anyone in seats a player with a wrong code too, and only
 * keeps its agreed list back. Then the player should hear of it, and the
 * phone ask again next time. `listed` is the host's word on the list,
 * undefined until it comes.
 */
export function useCodeCheck(
  info: TableInfo | undefined,
  listed: boolean | undefined,
) {
  // Only the first answer is about the code.
  const [unchecked, setUnchecked] = useState(() => given);
  const [read, setRead] = useState(false);
  // It was for this seat. The next may come without a join, after a restart.
  useEffect(() => codeGiven(false), []);
  if (unchecked && listed) setUnchecked(false);
  const wrong = unchecked && listed === false;
  useEffect(() => {
    if (!info) return;
    if (wrong) forgetCodeAsked(info);
    else if (listed) rememberCodeAsked(info);
  }, [info, listed, wrong]);
  return { wrong: wrong && !read, dismiss: () => setRead(true) };
}
