import type { ComponentProps } from "react";

import { deferredPanel } from "@/components/deferred-panel";

import type { WhatsNew } from "./WhatsNew";

const Deferred = deferredPanel(() =>
  import("./WhatsNew").then((m) => m.WhatsNew),
);

/**
 * The changelog and its Markdown reader load when somebody opens them. Until
 * then the loading note floats, so the line it was opened from stays put.
 */
export function WhatsNewPanel(props: ComponentProps<typeof WhatsNew>) {
  return (
    <div className="fixed bottom-4 left-4 z-50 rounded-lg bg-ink-800 text-ink-100">
      <Deferred {...props} />
    </div>
  );
}
