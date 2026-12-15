// Both players pass real playback milliseconds. Only a fresh cue or playlist
// entry restarts a fade. A decoder wrapping to a loop point does not.
export function fadeGain(track, elapsedMs, remainingMs) {
  const attack = track.fadeInMs ? Math.max(0, elapsedMs) / track.fadeInMs : 1;
  const release =
    track.fadeOutMs && !track.loop
      ? Math.max(0, remainingMs) / track.fadeOutMs
      : 1;
  return Math.min(1, attack, release);
}
