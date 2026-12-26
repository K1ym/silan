import path from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

export default defineConfig({
  plugins: [tailwindcss(), react()],
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: {
      "@studio/ui-manifest": path.resolve(repoRoot, "docs/design/ui-manifest.json"),
      "@silan/ui/foundation/tailwind-theme.css": path.resolve(
        repoRoot,
        "packages/ui/src/foundation/tailwind-theme.css",
      ),
      "@silan/ui/foundation/tokens.css": path.resolve(
        repoRoot,
        "packages/ui/src/foundation/tokens.css",
      ),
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
    chunkSizeWarningLimit: 900,
    rolldownOptions: {
      onwarn(warning, defaultHandler) {
        if (warning.code === "MODULE_LEVEL_DIRECTIVE") return;
        defaultHandler(warning);
      },
      output: {
        codeSplitting: {
          groups: [
            { name: "react-vendor", test: /node_modules\/(react|react-dom|scheduler)\// },
            { name: "base-ui-vendor", test: /node_modules\/@base-ui\// },
            { name: "tiptap-vendor", test: /node_modules\/(@tiptap|prosemirror|orderedmap|rope-sequence|w3c-keyname|linkifyjs|@floating-ui)\// },
            { name: "streamdown-core", test: /node_modules\/(streamdown|@streamdown)\// },
            { name: "markdown-vendor", test: /node_modules\/(unified|remark-|rehype-|mdast-|hast-|unist-|micromark|marked|remend|vfile|property-information|comma-separated-tokens|space-separated-tokens|ccount|decode-named-character-reference)\// },
            { name: "lucide-vendor", test: /node_modules\/lucide-react\// },
            { name: "motion-vendor", test: /node_modules\/(motion|framer-motion)/ },
            { name: "tanstack-dnd-vendor", test: /node_modules\/(@tanstack|@dnd-kit|@diceui|@daypicker|react-day-picker|date-fns|react-resizable-panels)\// },
          ],
        },
      },
    },
  },
  server: {
    fs: {
      allow: [repoRoot],
    },
  },
});
