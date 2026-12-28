import { ArrowLeft } from "lucide-react";

import { Button } from "@/components/Button";
import { useRemoteBack } from "@/features/table/use-remote-back";
import type { SharedPlugin } from "@/lib/types";

import { surfaceOf } from "./surfaces";

/**
 * A button in the player's banner for each plugin the GM has switched on
 * for players and this version of the app has a panel for. Nothing when
 * there are none, so a table without plugins looks as it always did. A
 * plugin with its own place on screen (chat, on the bubbles) gets none.
 */
export function PlayerPluginButtons({
  plugins,
  onOpen,
}: {
  plugins: readonly SharedPlugin[];
  onOpen: (id: string) => void;
}) {
  return (
    <>
      {plugins.map((plugin) => {
        const surface = surfaceOf(plugin.id);
        if (!surface?.Surface) return null;
        return (
          <Button
            key={plugin.id}
            variant="ghost"
            size="sm"
            onClick={() => onOpen(plugin.id)}
            className="text-ember-200 hover:bg-ember-500/15"
          >
            <surface.icon size={13} /> {plugin.name}
          </Button>
        );
      })}
    </>
  );
}

/** A plugin over the player view, which stays as it was underneath. */
export function PlayerPluginPanel({
  plugin,
  onClose,
}: {
  plugin: SharedPlugin;
  onClose: () => void;
}) {
  const surface = surfaceOf(plugin.id);
  useRemoteBack(onClose);
  if (!surface?.Surface) return null;
  return (
    <div
      data-tv-scope
      className="absolute inset-0 z-20 flex flex-col bg-ink-950"
    >
      <div className="flex items-center gap-3 border-b border-ink-800 bg-ink-900 px-3 py-2">
        <Button variant="ghost" size="sm" onClick={onClose}>
          <ArrowLeft size={13} /> Back to the table
        </Button>
        <span className="flex items-center gap-2 text-sm font-medium text-ink-200">
          <surface.icon size={15} className="text-ember-400" /> {plugin.name}
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="mx-auto max-w-xl">
          <surface.Surface />
        </div>
      </div>
    </div>
  );
}
