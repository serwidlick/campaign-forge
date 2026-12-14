import { useEffect, useState } from "react";
import type { AssetLoader } from "@/features/images/portrait-model";
import { errorMessage } from "@/lib/tauri";

// A map URL belongs to exactly one reader and mounted view. A player view
// must never reuse a GM image with the same campaign-relative path.
export function useMapImage(
  path: string | null,
  readAsset: AssetLoader,
  setError?: (message: string) => void,
) {
  const [loaded, setLoaded] = useState<{
    path: string;
    url: string;
    readAsset: AssetLoader;
  }>();
  const imageUrl =
    loaded && loaded.path === path && loaded.readAsset === readAsset
      ? loaded.url
      : null;

  useEffect(() => {
    let url: string | null = null;
    let cancelled = false;
    if (path) {
      readAsset(path)
        .then((buf) => {
          if (cancelled) return;
          url = URL.createObjectURL(new Blob([buf]));
          setLoaded({ path, url, readAsset });
        })
        .catch((err) => {
          if (!cancelled) setError?.(errorMessage(err));
        });
    }
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [path, readAsset, setError]);

  return imageUrl;
}
