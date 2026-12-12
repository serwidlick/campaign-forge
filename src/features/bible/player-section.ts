import type { Editor } from "@tiptap/core";
import type { ElementPatch } from "@/stores/campaign-store";
import { PLAYERS_HEADING } from "@/features/player/player-model";

// Publish the typed body and visibility in one write. A separate visibility
// save could expose the old, unrestricted body before the autosave fires.
export function shareDraft(
  pending: { current: ElementPatch },
  shared: boolean,
  flush: () => Promise<void>,
) {
  pending.current = { ...pending.current, shared };
  return flush();
}

export function appendPlayerSection(editor: Editor) {
  editor.commands.insertContentAt(editor.state.doc.content.size, [
    {
      type: "heading",
      attrs: { level: 2 },
      content: [{ type: "text", text: PLAYERS_HEADING }],
    },
    {
      type: "paragraph",
      content: [{ type: "text", text: "What the party has learned so far." }],
    },
  ]);
}
