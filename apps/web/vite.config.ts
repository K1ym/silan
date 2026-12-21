import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const DAEMON_TARGET = process.env.SILAN_DAEMON_URL || "http://127.0.0.1:4731";
const ALLOWED_DEV_HOSTS = (process.env.SILAN_ALLOWED_HOSTS || "localhost,127.0.0.1,.trycloudflare.com")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

/**
 * Clean transparent dev proxy to local Silan daemon (zero token file injection).
 * Authentication runs strictly through browser `HttpOnly` Cookie sessions (`/api/auth/session`)
 * and single-use Origin-bound WS tickets (`/api/ws/ticket`), matching production `--web-dist`.
 */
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
    port: 5173,
    strictPort: true,
    allowedHosts: ALLOWED_DEV_HOSTS,
    fs: {
      allow: [
        path.resolve(import.meta.dirname, "."),
        path.resolve(import.meta.dirname, "../../packages/ui"),
      ],
    },
    proxy: {
      "/health": {
        target: DAEMON_TARGET,
        changeOrigin: false,
        xfwd: true,
      },
      "/api": {
        target: DAEMON_TARGET,
        changeOrigin: false,
        xfwd: true,
      },
      "/ws": {
        target: DAEMON_TARGET,
        ws: true,
        changeOrigin: false,
        xfwd: true,
      },
    },
  },
});
