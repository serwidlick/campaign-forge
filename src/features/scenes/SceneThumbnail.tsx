import { useContext, useEffect, useRef, useState } from "react";
import { Image } from "lucide-react";
import { thumbnailQueue } from "./thumbnail-queue";
import { sceneCommand } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";
import { SceneScreens } from "./screen-context";
import type { Scene } from "./model";

const enqueue = thumbnailQueue();

export function SceneThumbnail({
  scene,
  revision,
}: {
  scene: Scene;
  revision: number;
}) {
  const wrapper = useRef<HTMLSpanElement>(null);
  const { controller, offline } = useContext(SceneScreens) ?? {};
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const [result, setResult] = useState<{ key: string; url: string }>();
  const key = JSON.stringify([campaignId, scene.id, scene.revision, revision]);
  const { id, revision: base } = scene;

  useEffect(() => {
    const target = wrapper.current;
    if (
      offline ||
      !target ||
      !campaignId ||
      !base ||
      !id ||
      !("IntersectionObserver" in window)
    )
      return;
    let cancel: (() => void) | undefined;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.at(-1)?.isIntersecting) {
        cancel?.();
        cancel = undefined;
        setResult(undefined);
        return;
      }
      cancel ??= enqueue({
        idle: () => {
          const screen = controller?.state.getState();
          return !screen?.busy && !screen?.liveEdit && !document.hidden;
        },
        read: () =>
          sceneCommand<{ data: string }>({
            action: "thumbnail",
            id,
            campaignId,
            revision: base,
          }).then((r) => r.data),
        ready: (url) => setResult({ key, url }),
      });
    });
    observer.observe(target);
    return () => {
      observer.disconnect();
      cancel?.();
    };
  }, [campaignId, id, base, key, controller, offline]);

  return (
    <span
      ref={wrapper}
      aria-hidden
      className="flex h-9 w-14 shrink-0 items-center justify-center overflow-hidden rounded-md bg-ink-950 text-ink-500 ring-1 ring-ink-700"
    >
      {!offline && result?.key === key ? (
        <img
          className="size-full object-contain"
          alt=""
          draggable={false}
          src={"data:image/png;base64," + result.url}
        />
      ) : (
        <Image size={16} />
      )}
    </span>
  );
}
