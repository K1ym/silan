import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");
const devDaemonTarget = process.env.SILAN_DEV_DAEMON_URL ?? "http://127.0.0.1:4799";

export default defineConfig({
  plugins: [react()],
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: {
      "@silan/ui/foundation/tokens.css": path.resolve(repoRoot, "packages/ui/src/foundation/tokens.css"),
      "@silan/ui/foundation": path.resolve(repoRoot, "packages/ui/src/foundation/index.ts"),
      "@silan/ui/brand": path.resolve(repoRoot, "packages/ui/src/brand/index.ts"),
      "@silan/ui/components": path.resolve(repoRoot, "packages/ui/src/components/index.ts"),
      "@silan/ui/ai": path.resolve(repoRoot, "packages/ui/src/ai/index.ts"),
      "@silan/ui/patterns": path.resolve(repoRoot, "packages/ui/src/patterns/index.ts"),
      "@silan/ui": path.resolve(repoRoot, "packages/ui/src/index.ts"),
      react: path.resolve(__dirname, "node_modules/react"),
      "react-dom": path.resolve(__dirname, "node_modules/react-dom"),
    },
  },
  build: {
    outDir: ".silan/dist-next",
    emptyOutDir: true,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: "react-vendor", test: /node_modules\/(react|react-dom|scheduler)\// },
            { name: "base-ui-vendor", test: /node_modules\/@base-ui\// },
            { name: "lucide-vendor", test: /node_modules\/lucide-react\// },
            { name: "motion-vendor", test: /node_modules\/(motion|framer-motion)/ },
            { name: "zod-vendor", test: /node_modules\/zod\// },
            { name: "silan-ui", test: /packages\/ui\/src\// },
            { name: "silan-contracts", test: /packages\/contracts\/src\// },
          ],
        },
      },
    },
  },
  server: {
    port: 4176,
    fs: {
      allow: [repoRoot],
    },
    proxy: {
      "/api": {
        target: devDaemonTarget,
        changeOrigin: true,
      },
      "/health": {
        target: devDaemonTarget,
        changeOrigin: true,
      },
      "/ws": {
        target: devDaemonTarget,
        ws: true,
        changeOrigin: true,
      },
    },
  },
  preview: {
    port: 4176,
  },
});
