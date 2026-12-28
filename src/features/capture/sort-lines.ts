import { defaultEntryName } from "@/features/journal/journal-model";
import { errorMessage } from "@/lib/tauri";
import type { Capture, CaptureReaders, Element } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";
import { useCaptureStore } from "@/stores/capture-store";

import { plainError, refOf } from "./capture-model";

/**
 * Puts lines on a page, then marks them. In that order, so stopping halfway
 * leaves a line waiting rather than lost; adding it again finds it on the
 * page and only marks it. Resolves to the players who can read the whole
 * page when the GM has to agree to that first; nothing is written then.
 */
export async function sortLines(
  lines: Capture[],
  pageId: string,
  confirmed?: CaptureReaders,
): Promise<CaptureReaders | null> {
  const refs = lines.map(refOf);
  const readers = await useCampaignStore
    .getState()
    .addCaptured(pageId, refs, confirmed);
  if (readers) return readers;
  try {
    await useCaptureStore
      .getState()
      .settle(refs, { type: "sorted", id: pageId });
  } catch (err) {
    throw new Error(
      `The text is on the page, but ${lines.length === 1 ? "the line" : "some lines"} could not be marked as sorted. ` +
        `Adding to the same page again will not repeat anything. ${plainError(errorMessage(err))}`,
      { cause: err },
    );
  }
  return null;
}

/** A new page of any kind, made without leaving the captures. */
export async function newPage(
  kind: string,
  name: string,
  extra?: Record<string, unknown>,
): Promise<Element> {
  const page = await useCampaignStore
    .getState()
    .createElement(kind, name, extra, false);
  if (!page)
    throw new Error(
      useCampaignStore.getState().error ??
        "No page was made. Save your open pages and try again.",
    );
  return page;
}

/** A new journal entry for the day, belonging to a session if there is one. */
export function newEntry(date: string, sessionId: string | null) {
  return newPage("journal", defaultEntryName(date), {
    date,
    scope: sessionId
      ? { type: "session", id: sessionId }
      : { type: "campaign" },
  });
}
