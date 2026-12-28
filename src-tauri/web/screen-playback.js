import { fragmentQueue, openStream } from "./screen-media-stream.js";
import { fadeGain, gapSchedule } from "./playback-gain.js";
import { videoProfiles } from "./video-profiles.js";
import { videoFraming } from "./video-layout.js";

// Receiver tracks are immutable for the lifetime of a manifest.
const gapSchedules = new WeakMap();
function gapPosition(track, elapsedMs) {
  let schedule = gapSchedules.get(track);
  if (!schedule) {
    schedule = gapSchedule(track.loopGapMs, track.durationMs, track.gapSeed);
    gapSchedules.set(track, schedule);
  }
  return schedule.position(elapsedMs);
}

// Bounds are mandatory even in compact updates. The selection can be
// longer or shorter than the encoded samples in an individual channel.
function hasSampleBounds({ durationMs, lastSampleMs, mediaEndMs }) {
  return (
    Number.isSafeInteger(durationMs) &&
    durationMs > 0 &&
    Number.isSafeInteger(lastSampleMs) &&
    lastSampleMs >= 0 &&
    Number.isSafeInteger(mediaEndMs) &&
    mediaEndMs > lastSampleMs
  );
}

// The host owns the transport timeline. Polls and picture redraws are not
// clock ticks and do not themselves start, seek or restart a track.
export function trackPosition(program, track, now) {
  if (!hasSampleBounds(track))
    throw new Error("Invalid playback sample bounds");
  const rate = track.rate ?? 1;
  // Speaker calibration applies to the separate soundtrack. The picture
  // stays on the group clock, including any authored delay for this clip.
  const speakerDelay = track.video ? 0 : (program.delayMs ?? 0);
  const manual = track.manual && track.triggerMs == null;
  // Visuals keep running on host time even when the music is paused. Apply
  // their deadline locally so the last note never waits for another poll.
  const transportPaused = program.paused && !track.visualLinked;
  const clock = transportPaused ? program.startMs : now;
  const visualEnded = track.visualEndMs != null && now >= track.visualEndMs;
  // An independent group has its own origin on the scene timeline. Whole
  // scene pauses therefore freeze it, while jumping between songs leaves
  // the other groups, video and already triggered cues untouched.
  const sceneMs = program.positionMs + Math.max(0, clock - program.startMs);
  const groupMs = sceneMs - (track.groupFromMs ?? 0);
  const paused = transportPaused || track.groupPaused;
  // Before a scheduled start, prime the selected position. Moving
  // backwards here can fetch the tail of the previous entry.
  const elapsed = manual
    ? 0
    : track.triggerMs != null
      ? clock - track.triggerMs
      : (track.groupPositionMs ?? 0) +
        (track.groupPaused ? 0 : Math.max(0, groupMs));
  // Repeating playlists share a cycle, including gaps and tracks routed
  // elsewhere. Apply speaker delay once before wrapping the shared clock.
  // Negative lead-in must never wrap into the previous round.
  // Prime the requested slot in silence while the speaker catches up.
  // The boundary is on the unwrapped clock so later rounds play normally.
  const delayed = elapsed - speakerDelay;
  const beforeSeek =
    track.playlistSeekMs != null && delayed < track.playlistSeekMs;
  const calibrated = beforeSeek ? track.playlistSeekMs : delayed;
  const cycle = track.playlistMs;
  const phase =
    cycle > 0 && calibrated >= cycle ? calibrated % cycle : calibrated;
  const local = phase - (track.delayMs ?? 0);
  let at = Math.max(0, local * rate + (track.offsetMs ?? 0));
  const loopEnd = track.loopEndMs ?? track.durationMs;
  const loopStart = track.loopStartMs ?? 0;
  const spaced = track.loop && track.loopGapMs;
  if (spaced) at = gapPosition(track, at);
  else if (track.loop && at >= loopEnd && loopStart < loopEnd)
    at = loopStart + ((at - loopEnd) % (loopEnd - loopStart));
  // Prime the next round at the beginning, even if this is the last
  // playlist entry routed to this particular screen.
  const betweenRounds = at == null || (cycle > 0 && at >= track.durationMs);
  if (betweenRounds) at = 0;
  // Loop, end actions and fades belong to the shared selection. Only the
  // decoder's seek position is limited to the samples in this track.
  const position = at;
  const finished = visualEnded || (!manual && at >= track.durationMs);
  const video = track.video;
  if (video && (manual || (finished && video.end === "poster")))
    at = video.posterMs;
  const limit = Math.min(track.lastSampleMs, track.durationMs - 1);
  at = Math.min(at, limit);
  const waiting =
    !visualEnded &&
    !manual &&
    !paused &&
    (beforeSeek ||
      betweenRounds ||
      local < 0 ||
      groupMs < 0 ||
      now < program.startMs);
  const playing = !paused && !finished && !manual && !waiting;
  // A seek into the silent tail must not replay the final AAC packet.
  const audioEnded = !video && position >= track.mediaEndMs;
  const gain = betweenRounds
    ? 0
    : fadeGain(
        track,
        spaced ? position : local,
        (track.durationMs - position) / rate,
      );
  return {
    at,
    playing,
    waiting,
    finished,
    // Keep the final picture still if the soundtrack outlasts the video.
    holdFrame: !!video && at === limit,
    audioEnded,
    manual,
    gain,
    hidden: finished && video?.end === "blank",
  };
}

// Each speaker only lowers its music for cues audible on that destination.
// Test the shared clock instead of scheduling a browser timer, so a pause,
// delayed cue, mute or overlapping trigger cannot leave music attenuated.
export function cueDucksMusic(program, now, channels) {
  return program.tracks.some((track) => {
    if (
      (channels && !channels.has(track.id)) ||
      !track.duckMusic ||
      track.muted ||
      !track.level ||
      track.triggerMs == null
    )
      return false;
    const cursor = trackPosition(program, track, now);
    return cursor.playing && !cursor.audioEnded && cursor.gain > 0;
  });
}

function clampVolume(v) {
  return Math.min(1, Math.max(0, v));
}

// Keep volume and pan downstream of the decoder. A silent preflight tests
// autoplay permission without playing future cues into the room.
function output(player, context) {
  if (!context)
    return {
      mix(level) {
        player.volume = clampVolume(level);
      },
      close() {},
    };
  const gain = context.createGain();
  gain.gain.value = 0;
  const source = context.createMediaElementSource(player);
  const pan = context.createStereoPanner?.();
  if (pan) source.connect(pan).connect(gain);
  else source.connect(gain);
  gain.connect(context.destination);
  player.volume = 1;
  return {
    mix(level, position) {
      const at = context.currentTime;
      if (pan) pan.pan.setTargetAtTime(position ?? 0, at, 0.01);
      gain.gain.setTargetAtTime(clampVolume(level), at, 0.01);
    },
    close() {
      gain.disconnect();
      pan?.disconnect();
      source.disconnect();
    },
  };
}

function createChannel(window, program, track, load, context, fail, openLocal) {
  const video = track.kind === "video";
  const playbackId = program.id;
  const trackId = track.id;
  const stream = openLocal
    ? openLocal(track, fail)
    : openStream(
        window,
        track,
        (index, signal) => load({ playbackId, trackId, index }, signal),
        fail,
      );
  const { player } = stream;
  const border = track.video?.border;
  const frame =
    border === "gold" || border === "white"
      ? window.document.createElement("span")
      : undefined;
  if (frame)
    Object.assign(frame.style, {
      position: "absolute",
      pointerEvents: "none",
      boxShadow:
        "inset 0 0 0 var(--video-border) " +
        (border === "gold" ? "#e8b75d" : "#f9f9f9"),
    });
  let mixer;
  try {
    if (!video) mixer = output(player, context);
  } catch (error) {
    stream.close();
    throw error;
  }
  let checked = video,
    blocked = false,
    closed = false,
    starting = false;
  let requestedSeek, lastPosition, previousGain, previousPan, previousStart;
  function play(probe) {
    if (closed || starting) return;
    starting = true;
    player
      .play()
      .then(() => {
        if (closed) return;
        if (probe) {
          player.pause();
          player.currentTime = lastPosition / 1000;
        }
        checked = true;
        blocked = false;
      })
      .catch((error) => {
        if (closed || error.name === "AbortError") return;
        if (error.name === "NotAllowedError") blocked = true;
        else fail();
      })
      .finally(() => {
        starting = false;
      });
  }
  return {
    player,
    video,
    frame,
    freeze() {
      closed = true;
      stream.freeze();
    },
    unlock() {
      if (blocked) {
        blocked = false;
        checked = false;
        mixer?.mix(0);
        previousGain = undefined;
        play(true);
      }
    },
    tick(program, track, now, pending, transition) {
      const cursor = trackPosition(
        program,
        track,
        pending ? program.startMs : now,
      );
      // Skip finished audio when seeking past earlier playlist entries.
      // New decoders still need a muted autoplay probe at the beginning.
      const pastAudio = !video && (cursor.finished || cursor.audioEnded);
      const at = pastAudio && !checked ? 0 : cursor.at;
      const start = track.triggerMs ?? program.startMs;
      const jump =
        lastPosition == null ||
        start !== previousStart ||
        at < lastPosition - 25 ||
        at - lastPosition > 500;
      lastPosition = at;
      previousStart = start;
      const stranded = (!pastAudio || !checked) && stream.seek(at, track);
      if (track.video) player.hidden = !!cursor.hidden;
      if (frame) frame.hidden = !!cursor.hidden;
      if (blocked) return "blocked";
      // A new seek can cancel the fragment needed by a previous one. In
      // that case the decoder will never finish the old seek on its own.
      const drift = at - player.currentTime * 1000;
      const playing =
        !pending && cursor.playing && !cursor.holdFrame && !cursor.audioEnded;
      // A seek may take several ticks to decode. Quiet and pause the old
      // position immediately, including during that buffering interval.
      if (!playing && checked && !player.paused) player.pause();
      if (mixer) {
        const gain =
          !playing || !checked || track.muted || program.stopped
            ? 0
            : program.volume * track.level * cursor.gain * transition;
        if (gain !== previousGain || track.pan !== previousPan) {
          mixer.mix(gain, track.pan);
          previousGain = gain;
          previousPan = track.pan;
        }
      }
      if (pastAudio && checked) {
        if (pending) return "ready";
        if (program.paused) return "paused";
        return cursor.finished ? "finished" : "playing";
      }
      // Freeze a frame that's already visible without decoding its entire
      // keyframe group again. A real jump still needs to land on it.
      const onFinalFrame =
        cursor.holdFrame &&
        drift <= 1 &&
        player.currentTime * 1000 < track.mediaEndMs;
      const seekFinalFrame =
        cursor.holdFrame &&
        !onFinalFrame &&
        requestedSeek !== at &&
        Math.abs(drift) > 1;
      const outOfSync =
        Math.abs(drift) > (jump || !playing ? 25 : 180) &&
        (jump || requestedSeek == null || Math.abs(requestedSeek - at) > 100);
      if (
        player.readyState >= 1 &&
        (jump || ((!player.seeking || stranded) && !starting)) &&
        (seekFinalFrame || (!onFinalFrame && outOfSync))
      ) {
        requestedSeek = at;
        player.currentTime = at / 1000;
      }
      // Repriming a later entry should not mark the active one as buffering.
      if (
        !pending &&
        checked &&
        (track.playlistMs || track.loopGapMs) &&
        cursor.waiting
      )
        return "ready";
      // A MIME probe only admits a proposal. Wait for current data and
      // valid video dimensions before the host can commit the switch.
      if (
        player.readyState < 2 ||
        player.seeking ||
        (video && !(player.videoWidth > 0 && player.videoHeight > 0))
      )
        return "buffering";
      if (!checked) {
        if (context && context.state !== "running") {
          blocked = true;
          return "blocked";
        }
        play(true);
        return "buffering";
      }
      if (pending) return "ready";
      if (!playing) {
        if (program.paused) return "paused";
        if (cursor.playing) return "playing";
        return cursor.finished ? "finished" : "ready";
      }
      // Correct small drift gradually, reserving visible seeks for large
      // offsets and explicit jumps. Bounded corrections avoid pitch wobble.
      const adjust = Math.abs(drift) > 25 ? Math.sign(drift) * 0.025 : 0;
      const speed = (track.rate ?? 1) * (1 + adjust);
      if (Math.abs(player.playbackRate - speed) > 0.001)
        player.playbackRate = speed;
      if (player.paused && !starting) play(false);
      return starting || player.readyState < 3 ? "buffering" : "playing";
    },
    close() {
      closed = true;
      mixer?.close();
      stream.close();
    },
  };
}

function mixStatus(statuses, program, priming) {
  if (statuses.includes("blocked")) return "blocked";
  if (statuses.includes("buffering")) return "buffering";
  if (priming) return "ready";
  if (statuses.includes("playing")) return "playing";
  if (program.stopped && !statuses.length) return "stopped";
  if (program.paused) return "paused";
  // A delayed or manual cue is primed, not stuck on its download.
  if (statuses.includes("ready")) return "ready";
  return "finished";
}

export function fitViewport(window, width, height) {
  const scale = Math.min(
    window.innerWidth / width,
    window.innerHeight / height,
  );
  return {
    width: width * scale,
    height: height * scale,
    left: (window.innerWidth - width * scale) / 2,
    top: (window.innerHeight - height * scale) / 2,
  };
}
export function createPlayback(window, post, observer) {
  const { document, performance, MediaSource, URL } = window;
  const now = () => performance.now();
  const film = document.getElementById("film");
  const enable = observer
    ? { hidden: true }
    : document.getElementById("allowMedia");
  const supported = (type) =>
    !!(URL?.createObjectURL && MediaSource?.isTypeSupported?.(type));
  const audio = supported('audio/mp4; codecs="mp4a.40.2"');
  const videoCaps = { video: false };
  for (const [flag, codec] of videoProfiles) {
    if (supported(`video/mp4; codecs="${codec}"`)) videoCaps[flag] = true;
  }
  const available = audio || Object.values(videoCaps).some(Boolean);
  let context, token, current, pending, tail, visible, canvas, held;
  let awaitingPicture = false;
  let needsGesture = false;
  let clock = 0,
    bestRoundTrip = Infinity,
    measuredAt = 0;
  let tickTimer,
    expiryTimer,
    deadline = 0;

  const queue = fragmentQueue(
    window,
    post,
    observer
      ? undefined
      : (remote, sent, received) => {
          const roundTrip = received - sent;
          if (roundTrip <= bestRoundTrip || received - measuredAt > 30000) {
            bestRoundTrip = roundTrip;
            measuredAt = received;
            clock = remote - (received + sent) / 2;
          }
        },
  );
  const hostNow = () => observer?.now?.() ?? now() + clock;

  // Freeze the visible stack under the old picture's lease. A layer that
  // ended blank must stay blank. Audio can still crossfade independently.
  function holdVideo(deck, remaining) {
    if (visible !== deck || remaining <= 0) return;
    const channels = [];
    for (const [id, channel] of deck.channels) {
      if (!channel.video || channel.player.hidden) continue;
      deck.channels.delete(id);
      channel.freeze();
      channels.push(channel);
    }
    if (channels.length)
      held = {
        id: deck.program.id,
        channels,
        timer: window.setTimeout(hideVideo, remaining),
      };
  }
  function releaseHold() {
    if (!held) return;
    window.clearTimeout(held.timer);
    for (const channel of held.channels) channel.close();
    held = undefined;
  }
  function hideVideo() {
    releaseHold();
    if (visible) film.replaceChildren();
    film.hidden = true;
    visible = null;
  }
  function positionVideo() {
    if (!visible || !canvas) return;
    const { width, height, left, top } = fitViewport(window, ...canvas);
    const scale = Math.max(
      Math.max(width, height) / 1920,
      Math.min(width, height) / 1080,
    );
    film.style.setProperty?.("--video-border", Math.max(1, 5 * scale) + "px");
    Object.assign(film.style, {
      width: width + "px",
      height: height + "px",
      left: left + "px",
      top: top + "px",
    });
  }
  function showVideo(deck) {
    if (!deck?.painted) return hideVideo();
    const players = [];
    for (const track of deck.program.tracks) {
      if (track.kind !== "video") continue;
      const channel = deck.channels.get(track.id);
      if (!channel?.player || !track.video) return hideVideo();
      const { player, frame } = channel;
      const [x, y, w, h] = track.video.rect;
      const box = {
        left: x * 100 + "%",
        top: y * 100 + "%",
        width: w * 100 + "%",
        height: h * 100 + "%",
      };
      Object.assign(player.style, box, videoFraming(track.video));
      players.push(player);
      if (frame) {
        Object.assign(frame.style, box);
        players.push(frame);
      }
    }
    if (!players.length) return hideVideo();
    // DOM order is back to front. A poll or overlay redraw must never
    // detach a playing decoder when only timing or placement has changed.
    if (
      visible !== deck ||
      players.length !== film.childElementCount ||
      players.some((player, index) => player !== film.children[index])
    ) {
      film.replaceChildren(...players);
      releaseHold();
      visible = deck;
    }
    film.hidden = awaitingPicture;
    positionVideo();
  }

  function close(deck, status) {
    if (!deck) return;
    if ((deck === visible && !held) || (deck === current && held && status))
      hideVideo();
    for (const channel of deck.channels.values()) channel.close();
    deck.channels.clear();
    deck.status = status;
    deck.ended = true;
  }
  // Each linked sound owns a unique voice. A fragment can be refused after
  // Stop but before the next poll removes that voice. Only the host knows
  // whether the cue is still live, so report its ID without failing the mix.
  function failChannel(deck, track) {
    if (deck.ended || !deck.program.tracks.some((t) => t.id === track.id))
      return;
    if (!track.visualLinked || track.kind === "video")
      return close(deck, "failed");
    const channel = deck.channels.get(track.id);
    deck.channels.delete(track.id);
    deck.failedLinks.add(track.id);
    channel?.close();
  }
  function openChannel(deck, track) {
    const key = token;
    const fail = () => failChannel(deck, track);
    try {
      if (
        !observer?.openLocal &&
        (!track.times?.length ||
          track.times.at(-1) >= track.mediaEndMs ||
          !supported(track.mime))
      )
        return fail();
      const channel = createChannel(
        window,
        deck.program,
        track,
        (body, signal) => queue(key, body, signal),
        context,
        fail,
        observer?.openLocal,
      );
      if (deck.ended || deck.failedLinks.has(track.id)) channel.close();
      else deck.channels.set(track.id, channel);
    } catch {
      fail();
    }
  }
  function receive(deck, program) {
    if (!program) {
      close(deck);
      return;
    }
    if (deck?.program.id === program.id) {
      if (
        deck.program.seq > program.seq ||
        (deck.ended && deck.program.seq === program.seq)
      )
        return deck;
    } else {
      close(deck);
      deck = undefined;
    }
    if (!deck || deck.ended)
      deck = {
        channels: new Map(),
        failedLinks: new Set(),
        status: "buffering",
        painted: false,
      };
    // Keep the current timeline running until a coordinated transport
    // change. A stop or lost permission always takes effect immediately.
    if (
      (program.stopped && !deck.program?.stopped) ||
      program.startMs <= hostNow()
    )
      deck.previous = undefined;
    else if (deck.painted && deck.program.startMs !== program.startMs)
      deck.previous ??= deck.program;
    deck.program = program;
    try {
      const tracks = program.tracks;
      if (tracks.length > 32) throw new Error("Too many simultaneous tracks");
      for (const id of deck.failedLinks)
        if (!tracks.some((t) => t.id === id)) deck.failedLinks.delete(id);
      for (const [id, channel] of deck.channels) {
        if (
          !tracks.some((t) => t.id === id) ||
          (program.stopped && !channel.video)
        ) {
          channel.close();
          deck.channels.delete(id);
        }
      }
      for (const track of tracks) {
        if (
          !hasSampleBounds(track) ||
          typeof track.lowerDuringCues !== "boolean"
        ) {
          failChannel(deck, track);
          if (deck.ended) break;
          continue;
        }
        if (
          deck.channels.has(track.id) ||
          deck.failedLinks.has(track.id) ||
          (program.stopped && track.kind !== "video")
        )
          continue;
        openChannel(deck, track);
        if (deck.ended) break;
      }
    } catch {
      close(deck, "failed");
    }
    return deck;
  }

  function update(deck, silent, gain) {
    if (!deck || deck.ended) return;
    const statuses = [];
    try {
      const time = hostNow();
      if (time >= deck.program.startMs) deck.previous = undefined;
      const program = deck.previous ?? deck.program;
      const duck = cueDucksMusic(program, time, deck.channels);
      for (const track of program.tracks) {
        const channel = deck.channels.get(track.id);
        if (channel) {
          const lower = duck && track.lowerDuringCues && !track.duckMusic;
          try {
            statuses.push(
              channel.tick(
                program,
                track,
                time,
                silent,
                lower ? gain * 0.22 : gain,
              ),
            );
          } catch {
            failChannel(deck, track);
            if (deck.ended) return;
          }
        }
      }
      if (deck.ended) return;
      deck.status = mixStatus(statuses, program, silent);
    } catch {
      close(deck, "failed");
    }
  }
  function stopTimers() {
    window.clearTimeout(tickTimer);
    window.clearTimeout(expiryTimer);
  }
  function interrupt() {
    stopTimers();
    close(pending, "interrupted");
    close(current, "interrupted");
    close(tail);
    tail = undefined;
    needsGesture = false;
    enable.hidden = true;
    hideVideo();
  }
  function tick() {
    if (now() >= deadline) return interrupt();
    const program = current?.program;
    const age = program ? hostNow() - current.fadeStart : 0;
    const progress =
      tail && program?.crossfadeMs ? clampVolume(age / program.crossfadeMs) : 1;
    if (tail && (progress >= 1 || current?.ended)) {
      close(tail);
      tail = undefined;
    }
    update(tail, false, 1 - progress);
    update(current, !current?.painted, progress);
    update(pending, true, 0);
    const blocked = [pending, current].some((d) => d?.status === "blocked");
    if (observer) observer.onVideo?.(current?.status);
    else if (blocked) needsGesture = true;
    if (needsGesture && enable.hidden) {
      enable.hidden = false;
      enable.focus();
    } else if (!needsGesture) enable.hidden = true;
    // Observer callbacks can synchronously tear down an unusable decoder.
    if (current || pending || tail) tickTimer = window.setTimeout(tick, 40);
  }

  // Pairing is a direct gesture in both entry points. Some TVs require
  // another gesture when the first actual audio source arrives.
  function unlock() {
    if (!audio) return;
    needsGesture = false;
    enable.hidden = true;
    try {
      if (!context && window.AudioContext) context = new window.AudioContext();
      if (context?.state === "suspended") void context.resume().catch(() => {});
    } catch {
      /* Ordinary HTML media still has volume control. */
    }
    for (const deck of [pending, current])
      for (const channel of deck?.channels.values() ?? []) channel.unlock();
  }
  if (!observer) enable.addEventListener("click", unlock);
  function reset() {
    interrupt();
    awaitingPicture = false;
    current = pending = undefined;
    token = undefined;
    bestRoundTrip = Infinity;
    canvas = null;
    if (context) void context.close().catch(() => {});
    context = undefined;
  }
  function receipt(deck) {
    if (deck)
      return {
        id: deck.program.id,
        seq: deck.program.seq,
        status: deck.status,
        // Keep the whole poll under 1 KiB even with 12 visual receipts and
        // a pending Show. Each reply drops retired IDs and frees the next pair.
        ...(!deck.ended &&
          deck.failedLinks.size && {
            failedLinks: [...deck.failedLinks].slice(0, 2),
          }),
      };
  }
  return {
    unlock,
    interrupt,
    expirePicture() {
      // The short redraw hold covers the old overlay only. A confirmed
      // program has its own permission timer. Never carry a held film or
      // unpainted switch past the disappearance of its picture.
      if (held || !current?.painted) interrupt();
    },
    background() {
      // Keep the current decoders attached and on the GM's timeline. A
      // hidden screen cannot confirm a proposed cut or show stale pixels.
      awaitingPicture = true;
      film.hidden = true;
      if (held) hideVideo();
      close(pending);
      pending = undefined;
    },
    reset,
    dispose() {
      reset();
      if (!observer) enable.removeEventListener("click", unlock);
    },
    report() {
      if (!available) return undefined;
      return {
        audio,
        ...videoCaps,
        reducedMotion: !!window.matchMedia?.("(prefers-reduced-motion: reduce)")
          ?.matches,
        current: receipt(current),
        pending: receipt(pending),
      };
    },
    sync(data, credential, until) {
      if (data.state === "pointer") return;
      let state = data.playback;
      if (observer) {
        // A display-only mount cannot open a speaker, tail or future program.
        const program = state?.current;
        const tracks = program?.tracks?.filter(
          (t) => t.kind === "video" && t.video,
        );
        state = tracks?.length
          ? { nowMs: state.nowMs, current: { ...program, tracks } }
          : undefined;
      }
      if (document.hidden) {
        const continuing =
          awaitingPicture &&
          current?.painted &&
          token === credential &&
          data.state === "present" &&
          typeof data.frame === "string" &&
          state?.current?.id === current.program.id;
        state = continuing ? { ...state, pending: null } : undefined;
      }
      stopTimers();
      if (!state || !(state.pending || state.current)) {
        close(current);
        close(pending);
        close(tail);
        current = pending = tail = undefined;
        // A blocked proposal is cancelled by the host. Leave a way to
        // grant permission for the GM's next attempt without replaying it.
        enable.hidden = !needsGesture;
        hideVideo();
        return;
      }
      if (
        !Number.isSafeInteger(state.nowMs) ||
        (current && !current.ended && now() >= deadline) ||
        now() >= until
      )
        return interrupt();
      const remaining = deadline - now();
      const switching = state.current?.id !== current?.program.id;
      const allowHold =
        data.state === "present" && state.current && token === credential;
      if (held && (!allowHold || switching || held.id !== state.holdVideoId))
        hideVideo();
      if (
        switching &&
        allowHold &&
        current?.painted &&
        current.program.id === state.holdVideoId &&
        pending?.program.id === state.current.id &&
        pending.status === "ready"
      )
        holdVideo(current, remaining);
      deadline = until;
      token = credential;
      if (bestRoundTrip === Infinity) clock = state.nowMs - now();
      if (
        !state.tailId ||
        state.tailId !== tail?.program.id ||
        state.current?.stopped
      ) {
        close(tail);
        tail = undefined;
      }
      if (switching) {
        if (
          current &&
          state.tailId === current.program.id &&
          !state.current?.stopped
        ) {
          close(tail);
          tail = current;
          // The host crossfades ordinary audio only. The previous picture's
          // linked sounds and their ducking end at the cut.
          tail.previous = undefined;
          const tracks = tail.program.tracks.filter(
            (track) => !track.visualLinked,
          );
          tail.program = { ...tail.program, tracks };
          for (const [id, channel] of tail.channels) {
            if (channel.video || !tracks.some((t) => t.id === id)) {
              channel.close();
              tail.channels.delete(id);
            }
          }
        } else close(current);
        current = undefined;
        if (pending && pending.program.id === state.current?.id) {
          current = pending;
          pending = undefined;
        }
      }
      current = receive(current, state.current);
      if (current) current.fadeStart ??= current.program.startMs;
      pending = receive(pending, state.pending);
      if (current?.painted) showVideo(current);
      else if (!held || current?.ended) hideVideo();
      if (Number.isFinite(deadline))
        expiryTimer = window.setTimeout(
          interrupt,
          Math.max(0, deadline - now()),
        );
      tick();
    },
    async beforePaint(signal) {
      if (!current || current.painted || current.ended) return;
      const delay = Math.min(500, current.program.startMs - hostNow());
      if (delay <= 0) return;
      await new Promise((resolve) => {
        const timer = window.setTimeout(resolve, delay);
        signal.addEventListener(
          "abort",
          () => {
            window.clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
      });
    },
    paint(image) {
      awaitingPicture = false;
      canvas = [image.naturalWidth, image.naturalHeight];
      if (current && !current.ended) {
        current.painted = true;
        showVideo(current);
        window.clearTimeout(tickTimer);
        tick();
      }
    },
    resize: positionVideo,
    hasVideo: () => !!visible,
  };
}
