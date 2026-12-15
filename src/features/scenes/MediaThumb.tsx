import { AudioLines, Film, Image } from "lucide-react";
import { useContext, useEffect, useRef, useState } from "react";

import { sceneCommand } from "@/lib/tauri";
import { mediaKind, type Source } from "./media-list";
import type { Media } from "./model";
import { SceneScreens } from "./screen-context";
import { sceneThumbnails as enqueue } from "./thumbnail-queue";

const tile =
  "flex h-7 w-8 shrink-0 items-center justify-center overflow-hidden rounded-[5px] bg-ink-850 text-ink-400";

// Small previews only: the full picture is read once, shrunk and dropped.
// Keyed by revision, so a replaced file never shows its old thumbnail.
const thumbnails = new Map<string, string>();
const LIMIT = 400;

function remember(key: string, url: string) {
  thumbnails.delete(key);
  thumbnails.set(key, url);
  if (thumbnails.size > LIMIT)
    thumbnails.delete(thumbnails.keys().next().value!);
}

async function shrink(mime: string, data: string) {
  const image = new window.Image();
  image.src = "data:" + mime + ";base64," + data;
  await image.decode();
  // Twice the tile, cropped to cover it, like the board's tiles.
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 56;
  const scale = Math.max(64 / image.width, 56 / image.height);
  const w = image.width * scale;
  const h = image.height * scale;
  canvas.getContext("2d")!.drawImage(image, (64 - w) / 2, (56 - h) / 2, w, h);
  return canvas.toDataURL("image/webp", 0.8);
}

function PictureThumb({
  campaignId,
  picture,
}: {
  campaignId: string;
  picture: Media;
}) {
  const wrapper = useRef<HTMLSpanElement>(null);
  const controller = useContext(SceneScreens)?.controller;
  const { id, revision } = picture;
  const key = JSON.stringify([campaignId, id, revision]);
  const [result, setResult] = useState<{ key: string; url: string }>();
  const url = thumbnails.get(key) ?? (result?.key === key ? result.url : "");

  useEffect(() => {
    const target = wrapper.current;
    if (thumbnails.has(key) || !target || !("IntersectionObserver" in window))
      return;
    let cancel: (() => void) | undefined;
    // Only rows in view join the app's one-at-a-time thumbnail queue, which
    // waits while a screen is busy or the GM is editing live.
    const observer = new IntersectionObserver((entries) => {
      if (!entries.at(-1)?.isIntersecting) {
        cancel?.();
        cancel = undefined;
        return;
      }
      cancel ??= enqueue({
        idle: () => {
          const screen = controller?.state.getState();
          return !screen?.busy && !screen?.liveEdit && !document.hidden;
        },
        read: () =>
          sceneCommand<{ data: string; mime: string; revision: string }>({
            action: "inspect",
            campaignId,
            id,
          }).then((r) => {
            if (r.revision !== revision) throw new Error("Picture changed");
            return shrink(r.mime, r.data);
          }),
        ready: (url) => {
          remember(key, url);
          setResult({ key, url });
        },
      });
    });
    observer.observe(target);
    return () => {
      observer.disconnect();
      cancel?.();
    };
  }, [key, campaignId, id, revision, controller]);

  return (
    <span ref={wrapper} aria-hidden className={tile}>
      {url ? (
        <img
          className="size-full object-cover"
          alt=""
          draggable={false}
          src={url}
        />
      ) : (
        <Image size={15} />
      )}
    </span>
  );
}

/** A picture's own thumbnail, or a glyph for its kind. */
export function MediaThumb({
  campaignId,
  source,
}: {
  campaignId: string;
  source: Source;
}) {
  const kind = mediaKind(source);
  if (kind === "Pictures")
    return <PictureThumb campaignId={campaignId} picture={source as Media} />;
  const Icon = kind === "Video" ? Film : AudioLines;
  return (
    <span aria-hidden className={tile}>
      <Icon size={16} />
    </span>
  );
}
