import { useLayoutEffect, type RefObject } from "react";

// The emergency action, a new audition and a hidden app all stop local media.
// The same events apply to the original, review player, canvas and private mix.
export function onAuditionStop(stop: () => void) {
  const hide = () => {
    if (document.hidden) stop();
  };
  document.addEventListener("visibilitychange", hide);
  window.addEventListener("scene-audition", stop);
  return () => {
    document.removeEventListener("visibilitychange", hide);
    window.removeEventListener("scene-audition", stop);
  };
}

export function usePrivatePlayer(
  player: RefObject<HTMLMediaElement | null>,
  stream?: string,
) {
  useLayoutEffect(() => {
    const node = player.current;
    if (!node) return;
    const unsubscribe = onAuditionStop(() => node.pause());
    return () => {
      unsubscribe();
      // Detached media elements can keep playing after closing a dialog.
      node.pause();
    };
  }, [player, stream]);
}
