// A fake host for the actual authenticated monitor adapter. Supply the same
// immutable PNG / segmented video requests as Rust, never a saved draft.
export function installDisplay(seat, scene, poster) {
  const changes = new Map();
  window.watchReads = [];
  window.watchScreen = async (input, signal) => {
    if (input.version != null)
      await new Promise((resolve) => setTimeout(resolve, 32));
    signal.throwIfAborted();
    if (window.watchError) throw Error("Screen unavailable");
    const s = seat(input.target);
    if (!s || input.pairingRevision !== s.pairingRevision)
      throw Error("Pairing changed");
    const key = JSON.stringify(s);
    const previous = changes.get(input.target);
    const version =
      previous?.key === key ? previous.version : (previous?.version ?? 0) + 1;
    changes.set(input.target, { key, version });
    const nowMs = Math.floor(performance.now());
    const output = {
      nowMs,
      state: s.display === "blank" ? "blank" : "present",
      revision: s.revision,
    };
    if (s.sceneId && s.display !== "blank") {
      output.frame = "frame-" + s.target + "-" + s.revision;
      if (s.keepVisuals) output.keepVisuals = true;
      output.pointer = s.pointer;
      output.visual = s.visualOutput;
      if (s.playback && window.monitorClock) {
        const p = s.playback;
        output.playback = {
          nowMs,
          current: {
            id: p.id,
            seq: p.seq,
            ...window.monitorClock,
            paused: p.paused,
            tracks: scene()
              .tracks.filter((t) => t.video)
              .map((track) => ({
                ...track,
                rate: track.video.rate,
                lowerDuringCues: false,
                lastSampleMs: track.durationMs - 1,
                mediaEndMs: track.durationMs,
                times: input.playbackId === p.id ? undefined : [0],
                mime: 'video/webm; codecs="vp8"',
              })),
          },
        };
      }
    } else if (s.display !== "blank")
      Object.assign(output, {
        title: s.title,
        text: s.text,
        page: s.page ?? 1,
        message: s.message,
      });
    return {
      epoch: input.epoch,
      target: s.target,
      pairingRevision: s.pairingRevision,
      version,
      sourceRevision: s.revision,
      nowMs,
      waitMs: input.version == null ? 0 : 32,
      dimensions: s.dimensions,
      sceneId: s.sceneId,
      presentationId: s.presentationId,
      confirmed: s.display !== "sending",
      pending: !!s.pendingPlayback,
      failed: !!s.failed,
      output,
    };
  };
  window.watchAsset = async (input, signal) => {
    const s = seat(input.target);
    if (
      input.revision !== s.revision ||
      input.pairingRevision !== s.pairingRevision
    )
      throw Error("Revoked");
    window.watchReads.push(input);
    if (input.segment) {
      if (
        !window.previewSegments ||
        input.segment.playbackId !== s.playback?.id ||
        !["film", "inset"].includes(input.segment.trackId)
      )
        throw Error("No video");
      return window.previewSegments[input.segment.index].slice(0);
    }
    if (input.poster)
      return Uint8Array.from(atob(poster()), (c) => c.charCodeAt(0)).buffer;
    if (input.frame !== "frame-" + s.target + "-" + s.revision)
      throw Error("No frame");
    const art = document.createElement("canvas");
    art.width = 640;
    art.height = 360;
    const ctx = art.getContext("2d");
    ctx.fillRect(0, 0, input.revision, 2);
    if (window.mixedScene) {
      ctx.fillStyle = "#101218";
      ctx.fillRect(454, 216, 154, 90);
      ctx.fillStyle = "#fff";
      ctx.font = "12px sans-serif";
      ctx.fillText("TURN ORDER", 28, 64);
      ctx.fillText("Masked rider", 28, 90);
    }
    ctx.fillStyle = "#f59931";
    const offset = scene().items[0]?.view?.center?.[0] ?? 0.5;
    ctx.fillRect(320 - Math.round((offset - 0.5) * 640), 160, 15, 25);
    const image = await new Promise((resolve) =>
      art.toBlob(resolve, "image/png"),
    );
    signal.throwIfAborted();
    return image.arrayBuffer();
  };
}
