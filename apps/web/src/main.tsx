import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import "@/styles/foundation.css";
import "@silan/ui/styles/base.css";
import "@silan/ui/styles/materials.css";
import "@silan/ui/styles/components.css";
import "@silan/ui/styles/prose.css";
import "@silan/ui/styles/silan-motion.css";
import "@silan/ui/styles/silan-ui-icons.css";
import "@silan/ui/styles/silan-agent-motion.css";
import "@/styles/phase2-chrome.css";
import "@/styles/prose-editor.css";
import "@/styles/prose-editor-craft.css";
import "@/styles/today-calendar.css";
import { App } from "@/App";
import { silanQueryClient } from "@/lib/queryClient";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={silanQueryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
