import { sceneCutUrl } from "@/lib/tauri";
import { fadeGain } from "../../../../src-tauri/web/playback-gain.js";
import { activePlaylist, trackCut } from "../media-model";
import type { Library, Scene, SceneTrack } from "../model";

// Private playback has no transport clock. Recover elapsed time from the
// decoder, accumulating each loop without counting time spent buffering.
export function auditionGain(durationMs: number) {
  let previous = 0;
  let completed = 0;
  return {
    // A short custom loop can seek on every tick and report exactly the
    // same position each time. Count the actual span before each seek.
    restart(positionMs: number, startMs: number) {
      completed += positionMs - startMs;
      previous = 0;
    },
    sample(track: SceneTrack, positionMs: number) {
      if (track.loop && positionMs < previous) completed += durationMs;
      previous = positionMs;
      const rate = track.video?.rate ?? 1;
      return fadeGain(
        track,
        (completed + positionMs) / rate,
        (durationMs - positionMs) / rate,
      );
    },
  };
}

// A short-lived local graph is built only after an explicit gesture. Never
// send a private preview command to a screen or reuse a live media element.
export function audition(
  campaignId: string,
  scene: Scene,
  library: Library,
  solo: boolean,
  finish: (error?: string) => void,
) {
  const context = new AudioContext();
  const nodes = new Map<
    string,
    {
      player: HTMLAudioElement;
      balance: StereoPannerNode;
      volume: GainNode;
      gain: ReturnType<typeof auditionGain>;
    }
  >();
  const timers = new Set<number>();
  const playlist = solo ? [] : activePlaylist(scene);
  let active = true;
  let mix = scene;
  let remaining = 0;
  function stop() {
    if (!active) return;
    active = false;
    for (const timer of timers) window.clearTimeout(timer);
    for (const { player } of nodes.values()) {
      player.onended = null;
      player.onerror = null;
      player.pause();
      player.removeAttribute("src");
      player.load();
    }
    void context.close();
  }
  function fail() {
    if (!active) return;
    stop();
    finish("Could not play this mix locally. Check the playback copies.");
  }
  function schedule(track: SceneTrack) {
    const start = () => {
      if (!active) return;
      const player = nodes.get(track.id)!.player;
      if (player.ended) {
        player.currentTime = 0;
        update();
      }
      void player.play().catch(fail);
    };
    if (!track.delayMs || solo) return start();
    const timer = window.setTimeout(() => {
      timers.delete(timer);
      start();
    }, track.delayMs);
    timers.add(timer);
  }
  function update() {
    for (const t of mix.tracks ?? []) {
      const node = nodes.get(t.id);
      if (!node) continue;
      const { player, volume, balance } = node;
      const time = player.currentTime * 1000;
      const gain = node.gain.sample(t, time);
      if (t.loop && t.loopEndMs != null && time >= t.loopEndMs) {
        const start = t.loopStartMs ?? 0;
        node.gain.restart(time, start);
        player.currentTime = start / 1000;
      }
      balance.pan.value = t.pan;
      volume.gain.setTargetAtTime(
        t.muted ? 0 : t.level * (mix.master ?? 1) * gain,
        context.currentTime,
        0.01,
      );
    }
  }
  try {
    void context.resume().catch(fail);
    for (const t of scene.tracks ?? []) {
      const cut = trackCut(t, library);
      if (!cut) throw Error("Unavailable copy");
      const player = new Audio();
      player.crossOrigin = "anonymous";
      player.disableRemotePlayback = true;
      player.src = sceneCutUrl(
        campaignId,
        t.clipId,
        t.cutId,
        cut.revision,
        "audio",
      );
      player.playbackRate = t.video?.rate ?? 1;
      player.loop = t.loop && !t.loopStartMs && !t.loopEndMs;
      const balance = context.createStereoPanner();
      const volume = context.createGain();
      volume.gain.value = 0;
      const gain = auditionGain(cut.endMs - cut.startMs);
      nodes.set(t.id, { player, balance, volume, gain });
      context
        .createMediaElementSource(player)
        .connect(balance)
        .connect(volume)
        .connect(context.destination);
      player.onerror = fail;
      const index = playlist.indexOf(t);
      player.onended = () => {
        if (!active) return;
        if (index >= 0) {
          const next =
            playlist[index + 1] ??
            (scene.audioMode === "repeatPlaylist" ? playlist[0] : undefined);
          if (next) return schedule(next);
        }
        if (t.loop) {
          const start = t.loopStartMs ?? 0;
          gain.restart(player.currentTime * 1000, start);
          player.currentTime = start / 1000;
          void player.play().catch(fail);
        } else if (--remaining === 0) {
          stop();
          finish();
        }
      };
      // Count the entire playlist as one source. Only the end of the
      // previous entry starts the next, even if a decoder was slow.
      if (index <= 0) {
        remaining++;
        schedule(t);
      }
    }
    update();
    timers.add(window.setInterval(update, 32));
  } catch (error) {
    stop();
    throw error;
  }
  return {
    stop,
    mix: (next: Scene) => {
      mix = next;
      update();
    },
  };
}
