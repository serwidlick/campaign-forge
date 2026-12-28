import path from "node:path";
import { build } from "vite";
import tailwind from "@tailwindcss/vite";
import { chromium } from "playwright-core";

export function launchBrowser() {
  const executablePath = process.env.SCENE_BROWSER;
  const systemBrowser = process.platform === "win32" ? "msedge" : "chrome";
  return chromium.launch({
    headless: true,
    // Chromium headless shell uses software rendering by default. Opt in
    // for the paired display measurements on machines with a local GPU.
    args: process.env.SCENE_BROWSER_GPU === "1" ? ["--enable-gpu"] : [],
    executablePath,
    channel: executablePath ? undefined : systemBrowser,
  });
}

// The app's window on Windows takes drops for itself, to accept files. HTML
// drag and drop inside the page never arrives. Behave the same everywhere, so
// a check fails on something that would only work in a browser.
function refuseDrops() {
  for (const type of ["dragenter", "dragover", "drop"])
    window.addEventListener(
      type,
      (event) => {
        if (!event.dataTransfer?.types.includes("Files"))
          event.stopImmediatePropagation();
      },
      true,
    );
}

// Load real components without a dev server, a selected campaign, or
// permission to contact a real device. Also serve lazy chunks in memory.
export async function mount(page, input, modules, origin = "http://127.0.0.1") {
  // The Rust loopback walkthroughs start in src-tauri.
  const root = path.resolve(import.meta.dirname, "../..");
  const result = await build({
    root,
    configFile: false,
    logLevel: "error",
    plugins: [
      tailwind(),
      {
        name: "campaign-fixture",
        enforce: "pre",
        resolveId(id) {
          if (id in modules) return "\0" + id;
          if (id.startsWith("@/"))
            return this.resolve(path.resolve(root, "src", id.slice(2)));
        },
        load(id) {
          if (id.startsWith("\0") && id.slice(1) in modules)
            return modules[id.slice(1)];
        },
      },
    ],
    build: {
      write: false,
      minify: false,
      cssCodeSplit: false,
      rollupOptions: { input: path.resolve(root, input) },
    },
  });
  const entry = result.output.find((o) => o.type === "chunk" && o.isEntry);
  const css = result.output.find((o) => o.fileName.endsWith(".css"));
  const html = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/${css.fileName}"><div id="board" class="flex flex-col" style="height:100dvh"></div><script type="module" src="/${entry.fileName}"></script>`;
  await page.addInitScript(refuseDrops);
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/")
      return route.fulfill({ contentType: "text/html", body: html });
    const item = result.output.find((o) => "/" + o.fileName === url.pathname);
    if (!item) return route.abort();
    if (item.type === "chunk")
      return route.fulfill({
        contentType: "application/javascript",
        body: item.code,
      });
    return route.fulfill({
      // Vite emits workers as JavaScript assets, distinct from app chunks.
      contentType:
        item === css
          ? "text/css"
          : item.fileName.endsWith(".js")
            ? "application/javascript"
            : "application/octet-stream",
      body:
        typeof item.source === "string"
          ? item.source
          : Buffer.from(item.source),
    });
  });
}
