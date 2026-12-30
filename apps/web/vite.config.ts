import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { silanCjkFontsPlugin } from "../../scripts/vite-cjk-fonts.ts";

const daemonTarget =
  process.env.SILAN_DEV_DAEMON_URL ?? process.env.SILAN_DAEMON_URL ?? "http://127.0.0.1:4731";
const rootDir = import.meta.dirname;

export default defineConfig({
  plugins: [silanCjkFontsPlugin(), react(), tailwindcss()],
  resolve: {
    alias: [
      {
        find: "@silan/ui/foundation/tokens.css",
        replacement: path.resolve(rootDir, "../../packages/ui/src/foundation/tokens.css"),
      },
      {
        find: "@silan/ui/foundation/tailwind-theme.css",
        replacement: path.resolve(rootDir, "../../packages/ui/src/foundation/tailwind-theme.css"),
      },
      {
        find: /^@silan\/ui$/,
        replacement: path.resolve(rootDir, "../../packages/ui/src/index.ts"),
      },
      {
        find: /^@silan\/contracts$/,
        replacement: path.resolve(rootDir, "../../packages/contracts/src/index.ts"),
      },
    ],
    dedupe: ["react", "react-dom"],
  },
  server: {
    host: "0.0.0.0",
    port: Number(process.env.VITE_PORT ?? 4176),
    strictPort: false,
    proxy: {
      "/api": { target: daemonTarget, changeOrigin: true },
      "/health": { target: daemonTarget, changeOrigin: true },
      "/ws": { target: daemonTarget.replace(/^http/, "ws"), ws: true },
    },
  },
  build: {
    outDir: path.resolve(rootDir, "../../.silan/dist-next"),
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("@xyflow/react")) return "xyflow-canvas-vendor";
          return undefined;
        },
      },
    },
  },
});
