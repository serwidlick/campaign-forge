import { sceneCutUrl } from "@/lib/tauri";
import {
  fadeGain,
  gapSchedule,
} from "../../../../src-tauri/web/playback-gain.js";
import { trackCut } from "../media-model";
import {
  lowersDuringCues,
  type Library,
  type Scene,
  type SceneTrack,
} from "../model";
import { playlistSlots } from "./audition-plan";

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
      if (track.loopGapMs)
        return fadeGain(track, positionMs, durationMs - positionMs);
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
  const slots = solo ? undefined : playlistSlots(scene);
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
      player.ondurationchange = null;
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
  function defer(delayMs: number, run: () => void) {
    if (!active) return;
    if (delayMs <= 0) return run();
    const timer = window.setTimeout(() => {
      timers.delete(timer);
      if (active) run();
    }, Math.ceil(delayMs));
    timers.add(timer);
  }
  function schedule(track: SceneTrack) {
    defer(solo ? 0 : track.delayMs, () => {
      const player = nodes.get(track.id)!.player;
      if (player.ended) {
        player.currentTime = 0;
        update();
      }
      void player.play().catch(fail);
    });
  }
  function lowersMusic(track: SceneTrack) {
    return (
      track.cueEvent === "show" &&
      mix.audioGroups?.some((g) => g.id === track.groupId && g.duckMusic)
    );
  }
  function update() {
    const duck = mix.tracks?.some((t) => {
      if (!lowersMusic(t) || !t.level || t.muted) return false;
      const player = nodes.get(t.id)?.player;
      return player && !player.paused && !player.ended;
    });
    for (const t of mix.tracks ?? []) {
      const node = nodes.get(t.id);
      if (!node) continue;
      const { player, volume, balance } = node;
      const time = player.currentTime * 1000;
      const gain = t.loopGapMs && player.ended ? 0 : node.gain.sample(t, time);
      if (
        t.loop &&
        !player.ended &&
        t.loopEndMs != null &&
        time >= t.loopEndMs
      ) {
        const start = t.loopStartMs ?? 0;
        node.gain.restart(time, start);
        player.currentTime = start / 1000;
      }
      balance.pan.value = t.pan;
      const lower = duck && lowersDuringCues(t) && !lowersMusic(t);
      volume.gain.setTargetAtTime(
        t.muted ? 0 : t.level * (mix.master ?? 1) * gain * (lower ? 0.22 : 1),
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
      const durationMs = cut.endMs - cut.startMs;
      const rate = t.video?.rate ?? 1;
      const gaps = t.loopGapMs
        ? gapSchedule(
            t.loopGapMs,
            durationMs,
            Math.floor(Math.random() * 2 ** 32),
          )
        : undefined;
      let pass = 0;
      const player = new Audio();
      player.crossOrigin = "anonymous";
      player.disableRemotePlayback = true;
      // Native looping suppresses ended. Only use it when the decoder
      // covers the whole cut, including any silent tail of a movie.
      if (t.loop && !gaps && !t.loopStartMs && !t.loopEndMs) {
        player.ondurationchange = () => {
          player.loop =
            Number.isFinite(player.duration) &&
            player.duration * 1000 >= durationMs;
        };
      }
      player.src = sceneCutUrl(
        campaignId,
        t.clipId,
        t.cutId,
        cut.revision,
        "audio",
      );
      player.playbackRate = rate;
      const balance = context.createStereoPanner();
      const volume = context.createGain();
      volume.gain.value = 0;
      const gain = auditionGain(durationMs);
      nodes.set(t.id, { player, balance, volume, gain });
      context
        .createMediaElementSource(player)
        .connect(balance)
        .connect(volume)
        .connect(context.destination);
      player.onerror = fail;
      const slot = slots?.get(t.id);
      const endMs = t.loop ? (t.loopEndMs ?? durationMs) : durationMs;
      const startMs = t.loopStartMs ?? 0;
      function advance(playedMs: number) {
        if (slot?.next) return schedule(slot.next);
        // A loop wholly inside the silent tail has no more audio to play.
        if (t.loop && startMs < playedMs) {
          gain.restart(Math.max(playedMs, endMs), startMs);
          player.currentTime = startMs / 1000;
          update();
          void player.play().catch(fail);
        } else if (--remaining === 0) {
          stop();
          finish();
        }
      }
      player.onended = () => {
        // The host advances loops and playlist slots on the authored cut
        // clock. Start the silent remainder only after decoding has ended.
        const playedMs = Math.round(player.currentTime * 1000);
        const tailMs = Math.max(0, (endMs - playedMs) / rate);
        defer(tailMs + (gaps?.after(pass++) ?? 0), () => advance(playedMs));
      };
      // Each playlist contributes one independent source. A slow decoder
      // delays only the next recording in that same group.
      if (!slot || slot.first) {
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
