import React from "react";
import "@/index.css";
import { createRoot } from "react-dom/client";
import App from "@/App";

// The whole app as `main.tsx` starts it, Strict Mode's second run of each
// effect included.
createRoot(document.getElementById("board")).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
