import type { ComponentProps } from "react";

import { deferredPanel } from "@/components/deferred-panel";
import { useRemoteBack } from "@/features/table/use-remote-back";

import type { WhatsNew } from "./WhatsNew";

const Deferred = deferredPanel(() =>
  import("./WhatsNew").then((m) => m.WhatsNew),
);

/**
 * The changelog and its Markdown reader load when somebody opens them. Until
 * then the loading note floats, so the line it was opened from stays put.
 * Android's Back closes it instead of leaving the app.
 */
export function WhatsNewPanel(props: ComponentProps<typeof WhatsNew>) {
  useRemoteBack(props.close);
  return (
    <div className="fixed bottom-4 left-4 z-50 rounded-lg bg-ink-800 text-ink-100">
      <Deferred {...props} />
    </div>
  );
}
