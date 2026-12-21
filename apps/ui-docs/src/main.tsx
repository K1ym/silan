import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/docs.css";
import "@silan/ui/styles/base.css";
import "@silan/ui/styles/materials.css";
import "@silan/ui/styles/components.css";
import "@silan/ui/styles/prose.css";
import "@silan/ui/styles/silan-motion.css";
import "@silan/ui/styles/silan-ui-icons.css";
import "@silan/ui/styles/silan-agent-motion.css";
import "@silan/ui/styles/workspace.css";
import { App } from "./App";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
