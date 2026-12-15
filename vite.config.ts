import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";
import process from "node:process";

const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [react(), tailwindcss()],

  // Keep the editor engine in its own cacheable chunk, loaded with the
  // Markdown editor. It is independent of our campaign-specific panels.
  build: {
    // A failed CSS preload can stay marked as loaded on a JS retry. Ship
    // the map and ping styles with the shell, keeping panel code on demand.
    cssCodeSplit: false,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: "prosemirror", test: /[\\/]node_modules[\\/]prosemirror-/ },
          ],
        },
      },
    },
  },

  // Tauri tells the frontend which platform it is being built for
  // (`TAURI_ENV_PLATFORM`: windows, macos, linux, android, ios), so the
  // bundle can know at build time that it is the mobile player app. Vite
  // matches these as plain prefixes, so no wildcard.
  envPrefix: ["VITE_", "TAURI_ENV_"],

  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
    },
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
