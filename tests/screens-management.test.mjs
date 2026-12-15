import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createStore } from "zustand/vanilla";
import { loadModule } from "./load-module.mjs";

const { ScreenControls } = await loadModule(
  "/src/features/table/ScreenControls.tsx",
);

test("scene destinations keep sending and page details inside the screen button", async () => {
  const { ScreenTargets } = await loadModule(
    "/src/features/table/ScreenTargets.tsx",
  );
  function compact(screen, uncertain = false) {
    const first = { target: 1, phase: "connected", ...screen };
    const state = createStore(() => ({
      uncertain,
      status: { ...first, screens: [first] },
    }));
    return renderToStaticMarkup(
      createElement(ScreenTargets, { controller: { state }, compact: true }),
    );
  }
  const sending = { display: "sending", lastConfirmed: "Tavern" };
  const row = compact(sending);
  assert.match(row, /Sending… · Last confirmed · Tavern/);
  assert.doesNotMatch(row, /<p\b/);
  assert.match(management(sending), /Last confirmed · Tavern/);
  const retry = compact(sending, true);
  assert.match(retry, /Unconfirmed · Retrying…/);
  assert.doesNotMatch(retry, /Tavern/);
  const pages = compact({
    display: "showing",
    title: "Letter",
    page: 2,
    pages: 4,
  });
  assert.match(pages, /Letter · Turn pages in Manage screens/);
  assert.match(pages, /2\/4/);
});

function management(screen, preview = null, target = 1) {
  const first = {
    target: 1,
    phase: "connected",
    display: "showing",
    ...screen,
  };
  const second = { target: 2, phase: "connected", display: "blank" };
  return renderControls(
    { ...first, target, screens: [first, second] },
    { preview, embedded: true },
  );
}

function renderControls(status, { preview = null, embedded = false } = {}) {
  const state = createStore(() => ({
    status,
    preview,
    preserved: [],
  }));
  return renderToStaticMarkup(
    createElement(ScreenControls, {
      open: true,
      embedded,
      controller: { state },
      host: { code: "000714" },
    }),
  );
}

test("a paired screen offers a shortcut to the scene editor after approval", () => {
  function dialog(phase) {
    const tv = { target: 1, phase, display: "blank" };
    return renderControls({ ...tv, screens: [tv] });
  }
  for (const phase of ["pairing", "pending", "closing"])
    assert.doesNotMatch(dialog(phase), /Go to scene editor/);

  const connected = dialog("connected");
  assert.match(connected, /Add screen/);
  assert.match(connected, /Go to scene editor/);
  assert.match(management({}), /Back to scene editor/);
  assert.match(management({}, null, 0), /Back to scene editor/);
});

test("screen management keeps TV controls and live copy recovery without a presentation composer", () => {
  const dialog = management({
    sceneId: "lake",
    title: "Lake",
    variant: "live",
  });
  for (const label of [
    "All screens",
    "Add screen",
    "Blank",
    "Replace screen",
    "Disconnect",
    "Save as new scene",
  ])
    assert.ok(dialog.includes(label), label);
  assert.doesNotMatch(
    dialog,
    /<textarea|<select|Prepare a scene|Quick message|Preview for screen/,
  );
});

test("idle speakers open Now playing without a second mixer in Manage screens", () => {
  const dialog = management({
    display: "blank",
    mediaCapabilities: { audio: true },
    calibration: { volume: 1, muted: false, delayMs: 0 },
  });
  assert.match(dialog, /Now playing/);
  assert.doesNotMatch(
    dialog,
    /type="range"|speaker settings<|Mute this speaker/,
  );
});

test("replace and disconnect are visible immediately for individual screens only", () => {
  const single = management({ display: "blank" });
  assert.match(single, /Replace screen/);
  assert.match(single, /Disconnect/);
  const disclosures = single.match(/<details\b.*?<\/details>/gs) ?? [];
  assert.doesNotMatch(disclosures.join(""), /Replace screen|Disconnect/);
  assert.doesNotMatch(management({}, null, 0), /Replace screen|Disconnect/);
});

function testButton(markup) {
  return markup
    .match(/<button\b.*?<\/button>/gs)
    ?.find((button) => button.includes("Test sound"));
}

test("a hidden blank TV prevents sound tests only for selections that include it", () => {
  const first = {
    target: 1,
    phase: "connected",
    display: "blank",
    soundTest: "ready",
  };
  const second = { ...first, target: 2, background: true };
  function dialog(target, soundTest = "ready") {
    const screens = [{ ...first, soundTest }, second];
    return renderControls({
      ...(target === 2 ? second : first),
      target,
      screens,
    });
  }
  for (const target of [0, 2]) {
    const markup = dialog(target);
    assert.match(testButton(markup), /disabled=/);
    assert.match(markup, /Bring Screen 2 to the foreground to test sound/);
  }
  assert.doesNotMatch(testButton(dialog(1)), /disabled=/);
  const running = dialog(0, "playing");
  assert.match(testButton(running), /disabled=/);
  assert.match(running, /Testing sound\. Use Blank all to stop/);
});

test("sound tests show per-TV playback and keep Blank available through blocked playback", () => {
  const first = {
    target: 1,
    phase: "connected",
    display: "blank",
    soundTest: "ready",
  };
  function dialog(soundTest, display = "blank", firstSound = "ready") {
    const second = { ...first, target: 2, soundTest, display };
    return renderControls({
      ...first,
      target: 0,
      screens: [{ ...first, soundTest: firstSound }, second],
    });
  }
  assert.equal(testButton(dialog("ready", "showing")), undefined);
  for (const display of ["offline", "clearing"]) {
    assert.match(testButton(dialog("ready", display)), /disabled=/);
  }
  for (const state of ["ready", "finished", "failed", "interrupted"]) {
    const markup = dialog(state);
    assert.match(markup, /gentle pulses for 8 seconds/);
    assert.doesNotMatch(testButton(markup), /disabled=/);
  }
  for (const state of [undefined, "unsupported", "buffering", "playing"]) {
    const markup = dialog(state);
    assert.match(testButton(markup), /disabled=/);
    assert.match(markup, /Blank all/);
  }
  assert.match(dialog("unsupported"), /Screen 2 needs a compatible/);
  assert.match(dialog("playing"), /Blank · Playing test/);
  const blocked = dialog("blocked");
  assert.match(blocked, /Sound blocked/);
  assert.match(blocked, /Enable sound on Screen 2/);
  assert.match(blocked, /Blank all stops the test/);
  assert.doesNotMatch(testButton(blocked), /disabled=/);
  const mixed = dialog("unsupported", "blank", "blocked");
  assert.match(testButton(mixed), /disabled=/);
  assert.match(mixed, /Screen 2 needs a compatible/);
  assert.doesNotMatch(mixed, /Enable sound on Screen 1/);
  const late = dialog("timedOut");
  assert.match(late, /Blank · Test timed out/);
  assert.match(
    late,
    /Screen 2 missed the test\. Choose Test sound to try again/,
  );
  assert.doesNotMatch(testButton(late), /disabled=/);
});

test("each last live copy is offered once from a confirmed screen", () => {
  const first = {
    target: 1,
    phase: "connected",
    display: "showing",
    title: "Keep",
    sceneId: "keep",
    variant: "old",
  };
  const second = { ...first, target: 2 };
  function render(target, a, b) {
    return renderControls(
      { ...a, target, screens: [a, b] },
      { embedded: true },
    );
  }
  assert.doesNotMatch(render(1, first, second), /Save as new scene/);
  assert.match(
    render(1, first, { ...second, display: "sending" }),
    /Replacing Screen 1/,
  );
  const group = render(0, { ...first, display: "sending" }, second);
  assert.match(group, /Replacing Screen 2/);
  assert.equal(group.match(/Save as new scene/g)?.length, 1);
  assert.equal(
    render(0, first, { ...second, variant: "different" }).match(
      /Save as new scene/g,
    )?.length,
    2,
  );
  assert.doesNotMatch(
    render(0, { ...first, variant: null }, { ...second, variant: null }),
    /Save as new scene/,
  );
});

test("the current handout can be paged without exposing the next private preview", () => {
  const dialog = management(
    { title: "Letter", page: 2, pages: 3 },
    { source: { id: "door" }, title: "Door", text: "Private clue" },
  );
  assert.match(dialog, /Previous/);
  assert.match(dialog, /Page 2 of 3/);
  assert.match(dialog, /Next/);
  assert.doesNotMatch(dialog, /Private clue|Private preview|Replace on Screen/);
});
