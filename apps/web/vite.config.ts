import path from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");
const devDaemonTarget = process.env.SILAN_DEV_DAEMON_URL ?? "http://127.0.0.1:4799";

const SILAN_PWA_MANIFEST = JSON.stringify(
  {
    name: "Silan · 个人协同工作台",
    short_name: "Silan",
    description: "本机优先的个人协同与长期记忆工作台",
    lang: "zh-CN",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "any",
    background_color: "#FFFFFF",
    theme_color: "#1D689E",
    icons: [
      {
        src: "/favicon.svg",
        sizes: "any",
        type: "image/svg+xml",
        purpose: "any",
      },
      {
        src: "/apple-touch-icon.png",
        sizes: "180x180",
        type: "image/png",
        purpose: "any maskable",
      },
    ],
  },
  null,
  2,
);

function silanPwaManifestPlugin(): Plugin {
  return {
    name: "silan-pwa-manifest",
    configureServer(server) {
      server.middlewares.use("/manifest.webmanifest", (_req, res) => {
        res.statusCode = 200;
        res.setHeader("content-type", "application/manifest+json; charset=utf-8");
        res.setHeader("cache-control", "no-cache");
        res.end(SILAN_PWA_MANIFEST);
      });
    },
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "manifest.webmanifest",
        source: `${SILAN_PWA_MANIFEST}\n`,
      });
    },
  };
}

export default defineConfig({
  plugins: [tailwindcss(), react(), silanPwaManifestPlugin()],
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: {
      "@silan/ui/foundation/tailwind-theme.css": path.resolve(
        repoRoot,
        "packages/ui/src/foundation/tailwind-theme.css",
      ),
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
    chunkSizeWarningLimit: 900,
    rolldownOptions: {
      onwarn(warning, defaultHandler) {
        if (warning.code === "MODULE_LEVEL_DIRECTIVE") {
          return;
        }
        defaultHandler(warning);
      },
      output: {
        codeSplitting: {
          groups: [
            { name: "react-vendor", test: /node_modules\/(react|react-dom|scheduler)\// },
            { name: "base-ui-vendor", test: /node_modules\/@base-ui\// },
            {
              name: "tiptap-vendor",
              test: /node_modules\/(@tiptap|prosemirror|orderedmap|rope-sequence|w3c-keyname|linkifyjs|@floating-ui)\//,
            },
            { name: "streamdown-core", test: /node_modules\/(streamdown|@streamdown)\// },
            {
              name: "markdown-vendor",
              test: /node_modules\/(unified|remark-|rehype-|mdast-|hast-|unist-|micromark|marked|remend|vfile|property-information|comma-separated-tokens|space-separated-tokens|ccount|decode-named-character-reference)\//,
            },
            { name: "lucide-vendor", test: /node_modules\/lucide-react\// },
            { name: "motion-vendor", test: /node_modules\/(motion|framer-motion)/ },
            {
              name: "workspace-vendor",
              test: /node_modules\/(@tanstack|@dnd-kit|@diceui|@daypicker|react-day-picker|date-fns|react-resizable-panels|use-stick-to-bottom)\//,
            },
            { name: "zod-vendor", test: /node_modules\/zod\// },
            { name: "xyflow-canvas-vendor", test: /node_modules\/(@xyflow|d3-|zustand|classcat)\// },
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
