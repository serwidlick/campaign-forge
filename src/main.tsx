import React from "react";
import ReactDOM from "react-dom/client";

import App from "./App";
import "./index.css";
import { keepSeatAwake } from "@/features/table/seat-awake";
import { installAppTips } from "@/lib/app-tips";
import { isTv } from "@/lib/platform";
import { applyTheme } from "@/lib/theme";
import { installTvNavigation } from "@/lib/tv-navigation";
import { useThemeStore } from "@/stores/theme-store";

// A WebView reload can replace an active display without a React unmount.
window.campaignForgeDisplay?.postMessage("exit");
keepSeatAwake();

// Before the first paint, so the saved theme never flashes through Ember.
applyTheme(useThemeStore.getState().theme);
installAppTips();

// Before the first paint too: the ten-foot sizes, and a remote that works.
if (isTv) {
  document.documentElement.dataset.tv = "";
  installTvNavigation();
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
