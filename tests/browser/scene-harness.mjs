import { launchBrowser, mount } from "./harness.mjs";

export async function launchScenes() {
  const platform =
    'export const inTauri=new URLSearchParams(location.search).has("media"),isMobile=false,pickFile=async()=>undefined;';
  const modules = {
    // Exercise the production host-only media wrappers with fake native plugins.
    "@/lib/tauri": `export { canManageMedia, pickSceneMedia, sceneImportSize, importSceneMedia, removeSceneClip, sceneClipUrl, sceneCutUrl, prepareSceneClip, approveSceneCut, removeSceneCut } from "@/lib/tauri.ts";
   export const table={
     watchScreen:(...args)=>window.watchScreen(...args),
     watchAsset:(...args)=>window.watchAsset(...args)
   }, sceneCommand=input=>window.project(input),
   checkSceneLayers=(campaignId,scene)=>sceneCommand({action:"checkScene",campaignId,scene}),
   errorMessage=e=>e.message||String(e),storage={
   readAsset:async path=>window.readAsset(path),
   readElement:async id=>structuredClone(id==="encounter" ? window.encounterFile : window.sessionFile),
   saveElement:async input=>window.saveEncounter(input),
   onFilesChanged:async callback=>{
     const listener=event=>callback(event.detail);
     window.addEventListener("fixture-change",listener);
     return ()=>window.removeEventListener("fixture-change",listener);
   }};`,
    "@/lib/platform": platform,
    "./platform": platform,
    "@tauri-apps/api/core": `export class Channel {}
    export class Resource {}
    export const invoke=(...args)=>window.mediaCommand(...args),
      convertFileSrc=(...args)=>window.mediaUrl(...args);`,
    "@tauri-apps/plugin-dialog":
      "export const open=async()=>window.pickedFiles.splice(0);",
    "@tauri-apps/api/webview": `export const getCurrentWebview=()=>({
    onDragDropEvent:async listener=>{
      window.dropMedia=listener;
      return ()=>{ if(window.dropMedia===listener) delete window.dropMedia; };
    }
  });`,
  };
  const browser = await launchBrowser();
  const page = await browser.newPage({ hasTouch: true });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on("pageerror", (e) => {
    console.error(e);
    errors.push(e.message);
  });
  await mount(page, "tests/browser/scene-fixture.jsx", modules);
  const button = (name, area = page) =>
    area
      .getByRole("button", { name, exact: typeof name === "string" })
      .filter({ visible: true })
      .first();
  const canvas = page.locator("[data-scene-canvas]");
  const box = async (node) => await node.boundingBox();
  async function open(width, query = "", height = 820) {
    await page.setViewportSize({ width, height });
    await page.goto("http://127.0.0.1/?" + query);
    await canvas.waitFor();
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(120);
  }
  return { browser, page, button, canvas, open, box, modules, errors };
}
