import { sceneCommand } from "@/lib/tauri";
import { isCurrentLibrary, type Library } from "../model";

export type Catalog = Pick<Library, "media" | "clips" | "builtInSounds"> & {
  mediaWarnings?: string[];
};
type Layouts = Omit<Library, keyof Catalog>;

export function readSceneLibrary(
  campaignId: string | undefined,
): Promise<Library & Catalog>;
export function readSceneLibrary(
  campaignId: string | undefined,
  layoutsOnly: true,
): Promise<Layouts>;
export async function readSceneLibrary(
  campaignId: string | undefined,
  layoutsOnly = false,
) {
  const result = await sceneCommand<Library & Catalog>({
    action: "list",
    campaignId,
    layoutsOnly,
  });
  if (!result || !isCurrentLibrary(result))
    throw Error("Update the campaign host and GM app, then reopen Scenes.");
  if (
    !Array.isArray(result.scenes) ||
    !Array.isArray(result.records) ||
    !Array.isArray(result.trash)
  )
    throw Error("The scene library is incomplete. Refresh the scene list.");
  if (layoutsOnly) {
    if (
      ["media", "clips", "builtInSounds", "mediaWarnings"].some((field) =>
        Object.hasOwn(result, field),
      )
    )
      throw Error("Unexpected media in a layout refresh. Reopen Scenes.");
  } else if (!Array.isArray(result.media)) {
    throw Error("The media library is missing. Refresh the scene list.");
  }
  return result;
}
