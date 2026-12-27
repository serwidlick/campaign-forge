import React from "react";
import "@/index.css";
import { createRoot } from "react-dom/client";
import { PollButton } from "@/features/table/PollControls";

createRoot(document.getElementById("board")).render(<PollButton />);
