import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
    dedupe: [
      "react",
      "react-dom",
      "motion",
      "@base-ui/react",
      "@daypicker/react",
      "@floating-ui/dom",
      "@phosphor-icons/react",
      "cmdk",
      "date-fns",
      "react-resizable-panels",
      "streamdown",
      "use-stick-to-bottom",
    ],
  },
  server: {
    host: "127.0.0.1",
    port: 5178,
    strictPort: true,
    fs: {
      allow: [
        path.resolve(import.meta.dirname, "."),
        path.resolve(import.meta.dirname, "../../packages/ui"),
      ],
    },
  },
  preview: {
    host: "127.0.0.1",
    port: 4178,
  },
});
