import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

const rootDir = import.meta.dirname;
const uiNodeModules = path.resolve(rootDir, "../../packages/ui/node_modules");

export default defineConfig({
  plugins: [react()],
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
      {
        find: /^@testing-library\/react$/,
        replacement: path.resolve(uiNodeModules, "@testing-library/react"),
      },
      {
        find: /^react$/,
        replacement: path.resolve(uiNodeModules, "react"),
      },
      {
        find: /^react\/jsx-runtime$/,
        replacement: path.resolve(uiNodeModules, "react/jsx-runtime"),
      },
      {
        find: /^react\/jsx-dev-runtime$/,
        replacement: path.resolve(uiNodeModules, "react/jsx-dev-runtime"),
      },
      {
        find: /^react-dom$/,
        replacement: path.resolve(uiNodeModules, "react-dom"),
      },
      {
        find: /^react-dom\/client$/,
        replacement: path.resolve(uiNodeModules, "react-dom/client"),
      },
    ],
    dedupe: ["react", "react-dom"],
  },
  test: {
    environment: "happy-dom",
    include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"],
  },
});
