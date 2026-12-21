import fs from "node:fs";
import module from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const webRoot = path.resolve(import.meta.dirname, "..");
const webSrcRoot = path.join(webRoot, "src");
const uiSrcRoot = path.resolve(webRoot, "../../packages/ui/src");
const webAnchorUrl = pathToFileURL(path.join(webRoot, "package.json")).href;

function resolveLocalFile(base: string): string | null {
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), path.join(base, "index.tsx")]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

const UI_SUBPATHS: Record<string, string> = {
  "@silan/ui": "index.ts",
  "@silan/ui/core": "core.ts",
  "@silan/ui/brand": "brand.ts",
  "@silan/ui/icons": "icons.ts",
  "@silan/ui/ai": "ai.ts",
  "@silan/ui/workspace": "workspace.ts",
  "@silan/ui/motion": "motion.ts",
};

const REANCHOR_BARE_PREFIXES = [
  "react",
  "react-dom",
  "motion",
  "@base-ui/",
  "@daypicker/",
  "@phosphor-icons/",
  "@floating-ui/",
  "class-variance-authority",
  "clsx",
  "tailwind-merge",
  "uqr",
  "diff",
  "cmdk",
  "date-fns",
  "sonner",
  "streamdown",
  "@streamdown/",
  "shiki",
  "react-resizable-panels",
  "use-stick-to-bottom",
];

function shouldReanchorToWeb(spec: string): boolean {
  return REANCHOR_BARE_PREFIXES.some((p) => (p.endsWith("/") ? spec.startsWith(p) : spec === p || spec.startsWith(`${p}/`)));
}

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith(".css")) {
      return { url: `data:text/javascript,export default "";`, shortCircuit: true };
    }
    if (specifier in UI_SUBPATHS) {
      return { url: pathToFileURL(path.join(uiSrcRoot, UI_SUBPATHS[specifier]!)).href, shortCircuit: true };
    }
    if (specifier.startsWith("@/")) {
      const found = resolveLocalFile(path.join(webSrcRoot, specifier.slice(2)));
      if (found) return { url: pathToFileURL(found).href, shortCircuit: true };
    }
    if (specifier.startsWith(".") && context.parentURL?.startsWith("file:")) {
      const parentFile = fileURLToPath(context.parentURL);
      if (parentFile.startsWith(uiSrcRoot) || parentFile.startsWith(webSrcRoot)) {
        const found = resolveLocalFile(path.resolve(path.dirname(parentFile), specifier));
        if (found) return { url: pathToFileURL(found).href, shortCircuit: true };
      }
    }
    if (context.parentURL?.startsWith("file:") && fileURLToPath(context.parentURL).startsWith(uiSrcRoot) && shouldReanchorToWeb(specifier)) {
      return nextResolve(specifier, { ...context, parentURL: webAnchorUrl });
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith("file:")) {
      const filePath = fileURLToPath(url);
      if (filePath.endsWith(".tsx") || (filePath.endsWith(".ts") && filePath.startsWith(uiSrcRoot))) {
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
    }
    return nextLoad(url, context);
  },
});
