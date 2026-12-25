import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");
const uiNodeModules = path.resolve(repoRoot, "packages/ui/node_modules");
const webReactEntry = path.resolve(__dirname, "node_modules/react/index.js");
const webReactDomEntry = path.resolve(__dirname, "node_modules/react-dom/index.js");

export default defineConfig({
  plugins: [
    react(),
    {
      name: "silan-dedupe-workspace-react",
      enforce: "pre",
      resolveId(source) {
        if (source === "react") return webReactEntry;
        if (source === "react-dom") return webReactDomEntry;
        if (source === "react-dom/client") {
          return path.resolve(__dirname, "node_modules/react-dom/client.js");
        }
        if (source === "react/jsx-runtime") {
          return path.resolve(__dirname, "node_modules/react/jsx-runtime.js");
        }
        if (source === "react/jsx-dev-runtime") {
          return path.resolve(__dirname, "node_modules/react/jsx-dev-runtime.js");
        }
        if (source === "use-sync-external-store/shim") {
          return webReactEntry;
        }
        return null;
      },
    },
  ],
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: [
      { find: "@silan/ui/foundation/tokens.css", replacement: path.resolve(repoRoot, "packages/ui/src/foundation/tokens.css") },
      { find: "@silan/ui/foundation", replacement: path.resolve(repoRoot, "packages/ui/src/foundation/index.ts") },
      { find: "@silan/ui/brand", replacement: path.resolve(repoRoot, "packages/ui/src/brand/index.ts") },
      { find: "@silan/ui/components", replacement: path.resolve(repoRoot, "packages/ui/src/components/index.ts") },
      { find: "@silan/ui/ai", replacement: path.resolve(repoRoot, "packages/ui/src/ai/index.ts") },
      { find: "@silan/ui/patterns", replacement: path.resolve(repoRoot, "packages/ui/src/patterns/index.ts") },
      { find: "@silan/ui", replacement: path.resolve(repoRoot, "packages/ui/src/index.ts") },
      { find: /^lucide-react$/, replacement: path.resolve(uiNodeModules, "lucide-react/dist/esm/lucide-react.mjs") },
      { find: /^motion\/react-mini$/, replacement: path.resolve(uiNodeModules, "motion/dist/es/react-mini.mjs") },
    ],
  },
  test: {
    environment: "jsdom",
    include: ["tests/**/*.test.tsx"],
    globals: false,
    server: {
      deps: {
        inline: [/packages\/ui\//, /@base-ui/, /@silan\/ui/, /lucide-react/, /motion/, /floating-ui/],
      },
    },
  },
});
