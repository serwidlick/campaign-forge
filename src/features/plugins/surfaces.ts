/**
 * What each built-in plugin puts on screen, by plugin id. The list of
 * plugins and who may have them comes from Rust; this is only the UI half.
 * A plugin with no entry here (one from a newer host, say) is simply not
 * shown on this device.
 *
 * To add a plugin: list it in `BUILT_IN` (src-tauri/src/storage/plugins.rs)
 * and give it a surface here. The same surface serves the GM's Plugins
 * screen and the player view.
 */
import { Dice5, type LucideIcon } from "lucide-react";
import type { ComponentType } from "react";

import { DiceTray } from "./DiceTray";

export interface PluginSurface {
  icon: LucideIcon;
  Surface: ComponentType;
}

const SURFACES = new Map<string, PluginSurface>([
  ["dice-tray", { icon: Dice5, Surface: DiceTray }],
]);

export function surfaceOf(id: string): PluginSurface | null {
  return SURFACES.get(id) ?? null;
}
