import { resolve } from "node:path";
import { createServer } from "vite";

// Exercise the same TypeScript and @ imports as the app, without opening a port.
export async function loadModule(path) {
  const server = await createServer({
    configFile: false,
    resolve: { alias: { "@": resolve("src") } },
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    appType: "custom",
  });
  try {
    return await (Array.isArray(path)
      ? Promise.all(path.map((p) => server.ssrLoadModule(p)))
      : server.ssrLoadModule(path));
  } finally {
    await server.close();
  }
}
