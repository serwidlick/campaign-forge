import { createContext } from "react";

/**
 * Opens "Prep next session" in the GM's main column, with a session already
 * chosen as the next one when given. Null outside the GM's own screen, so
 * nothing a player sees can offer it.
 */
export const OpenPrep = createContext<((nextId?: string) => void) | null>(null);
