import fs from "node:fs";
import path from "node:path";
import { parseSync, type ParseResult, type Program } from "oxc-parser";
import { isFrontendTestFile } from "./fs-guard.ts";
import {
  type LayerName, type UiComponentExample, type UiComponentProp, type UiPackageLayer,
  isPlainObject, isUiPackageLayer, toPosix,
} from "./schema.ts";

export type AstNode = Record<string, unknown>;
export interface ParsedFileCacheEntry { src: string; parsed: ParseResult; }
export interface ResolvedExport { exportName: string; sourceFile: string; localExportName: string; }

export interface ExtractedSpecifier {
  specifier: string;
  line: number;
  kind: "static-import" | "re-export" | "dynamic-import" | "require" | "ts-import-type" | "ts-import-equals" | "import-meta-glob";
}

const FORBIDDEN_IO_GLOBALS = new Set([
  "fetch", "WebSocket", "EventSource", "XMLHttpRequest", "localStorage",
  "sessionStorage", "indexedDB", "caches", "eval", "Function",
]);

const GLOBAL_OBJECT_HANDLES = new Set(["window", "globalThis", "self", "top", "parent", "frames"]);
const SENSITIVE_HOST_HANDLES = new Set(["document", "navigator"]);

// Minimal side-effect-free UI/DOM member allowlist on `window` inside pure UI and Studio files.
const SAFE_WINDOW_UI_MEMBERS = new Set([
  "matchMedia", "requestAnimationFrame", "cancelAnimationFrame", "getComputedStyle",
  "devicePixelRatio", "innerWidth", "innerHeight", "addEventListener", "removeEventListener",
  "setTimeout", "clearTimeout", "ResizeObserver", "IntersectionObserver", "MutationObserver",
  "getSelection", "scrollTo", "scrollBy",
]);

const SAFE_TYPEOF_UI_HANDLES = new Set(["window", "document", "navigator"]);

const FORBIDDEN_DOCUMENT_MEMBERS = new Set(["cookie", "defaultView"]);
const FORBIDDEN_NAVIGATOR_MEMBERS = new Set(["sendBeacon"]);

export function getLineNumber(src: string, offset: number): number {
  let line = 1;
  const limit = Math.min(offset, src.length);
  for (let i = 0; i < limit; i++) {
    if (src.charCodeAt(i) === 10) line++;
  }
  return line;
}

export function getPropertyKeyName(keyNode: unknown): string | null {
  const unwrapped = unwrapTsExpr(keyNode);
  if (!unwrapped) return null;
  if (unwrapped.type === "Identifier" && typeof unwrapped.name === "string") return unwrapped.name;
  if (unwrapped.type === "Literal" && typeof unwrapped.value === "string") return unwrapped.value;
  return extractStaticStringLiteral(unwrapped);
}

export function unwrapTsExpr(node: unknown): AstNode | null {
  let cur: unknown = node;
  while (isPlainObject(cur)) {
    const t = cur.type;
    if (
      t === "TSAsExpression" ||
      t === "TSSatisfiesExpression" ||
      t === "ParenthesizedExpression" ||
      t === "TSNonNullExpression" ||
      t === "TSTypeAssertion"
    ) {
      cur = cur.expression;
      continue;
    }
    return cur;
  }
  return null;
}

export function extractStaticStringLiteral(node: unknown): string | null {
  const unwrapped = unwrapTsExpr(node);
  if (!unwrapped) return null;
  if (unwrapped.type === "Literal" && typeof unwrapped.value === "string") return unwrapped.value;
  if (unwrapped.type === "TSLiteralType") return extractStaticStringLiteral(unwrapped.literal);
  if (
    unwrapped.type === "TemplateLiteral" &&
    Array.isArray(unwrapped.expressions) &&
    unwrapped.expressions.length === 0 &&
    Array.isArray(unwrapped.quasis) &&
    unwrapped.quasis.length === 1 &&
    isPlainObject(unwrapped.quasis[0]) &&
    isPlainObject(unwrapped.quasis[0].value) &&
    typeof unwrapped.quasis[0].value.cooked === "string"
  ) {
    return unwrapped.quasis[0].value.cooked;
  }
  return null;
}

export function parseScriptFile(
  absPath: string,
  relPath: string,
  errors: string[],
): ParsedFileCacheEntry | null {
  const src = fs.readFileSync(absPath, "utf8");
  const ext = path.extname(absPath).toLowerCase();
  const lang = ext === ".tsx" ? "tsx" : "ts";
  const parsed = parseSync(relPath, src, { lang, astType: "ts", sourceType: "module" });
  if (parsed.errors.length > 0) {
    for (const err of parsed.errors) errors.push(`Syntax error in ${relPath}: ${err.message}`);
    return null;
  }
  return { src, parsed };
}

export function getParsedCached(
  rootDir: string,
  relPath: string,
  cache: Map<string, ParsedFileCacheEntry | null>,
  errors: string[],
): ParsedFileCacheEntry | null {
  if (cache.has(relPath)) return cache.get(relPath) ?? null;
  const abs = path.join(rootDir, relPath);
  if (!fs.existsSync(abs)) {
    cache.set(relPath, null);
    return null;
  }
  const res = parseScriptFile(abs, relPath, errors);
  cache.set(relPath, res);
  return res;
}

export function resolveRelativeTsFile(rootDir: string, fromRel: string, spec: string): string | null {
  if (!spec.startsWith(".")) return null;
  const fromAbsDir = path.dirname(path.join(rootDir, fromRel));
  const rawTarget = path.resolve(fromAbsDir, spec);
  const candidates = path.extname(rawTarget)
    ? [rawTarget]
    : [`${rawTarget}.tsx`, `${rawTarget}.ts`, path.join(rawTarget, "index.tsx"), path.join(rawTarget, "index.ts")];
  const realRoot = fs.realpathSync(rootDir);
  for (const cand of candidates) {
    try {
      const st = fs.lstatSync(cand);
      if (st.isSymbolicLink() || !st.isFile()) continue;
      if (!fs.realpathSync(cand).startsWith(`${realRoot}${path.sep}`)) continue;
      return toPosix(path.relative(rootDir, cand));
    } catch {
      continue;
    }
  }
  return null;
}

export function walkAst(
  node: unknown,
  parent: AstNode | null,
  parentKey: string | null,
  visit: (n: AstNode, p: AstNode | null, key: string | null) => boolean | void,
): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) walkAst(item, parent, parentKey, visit);
    return;
  }
  const rec = node as AstNode;
  if (typeof rec.type !== "string") return;
  if (visit(rec, parent, parentKey) === false) return;
  for (const [k, v] of Object.entries(rec)) {
    if (k === "type" || k === "start" || k === "end" || k === "loc" || k === "range") continue;
    if (v && typeof v === "object") walkAst(v, rec, k, visit);
  }
}

// ── R2-B1, R2-B2 & m1: Recursive layer-barrel ownership + packages/ui/src/index.ts guard ──

export interface CollectExportsOptions {
  enforceLayerOwnership?: {
    layer: UiPackageLayer;
    barrelRel: string;
  };
}

export function collectRuntimeExports(
  rootDir: string,
  relPath: string,
  cache: Map<string, ParsedFileCacheEntry | null>,
  errors: string[],
  options: CollectExportsOptions = {},
  visited: Set<string> = new Set(),
): Map<string, ResolvedExport> {
  const result = new Map<string, ResolvedExport>();
  if (visited.has(relPath)) return result;
  visited.add(relPath);

  const entry = getParsedCached(rootDir, relPath, cache, errors);
  if (!entry) return result;

  const ownership = options.enforceLayerOwnership;
  const layerPrefix = ownership ? `packages/ui/src/${ownership.layer}/` : null;

  for (const exp of entry.parsed.module.staticExports) {
    for (const item of exp.entries) {
      if (item.isType) continue;
      const modReq = item.moduleRequest?.value ?? null;

      if (item.exportName.kind === "Default") {
        if (ownership && relPath === ownership.barrelRel) {
          errors.push(
            `Public layer barrel '${ownership.barrelRel}' forbids 'export default' (use explicit named exports owned by layer '${ownership.layer}')`,
          );
        }
        continue;
      }

      if (modReq === null) {
        if (item.exportName.kind === "Name" && item.exportName.name) {
          const localName =
            item.localName.kind === "Name" && item.localName.name ? item.localName.name : item.exportName.name;
          result.set(item.exportName.name, {
            exportName: item.exportName.name,
            sourceFile: relPath,
            localExportName: localName,
          });
        }
        continue;
      }

      // R2-B1: Reject non-relative re-exports both directly in barrel AND transitively inside re-exported files
      if (!modReq.startsWith(".")) {
        if (ownership) {
          errors.push(
            `Public layer barrel '${ownership.barrelRel}' cannot re-export external module '${modReq}' (via '${relPath}'; exports must originate inside '${layerPrefix}')`,
          );
        }
        continue;
      }

      const targetRel = resolveRelativeTsFile(rootDir, relPath, modReq);
      if (!targetRel) {
        errors.push(`Unresolved re-export target '${modReq}' in '${relPath}'`);
        continue;
      }

      // R2-B2: Non-test barrel cannot export test files
      if (ownership && isFrontendTestFile(targetRel)) {
        errors.push(`Public layer barrel '${ownership.barrelRel}' cannot re-export test file '${targetRel}' (via '${relPath}')`);
        continue;
      }

      // R2-B1: Forbid `export * as Ns from "..."` in layer barrels & transitive barrel chains (blocks stealth/cross-layer namespaces)
      if (item.importName.kind === "All") {
        const nsName = item.exportName.name ?? "*";
        if (ownership) {
          errors.push(
            `Public layer barrel '${ownership.barrelRel}' forbids namespace re-export 'export * as ${nsName} from "${modReq}"' (via '${relPath}'; use explicit named exports owned by layer '${ownership.layer}')`,
          );
        }
        continue;
      }

      if (ownership && layerPrefix && !targetRel.startsWith(layerPrefix)) {
        errors.push(
          `Public layer barrel '${ownership.barrelRel}' cannot forward exports from outside layer '${ownership.layer}' ('${targetRel}' via '${relPath}')`,
        );
        continue;
      }

      // R2-B1: Pass `options` recursively so two-hop non-relative/cross-layer smuggling is always caught!
      const subExports = collectRuntimeExports(rootDir, targetRel, cache, errors, options, new Set(visited));

      if (item.importName.kind === "AllButDefault") {
        for (const [subName, subResolved] of subExports) {
          if (ownership && layerPrefix && !subResolved.sourceFile.startsWith(layerPrefix)) {
            errors.push(
              `Public layer barrel '${ownership.barrelRel}' cannot transitively re-export '${subName}' originating outside layer '${ownership.layer}' ('${subResolved.sourceFile}')`,
            );
            continue;
          }
          result.set(subName, subResolved);
        }
      } else if (
        item.importName.kind === "Name" &&
        item.importName.name &&
        item.exportName.kind === "Name" &&
        item.exportName.name
      ) {
        const resolved = subExports.get(item.importName.name);
        if (!resolved) {
          errors.push(`Broken or type-only re-export '${item.importName.name}' from '${modReq}' in '${relPath}'`);
          continue;
        }
        if (ownership && layerPrefix && !resolved.sourceFile.startsWith(layerPrefix)) {
          errors.push(
            `Public layer barrel '${ownership.barrelRel}' cannot transitively re-export '${item.exportName.name}' originating outside layer '${ownership.layer}' ('${resolved.sourceFile}')`,
          );
          continue;
        }
        result.set(item.exportName.name, {
          exportName: item.exportName.name,
          sourceFile: resolved.sourceFile,
          localExportName: resolved.localExportName,
        });
      }
    }
  }

  return result;
}

// R2-B1: Enforce packages/ui/src/index.ts as a pure public-layer barrel re-exporter only
export function validateUiRootBarrel(
  rootDir: string,
  relPath: string,
  appAllowedLayers: readonly LayerName[],
  cache: Map<string, ParsedFileCacheEntry | null>,
  errors: string[],
): void {
  const entry = getParsedCached(rootDir, relPath, cache, errors);
  if (!entry) return;
  const { src, parsed } = entry;

  for (const stmt of parsed.program.body as unknown[]) {
    if (!isPlainObject(stmt)) continue;
    const line = typeof stmt.start === "number" ? getLineNumber(src, stmt.start) : 1;

    if (stmt.type === "ExportDefaultDeclaration") {
      errors.push(`${relPath}:${line} root barrel '@silan/ui' forbids 'export default'`);
      continue;
    }
    if (stmt.type !== "ExportNamedDeclaration" && stmt.type !== "ExportAllDeclaration") {
      errors.push(
        `${relPath}:${line} root barrel '@silan/ui' may only contain pure public-layer re-exports (forbidden statement '${String(stmt.type)}')`,
      );
      continue;
    }
    if (stmt.type === "ExportNamedDeclaration" && stmt.declaration) {
      errors.push(`${relPath}:${line} root barrel '@silan/ui' cannot define local declarations (re-export from public layer barrels only)`);
      continue;
    }
    if (stmt.type === "ExportAllDeclaration" && stmt.exported) {
      errors.push(`${relPath}:${line} root barrel '@silan/ui' forbids namespace re-export 'export * as ...'`);
      continue;
    }

    const modSpec = extractStaticStringLiteral(stmt.source);
    if (!modSpec) {
      errors.push(`${relPath}:${line} root barrel '@silan/ui' export must re-export from a public layer barrel ('./<layer>/index.ts')`);
      continue;
    }
    if (!modSpec.startsWith(".")) {
      errors.push(`${relPath}:${line} root barrel '@silan/ui' cannot re-export external module '${modSpec}'`);
      continue;
    }

    const resolvedTarget = resolveRelativeTsFile(rootDir, relPath, modSpec);
    if (!resolvedTarget) {
      errors.push(`${relPath}:${line} root barrel '@silan/ui' unresolved re-export target '${modSpec}'`);
      continue;
    }

    const match = /^packages\/ui\/src\/([^/]+)\/(index\.tsx?)$/.exec(resolvedTarget);
    const layer = match?.[1] ?? "";
    if (!match || !isUiPackageLayer(layer)) {
      errors.push(
        `${relPath}:${line} root barrel '@silan/ui' may only re-export public layer barrels ('packages/ui/src/<layer>/index.ts'), not '${resolvedTarget}'`,
      );
      continue;
    }
    if (!appAllowedLayers.includes(layer)) {
      errors.push(
        `${relPath}:${line} root barrel '@silan/ui' cannot re-export layer '${layer}' via '${modSpec}' (would bypass application -> ${layer} restriction)`,
      );
    }
  }
}

// ── Props / Slots extraction & deterministic example discovery ──

function extractPropsFromTypeLiteral(typeNode: AstNode, src: string): UiComponentProp[] {
  const members = Array.isArray(typeNode.members) ? typeNode.members : Array.isArray(typeNode.body) ? typeNode.body : [];
  const props: UiComponentProp[] = [];
  for (const m of members) {
    if (!isPlainObject(m) || m.type !== "TSPropertySignature") continue;
    const propName = getPropertyKeyName(m.key);
    if (!propName) continue;
    let typeText = "unknown";
    if (isPlainObject(m.typeAnnotation) && isPlainObject(m.typeAnnotation.typeAnnotation)) {
      const ta = m.typeAnnotation.typeAnnotation;
      if (typeof ta.start === "number" && typeof ta.end === "number") {
        typeText = src.slice(ta.start, ta.end).replace(/\s+/g, " ").trim();
      }
    }
    props.push({ name: propName, type: typeText, required: !Boolean(m.optional) });
  }
  return props.sort((a, b) => a.name.localeCompare(b.name));
}

function collectNamedTypeDefs(program: Program): Map<string, AstNode> {
  const defs = new Map<string, AstNode>();
  const register = (stmt: unknown): void => {
    if (!isPlainObject(stmt)) return;
    if (stmt.type === "ExportNamedDeclaration" && stmt.declaration) return register(stmt.declaration);
    if (stmt.type === "TSInterfaceDeclaration" && isPlainObject(stmt.id) && typeof stmt.id.name === "string" && isPlainObject(stmt.body)) {
      defs.set(stmt.id.name, stmt.body);
    } else if (stmt.type === "TSTypeAliasDeclaration" && isPlainObject(stmt.id) && typeof stmt.id.name === "string" && isPlainObject(stmt.typeAnnotation)) {
      defs.set(stmt.id.name, stmt.typeAnnotation);
    }
  };
  for (const stmt of program.body) register(stmt);
  return defs;
}

function resolvePropsTypeNode(typeNode: unknown, typeDefs: Map<string, AstNode>, src: string, seen: Set<string> = new Set()): UiComponentProp[] {
  if (!isPlainObject(typeNode)) return [];
  if (typeNode.type === "TSTypeLiteral" || typeNode.type === "TSInterfaceBody") return extractPropsFromTypeLiteral(typeNode, src);
  if (typeNode.type === "TSTypeReference" && isPlainObject(typeNode.typeName) && typeNode.typeName.type === "Identifier" && typeof typeNode.typeName.name === "string") {
    const name = typeNode.typeName.name;
    if (seen.has(name)) return [];
    seen.add(name);
    const def = typeDefs.get(name);
    if (def) return resolvePropsTypeNode(def, typeDefs, src, seen);
  }
  if (typeNode.type === "TSIntersectionType" && Array.isArray(typeNode.types)) {
    const merged = new Map<string, UiComponentProp>();
    for (const part of typeNode.types) {
      for (const p of resolvePropsTypeNode(part, typeDefs, src, new Set(seen))) merged.set(p.name, p);
    }
    return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name));
  }
  return [];
}

export function extractPropsAndSlots(
  entry: ParsedFileCacheEntry,
  localExportName: string,
  publicExportName: string = localExportName,
): { props: UiComponentProp[]; slots: string[] } {
  const { src, parsed } = entry;
  const typeDefs = collectNamedTypeDefs(parsed.program);
  const findParamType = (fn: AstNode): unknown => {
    const first = Array.isArray(fn.params) ? fn.params[0] : null;
    return isPlainObject(first) && isPlainObject(first.typeAnnotation) && isPlainObject(first.typeAnnotation.typeAnnotation)
      ? first.typeAnnotation.typeAnnotation
      : null;
  };

  let propsTypeNode: unknown = null;
  for (const stmt of parsed.program.body as unknown[]) {
    if (!isPlainObject(stmt)) continue;
    const decl = stmt.type === "ExportNamedDeclaration" ? stmt.declaration : stmt;
    if (!isPlainObject(decl)) continue;
    if (decl.type === "FunctionDeclaration" && isPlainObject(decl.id) && decl.id.name === localExportName) {
      propsTypeNode = findParamType(decl);
      break;
    }
    if (decl.type === "VariableDeclaration" && Array.isArray(decl.declarations)) {
      for (const d of decl.declarations) {
        if (!isPlainObject(d) || !isPlainObject(d.id) || d.id.name !== localExportName) continue;
        if (isPlainObject(d.id.typeAnnotation) && isPlainObject(d.id.typeAnnotation.typeAnnotation)) {
          const ta = d.id.typeAnnotation.typeAnnotation;
          if (ta.type === "TSTypeReference" && isPlainObject(ta.typeArguments) && Array.isArray(ta.typeArguments.params) && ta.typeArguments.params[0]) {
            propsTypeNode = ta.typeArguments.params[0];
            break;
          }
        }
        const init = unwrapTsExpr(d.init);
        if (init && (init.type === "ArrowFunctionExpression" || init.type === "FunctionExpression")) {
          propsTypeNode = findParamType(init);
          break;
        }
      }
      if (propsTypeNode) break;
    }
  }

  if (!propsTypeNode) propsTypeNode = typeDefs.get(`${localExportName}Props`) ?? typeDefs.get(`${publicExportName}Props`) ?? null;
  const props = resolvePropsTypeNode(propsTypeNode, typeDefs, src);
  const slots = props
    .filter((p) => p.name === "children" || p.name === "render" || /Slot$/i.test(p.name) || /\b(?:ReactNode|ReactElement|JSX\.Element)\b/.test(p.type))
    .map((p) => p.name)
    .sort();
  return { props, slots };
}

export function findExampleFilesForComponent(rootDir: string, layer: UiPackageLayer, name: string, entryRel: string): string[] {
  const entryDir = path.posix.dirname(entryRel);
  const entryBase = path.posix.basename(entryRel, path.posix.extname(entryRel));
  const candidates = new Set<string>([
    `${entryDir}/${name}.examples.tsx`,
    `${entryDir}/${entryBase}.examples.tsx`,
    `packages/ui/src/${layer}/examples/${name}.examples.tsx`,
    `apps/ui-docs/src/examples/${layer}/${name}.examples.tsx`,
    `apps/ui-docs/src/examples/${name}.examples.tsx`,
  ]);
  const realRoot = fs.realpathSync(rootDir);
  const found: string[] = [];
  for (const rel of [...candidates].sort()) {
    const abs = path.join(rootDir, rel);
    try {
      const st = fs.lstatSync(abs);
      if (st.isSymbolicLink() || !st.isFile()) continue;
      if (!fs.realpathSync(abs).startsWith(`${realRoot}${path.sep}`)) continue;
      found.push(rel);
    } catch {
      continue;
    }
  }
  return found;
}

export function extractExamplesFromFiles(
  rootDir: string,
  exampleRelFiles: string[],
  cache: Map<string, ParsedFileCacheEntry | null>,
  errors: string[],
): UiComponentExample[] {
  const examples: UiComponentExample[] = [];
  for (const rel of exampleRelFiles) {
    const exportsMap = collectRuntimeExports(rootDir, rel, cache, errors);
    for (const exportName of [...exportsMap.keys()].sort()) {
      examples.push({ name: exportName, file: rel, exportName });
    }
  }
  return examples;
}

// ── R2-M3: Specifier extraction (static, re-export, dynamic import, require, TSImportType, TSImportEquals, import.meta.glob) ──

function isImportMetaGlobCall(calleeNode: unknown): boolean {
  const callee = unwrapTsExpr(calleeNode);
  if (!callee || callee.type !== "MemberExpression") return false;
  const obj = unwrapTsExpr(callee.object);
  if (!obj || obj.type !== "MetaProperty") return false;
  if (!isPlainObject(obj.meta) || obj.meta.name !== "import" || !isPlainObject(obj.property) || obj.property.name !== "meta") {
    return false;
  }
  const propName = Boolean(callee.computed)
    ? extractStaticStringLiteral(callee.property)
    : isPlainObject(callee.property) && callee.property.type === "Identifier"
      ? callee.property.name
      : null;
  return propName === "glob";
}

export function extractAllSpecifiers(entry: ParsedFileCacheEntry, relPath: string, errors: string[]): ExtractedSpecifier[] {
  const { src, parsed } = entry;
  const out: ExtractedSpecifier[] = [];

  for (const imp of parsed.module.staticImports) {
    out.push({ specifier: imp.moduleRequest.value, line: getLineNumber(src, imp.start), kind: "static-import" });
  }

  const seenReExportStarts = new Set<number>();
  for (const exp of parsed.module.staticExports) {
    for (const item of exp.entries) {
      if (item.moduleRequest && !seenReExportStarts.has(item.moduleRequest.start)) {
        seenReExportStarts.add(item.moduleRequest.start);
        out.push({ specifier: item.moduleRequest.value, line: getLineNumber(src, exp.start), kind: "re-export" });
      }
    }
  }

  walkAst(parsed.program, null, null, (node) => {
    const line = typeof node.start === "number" ? getLineNumber(src, node.start) : 1;

    if (node.type === "TSImportType") {
      const lit = extractStaticStringLiteral(node.source);
      if (lit !== null) out.push({ specifier: lit, line, kind: "ts-import-type" });
      return;
    }

    if (node.type === "TSImportEqualsDeclaration" && isPlainObject(node.moduleReference) && node.moduleReference.type === "TSExternalModuleReference") {
      const lit = extractStaticStringLiteral(node.moduleReference.expression);
      if (lit !== null) out.push({ specifier: lit, line, kind: "ts-import-equals" });
      else errors.push(`${relPath}:${line} uses non-literal import = require(), which cannot be statically verified`);
      return;
    }

    if (node.type === "ImportExpression") {
      const lit = extractStaticStringLiteral(node.source);
      if (lit !== null) out.push({ specifier: lit, line, kind: "dynamic-import" });
      else errors.push(`${relPath}:${line} uses non-literal dynamic import(), which cannot be statically verified against layer boundaries`);
      return;
    }

    if (node.type === "CallExpression" && Array.isArray(node.arguments) && node.arguments.length >= 1) {
      const callee = unwrapTsExpr(node.callee);
      if (callee && callee.type === "Identifier" && callee.name === "require") {
        const lit = extractStaticStringLiteral(node.arguments[0]);
        if (lit !== null) out.push({ specifier: lit, line, kind: "require" });
        else errors.push(`${relPath}:${line} uses non-literal require(), which cannot be statically verified against layer boundaries`);
        return;
      }

      if (isImportMetaGlobCall(node.callee)) {
        const firstArg = unwrapTsExpr(node.arguments[0]);
        const single = extractStaticStringLiteral(firstArg);
        if (single !== null) {
          out.push({ specifier: single, line, kind: "import-meta-glob" });
        } else if (firstArg && firstArg.type === "ArrayExpression" && Array.isArray(firstArg.elements)) {
          let allStatic = firstArg.elements.length > 0;
          for (const el of firstArg.elements) {
            const lit = extractStaticStringLiteral(el);
            if (lit !== null) out.push({ specifier: lit, line, kind: "import-meta-glob" });
            else allStatic = false;
          }
          if (!allStatic) {
            errors.push(`${relPath}:${line} uses non-literal import.meta.glob() pattern, which cannot be statically verified`);
          }
        } else {
          errors.push(`${relPath}:${line} uses non-literal import.meta.glob() pattern, which cannot be statically verified`);
        }
      }
    }
  });

  return out;
}

// ── R2-M3 & R2-m1: Scope-aware runtime I/O, host-handle, eval/Function scanner ──

function isTypeOnlyAstNode(type: string): boolean {
  return (
    type.startsWith("TS") &&
    type !== "TSAsExpression" &&
    type !== "TSSatisfiesExpression" &&
    type !== "TSNonNullExpression" &&
    type !== "TSTypeAssertion"
  );
}

function collectPatternNames(node: unknown, out: Set<string>): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) collectPatternNames(item, out);
    return;
  }
  const rec = node as AstNode;
  if (rec.type === "Identifier" && typeof rec.name === "string") out.add(rec.name);
  else if (rec.type === "ObjectPattern" && Array.isArray(rec.properties)) {
    for (const prop of rec.properties) {
      if (!isPlainObject(prop)) continue;
      collectPatternNames(prop.type === "RestElement" ? prop.argument : prop.value, out);
    }
  } else if (rec.type === "ArrayPattern" && Array.isArray(rec.elements)) {
    for (const el of rec.elements) collectPatternNames(el, out);
  } else if (rec.type === "RestElement") collectPatternNames(rec.argument, out);
  else if (rec.type === "AssignmentPattern") collectPatternNames(rec.left, out);
}

export function scanForbiddenRuntimeIo(
  entry: ParsedFileCacheEntry,
  relPath: string,
  contextLabel: string,
  allowSafeWindowUi: boolean,
  errors: string[],
): void {
  const { src, parsed } = entry;

  const visitPattern = (node: unknown, shadowed: ReadonlySet<string>): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) visitPattern(item, shadowed);
      return;
    }
    const rec = node as AstNode;
    if (rec.type === "ObjectPattern" && Array.isArray(rec.properties)) {
      for (const prop of rec.properties) {
        if (!isPlainObject(prop)) continue;
        if (prop.type === "RestElement") visitPattern(prop.argument, shadowed);
        else if (prop.type === "Property") {
          if (Boolean(prop.computed)) visitExpr(prop.key, shadowed);
          visitPattern(prop.value, shadowed);
        }
      }
    } else if (rec.type === "ArrayPattern" && Array.isArray(rec.elements)) {
      for (const el of rec.elements) visitPattern(el, shadowed);
    } else if (rec.type === "RestElement") visitPattern(rec.argument, shadowed);
    else if (rec.type === "AssignmentPattern") {
      visitPattern(rec.left, shadowed);
      visitExpr(rec.right, shadowed);
    }
  };

  const checkDestructuredHandle = (pattern: unknown, handleName: string, line: number): void => {
    if (!isPlainObject(pattern) || pattern.type !== "ObjectPattern" || !Array.isArray(pattern.properties)) return;
    for (const prop of pattern.properties) {
      if (!isPlainObject(prop) || prop.type !== "Property") continue;
      const keyName = getPropertyKeyName(prop.key);
      if (!keyName) continue;
      if (GLOBAL_OBJECT_HANDLES.has(handleName) && FORBIDDEN_IO_GLOBALS.has(keyName)) {
        errors.push(`${relPath}:${line} (${contextLabel}) forbids destructuring network/storage I/O '${handleName}.${keyName}'`);
      } else if (handleName === "document" && FORBIDDEN_DOCUMENT_MEMBERS.has(keyName)) {
        errors.push(`${relPath}:${line} (${contextLabel}) forbids destructuring sensitive member 'document.${keyName}'`);
      } else if (handleName === "navigator" && FORBIDDEN_NAVIGATOR_MEMBERS.has(keyName)) {
        errors.push(`${relPath}:${line} (${contextLabel}) forbids destructuring sensitive member 'navigator.${keyName}'`);
      }
    }
  };

  const visitStmtList = (stmts: unknown[], outerShadowed: ReadonlySet<string>): void => {
    const scope = new Set<string>(outerShadowed);
    // Hoist local function declarations
    for (const s of stmts) {
      if (!isPlainObject(s)) continue;
      const decl = s.type === "ExportNamedDeclaration" ? s.declaration : s;
      if (isPlainObject(decl) && decl.type === "FunctionDeclaration" && isPlainObject(decl.id) && typeof decl.id.name === "string") {
        scope.add(decl.id.name);
      }
    }
    for (const s of stmts) {
      if (!isPlainObject(s)) continue;
      const decl = s.type === "ExportNamedDeclaration" ? s.declaration : s;
      if (isPlainObject(decl) && decl.type === "VariableDeclaration" && Array.isArray(decl.declarations)) {
        for (const d of decl.declarations) {
          if (!isPlainObject(d)) continue;
          const line = typeof d.start === "number" ? getLineNumber(src, d.start) : 1;
          const unwrappedInit = unwrapTsExpr(d.init);
          const initId = unwrappedInit && unwrappedInit.type === "Identifier" && typeof unwrappedInit.name === "string" ? unwrappedInit.name : null;
          const initIsForbiddenHandle = Boolean(
            initId && !scope.has(initId) && (GLOBAL_OBJECT_HANDLES.has(initId) || SENSITIVE_HOST_HANDLES.has(initId)),
          );
          if (initIsForbiddenHandle && initId) {
            checkDestructuredHandle(d.id, initId, line);
          }
          visitPattern(d.id, scope);
          const errsBefore = errors.length;
          visitExpr(d.init, scope);
          // R2-m1 & R3-M1: Shadow all safe local variable bindings (incl. `{ top, left } = el.getBoundingClientRect()`, `parent = el.parentElement`, `fetch = onPress`)
          if (!initIsForbiddenHandle && errors.length === errsBefore) {
            const bound = new Set<string>();
            collectPatternNames(d.id, bound);
            for (const name of bound) scope.add(name);
          }
        }
        continue;
      }
      visitExpr(s, scope);
    }
  };

  const visitExpr = (node: unknown, shadowed: ReadonlySet<string>): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) visitExpr(item, shadowed);
      return;
    }
    const rec = node as AstNode;
    const type = typeof rec.type === "string" ? rec.type : "";
    if (!type || isTypeOnlyAstNode(type)) return;
    const line = typeof rec.start === "number" ? getLineNumber(src, rec.start) : 1;

    if (type === "ImportDeclaration" || type === "ExportAllDeclaration" || type === "JSXClosingElement") return;
    if (type === "Program" && Array.isArray(rec.body)) return visitStmtList(rec.body, shadowed);
    if (type === "BlockStatement" && Array.isArray(rec.body)) return visitStmtList(rec.body, shadowed);
    if (type === "SwitchCase" && Array.isArray(rec.consequent)) {
      visitExpr(rec.test, shadowed);
      return visitStmtList(rec.consequent, shadowed);
    }
    if (type === "ExportNamedDeclaration") {
      if (rec.declaration) visitExpr(rec.declaration, shadowed);
      return;
    }
    if (type === "FunctionDeclaration" || type === "FunctionExpression" || type === "ArrowFunctionExpression") {
      const paramScope = new Set<string>(shadowed);
      if (Array.isArray(rec.params)) {
        for (const p of rec.params) {
          visitPattern(p, shadowed);
          collectPatternNames(p, paramScope);
        }
      }
      visitExpr(rec.body, paramScope);
      return;
    }
    if (type === "CatchClause") {
      const catchScope = new Set<string>(shadowed);
      visitPattern(rec.param, shadowed);
      collectPatternNames(rec.param, catchScope);
      visitExpr(rec.body, catchScope);
      return;
    }
    if (type === "ClassDeclaration" || type === "ClassExpression") {
      visitExpr(rec.superClass, shadowed);
      visitExpr(rec.body, shadowed);
      return;
    }
    if (type === "MethodDefinition" || type === "PropertyDefinition" || type === "Property") {
      if (Boolean(rec.computed)) visitExpr(rec.key, shadowed);
      visitExpr(rec.value, shadowed);
      return;
    }
    if (type === "JSXAttribute") return visitExpr(rec.value, shadowed);
    if (type === "JSXOpeningElement") return visitExpr(rec.attributes, shadowed);

    // Allow pure SSR/feature-detection guards like `typeof window !== "undefined"` / `typeof navigator !== "undefined"`
    if (type === "UnaryExpression" && rec.operator === "typeof") {
      const arg = unwrapTsExpr(rec.argument);
      if (arg && arg.type === "Identifier" && typeof arg.name === "string" && SAFE_TYPEOF_UI_HANDLES.has(arg.name)) {
        return;
      }
    }

    if (type === "MemberExpression") {
      const rawObj = rec.object;
      const unwrappedObj = unwrapTsExpr(rawObj);
      const wasCastOrWrapped = isPlainObject(rawObj) && unwrappedObj !== rawObj;
      const objName = unwrappedObj && unwrappedObj.type === "Identifier" && typeof unwrappedObj.name === "string" ? unwrappedObj.name : null;
      const propName = Boolean(rec.computed)
        ? extractStaticStringLiteral(rec.property)
        : isPlainObject(rec.property) && rec.property.type === "Identifier" && typeof rec.property.name === "string"
          ? rec.property.name
          : null;

      if (objName && !shadowed.has(objName) && GLOBAL_OBJECT_HANDLES.has(objName)) {
        if (propName && FORBIDDEN_IO_GLOBALS.has(propName)) {
          errors.push(`${relPath}:${line} (${contextLabel}) forbids runtime network/storage I/O '${objName}.${propName}'`);
          return;
        }
        if (allowSafeWindowUi && objName === "window" && !Boolean(rec.computed) && !wasCastOrWrapped && propName && SAFE_WINDOW_UI_MEMBERS.has(propName)) {
          return;
        }
        errors.push(`${relPath}:${line} (${contextLabel}) forbids accessing or casting global handle '${objName}${propName ? `.${propName}` : "[...]"}'`);
        return;
      }

      // R2-M3: Restrict sensitive host handles (`document`, `navigator`)
      if (objName && !shadowed.has(objName) && SENSITIVE_HOST_HANDLES.has(objName)) {
        if (objName === "document" && propName && FORBIDDEN_DOCUMENT_MEMBERS.has(propName)) {
          errors.push(`${relPath}:${line} (${contextLabel}) forbids sensitive host access 'document.${propName}'`);
          return;
        }
        if (objName === "navigator" && propName && FORBIDDEN_NAVIGATOR_MEMBERS.has(propName)) {
          errors.push(`${relPath}:${line} (${contextLabel}) forbids network I/O 'navigator.${propName}'`);
          return;
        }
        if (Boolean(rec.computed) || wasCastOrWrapped) {
          errors.push(`${relPath}:${line} (${contextLabel}) forbids dynamic or cast access on host handle '${objName}'`);
          return;
        }
        return; // Direct non-computed safe DOM access (e.g. document.createElement)
      }

      visitExpr(rec.object, shadowed);
      if (Boolean(rec.computed)) visitExpr(rec.property, shadowed);
      return;
    }

    if (type === "Identifier" && typeof rec.name === "string") {
      if (shadowed.has(rec.name)) return;
      if (FORBIDDEN_IO_GLOBALS.has(rec.name)) {
        errors.push(`${relPath}:${line} (${contextLabel}) forbids runtime network/storage I/O '${rec.name}'`);
      } else if (GLOBAL_OBJECT_HANDLES.has(rec.name)) {
        errors.push(`${relPath}:${line} (${contextLabel}) forbids referencing or passing global handle '${rec.name}'`);
      } else if (SENSITIVE_HOST_HANDLES.has(rec.name)) {
        errors.push(`${relPath}:${line} (${contextLabel}) forbids aliasing or passing host handle '${rec.name}'`);
      }
      return;
    }

    for (const [k, v] of Object.entries(rec)) {
      if (k === "type" || k === "start" || k === "end" || k === "loc" || k === "range" || k === "label") continue;
      if (v && typeof v === "object") visitExpr(v, shadowed);
    }
  };

  visitExpr(parsed.program, new Set<string>());
}

const FORBIDDEN_TW_RAW_COLOR_RX =
  /(?:^|[\s:'"`(])(?:(?:[a-z0-9-[\]]+:)*)(?:bg|text|border|ring|from|via|to|fill|stroke|outline|decoration|accent|caret|divide|shadow)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-[0-9]{2,3}(?:\/[0-9]+)?(?=$|[\s'"`])/g;
const FORBIDDEN_TW_BLUR_RX =
  /(?:^|[\s:'"`(])(?:(?:[a-z0-9-[\]]+:)*)(?:backdrop-blur(?:-[a-z0-9[\].]+)?|blur-\[[^\]]+\])(?=$|[\s'"`])/g;
const FORBIDDEN_TW_VIEWPORT_HEIGHT_RX =
  /(?:^|[\s:'"`(])(?:(?:[a-z0-9-[\]]+:)*)(?:min-|max-)?h-(?:screen|dvh|svh|lvh)(?=$|[\s'"`])/g;
const TW_ARBITRARY_BRACKET_RX = /\[([^\]]+)\]/g;
const TW_BRACKET_VH_UNIT_RX = /(?:^|[^a-zA-Z])(?:\d+|\d*\.\d+)(?:vh|dvh|svh|lvh)(?=$|[^a-zA-Z])/i;
const TW_BRACKET_BLUR_FN_RX = /(?:^|[^a-zA-Z0-9_-])blur\s*\(/i;
const TW_BRACKET_RAW_COLOR_RX =
  /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lch|lab|hwb|color)\s*\(/i;

function checkTailwindClassString(
  rawValue: string,
  relPath: string,
  line: number,
  errors: string[],
): void {
  const rawColorHits = new Set<string>(
    [...rawValue.matchAll(FORBIDDEN_TW_RAW_COLOR_RX)].map((m) =>
      m[0].trim().replace(/^['"`(]+/, ""),
    ),
  );
  const blurHits = new Set<string>(
    [...rawValue.matchAll(FORBIDDEN_TW_BLUR_RX)].map((m) =>
      m[0].trim().replace(/^['"`(]+/, ""),
    ),
  );
  const vhHits = new Set<string>(
    [...rawValue.matchAll(FORBIDDEN_TW_VIEWPORT_HEIGHT_RX)].map((m) =>
      m[0].trim().replace(/^['"`(]+/, ""),
    ),
  );

  for (const rawTok of rawValue.split(/\s+/)) {
    const tok = rawTok.trim().replace(/^['"`(]+|[)'"`,;]+$/g, "");
    if (!tok.includes("[")) continue;
    for (const bm of tok.matchAll(TW_ARBITRARY_BRACKET_RX)) {
      const inner = bm[1] ?? "";
      if (TW_BRACKET_VH_UNIT_RX.test(inner)) {
        vhHits.add(tok);
      }
      if (TW_BRACKET_BLUR_FN_RX.test(inner)) {
        blurHits.add(tok);
      }
      if (TW_BRACKET_RAW_COLOR_RX.test(inner)) {
        rawColorHits.add(tok);
      }
    }
  }

  if (rawColorHits.size > 0) {
    errors.push(
      `${relPath}:${line} JSX className uses raw Tailwind color utility [${[...rawColorHits].join(", ")}] (use Silan semantic tokens instead)`,
    );
  }
  if (blurHits.size > 0) {
    errors.push(
      `${relPath}:${line} JSX className forbids backdrop blur utility [${[...blurHits].join(", ")}]`,
    );
  }
  if (vhHits.size > 0) {
    errors.push(
      `${relPath}:${line} JSX className forbids viewport height utility [${[...vhHits].join(", ")}] (use h-full / flex layout instead)`,
    );
  }
}

function collectClassStringsInExpr(
  node: unknown,
  src: string,
  relPath: string,
  errors: string[],
): void {
  walkAst(node, null, null, (cur) => {
    const line = typeof cur.start === "number" ? getLineNumber(src, cur.start) : 1;
    if (cur.type === "Literal" && typeof cur.value === "string") {
      checkTailwindClassString(cur.value, relPath, line, errors);
    } else if (cur.type === "TemplateElement" && isPlainObject(cur.value) && typeof cur.value.raw === "string") {
      checkTailwindClassString(cur.value.raw, relPath, line, errors);
    }
  });
}

export function scanForbiddenJsxClassNames(
  entry: ParsedFileCacheEntry,
  relPath: string,
  errors: string[],
): void {
  const { src, parsed } = entry;
  walkAst(parsed.program, null, null, (node) => {
    if (
      node.type === "JSXAttribute" &&
      isPlainObject(node.name) &&
      node.name.type === "JSXIdentifier" &&
      node.name.name === "className" &&
      node.value
    ) {
      collectClassStringsInExpr(node.value, src, relPath, errors);
      return false;
    }
    if (node.type === "CallExpression" && Array.isArray(node.arguments)) {
      const callee = unwrapTsExpr(node.callee);
      if (
        callee &&
        callee.type === "Identifier" &&
        (callee.name === "cva" || callee.name === "cn")
      ) {
        for (const arg of node.arguments) {
          collectClassStringsInExpr(arg, src, relPath, errors);
        }
        return false;
      }
    }
  });
}

export const FORBIDDEN_APP_RAW_JSX_TAGS: ReadonlySet<string> = new Set([
  "input",
  "textarea",
  "select",
  "dialog",
  "datalist",
]);

const RAW_JSX_REPLACEMENT_HINTS: Readonly<Record<string, string>> = {
  input: "Input or Combobox from '@silan/ui'",
  textarea: "Textarea from '@silan/ui'",
  select: "SelectField or Combobox from '@silan/ui'",
  dialog: "Dialog or Drawer from '@silan/ui'",
  datalist: "Combobox from '@silan/ui'",
};

const FIXED_POSITION_CLASS_RX =
  /(?:^|[\s:'"`(])(?:(?:[a-z0-9-[\]]+:)*)fixed(?=$|[\s'"`])/;

function extractJsxAttributeStaticString(attrValue: unknown): string | null {
  if (!isPlainObject(attrValue)) return null;
  if (attrValue.type === "Literal" && typeof attrValue.value === "string") {
    return attrValue.value;
  }
  if (attrValue.type === "JSXExpressionContainer") {
    return extractStaticStringLiteral(attrValue.expression);
  }
  return null;
}

function hasStaticFixedClassToken(attrValue: unknown): boolean {
  let found = false;
  walkAst(attrValue, null, null, (cur) => {
    if (found) return false;
    if (cur.type === "Literal" && typeof cur.value === "string") {
      if (FIXED_POSITION_CLASS_RX.test(cur.value)) found = true;
    } else if (
      cur.type === "TemplateElement" &&
      isPlainObject(cur.value) &&
      typeof cur.value.raw === "string"
    ) {
      if (FIXED_POSITION_CLASS_RX.test(cur.value.raw)) found = true;
    }
  });
  return found;
}

export function scanForbiddenRawJsxElements(
  entry: ParsedFileCacheEntry,
  relPath: string,
  errors: string[],
): void {
  const { src, parsed } = entry;
  walkAst(parsed.program, null, null, (node) => {
    if (node.type !== "JSXOpeningElement") return;
    if (
      !isPlainObject(node.name) ||
      node.name.type !== "JSXIdentifier" ||
      typeof node.name.name !== "string"
    ) {
      return;
    }

    const tagName = node.name.name;
    const line = typeof node.start === "number" ? getLineNumber(src, node.start) : 1;

    if (FORBIDDEN_APP_RAW_JSX_TAGS.has(tagName)) {
      const hint =
        RAW_JSX_REPLACEMENT_HINTS[tagName] ??
        "Input, Textarea, Combobox, SelectField, Dialog, or Drawer from '@silan/ui'";
      errors.push(
        `${relPath}:${line} (application anti-hand-rolling) forbids raw HTML form/dialog element '<${tagName}>' in apps/web — use ${hint} instead`,
      );
      return;
    }

    if (!/^[a-z]/.test(tagName) || !Array.isArray(node.attributes)) return;

    let roleValue: string | null = null;
    let roleLine = line;
    let classNameAttrValue: unknown = null;

    for (const attr of node.attributes) {
      if (
        !isPlainObject(attr) ||
        attr.type !== "JSXAttribute" ||
        !isPlainObject(attr.name) ||
        attr.name.type !== "JSXIdentifier"
      ) {
        continue;
      }
      if (attr.name.name === "role") {
        roleValue = extractJsxAttributeStaticString(attr.value);
        if (typeof attr.start === "number") roleLine = getLineNumber(src, attr.start);
      } else if (attr.name.name === "className") {
        classNameAttrValue = attr.value;
      }
    }

    if (roleValue === "tablist") {
      errors.push(
        `${relPath}:${roleLine} (application anti-hand-rolling) forbids hand-rolled '<${tagName} role="tablist">' in apps/web — use Tabs from '@silan/ui' instead`,
      );
    } else if (
      roleValue === "status" &&
      classNameAttrValue &&
      hasStaticFixedClassToken(classNameAttrValue)
    ) {
      errors.push(
        `${relPath}:${roleLine} (application anti-hand-rolling) forbids hand-rolled fixed '<${tagName} role="status">' toast overlay in apps/web — use Toaster / toast from '@silan/ui' instead`,
      );
    }
  });
}
