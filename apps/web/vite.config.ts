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
        find: /^@silan\/ui\/components$/,
        replacement: path.resolve(rootDir, "../../packages/ui/src/components/index.ts"),
      },
      {
        find: /^@silan\/ui\/ai$/,
        replacement: path.resolve(rootDir, "../../packages/ui/src/ai/index.ts"),
      },
      {
        find: /^@silan\/ui\/brand$/,
        replacement: path.resolve(rootDir, "../../packages/ui/src/brand/index.ts"),
      },
      {
        find: /^@silan\/ui\/foundation$/,
        replacement: path.resolve(rootDir, "../../packages/ui/src/foundation/index.ts"),
      },
      {
        find: /^@silan\/ui\/patterns$/,
        replacement: path.resolve(rootDir, "../../packages/ui/src/patterns/index.ts"),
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
    outDir: path.resolve(rootDir, "dist"),
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (
            id.includes("/node_modules/react/") ||
            id.includes("/node_modules/react-dom/") ||
            id.includes("/node_modules/scheduler/")
          ) {
            return "react-vendor";
          }
          if (id.includes("@xyflow/")) return "xyflow-canvas-vendor";
          if (id.includes("/node_modules/motion/") || id.includes("framer-motion")) {
            return "motion-vendor";
          }
          if (id.includes("/node_modules/zod/")) return "zod-vendor";
          return undefined;
        },
      },
    },
  },
});
