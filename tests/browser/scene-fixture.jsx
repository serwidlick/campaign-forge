import React from "react";
import { installDisplay } from "./watch-fixture.mjs";
import { swatchesFor } from "@/features/scenes/effects/catalogue";
import { isWeather } from "@/features/scenes/visual-presets";
import { startScreen } from "../../src-tauri/web/screen.js";
import receiverDocument from "../../src-tauri/web/screen.html?raw";
import "@/index.css";
import { createRoot } from "react-dom/client";
import click from "../../src-tauri/web/click.mp3?inline";

import { useCampaignStore } from "@/stores/campaign-store";
import { ScenesPanel } from "@/features/scenes/ScenesPanel";
import { MediaButton } from "@/features/scenes/MediaJobStatus";
import { handleWindowClose } from "@/lib/window-close";
import { SceneScreens } from "@/features/scenes/screen-context";
import { createScreenController } from "@/features/table/screen-controller";
import { NowPlaying } from "@/features/table/NowPlaying";
import { newScene, newItem } from "@/features/scenes/model";
const root = document.getElementById("board");
const board = createRoot(root);

const params = new URLSearchParams(location.search);
let pixels =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
const fog = params.has("fog");
if (fog) {
  const art = document.createElement("canvas");
  art.width = 500;
  art.height = 250;
  const ctx = art.getContext("2d");
  ctx.fillStyle = "#00ff00";
  ctx.fillRect(0, 0, 250, 250);
  // A partially transparent strip shows if No fog composites the original
  // twice on top of the already revealed pixels.
  ctx.clearRect(0, 0, 250, 80);
  ctx.fillStyle = "rgba(0, 255, 0, 0.5)";
  ctx.fillRect(0, 0, 250, 80);
  ctx.fillStyle = "#ff0000";
  ctx.fillRect(250, 0, 250, 250);
  const original = atob(art.toDataURL().split(",")[1]);
  window.assetReads = [];
  window.readAsset = (path) => {
    window.assetReads.push(path);
    return Uint8Array.from(original, (c) => c.charCodeAt(0)).buffer;
  };
  // The host only returns the masked PNG for layers, thumbnails and previews.
  ctx.fillStyle = "#101218";
  ctx.fillRect(250, 0, 250, 250);
  pixels = art.toDataURL().split(",")[1];
}
const road = {
  ...newScene("blank", "Hill road"),
  id: "road",
  revision: "saved",
  items: [{ ...newItem("text"), text: "Old road" }],
};
if (params.has("liveMap")) road.items = [newItem("map", "map")];
const ferry = {
  ...newScene("blank", "Last ferry"),
  id: "ferry",
  revision: "second",
  items: [
    { ...newItem("text", undefined, [0.1, 0.1, 0.5, 0.5]), text: "The ferry" },
  ],
};
if (params.has("picture")) {
  window.pictureList = [
    { id: "pic", name: "Picture", revision: "original", approved: true },
  ];
  ferry.items = [newItem("image", "pic")];
}
if (params.has("media")) {
  window.closeWithMedia = async () => {
    let prevented = false;
    await handleWindowClose({
      preventDefault: () => {
        prevented = true;
      },
    });
    return !prevented;
  };
  window.showCampaign = () =>
    board.render(
      <MediaButton open={() => board.render(<ScenesPanel openMedia />)} />,
    );
  window.mediaSizes = {};
  const fileName = (path) => path.split(/[\\/]/).pop();
  const size = (name) => window.mediaSizes[name] ?? 11520;
  const clip = (name) => ({
    id: name.split(".")[0],
    name,
    revision: "original",
    extension: name.split(".").pop(),
    codec: name.endsWith(".mp4") ? "H.264 + AAC" : "MP3",
    audioTracks: name.endsWith(".mp4") ? 2 : 1,
    durationMs: name === "three-hours.mp4" ? 10_800_000 : 960,
    size: size(name),
    status: "ready",
  });
  const clips = (window.clips = [{ ...clip("lost.mp3"), status: "missing" }]);
  if (params.has("sounds")) {
    window.builtInSounds = ["Rain", "Waves", "Thunder"].map((name) => ({
      ...clip(name),
      codec: "AAC",
      extension: "mp4",
      durationMs: 30000,
      cuts: [
        {
          id: name + "-loop",
          revision: "built-in",
          startMs: 0,
          endMs: 30000,
          video: false,
          audioTrack: 0,
          approved: true,
          status: "ready",
          size: 11520,
        },
      ],
    }));
  }
  window.pickedFiles = [];
  window.imports = [];
  window.preparations = [];
  window.youtubeRequests = [];
  // Most tests only need a click. The live preview test supplies a recorded clip.
  window.mediaUrl = (path, scheme) => {
    if (scheme !== "sceneclip" || !path.startsWith("fixture."))
      throw Error("Unexpected media URL");
    return click;
  };
  let pending;
  window.mediaCommand = async (command, args) => {
    if (command === "cancel_scene_import") {
      if (pending?.job === args.job) {
        if (window.delayCancel)
          await new Promise((resolve) => {
            window.finishCancel = resolve;
          });
        pending.reject(Error("Cancelled"));
        pending = undefined;
      }
      return;
    }
    if (args.campaignId !== "fixture") throw Error("Wrong campaign");
    if (command === "scene_import_size")
      return args.paths.reduce((sum, path) => sum + size(fileName(path)), 0);
    if (command === "prepare_scene_clip") {
      window.preparations.push(args.request);
      const { id, revision, startMs, endMs, audioTrack } = args.request;
      const clip = clips.find((c) => c.id === id && c.revision === revision);
      if (!clip) throw Error("Stale clip");
      if (clip.durationMs === 10_800_000 || window.holdPreparation) {
        await new Promise((resolve, reject) => {
          pending = { job: args.job, reject };
          window.finishPreparation = resolve;
          window.preparationProgress = (n) => args.progress.onmessage(n);
        });
        pending = undefined;
      }
      const cut = {
        id: crypto.randomUUID(),
        revision: crypto.randomUUID(),
        startMs,
        endMs,
        approved: true,
        audioTrack,
        video: clip.extension === "mp4",
        ...(args.request.allowRemux && {
          videoCodec: "avc1.640028",
          remuxedVideo: true,
          ...(audioTrack === 0 && { remuxedAudio: true }),
        }),
        status: "ready",
        size: 12345,
      };
      (clip.cuts ??= []).push(cut);
      return cut;
    }
    if (command === "approve_scene_cut" || command === "remove_scene_cut") {
      const clip = clips.find((c) => c.id === args.id);
      const cut = clip?.cuts?.find(
        (c) => c.id === args.cutId && c.revision === args.revision,
      );
      if (!cut) throw Error("Stale copy");
      if (command === "approve_scene_cut") {
        cut.approved = args.approved;
        cut.revision = crypto.randomUUID();
      } else {
        clip.cuts = clip.cuts.filter((c) => c.id !== cut.id);
      }
      return;
    }
    if (command === "remove_scene_clip") {
      const index = clips.findIndex(
        (c) => c.id === args.id && c.revision === args.revision,
      );
      if (index === -1) throw Error("Stale delete");
      clips.splice(index, 1);
      return;
    }
    let name;
    if (command === "import_youtube_media") {
      window.youtubeRequests.push(structuredClone(args.request));
      name = window.youtubeFile;
      const total = window.youtubeTotal ?? size(name);
      if (
        (total === 0 || total >= 2 * 1024 ** 3) &&
        args.request.confirmedDownloadBytes !== total
      )
        return { confirmDownload: total };
    } else if (command === "import_scene_media") {
      name = fileName(args.path);
    } else throw Error(command);
    window.imports.push(name);
    if (name === "three-hours.mp4") {
      await new Promise((resolve, reject) => {
        pending = { job: args.job, reject };
        window.finishImport = resolve;
        window.importProgress = (n) => args.progress.onmessage(n);
        window.importProgress(20);
      });
      pending = undefined;
    }
    if (name === "delayed.mp4")
      await new Promise((resolve) => (window.registerImport = resolve));
    if (name === "slow.mp4" || name === "delayed.mp4")
      return new Promise((_, reject) => {
        pending = { job: args.job, reject };
        window.importProgress = (value) => args.progress.onmessage(value);
        if (name === "delayed.mp4")
          window.importProgress(args.request ? { stage: "connecting" } : 1);
        else
          window.importProgress(
            args.request
              ? { stage: "downloading", bytes: 1_200_000, total: 0 }
              : 45,
          );
      });
    args.progress.onmessage(
      args.request ? { stage: "downloading", bytes: 45, total: 100 } : 45,
    );
    if (name === "broken.mp4") throw Error("Unsupported codec");
    const existing = clips.find((c) => c.name === name);
    if (args.relinkId) {
      if (existing?.id !== args.relinkId) throw Error("Original required");
      existing.status = "ready";
      existing.revision = "relinked";
    } else if (existing) return { id: existing.id, duplicate: true };
    else clips.push(clip(name));
    if (name === "committed.mp4")
      await new Promise((resolve) => {
        window.finishImport = resolve;
        args.progress.onmessage(
          args.request ? { stage: "saving", percent: 99 } : 99,
        );
      });
    return { id: existing?.id ?? clips.at(-1).id, duplicate: false };
  };
}
const split = {
  ...newScene("side", "Map and guide"),
  id: "split",
  revision: "third",
};
if (params.has("limit")) {
  for (let i = 0; i < 14; i++)
    split.items.push({ ...newItem("text"), hidden: true, text: "Hidden " + i });
}
const scenes = [road, ferry, split];
if (params.has("fullCues")) {
  road.version = 6;
  road.visualCues = Array.from({ length: 12 }, (_, i) => ({
    id: crypto.randomUUID(),
    name: "Fog " + (i + 1),
    kind: "mist",
    color: "#6b7ea0",
    durationMs: 5000,
  }));
}
if (params.has("cueLibrary")) {
  ferry.version = 5;
  ferry.visualCues = [
    {
      id: "harbour",
      name: "Arrival",
      kind: "edge",
      icon: "star",
      color: "#ffae48",
      durationMs: 2000,
      cueEvent: "show",
    },
  ];
}
if (params.has("library")) {
  for (let i = 0; i < 100; i++)
    scenes.push({ ...road, id: "extra-" + i, name: "Road stop " + i });
}
window.thumbnails = { active: 0, total: 0, peak: 0, ids: [] };
const records = (window.playlists = []);
window.sessionFile = {
  id: "crossing",
  type: "session",
  name: "The crossing",
  version: "original",
  updatedAt: "rev1",
  beats: [{ title: "Departure", notes: "Private session field" }],
};
if (params.has("items")) {
  window.turnReads = 0;
  window.encounterFile = {
    id: "encounter",
    type: "encounter",
    name: "At the harbour",
    shared: true,
    tags: [],
    links: [],
    version: "first",
    updatedAt: "rev1",
    status: "planned",
    turn: 0,
    round: 0,
    body: "GM plans",
    combatants: [
      { name: "Mira", showOnScreen: true },
      {
        name: "Secret identity",
        screenName: "Masked rider",
        showOnScreen: true,
      },
      { name: "Hidden ambush", showOnScreen: false },
      { name: "Tavi", showOnScreen: true },
      { name: "Scout", showOnScreen: true },
    ],
  };
  window.saveEncounter = async (input) => {
    if (
      input.id !== "encounter" ||
      input.baseVersion !== window.encounterFile.version
    )
      throw Error("Encounter changed");
    window.encounterFile = {
      ...window.encounterFile,
      ...input.extra,
      version: crypto.randomUUID(),
    };
    return structuredClone(window.encounterFile);
  };
}
useCampaignStore.setState({
  campaign: { id: "fixture" },
  elements: [
    {
      id: "map",
      name: "The coast",
      shared: !fog,
      type: "map",
      image: "map.png",
      width: 500,
      height: fog ? 250 : 500,
      ...(fog && {
        fog: {
          version: 1,
          published: true,
          imageDigest: "b".repeat(64),
          revealed: [
            {
              outer: [
                [0, 0],
                [250, 0],
                [250, 250],
                [0, 250],
              ],
            },
          ],
        },
      }),
      links: [],
      updatedAt: "rev1",
    },
    // A second public map the first one's Harbour pin links to.
    ...(params.has("linkMap")
      ? [
          {
            id: "town",
            name: "Harbour town",
            shared: true,
            type: "map",
            image: "town.png",
            width: 500,
            height: 500,
            links: [],
            updatedAt: "rev1",
          },
        ]
      : []),
    {
      id: "npc",
      name: "Guide",
      shared: true,
      type: "character",
      portrait: "guide.png",
      links: [],
      updatedAt: "rev1",
    },
    window.sessionFile,
    ...(window.encounterFile ? [structuredClone(window.encounterFile)] : []),
  ],
});
// Review screenshots of the editor with no scene open.
const initial = params.has("noScene")
  ? undefined
  : params.has("template")
    ? split
    : params.has("drag")
      ? ferry
      : road;
const frame = () => ({ data: pixels, wholeBody: false, proof: "reviewed" });
// A landscape scene for review screenshots of the Now playing preview.
const landscape = () => {
  const art = document.createElement("canvas");
  art.width = 320;
  art.height = 180;
  const ctx = art.getContext("2d");
  const sky = ctx.createLinearGradient(0, 0, 0, 180);
  sky.addColorStop(0, "#3a2c22");
  sky.addColorStop(1, "#14161c");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, 320, 180);
  ctx.fillStyle = "#e69a57";
  ctx.fillRect(140, 70, 40, 50);
  ctx.fillStyle = "#22262f";
  ctx.fillRect(0, 120, 320, 60);
  return { ...frame(), data: art.toDataURL().split(",")[1] };
};
window.actions = [];
window.mapReads = 0;
window.effectReads = [];
window.effectFiles = new Map();
window.stars = [];
window.libraryLoads = 0;
if (params.has("largeEffects")) {
  for (let n = 0; n < 500; n++) {
    const id = "effect-" + n;
    window.effectFiles.set(id, {
      revision: "r1",
      effect: {
        id,
        name: "Harbour fog " + n,
        archived: false,
        version: 1,
        tags: ["port"],
        data: { kind: "mist", color: "#729db2", durationMs: 5000 },
      },
    });
  }
}
let nextEffect = 1,
  starRevision = null;
function effectCommand({ request: cmd, campaignId }) {
  if (campaignId !== "fixture") throw Error("Wrong campaign");
  window.effectReads.push(cmd.action);
  const files = window.effectFiles;
  const conflict = () => {
    throw Error("conflict: the file changed.");
  };
  const check = ({ id, revision }) => {
    const saved = files.get(id);
    if (!saved || saved.revision !== revision) conflict();
    return saved;
  };
  if (cmd.action === "list")
    return {
      effects: [...files.values()].map(({ effect, revision }) => ({
        id: effect.id,
        name: effect.name,
        tags: effect.tags,
        kind: effect.data.kind,
        color: effect.data.color,
        swatches: swatchesFor(effect.data),
        archived: effect.archived,
        revision,
        minimum: 6,
        artwork: !!effect.artworkId,
        pack: !!effect.pack,
      })),
      revision: starRevision,
      warnings: [],
      packs: true,
      favourites: window.stars,
    };
  if (cmd.action === "read") return check(cmd);
  if (cmd.action === "check") {
    if (cmd.effect) check(cmd.effect);
    return { current: true };
  }
  if (cmd.action === "save") {
    if (cmd.effect.id) check({ id: cmd.effect.id, revision: cmd.revision });
    const id = cmd.effect.id || crypto.randomUUID();
    const entry = {
      effect: { ...cmd.effect, id },
      revision: "rev" + nextEffect++,
    };
    files.set(id, entry);
    return entry;
  }
  if (cmd.action === "favourite") {
    if (cmd.revision !== starRevision) conflict();
    window.stars = window.stars.filter((id) => cmd.id !== id);
    if (cmd.enabled) window.stars.push(cmd.id);
    starRevision = "r" + nextEffect++;
    return { favourites: window.stars, revision: starRevision };
  }
  if (cmd.action === "importPack") {
    const ids = [];
    for (const entry of cmd.pack.effects) {
      const id = crypto.randomUUID();
      ids.push(id);
      files.set(id, {
        effect: { ...entry, id, archived: false, version: 1, pack: true },
        revision: "p" + nextEffect++,
      });
    }
    return { ids };
  }
  if (cmd.action === "previewExport")
    return {
      version: 1,
      effects: cmd.selection.map((item) => {
        const { name, tags, data } = check(item).effect;
        return { name, tags, data };
      }),
    };
  throw Error("Unexpected effect command");
}
window.project = async (input) => {
  if (input.action === "effects") return structuredClone(effectCommand(input));
  if (input.action === "openEffectPack") return window.chosenPack;
  if (input.action === "exportEffectPack") {
    window.exported = input.pack;
    return { exported: true };
  }
  if (input.action === "visualFeatures")
    return { features: [{ id: "harbour", label: "Harbour", kind: "pin" }] };
  if (input.action === "visualPreview") {
    if (window.artChanged) throw Error("This source is no longer available.");
    if (input.scene.visualCues.length > 12) throw Error("Too many cues.");
    const cue = input.scene.visualCues.find((c) => c.id === input.cueId);
    const { color, durationMs } = cue;
    if (cue.kind === "atmosphere") {
      const { version, layers } = cue.recipe;
      return {
        effect: {
          color,
          durationMs,
          kind: cue.kind,
          strength: cue.strength,
          recipe: {
            version,
            layers: layers
              .filter((l) => !l.hidden)
              .map(({ id, hidden, ...layer }) => layer),
          },
          data: pixels,
        },
      };
    }
    return {
      effect:
        cue.kind === "highlight"
          ? {
              kind: "focus",
              center: [0.5, 0.5],
              radius: cue.radius,
              color,
              durationMs,
            }
          : {
              kind: cue.kind,
              placement: cue.placement,
              data: pixels,
              color,
              durationMs,
            },
    };
  }
  if (input.action === "list") {
    window.libraryLoads++;
    if (window.holdList) {
      window.holdList = false;
      await new Promise((resolve) => (window.finishList = resolve));
    }
    return structuredClone({
      visualCueGroups: params.has("cueGroups"),
      sceneVersion: params.has("cueGroups")
        ? 12
        : params.has("visuals")
          ? params.has("oldEffects")
            ? 8
            : 11
          : params.has("media")
            ? 4
            : 2,
      effectLibrary: params.has("visuals") && !params.has("oldEffects"),
      recipeLevel: params.has("oldEffects") ? 0 : 3,
      visualCuesV1: params.has("visuals"),
      visualCuesV2: params.has("visuals"),
      visualCuesV3: params.has("visuals"),
      visualCuesV4: params.has("visuals"),
      mapAnnotationsV1: params.has("legacyMap") ? undefined : true,
      multiVideo: params.has("media") && !params.has("legacyVideo"),
      audioPlaylist: params.has("media"),
      audioGroups: params.has("media"),
      scenes: window.deleted ? scenes.filter((s) => s.id !== "ferry") : scenes,
      media: window.pictureList ?? [],
      clips: window.clips,
      builtInSounds: window.builtInSounds,
      records,
      trash: [],
    });
  }
  if (input.action === "saveBeatIds") {
    if (window.beatFailure) throw Error("Session was edited elsewhere");
    if (input.baseVersion !== window.sessionFile.version)
      throw Error("Session revision is missing");
    const saved = structuredClone(window.sessionFile);
    saved.beats[0].id = "stable";
    saved.version = "new";
    window.sessionFile = saved;
    return saved;
  }
  if (input.action === "saveRecord" || input.action === "save") {
    const data = input.scene ?? input.record;
    const items = input.scene ? scenes : records;
    const saved = {
      ...data,
      id: data.id || crypto.randomUUID(),
      revision: crypto.randomUUID(),
    };
    const index = items.findIndex((r) => r.id === saved.id);
    items.splice(
      index === -1 ? items.length : index,
      index === -1 ? 0 : 1,
      saved,
    );
    if (input.scene) window.lastSavedScene = saved;
    // Native command replies are independent of future file changes.
    return structuredClone(saved);
  }
  if (input.action === "checkLayer") {
    // Where a live layer check falls among the screen commands.
    (window.layerChecks ??= []).push({
      sourceId: input.item.sourceId,
      at: window.actions.length,
    });
    if (window.artChanged) throw Error("This source is no longer available.");
    return { wholeBody: false };
  }
  if (input.action === "cameraRevision")
    return { imageDigest: (window.artChanged ? "a" : "b").repeat(64) };
  if (
    input.action === "layer" &&
    fog &&
    input.item.kind === "map" &&
    input.item.sourceId === "map"
  )
    return { data: pixels, mime: "image/png", width: 500, height: 250 };
  if (
    input.action === "layer" &&
    input.item.kind === "initiative" &&
    window.encounterFile
  ) {
    window.turnReads++;
    const { status, turn } = window.encounterFile;
    const names = ["Mira", "Masked rider", "Tavi", "Scout"];
    const current = status === "running" ? [0, 1, null, 2, 3][turn] : null;
    return {
      text: "Turn order\n\n" + names.join("\n"),
      wholeBody: false,
      board: { names, current, cellWidth: 7.72 },
    };
  }
  if (input.action === "layer" && input.item.kind === "handout")
    return {
      text: "The coast\n\nThe last ferry leaves at dusk.",
      wholeBody: false,
    };
  if (
    input.action === "layer" &&
    params.has("details") &&
    input.item.kind === "map"
  ) {
    window.mapReads++;
    const strokes = [
      [
        { x: 0, y: 20 },
        { x: 500, y: 20 },
      ],
      [
        { x: 500, y: 200 },
        { x: 80, y: 200 },
      ],
    ];
    return {
      data: fog && input.item.sourceId === "town" ? landscape().data : pixels,
      mime: "image/png",
      width: 500,
      height: 250,
      annotations: {
        pins: [{ x: 350, y: 130, label: "Harbour", color: "#fbbf24" }],
        routes: [{ points: strokes.flat(), strokes, color: "#7dd3fc" }],
        territories: [
          {
            points: [
              { x: 0, y: 80 },
              { x: 200, y: 80 },
              { x: 200, y: 160 },
              { x: 0, y: 160 },
            ],
            strokes: [
              [
                { x: 0, y: 80 },
                { x: 200, y: 80 },
                { x: 200, y: 160 },
                { x: 0, y: 160 },
              ],
            ],
            label: "Forest",
            caption: "FOREST",
            color: "#6fcf8a",
            x: 100,
            y: 120,
          },
        ],
      },
      navigation: {
        "route:0": { label: "Coast road" },
        ...(params.has("linkMap") && { "pin:0": { elementId: "town" } }),
      },
      hiddenMarks: window.sharedAll
        ? undefined
        : {
            unshared: { route: 1, territory: 2 },
            link: { pin: 1 },
            fog: { route: 1 },
          },
    };
  }
  if (input.action === "layer")
    return { data: pixels, mime: "image/png", width: 1, height: 1 };
  if (input.action === "layerFont") throw Error("use fallback");
  if (input.action === "thumbnail") {
    const stats = window.thumbnails;
    stats.total++;
    stats.ids.push(input.id);
    stats.peak = Math.max(stats.peak, ++stats.active);
    try {
      if (window.revoke) throw Error("Source removed");
      if (window.holdThumbnail)
        await new Promise((resolve) => (window.finishThumbnail = resolve));
      return params.has("landscape") ? landscape() : frame();
    } finally {
      stats.active--;
    }
  }
  if (input.action === "render") return frame();
  throw Error(input.action);
};
const observing = params.has("watch");
let seats = Array.from(
  { length: Number(params.get("count")) || 2 },
  (_, index) => index + 1,
).map((target) => ({
  target,
  tableMarks: true,
  ...(observing && { pairingRevision: target, presentationId: "shared-show" }),
  ...(params.has("visuals") && {
    pairingRevision: target,
    visualCuesV1: true,
    visualCuesV2: true,
    visualSeq: 0,
    weatherSeq: 7,
    ...(params.has("layered") && { weatherCues: [] }),
    presentationId: "first",
    visualCues: [
      {
        id: "cliff",
        name: "Watch the cliff",
        ...(params.has("linked") && {
          trackId: "chime",
          speaker: target === 1,
        }),
        kind: "focus",
        color: "#ffae48",
        center: [0.3, 0.4],
        radius: 0.1,
        durationMs: 4000,
      },
      ...(params.has("weather")
        ? [
            {
              id: "rain",
              kind: "rain",
              name: "Rainfall",
              trackId: "chime",
              speaker: target === 1,
              color: "#bfe3ff",
              durationMs: 4000,
            },
            ...(params.has("layered")
              ? [
                  {
                    id: "mist",
                    name: "Sea fog",
                    kind: "mist",
                    color: "#eeeedd",
                    durationMs: 4000,
                    strength: 35,
                  },
                  {
                    id: "thunder",
                    name: "Lightning",
                    kind: "thunder",
                    color: "#ddeeff",
                    durationMs: 4000,
                    strength: 70,
                  },
                ]
              : []),
          ]
        : []),
    ],
  }),
  fades: true,
  ...(params.has("media") && {
    mediaCapabilities: {
      audio: true,
      video: true,
      multiVideo: true,
      audioPlaylist: true,
      reducedMotion: false,
    },
  }),
  revision: 8,
  phase: "connected",
  display: "showing",
  title: (initial ?? road).name,
  sceneId: (initial ?? road).id,
  dimensions: [1920, 1080],
  liveEligibility: "ready",
  variant: null,
}));
if (params.has("liveCueGroups")) {
  for (const screen of seats) {
    screen.visualCueGroups = [
      { id: "storm", name: "Storm arrives", mode: "together" },
      { id: "single", name: "Signals", mode: "individual" },
    ];
    for (const cue of screen.visualCues)
      cue.groupId = cue.id === "thunder" ? "single" : "storm";
  }
}
let current = initial ?? road;
if (params.has("mix")) {
  const effect = {
    id: "creak",
    name: "Door creak",
    kind: "effect",
    clipId: "one",
    cutId: "one-cut",
    manual: true,
    solo: false,
    pan: 0,
    muted: false,
    level: 0.5,
    durationMs: 3200,
    fadeInMs: 0,
    fadeOutMs: 0,
  };
  const music = {
    ...effect,
    id: "theme",
    kind: "music",
    manual: false,
    name: "Inn theme",
  };
  const film = { ...effect, id: "film", name: "The view", kind: "video" };
  const inset = {
    ...film,
    id: "inset",
    name: "Fire",
    manual: false,
    hasAudio: false,
  };
  seats = seats.map((s) => ({
    ...s,
    calibration: { muted: false, volume: 1, delayMs: 0 },
    playback: {
      id: "shared",
      name: "The inn",
      seekMaxMs: 3200,
      sceneId: "inn",
      revision: "saved-inn",
      seq: 4 + s.target,
      status: "playing",
      paused: false,
      stopped: false,
      interrupted: false,
      positionMs: 250,
      master: 0.5,
      duck: false,
      controller: null,
      groups: {},
      tracks: params.has("film")
        ? s.target === 1
          ? [{ ...film, hasAudio: true }, effect, inset]
          : [{ ...film, hasAudio: false }, inset]
        : s.target === 1
          ? [effect]
          : [effect, music],
      hasAudio: !params.has("film") || s.target === 1,
    },
  }));
  if (params.has("audioGroups")) {
    const base = { positionMs: 250, level: 0.7, paused: false };
    for (const { playback } of seats) {
      playback.audioGroups = [
        {
          ...base,
          id: "songs",
          name: "Music",
          mode: "playlist",
          repeat: true,
          playlistDurationMs: 6400,
        },
        { ...base, id: "bed", name: "Weather", mode: "together" },
        {
          ...base,
          id: "lines",
          name: "Dialogue",
          mode: "cues",
          duckMusic: true,
        },
      ];
      playback.tracks = [
        {
          ...music,
          id: "last",
          name: "Light rain",
          groupId: "songs",
          playlistStartMs: 3200,
        },
        { ...music, groupId: "songs", playlistStartMs: 0 },
        {
          ...effect,
          id: "rain",
          name: "Light rain",
          manual: false,
          groupId: "bed",
        },
        { ...effect, kind: "dialogue", groupId: "lines", cueActive: true },
        inset,
      ];
    }
  }
  if (params.has("idle")) {
    for (const screen of seats) delete screen.playback;
  }
  if (params.has("videoPreview")) {
    // The displayed copy has two videos. The saved one still has only text.
    const tracks = [film, inset].map((track, index) => ({
      ...track,
      cutId: track.id,
      manual: false,
      loop: true,
      delayMs: 0,
      durationMs: 800,
      video: {
        rect: index ? [0.6, 0.1, 0.3, 0.3] : [0, 0, 1, 1],
        fit: index ? "contain" : "cover",
        rate: 1,
        posterMs: 0,
        end: "hold",
        audio: false,
        hidden: false,
      },
    }));
    current = { ...road, version: 3, items: [], tracks };
    if (params.has("items")) {
      window.encounterFile.status = "running";
      window.encounterFile.turn = 1;
      current.items = [
        {
          ...newItem("map", "town", [0.23, 0.1, 0.68, 0.78]),
          annotations: { pins: true, routes: true, territories: false },
        },
        newItem("map", "map", [0.71, 0.6, 0.24, 0.25]),
        {
          ...newItem("initiative", "encounter", [0.04, 0.1, 0.17, 0.67]),
          transparent: true,
        },
        { ...newItem("text"), text: "Hidden clue", hidden: true },
      ];
      window.mixedScene = structuredClone(current);
    }
    for (const screen of seats) {
      screen.presentationId = "movie-night";
      Object.assign(screen.playback, {
        sceneId: current.id,
        name: current.name,
        revision: current.revision,
        videoPreview: { startMs: performance.now(), positionMs: 0 },
        tracks: tracks.map(({ video, ...track }) => ({
          ...track,
          videoTiming: { revision: "approved", offsetMs: 0, triggerMs: null },
        })),
      });
    }
  }
}
const snapshot = (target = 1) => ({
  ...(observing && { watchScreen: true, markOwnership: true }),
  ...((params.has("visuals") || params.has("videoPreview")) && {
    nowMs: Math.floor(performance.now()),
  }),
  ...(seats.find((s) => s.target === target) ?? seats[0]),
  target,
  epoch: "test",
  revision: target
    ? seats[target - 1].revision
    : seats.reduce((v, s) => v + s.revision, 0),
  groupRevision: seats.reduce((v, s) => v + s.revision, 0),
  screens: seats,
});
// Group members share a request ID but advance only their own channel.
// A later solo start no longer belongs to the group, even with the same ID.
function visualGroup(screen, cmd) {
  const next = { ...screen };
  const play = cmd.action === "triggerVisual";
  const result = {
    requestId: cmd.requestId,
    state: play ? "painted" : "cleared",
  };
  for (const cue of screen.visualCues.filter(
    (c) => c.groupId === cmd.groupId,
  )) {
    const weather = isWeather(cue.kind);
    const occurrence = {
      id: cue.id,
      groupId: cmd.groupId,
      requestId: cmd.requestId,
      painted: true,
      ...((!weather || cmd.weatherTimed) && { remainingMs: cue.durationMs }),
    };
    if (weather) {
      const layers = next.weatherCues.filter((layer) =>
        play
          ? screen.visualCues.find((c) => c.id === layer.id).kind !== cue.kind
          : layer.id !== cue.id || layer.groupId !== cmd.groupId,
      );
      if (play) layers.push(occurrence);
      else if (layers.length === next.weatherCues.length) continue;
      next.weatherCues = layers;
      next.weatherCue = layers.at(-1);
      next.weatherResult = result;
      next.weatherSeq++;
    } else if (play || next.visualCue?.groupId === cmd.groupId) {
      next.visualCue = play ? occurrence : undefined;
      next.visualResult = result;
      next.visualSeq++;
    }
  }
  return next;
}

const controller = (window.controller = createScreenController(
  async (cmd) => {
    window.actions.push(cmd);
    if (observing && cmd.action === "beginTool")
      return {
        ...snapshot(cmd.target),
        toolProof: "tool-" + window.actions.length,
      };
    if (observing && cmd.action === "pointer" && cmd.sample?.op !== "renew") {
      seats = seats.map((s) => {
        if (cmd.target && cmd.target !== s.target) return s;
        const seq = (s.pointer?.seq ?? 0) + 1;
        const sample = {
          seq,
          point: cmd.point,
          color: cmd.color,
          remainingMs: 2000,
          sampleId: cmd.sample?.id,
        };
        const pings =
          cmd.mark?.kind === "ping"
            ? [...(s.pointer?.pings ?? []), sample].slice(-12)
            : undefined;
        return { ...s, pointer: { ...sample, mark: cmd.mark, pings } };
      });
    }
    if (cmd.action === "triggerVisual" || cmd.action === "clearVisual") {
      const channel = cmd.weather ? "weather" : "visual";
      const seq = channel + "Seq";
      seats = seats.map((s) => {
        const selected = cmd.visualTargets.find((t) => t.target === s.target);
        if (!selected) return s;
        if (selected.seq !== s[seq] || s.presentationId !== cmd.presentationId)
          throw Error("Stale visual");
        if (cmd.groupId) {
          if (cmd.weather || cmd.cueId || selected.weatherSeq !== s.weatherSeq)
            throw Error("Stale cue group");
          return visualGroup(s, cmd);
        }
        const cue =
          cmd.action === "triggerVisual" &&
          s.visualCues.find((c) => c.id === cmd.cueId);
        const waiting = params.has("lateVisual") && s.target === 2;
        const active = cue
          ? {
              id: cue.id,
              requestId: cmd.requestId,
              painted: !waiting,
              ...((!cmd.weather || cmd.weatherTimed) && {
                remainingMs: cue.durationMs,
              }),
            }
          : undefined;
        const layers =
          cmd.weather && s.weatherCues
            ? s.weatherCues.filter((layer) =>
                cue
                  ? s.visualCues.find((entry) => entry.id === layer.id).kind !==
                    cue.kind
                  : cmd.cueId && layer.id !== cmd.cueId,
              )
            : undefined;
        if (active) layers?.push(active);
        return {
          ...s,
          [seq]: s[seq] + 1,
          [channel + "Cue"]: layers ? layers.at(-1) : active,
          ...(layers && { weatherCues: layers }),
          [channel + "Result"]: {
            requestId: cmd.requestId,
            state: cue ? (waiting ? "pending" : "painted") : "cleared",
          },
        };
      });
    }
    if (window.delaySwitch && cmd.action === "status" && cmd.target === 2)
      await new Promise((resolve) => {
        window.finishSwitch = resolve;
      });
    if (
      cmd.action === "status" &&
      window.holdVisualStatus &&
      seats.some((s) => s.visualCue)
    ) {
      await new Promise((resolve) => {
        window.finishVisualStatus = () => {
          window.holdVisualStatus = false;
          resolve();
        };
      });
    }
    if (params.has("mix") && cmd.action === "stopAudio") {
      seats = seats.map((s) =>
        !s.playback
          ? s
          : {
              ...s,
              playback: {
                ...s.playback,
                stopped: true,
                seq: s.playback.seq + 1,
              },
            },
      );
    }
    if (params.has("mix") && cmd.action === "playback") {
      const control = cmd.playback;
      seats = seats.map((s) => {
        if (cmd.target && s.target !== cmd.target) return s;
        if ((control.sequences?.[s.target] ?? control.seq) !== s.playback?.seq)
          throw Error("Stale command");
        return {
          ...s,
          playback: s.playback && {
            ...s.playback,
            seq: s.playback.seq + 1,
            ...(control.op === "level" &&
              !control.trackId && { master: control.value }),
            ...(control.op === "duck" && { duck: control.muted }),
            ...(control.op === "mute" && {
              tracks: s.playback.tracks.map((t) =>
                t.id === control.trackId ? { ...t, muted: control.muted } : t,
              ),
            }),
            ...(params.has("film") && {
              ...(control.op === "pause" && { paused: true }),
              ...(control.op === "play" && { paused: false }),
              ...(control.op === "resumeAudio" && { stopped: false }),
            }),
          },
          calibration:
            control.op === "calibrate"
              ? {
                  muted: control.muted ?? s.calibration.muted,
                  volume: control.value ?? s.calibration.volume,
                  delayMs: control.delayMs ?? s.calibration.delayMs,
                }
              : s.calibration,
        };
      });
    }
    if (cmd.action === "preview") {
      // Hold a preview to change the screens before the reply arrives.
      if (window.holdPreview)
        await new Promise((resolve) => {
          window.finishPreview = resolve;
        });
      return {
        ...snapshot(cmd.target),
        preview: window.previewFrame ?? frame(),
      };
    }
    if (cmd.action === "editLive") {
      if (window.delayEntry)
        await new Promise((resolve) => {
          window.dropFirst = () => {
            seats = seats.map((s) =>
              s.target === 1
                ? {
                    ...s,
                    display: "blank",
                    variant: null,
                    sceneId: null,
                    revision: s.revision + 1,
                  }
                : s,
            );
            resolve();
          };
        });
      return {
        ...snapshot(cmd.target),
        live: structuredClone(cmd.target === 2 ? ferry : current),
        liveProof: "live",
      };
    }
    if (cmd.action === "readLive" && window.failReadLive)
      throw Error("Update the table host to read the live picture.");
    if (
      cmd.action === "readLive" &&
      cmd.includeFrame &&
      params.has("videoPreview")
    ) {
      const overlay = document.createElement("canvas");
      overlay.width = 160;
      overlay.height = 90;
      overlay.getContext("2d").fillRect(0, 0, cmd.revision, 2);
      return {
        ...snapshot(cmd.target),
        live: structuredClone(current),
        liveFrame: {
          data: overlay.toDataURL().split(",")[1],
          poster: landscape().data,
        },
      };
    }
    if (cmd.action === "readLive")
      return { ...snapshot(cmd.target), live: structuredClone(current) };
    if (["show", "updateLive", "blank"].includes(cmd.action)) {
      const blank = cmd.action === "blank";
      const previous = seats;
      const previousScene = current;
      if (cmd.scene) current = cmd.scene;
      seats = seats.map((s) =>
        cmd.target && cmd.target !== s.target
          ? s
          : {
              ...s,
              ...(params.has("visuals") && {
                presentationId: blank ? undefined : "show-" + s.revision,
                visualCues: blank ? [] : structuredClone(current.visualCues),
                visualCueGroups: blank
                  ? []
                  : structuredClone(current.visualCueGroups),
                visualCue: undefined,
                weatherCue: undefined,
                ...(s.weatherCues && { weatherCues: [] }),
              }),
              // A shown scene takes over the mix of the screens it reaches.
              ...(params.has("mix") &&
                cmd.action === "show" &&
                s.playback && {
                  playback: {
                    ...s.playback,
                    id: "play-" + current.id,
                    sceneId: current.id,
                    name: current.name,
                    revision: current.revision,
                  },
                }),
              display: blank ? "blank" : "showing",
              revision: s.revision + 1,
              title: blank ? null : current.name,
              sceneId: blank ? null : current.id,
              variant: blank
                ? null
                : cmd.action === "updateLive"
                  ? "changed"
                  : null,
            },
      );
      // A coordinated media Show keeps the prior playback until every
      // recipient is ready, including on a repeat of the same scene.
      if (cmd.action === "show" && window.bufferShow) {
        const committed = seats;
        current = previousScene;
        seats = previous.map((screen, index) => {
          const next = committed[index];
          if (next === screen) return screen;
          const { id, sceneId, name } = next.playback;
          next.mediaShow = id;
          return {
            ...screen,
            pendingPlayback: { id, sceneId, name, status: "buffering" },
          };
        });
        window.commitShow = () => {
          current = cmd.scene;
          seats = committed;
          window.bufferShow = false;
          return controller.poll();
        };
      }
    }
    return {
      ...snapshot(cmd.target),
      liveProof:
        cmd.action === "updateLive"
          ? "next-" + snapshot(cmd.target).revision
          : undefined,
    };
  },
  async () => true,
));
// The scene each screen's mix belongs to, as the host would report it.
window.setPlaying = (sceneId, ids = {}, poll = true) => {
  seats = seats.map((s) =>
    s.playback
      ? {
          ...s,
          playback: {
            ...s.playback,
            sceneId,
            name: scenes.find((x) => x.id === sceneId)?.name ?? "The inn",
            ...(ids[s.target] && { id: ids[s.target] }),
          },
        }
      : s,
  );
  // Without a poll, the next reply carries the change.
  if (poll) return controller.poll();
};
window.refreshPicture = () => {
  seats = seats.map((s) => ({
    ...s,
    revision: s.revision + 1,
    visualCue: undefined,
    visualResult: undefined,
  }));
  return controller.poll();
};
window.changeVisualSeat = (target, patch) => {
  seats = seats.map((s) => (s.target === target ? { ...s, ...patch } : s));
};
if (observing) {
  installDisplay(
    (target) => seats.find((s) => s.target === target),
    () => current,
    () => landscape().data,
  );
  // The same receiver entry point and bundled markup used by the installed TV.
  window.testReceiver = async (output, png) => {
    const node = document.createElement("iframe");
    node.title = "Test TV";
    node.width = "960";
    node.height = "540";
    node.srcdoc = receiverDocument;
    const loaded = new Promise((resolve) => (node.onload = resolve));
    document.body.appendChild(node);
    await loaded;
    const view = node.contentWindow;
    const stop = startScreen(view, async (action, body, signal) => {
      if (action === "pair")
        return Response.json({ target: 1, token: "local", phrase: "test" });
      if (action === "frame")
        return body.confirm ? new Response() : await fetch(png);
      if (body.leave) return new Response();
      if (body.ack === output.revision) {
        window.testReceipt = body.ack;
        return new Promise((_, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason)),
        );
      }
      return Response.json(output);
    });
    window.closeReceiver = () => {
      stop();
      node.remove();
    };
    view.document.getElementById("code").value = "123456";
    view.document.querySelector("form").requestSubmit();
  };
}
window.setScreenSizes = (sizes) => {
  seats = sizes.map((dimensions, i) => ({
    ...(seats[i] ?? seats[0]),
    target: i + 1,
    dimensions,
  }));
  return controller.poll();
};
// Now playing on another page: Scenes opens only when asked, and the
// guards may refuse.
window.scenesOpened = 0;
function ClosedScenes() {
  const [open, setOpen] = React.useState(null);
  return (
    <>
      <button type="button" onClick={() => setOpen(open ? null : "scenes")}>
        {open ? "Leave editor" : "Return to editor"}
      </button>
      {!open && (
        <button type="button" onClick={() => setOpen("media")}>
          Return via Media
        </button>
      )}
      {open ? (
        <ScenesPanel openMedia={open === "media"} />
      ) : (
        <NowPlaying
          controller={controller}
          openScenes={async () => {
            window.scenesOpened++;
            if (window.refuseScenes) return false;
            setOpen("scenes");
            return true;
          }}
        />
      )}
    </>
  );
}
async function mount() {
  await controller.poll();
  if (params.has("none"))
    controller.state.setState({
      status: { ...snapshot(), target: 3, display: "offline", phase: "idle" },
    });
  window.offline = (offline) =>
    board.render(
      <SceneScreens.Provider
        value={{ controller, hosting: true, offline, connect() {} }}
      >
        {params.has("closed") ? (
          <ClosedScenes />
        ) : (
          // Scenes carries Now playing in its own safety group.
          <ScenesPanel initial={initial} />
        )}
      </SceneScreens.Provider>,
    );
  window.offline(false);
}
mount();
