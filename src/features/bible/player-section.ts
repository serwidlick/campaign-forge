import { published } from "@/features/map/fog-model";
import type { Editor } from "@tiptap/core";
import type { Element } from "@/lib/types";
import type { ElementPatch } from "@/stores/campaign-store";
import { PLAYERS_HEADING } from "@/features/player/player-model";
import { audienceOf } from "@/features/table/players-model";

// Publish the typed body, audience and visibility in one write. The host
// sends a shared page without a recipient list to the whole table.
export function shareDraft(
  queue: (patch: ElementPatch) => void,
  shared: boolean,
  audience: string[],
  flush: () => Promise<void>,
) {
  queue({ shared, audience: audience.length ? audience : undefined });
  return flush();
}

export function matchesSharedDraft(
  saved: Element,
  body: string,
  audience: string[],
) {
  // The writer adds a blank line after frontmatter and a final newline.
  const content = (value: string) => value.replace(/^[\r\n]+|[\r\n]+$/g, "");
  const recipients = audienceOf(saved);
  return (
    published(saved) &&
    recipients !== null &&
    content(saved.body) === content(body) &&
    recipients.length === audience.length &&
    recipients.every((id, index) => id === audience[index])
  );
}

/** A secret's section starts empty: any words in it can be sent as they are. */
export function appendPlayerSection(editor: Editor, blank = false) {
  editor.commands.insertContentAt(editor.state.doc.content.size, [
    {
      type: "heading",
      attrs: { level: 2 },
      content: [{ type: "text", text: PLAYERS_HEADING }],
    },
    {
      type: "paragraph",
      ...(blank
        ? {}
        : {
            content: [
              { type: "text", text: "What the party has learned so far." },
            ],
          }),
    },
  ]);
}
