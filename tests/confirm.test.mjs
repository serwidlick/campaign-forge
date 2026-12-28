import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { loadModule } from "./load-module.mjs";

// Loaded as the desktop app, so media commands go to Tauri.
globalThis.window = { __TAURI_INTERNALS__: {} };
const [{ confirmAction }, media] = await loadModule([
  "/src/lib/confirm.ts",
  "/src/features/scenes/media-jobs.ts",
]);
delete globalThis.window;
const large = 3 * 1024 ** 3;

// A desktop window: the dialog plugin's `confirm` answers with a promise.
function desktop(t, confirm) {
  const commands = [];
  globalThis.window = {
    confirm,
    __TAURI_INTERNALS__: {
      invoke: async (command) => {
        commands.push(command);
        return large;
      },
    },
  };
  t.after(() => delete globalThis.window);
  return commands;
}

test("a confirmation waits for the desktop answer", async (t) => {
  const reply = Promise.withResolvers();
  desktop(t, () => reply.promise);
  let answer;
  const asked = confirmAction("Sure?").then((value) => (answer = value));
  await setImmediate();
  assert.equal(answer, undefined);
  reply.resolve(false);
  await asked;
  assert.equal(answer, false);
});

test("a confirmation reads the browser's immediate answer", async (t) => {
  for (const reply of [true, false]) {
    desktop(t, () => reply);
    assert.equal(await confirmAction("Sure?"), reply);
  }
});

test("declining a large playback copy stops it", async (t) => {
  desktop(t, async () => false);
  assert.equal(await media.confirmPreparation(large, 1000, true, true), false);
});

test("declining a large import copies nothing", async (t) => {
  const commands = desktop(t, async () => false);
  await media.importMedia("campaign", ["film.mp4"]);
  assert.deepEqual(commands, ["scene_import_size"]);
});

test("declining to cancel a media task leaves it running", async (t) => {
  const question = Promise.withResolvers();
  const answers = [question.promise, false];
  desktop(t, async () => answers.shift());
  const job = media.importMedia("campaign", ["film.mp4"]);
  await setImmediate();
  assert.equal(await media.stopMediaWorkForExit(), false);
  assert.equal(media.mediaBusy(), true);
  question.resolve(false);
  await job;
});
