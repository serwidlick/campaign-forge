import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { confirmAction } from "@/lib/confirm";
import { inTauri, pickFile, type PickedFile } from "@/lib/platform";
import type { Element } from "@/lib/types";
import { errorMessage, storage } from "@/lib/tauri";
import {
  flushCampaignSaves,
  shownElement,
  useCampaignStore,
} from "@/stores/campaign-store";
import { imageUrlFromDrag, isImagePath } from "./map-model";

export function useMapImport(
  element: Element,
  container: RefObject<HTMLDivElement | null>,
  disabled: boolean,
) {
  const { id, image } = element;
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const protectedMap = "fog" in element;
  const setError = useCampaignStore((s) => s.setError);
  const [dropHint, setDropHint] = useState(false);
  const [importing, setImporting] = useState(false);

  const pending = useRef<symbol | null>(null);
  useLayoutEffect(
    () => () => {
      pending.current = null;
    },
    [campaignId, id],
  );

  // File pickers, native drops and browser drops all go through the same
  // freshness check. A late result must never replace a different map.
  const replace = useCallback(
    async (source?: PickedFile | { url: string }) => {
      if (disabled || pending.current) return;
      const ticket = Symbol();
      pending.current = ticket;
      setImporting(true);
      const currentVersion = () => {
        if (pending.current !== ticket) return;
        const state = useCampaignStore.getState();
        const page = shownElement(state, id);
        if (
          !campaignId ||
          state.campaign?.id !== campaignId ||
          page?.type !== "map" ||
          !page.version ||
          page.image !== image ||
          "fog" in page !== protectedMap ||
          state.conflicts[id]
        )
          throw new Error(
            "The map changed. Reopen the latest version before replacing the image.",
          );
        return page.version;
      };
      try {
        const picked =
          source ??
          (await pickFile({
            title: "Choose a map image",
            name: "Images",
            extensions: protectedMap
              ? ["png", "jpg", "jpeg"]
              : ["png", "jpg", "jpeg", "webp", "gif"],
          }));
        if (!picked || !currentVersion()) return;
        if (
          protectedMap &&
          !(await confirmAction(
            "Replace and cover all? The new image will start fully covered, even if its size matches. The existing pins and paths will stay in place.",
          ))
        )
          return;
        if (protectedMap && !(await flushCampaignSaves()))
          throw new Error("Resolve pending map changes first.");
        const baseVersion = currentVersion();
        if (!baseVersion) return;
        const imported =
          typeof picked === "string" || !("url" in picked)
            ? await importFile(id, picked, currentVersion)
            : await storage.importMapImageFromUrl(id, picked.url);
        if (!imported || !currentVersion()) return;
        const state = useCampaignStore.getState();
        if (protectedMap) {
          await state.saveFog(id, {
            operation: "replace",
            image: imported.path,
            baseVersion,
          });
        } else {
          await state.saveElement(id, {
            image: imported.path,
            width: imported.width,
            height: imported.height,
          });
        }
      } catch (err) {
        if (pending.current === ticket) setError(errorMessage(err));
      } finally {
        if (pending.current === ticket) {
          pending.current = null;
          setImporting(false);
        }
      }
    },
    [campaignId, disabled, id, image, protectedMap, setError],
  );

  // Tauri sends window-wide physical coordinates. Hit-test the visible
  // target in CSS pixels so adjacent maps and covered panels ignore it.
  useEffect(() => {
    if (!inTauri || disabled) return;
    let disposed = false;
    let dragging = false;
    const unlisten = getCurrentWebview()
      .onDragDropEvent(({ payload }) => {
        if (disposed) return;
        if (payload.type === "leave") {
          dragging = false;
          setDropHint(false);
          return;
        }
        const { x, y } = payload.position;
        const target = document.elementFromPoint(
          x / window.devicePixelRatio,
          y / window.devicePixelRatio,
        );
        const inside = !!container.current?.contains(target);
        if (payload.type === "drop") {
          dragging = false;
          setDropHint(false);
          const path = payload.paths.find(isImagePath);
          if (inside && path) void replace(path);
          return;
        }
        if (payload.type === "enter")
          dragging = payload.paths.some(isImagePath);
        setDropHint(inside && dragging);
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      void unlisten.then((stop) => stop?.());
    };
  }, [container, replace, disabled]);

  function handleHtmlDrop(e: React.DragEvent) {
    e.preventDefault();
    setDropHint(false);
    const file = Array.from(e.dataTransfer.files).find((f) =>
      f.type.startsWith("image/"),
    );
    if (file) return replace(file);
    const url = imageUrlFromDrag(e.dataTransfer);
    if (url) return replace({ url });
  }

  return {
    dropHint: dropHint && !disabled && !importing,
    setDropHint,
    importing,
    handleHtmlDrop,
    handleImport: () => replace(),
  };
}

// A native webview can also receive an HTML file from a browser tab.
async function importFile(
  id: string,
  file: PickedFile,
  current: () => string | undefined,
) {
  if (typeof file === "string" || !inTauri)
    return storage.importMapImage(id, file);
  const bytes = await fileToBase64(file);
  if (current()) return storage.importMapImageBytes(id, bytes);
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => {
      const result = String(reader.result);
      resolve(result.slice(result.indexOf(",") + 1));
    };
    reader.readAsDataURL(file);
  });
}
