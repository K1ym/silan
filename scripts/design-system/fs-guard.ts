import fs from "node:fs";
import path from "node:path";
import {
  LOGO_EXTENSIONS,
  UI_PACKAGE_LAYERS,
  isIgnoredEntry,
  isUiPackageLayer,
  toPosix,
  validateLogoFileIntegrity,
} from "./schema.ts";

export interface FrontendFileInventory {
  uiSourceFiles: string[];      // non-test runtime .ts/.tsx/.css under packages/ui/src/**
  webSourceFiles: string[];     // non-test runtime .ts/.tsx/.css under apps/web/src/**
  studioSourceFiles: string[];  // non-test runtime .ts/.tsx/.css under apps/ui-docs/src/**
  cssFiles: string[];           // all .css files across the 3 src trees
  scriptFiles: string[];        // all non-test .ts/.tsx files (excluding *.d.ts) across the 3 src trees
  testScriptFiles: string[];    // all .ts/.tsx files under */tests/** or colocated *.test.ts(x)
  declarationFiles: string[];   // all *.d.ts files under src/**
  exampleFiles: string[];       // all *.examples.tsx files under packages/ui/src and apps/ui-docs/src
}

const ALLOWED_SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".css"]);
const ALLOWED_TEST_EXTENSIONS = new Set([".ts", ".tsx"]);
const PARSABLE_SCRIPT_EXTENSIONS = new Set([".ts", ".tsx"]);
const TSCONFIG_FILE_RX = /^tsconfig(?:\.[A-Za-z0-9_-]+)?\.json$/;
const TEST_FILE_RX = /\.test\.tsx?$/;
const TEST_SPECIFIER_RX = /(?:^|\/)tests(?:\/|$)|\.test(?:\.[A-Za-z0-9]+)?$/;

const UI_PACKAGE_ROOT_ALLOWED_FILES = new Set([
  "package.json",
  "package-lock.json",
  "components.json",
  "THIRD_PARTY_NOTICES.md",
  "vite.config.ts",
  "vitest.config.ts",
  "README.md",
  "AGENTS.md",
]);

const WOFF2_MAGIC_HEX = "774f4632";

const APP_ROOT_ALLOWED_FILES = new Set([
  "package.json",
  "package-lock.json",
  "vite.config.ts",
  "vitest.config.ts",
  "index.html",
  "README.md",
  "AGENTS.md",
]);

function isAllowedRootFile(rootRel: "packages/ui" | "apps/web" | "apps/ui-docs", name: string): boolean {
  if (TSCONFIG_FILE_RX.test(name)) return true;
  if (rootRel === "packages/ui") return UI_PACKAGE_ROOT_ALLOWED_FILES.has(name);
  return APP_ROOT_ALLOWED_FILES.has(name);
}

export function isFrontendTestFile(rel: string): boolean {
  return (
    rel.startsWith("packages/ui/tests/") ||
    rel.startsWith("apps/web/tests/") ||
    rel.startsWith("apps/ui-docs/tests/") ||
    TEST_FILE_RX.test(rel)
  );
}

// Matches both full paths (foo.test.ts) and extensionless import targets (./evil.test, ../tests/leak)
export function isFrontendTestSpecifier(rel: string): boolean {
  return isFrontendTestFile(rel) || TEST_SPECIFIER_RX.test(rel);
}

export function scanFrontendRoots(
  rootDir: string,
  allowedLogoFiles: ReadonlySet<string>,
  errors: string[],
): FrontendFileInventory {
  const inventory: FrontendFileInventory = {
    uiSourceFiles: [],
    webSourceFiles: [],
    studioSourceFiles: [],
    cssFiles: [],
    scriptFiles: [],
    testScriptFiles: [],
    declarationFiles: [],
    exampleFiles: [],
  };

  const recordSourceFile = (rel: string, bucket: string[]): void => {
    const ext = path.posix.extname(rel).toLowerCase();
    if (!ALLOWED_SOURCE_EXTENSIONS.has(ext)) {
      errors.push(`Unauthorized file extension '${ext || "(none)"}' in frontend source tree: '${rel}' (allowed: .ts, .tsx, .css)`);
      return;
    }
    if (rel.endsWith(".d.ts")) {
      inventory.declarationFiles.push(rel);
      return;
    }
    if (TEST_FILE_RX.test(rel)) {
      inventory.testScriptFiles.push(rel);
      return;
    }
    bucket.push(rel);
    if (ext === ".css") inventory.cssFiles.push(rel);
    else if (PARSABLE_SCRIPT_EXTENSIONS.has(ext)) inventory.scriptFiles.push(rel);
    if (rel.endsWith(".examples.tsx")) inventory.exampleFiles.push(rel);
  };

  const recordTestFile = (rel: string): void => {
    const ext = path.posix.extname(rel).toLowerCase();
    if (!ALLOWED_TEST_EXTENSIONS.has(ext)) {
      errors.push(`Unauthorized file extension '${ext || "(none)"}' in frontend tests directory: '${rel}' (allowed: .ts, .tsx)`);
      return;
    }
    if (rel.endsWith(".d.ts")) {
      inventory.declarationFiles.push(rel);
      return;
    }
    inventory.testScriptFiles.push(rel);
  };

  const walkTree = (rootRel: "packages/ui" | "apps/web" | "apps/ui-docs", absDir: string): void => {
    for (const name of fs.readdirSync(absDir).sort()) {
      if (isIgnoredEntry(name)) continue;
      const full = path.join(absDir, name);
      const rel = toPosix(path.relative(rootDir, full));
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) {
        errors.push(`Unauthorized symlink in frontend root '${rootRel}': '${rel}'`);
        continue;
      }

      const subRel = rel.slice(rootRel.length + 1);
      const segs = subRel.split("/");

      if (st.isDirectory()) {
        if (rootRel === "packages/ui") {
          if (segs.length === 1 && segs[0] !== "logo" && segs[0] !== "src" && segs[0] !== "tests") {
            errors.push(`Unauthorized directory under packages/ui: '${rel}' (only 'logo/', 'src/<layer>/', and 'tests/' are allowed)`);
            continue;
          }
          if (segs[0] === "src" && segs.length === 2 && !isUiPackageLayer(segs[1]!) && segs[1] !== "lib") {
            errors.push(
              `Unauthorized layer directory '${segs[1]}' under packages/ui/src: '${rel}' (allowed layers: ${UI_PACKAGE_LAYERS.join(", ")}, lib)`,
            );
            continue;
          }
        } else if (rootRel === "apps/web") {
          if (segs.length === 1 && segs[0] !== "public" && segs[0] !== "src" && segs[0] !== "tests") {
            errors.push(`Unauthorized directory under apps/web: '${rel}' (only 'public/', 'src/', and 'tests/' are allowed)`);
            continue;
          }
        } else if (rootRel === "apps/ui-docs") {
          if (segs.length === 1 && segs[0] !== "public" && segs[0] !== "src" && segs[0] !== "tests") {
            errors.push(`Unauthorized directory under apps/ui-docs: '${rel}' (only 'public/', 'src/', and 'tests/' are allowed)`);
            continue;
          }
        }
        walkTree(rootRel, full);
        continue;
      }

      if (!st.isFile()) {
        errors.push(`Unauthorized non-regular entry in frontend root '${rootRel}': '${rel}'`);
        continue;
      }

      if (segs.length === 1) {
        if (!isAllowedRootFile(rootRel, segs[0]!)) {
          errors.push(`Unauthorized file at ${rootRel} root: '${rel}'`);
        }
        continue;
      }

      if (segs[0] === "tests") {
        recordTestFile(rel);
        continue;
      }

      if (rootRel === "packages/ui") {
        if (segs[0] === "logo") {
          if (!allowedLogoFiles.has(rel)) {
            errors.push(`Unauthorized non-registered file under packages/ui/logo: '${rel}'`);
          }
        } else if (segs[0] === "src") {
          if (segs.length === 2) {
            if (segs[1] === "index.ts" || segs[1]!.endsWith(".d.ts")) {
              recordSourceFile(rel, inventory.uiSourceFiles);
            } else {
              errors.push(`Unauthorized file directly under packages/ui/src: '${rel}' (place source under a canonical layer directory, index.ts, or *.d.ts)`);
            }
          } else if (segs[1] === "lib") {
            recordSourceFile(rel, inventory.uiSourceFiles);
          } else if (segs[1] === "foundation" && segs[2] === "fonts" && path.posix.extname(rel).toLowerCase() === ".woff2") {
            const head = fs.readFileSync(full).subarray(0, 4).toString("hex");
            if (head !== WOFF2_MAGIC_HEX) {
              errors.push(`Invalid WOFF2 binary signature for font asset: '${rel}'`);
            }
          } else if (!isUiPackageLayer(segs[1]!)) {
            errors.push(`Unauthorized layer path under packages/ui/src: '${rel}'`);
          } else {
            recordSourceFile(rel, inventory.uiSourceFiles);
          }
        } else {
          errors.push(`Unauthorized file under packages/ui: '${rel}'`);
        }
      } else if (rootRel === "apps/web") {
        if (segs[0] === "public") {
          if (!allowedLogoFiles.has(rel)) {
            errors.push(`Unauthorized non-registered file under apps/web/public: '${rel}'`);
          }
        } else if (segs[0] === "src") {
          recordSourceFile(rel, inventory.webSourceFiles);
        } else {
          errors.push(`Unauthorized file under apps/web: '${rel}'`);
        }
      } else if (rootRel === "apps/ui-docs") {
        if (segs[0] === "public") {
          const ext = path.posix.extname(rel).toLowerCase();
          if (!LOGO_EXTENSIONS.has(ext)) {
            errors.push(`Unauthorized static asset extension '${ext || "(none)"}' under apps/ui-docs/public: '${rel}' (allowed: .svg, .ico, .png)`);
          } else {
            validateLogoFileIntegrity(full, rel, errors);
          }
        } else if (segs[0] === "src") {
          recordSourceFile(rel, inventory.studioSourceFiles);
        } else {
          errors.push(`Unauthorized file under apps/ui-docs: '${rel}'`);
        }
      }
    }
  };

  for (const rootRel of ["packages/ui", "apps/web", "apps/ui-docs"] as const) {
    const abs = path.join(rootDir, rootRel);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(abs);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw err;
    }
    if (st.isSymbolicLink() || !st.isDirectory()) {
      errors.push(`Frontend root must be a real directory (not a symlink/file): '${rootRel}'`);
      continue;
    }
    walkTree(rootRel, abs);
  }

  inventory.uiSourceFiles.sort();
  inventory.webSourceFiles.sort();
  inventory.studioSourceFiles.sort();
  inventory.cssFiles.sort();
  inventory.scriptFiles.sort();
  inventory.testScriptFiles.sort();
  inventory.declarationFiles.sort();
  inventory.exampleFiles.sort();
  return inventory;
}
