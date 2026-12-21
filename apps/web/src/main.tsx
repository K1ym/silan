import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import "@/styles/foundation.css";
import "@/styles/materials.css";
import "@/styles/phase2-chrome.css";
import "@/styles/prose-editor.css";
import "@/styles/prose-editor-craft.css";
import "@/styles/today-calendar.css";
import "@/styles/silan-motion.css";
import "@/styles/silan-ui-icons.css";
import "@/styles/silan-agent-motion.css";
import { App } from "@/App";
import { silanQueryClient } from "@/lib/queryClient";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={silanQueryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
