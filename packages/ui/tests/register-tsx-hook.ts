import fs from "node:fs";
import module from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const uiSrcRoot = path.resolve(import.meta.dirname, "../src");

function resolveLocalFile(base: string): string | null {
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), path.join(base, "index.tsx")]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

const SUBPATH_MAP: Record<string, string> = {
  "@silan/ui": "index.ts",
  "@silan/ui/core": "core.ts",
  "@silan/ui/brand": "brand.ts",
  "@silan/ui/icons": "icons.ts",
  "@silan/ui/ai": "ai.ts",
  "@silan/ui/workspace": "workspace.ts",
  "@silan/ui/motion": "motion.ts",
};

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith(".css")) {
      return { url: `data:text/javascript,export default "";`, shortCircuit: true };
    }
    if (specifier in SUBPATH_MAP) {
      return { url: pathToFileURL(path.join(uiSrcRoot, SUBPATH_MAP[specifier]!)).href, shortCircuit: true };
    }
    if (specifier.startsWith(".") && context.parentURL?.startsWith("file:")) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      const found = resolveLocalFile(path.resolve(parentDir, specifier));
      if (found) return { url: pathToFileURL(found).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && (url.endsWith(".tsx") || (url.endsWith(".ts") && url.includes("/packages/ui/src/")))) {
      const filePath = fileURLToPath(url);
      const raw = fs.readFileSync(filePath, "utf8");
      const out = ts.transpileModule(raw, {
        fileName: filePath,
        compilerOptions: {
          jsx: ts.JsxEmit.ReactJSX,
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
        },
      });
      return { format: "module", source: out.outputText, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});
