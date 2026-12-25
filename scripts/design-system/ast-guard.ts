import fs from "node:fs";
import path from "node:path";
import { parseSync, type ParseResult, type Program } from "oxc-parser";
import {
  type UiComponentExample,
  type UiComponentProp,
  type UiPackageLayer,
  isPlainObject,
  toPosix,
} from "./schema.ts";

export type AstNode = Record<string, unknown>;

export interface ParsedFileCacheEntry {
  src: string;
  parsed: ParseResult;
}

export interface ResolvedExport {
  exportName: string;
  sourceFile: string;      // repo-relative posix path of the file defining the export
  localExportName: string; // local identifier name inside sourceFile (supports `export { Internal as Button }`)
}

export interface ExtractedSpecifier {
  specifier: string;
  line: number;
  kind: "static-import" | "re-export" | "dynamic-import" | "require" | "ts-import-type";
}

const FORBIDDEN_IO_GLOBALS = new Set([
  "fetch",
  "WebSocket",
  "EventSource",
  "XMLHttpRequest",
  "localStorage",
  "sessionStorage",
  "indexedDB",
  "caches",
]);

const GLOBAL_OBJECT_HANDLES = new Set(["window", "globalThis", "self"]);

// Minimal browser UI read-only/animation static member allowlist on `window` inside packages/ui non-example files.
const SAFE_WINDOW_UI_MEMBERS = new Set([
  "matchMedia",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "getComputedStyle",
  "devicePixelRatio",
  "innerWidth",
  "innerHeight",
  "addEventListener",
  "removeEventListener",
]);

export function getLineNumber(src: string, offset: number): number {
  let line = 1;
  const limit = Math.min(offset, src.length);
  for (let i = 0; i < limit; i++) {
    if (src.charCodeAt(i) === 10) line++;
  }
  return line;
}

export function getPropertyKeyName(keyNode: unknown): string | null {
  if (!isPlainObject(keyNode)) return null;
  if (keyNode.type === "Identifier" && typeof keyNode.name === "string") return keyNode.name;
  if (keyNode.type === "Literal" && typeof keyNode.value === "string") return keyNode.value;
  return null;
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
    for (const err of parsed.errors) {
      errors.push(`Syntax error in ${relPath}: ${err.message}`);
    }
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
  const candidates: string[] = [];
  if (path.extname(rawTarget)) {
    candidates.push(rawTarget);
  } else {
    candidates.push(
      `${rawTarget}.tsx`,
      `${rawTarget}.ts`,
      path.join(rawTarget, "index.tsx"),
      path.join(rawTarget, "index.ts"),
    );
  }
  const realRoot = fs.realpathSync(rootDir);
  for (const cand of candidates) {
    try {
      const st = fs.lstatSync(cand);
      if (st.isSymbolicLink() || !st.isFile()) continue;
      const realCand = fs.realpathSync(cand);
      if (!realCand.startsWith(`${realRoot}${path.sep}`)) continue;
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
  const descend = visit(rec, parent, parentKey);
  if (descend === false) return;
  for (const [k, v] of Object.entries(rec)) {
    if (k === "type" || k === "start" || k === "end" || k === "loc" || k === "range") continue;
    if (v && typeof v === "object") walkAst(v, rec, k, visit);
  }
}

// ── B1 & m1: Runtime export collection + strict layer-barrel ownership checks ──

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

      // B1: Public layer barrel forbids `export default`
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
          // m1: preserve local binding name for `export { Internal as Button }`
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

      // External (non-relative) re-export from a layer barrel is forbidden (B1)
      if (!modReq.startsWith(".")) {
        if (ownership) {
          errors.push(
            `Public layer barrel '${ownership.barrelRel}' cannot re-export external module '${modReq}' (exports must originate inside '${layerPrefix}')`,
          );
        }
        continue;
      }

      const targetRel = resolveRelativeTsFile(rootDir, relPath, modReq);
      if (!targetRel) {
        errors.push(`Unresolved re-export target '${modReq}' in '${relPath}'`);
        continue;
      }

      // B1: Forbid `export * as Ns from "..."` across layers or outside layer ownership
      if (item.importName.kind === "All") {
        const nsName = item.exportName.name ?? "*";
        if (ownership && layerPrefix && !targetRel.startsWith(layerPrefix)) {
          errors.push(
            `Public layer barrel '${ownership.barrelRel}' forbids cross-layer namespace re-export 'export * as ${nsName} from "${modReq}"' (resolves outside '${layerPrefix}' to '${targetRel}')`,
          );
        } else if (!ownership && item.exportName.name) {
          // Track namespace re-export origin so transitive barrel `export *` cannot smuggle cross-layer namespaces
          result.set(item.exportName.name, {
            exportName: item.exportName.name,
            sourceFile: targetRel,
            localExportName: item.exportName.name,
          });
        }
        continue;
      }

      if (ownership && layerPrefix && !targetRel.startsWith(layerPrefix)) {
        errors.push(
          `Public layer barrel '${ownership.barrelRel}' cannot forward exports from outside layer '${ownership.layer}' ('${targetRel}' via '${modReq}')`,
        );
        continue;
      }

      if (item.importName.kind === "AllButDefault") {
        const subExports = collectRuntimeExports(rootDir, targetRel, cache, errors, {}, new Set(visited));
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
        const subExports = collectRuntimeExports(rootDir, targetRel, cache, errors, {}, new Set(visited));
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

// ── Props / Slots extraction & deterministic example discovery ──

function normalizeTypeSlice(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

function extractPropsFromTypeLiteral(typeNode: AstNode, src: string): UiComponentProp[] {
  const members = Array.isArray(typeNode.members)
    ? typeNode.members
    : Array.isArray(typeNode.body)
      ? typeNode.body
      : [];
  const props: UiComponentProp[] = [];
  for (const m of members) {
    if (!isPlainObject(m) || m.type !== "TSPropertySignature") continue;
    const propName = getPropertyKeyName(m.key);
    if (!propName) continue;
    let typeText = "unknown";
    if (isPlainObject(m.typeAnnotation) && isPlainObject(m.typeAnnotation.typeAnnotation)) {
      const ta = m.typeAnnotation.typeAnnotation;
      if (typeof ta.start === "number" && typeof ta.end === "number") {
        typeText = normalizeTypeSlice(src.slice(ta.start, ta.end));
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
    if (stmt.type === "ExportNamedDeclaration" && stmt.declaration) {
      register(stmt.declaration);
      return;
    }
    if (stmt.type === "TSInterfaceDeclaration" && isPlainObject(stmt.id) && typeof stmt.id.name === "string" && isPlainObject(stmt.body)) {
      defs.set(stmt.id.name, stmt.body);
    } else if (stmt.type === "TSTypeAliasDeclaration" && isPlainObject(stmt.id) && typeof stmt.id.name === "string" && isPlainObject(stmt.typeAnnotation)) {
      defs.set(stmt.id.name, stmt.typeAnnotation);
    }
  };
  for (const stmt of program.body) register(stmt);
  return defs;
}

function resolvePropsTypeNode(
  typeNode: unknown,
  typeDefs: Map<string, AstNode>,
  src: string,
  seen: Set<string> = new Set(),
): UiComponentProp[] {
  if (!isPlainObject(typeNode)) return [];
  if (typeNode.type === "TSTypeLiteral" || typeNode.type === "TSInterfaceBody") {
    return extractPropsFromTypeLiteral(typeNode, src);
  }
  if (
    typeNode.type === "TSTypeReference" &&
    isPlainObject(typeNode.typeName) &&
    typeNode.typeName.type === "Identifier" &&
    typeof typeNode.typeName.name === "string"
  ) {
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
  const program = parsed.program;
  const typeDefs = collectNamedTypeDefs(program);

  const findParamTypeFromFn = (fn: AstNode): unknown => {
    const params = Array.isArray(fn.params) ? fn.params : [];
    const first = params[0];
    if (!isPlainObject(first)) return null;
    if (isPlainObject(first.typeAnnotation) && isPlainObject(first.typeAnnotation.typeAnnotation)) {
      return first.typeAnnotation.typeAnnotation;
    }
    return null;
  };

  let propsTypeNode: unknown = null;
  for (const stmt of program.body as unknown[]) {
    if (!isPlainObject(stmt)) continue;
    const decl = stmt.type === "ExportNamedDeclaration" ? stmt.declaration : stmt;
    if (!isPlainObject(decl)) continue;
    if (decl.type === "FunctionDeclaration" && isPlainObject(decl.id) && decl.id.name === localExportName) {
      propsTypeNode = findParamTypeFromFn(decl);
      break;
    }
    if (decl.type === "VariableDeclaration" && Array.isArray(decl.declarations)) {
      for (const d of decl.declarations) {
        if (!isPlainObject(d) || !isPlainObject(d.id) || d.id.name !== localExportName) continue;
        if (isPlainObject(d.id.typeAnnotation) && isPlainObject(d.id.typeAnnotation.typeAnnotation)) {
          const ta = d.id.typeAnnotation.typeAnnotation;
          if (
            ta.type === "TSTypeReference" &&
            isPlainObject(ta.typeArguments) &&
            Array.isArray(ta.typeArguments.params) &&
            ta.typeArguments.params[0]
          ) {
            propsTypeNode = ta.typeArguments.params[0];
            break;
          }
        }
        const init = unwrapTsExpr(d.init);
        if (init && (init.type === "ArrowFunctionExpression" || init.type === "FunctionExpression")) {
          propsTypeNode = findParamTypeFromFn(init);
          break;
        }
      }
      if (propsTypeNode) break;
    }
  }

  if (!propsTypeNode) {
    propsTypeNode = typeDefs.get(`${localExportName}Props`) ?? typeDefs.get(`${publicExportName}Props`) ?? null;
  }

  const props = resolvePropsTypeNode(propsTypeNode, typeDefs, src);
  const slots = props
    .filter(
      (p) =>
        p.name === "children" ||
        p.name === "render" ||
        /Slot$/i.test(p.name) ||
        /\b(?:ReactNode|ReactElement|JSX\.Element)\b/.test(p.type),
    )
    .map((p) => p.name)
    .sort();

  return { props, slots };
}

export function findExampleFilesForComponent(
  rootDir: string,
  layer: UiPackageLayer,
  name: string,
  entryRel: string,
): string[] {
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
      const realAbs = fs.realpathSync(abs);
      if (!realAbs.startsWith(`${realRoot}${path.sep}`)) continue;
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

// ── M1: Specifier extraction (static, re-export, dynamic import, require, TSImportType) ──

export function extractAllSpecifiers(
  entry: ParsedFileCacheEntry,
  relPath: string,
  errors: string[],
): ExtractedSpecifier[] {
  const { src, parsed } = entry;
  const out: ExtractedSpecifier[] = [];

  for (const imp of parsed.module.staticImports) {
    out.push({
      specifier: imp.moduleRequest.value,
      line: getLineNumber(src, imp.start),
      kind: "static-import",
    });
  }

  const seenReExportStarts = new Set<number>();
  for (const exp of parsed.module.staticExports) {
    for (const item of exp.entries) {
      if (item.moduleRequest) {
        const key = item.moduleRequest.start;
        if (!seenReExportStarts.has(key)) {
          seenReExportStarts.add(key);
          out.push({
            specifier: item.moduleRequest.value,
            line: getLineNumber(src, exp.start),
            kind: "re-export",
          });
        }
      }
    }
  }

  walkAst(parsed.program, null, null, (node) => {
    const line = typeof node.start === "number" ? getLineNumber(src, node.start) : 1;

    if (node.type === "TSImportType") {
      const lit = extractStaticStringLiteral(node.source);
      if (lit !== null) {
        out.push({ specifier: lit, line, kind: "ts-import-type" });
      }
      return;
    }

    if (node.type === "ImportExpression") {
      const lit = extractStaticStringLiteral(node.source);
      if (lit !== null) {
        out.push({ specifier: lit, line, kind: "dynamic-import" });
      } else {
        errors.push(`${relPath}:${line} uses non-literal dynamic import(), which cannot be statically verified against layer boundaries`);
      }
      return;
    }

    if (
      node.type === "CallExpression" &&
      Array.isArray(node.arguments) &&
      node.arguments.length >= 1
    ) {
      const callee = unwrapTsExpr(node.callee);
      if (callee && callee.type === "Identifier" && callee.name === "require") {
        const lit = extractStaticStringLiteral(node.arguments[0]);
        if (lit !== null) {
          out.push({ specifier: lit, line, kind: "require" });
        } else {
          errors.push(`${relPath}:${line} uses non-literal require(), which cannot be statically verified against layer boundaries`);
        }
      }
    }
  });

  return out;
}

// ── M1: Scope-aware AST runtime I/O & global handle scanner ──

function isTypeOnlyAstNode(type: string): boolean {
  return (
    type.startsWith("TS") &&
    type !== "TSAsExpression" &&
    type !== "TSSatisfiesExpression" &&
    type !== "TSNonNullExpression" &&
    type !== "TSTypeAssertion"
  );
}

export function scanForbiddenRuntimeIo(
  entry: ParsedFileCacheEntry,
  relPath: string,
  contextLabel: string,
  allowSafeWindowUi: boolean,
  errors: string[],
): void {
  const { src, parsed } = entry;

  const collectPatternNames = (node: unknown, out: Set<string>): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) collectPatternNames(item, out);
      return;
    }
    const rec = node as AstNode;
    switch (rec.type) {
      case "Identifier":
        if (typeof rec.name === "string") out.add(rec.name);
        return;
      case "ObjectPattern":
        if (Array.isArray(rec.properties)) {
          for (const prop of rec.properties) {
            if (!isPlainObject(prop)) continue;
            if (prop.type === "RestElement") collectPatternNames(prop.argument, out);
            else if (prop.type === "Property") collectPatternNames(prop.value, out);
          }
        }
        return;
      case "ArrayPattern":
        if (Array.isArray(rec.elements)) {
          for (const el of rec.elements) collectPatternNames(el, out);
        }
        return;
      case "RestElement":
        collectPatternNames(rec.argument, out);
        return;
      case "AssignmentPattern":
        collectPatternNames(rec.left, out);
        return;
      default:
        return;
    }
  };

  const visitPattern = (node: unknown, shadowed: ReadonlySet<string>): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) visitPattern(item, shadowed);
      return;
    }
    const rec = node as AstNode;
    switch (rec.type) {
      case "Identifier":
        return; // Binding target (e.g. `function Button({ fetch }: Props)`) — NOT a runtime I/O call!
      case "ObjectPattern":
        if (Array.isArray(rec.properties)) {
          for (const prop of rec.properties) {
            if (!isPlainObject(prop)) continue;
            if (prop.type === "RestElement") visitPattern(prop.argument, shadowed);
            else if (prop.type === "Property") {
              if (Boolean(prop.computed)) visitExpr(prop.key, shadowed);
              visitPattern(prop.value, shadowed);
            }
          }
        }
        return;
      case "ArrayPattern":
        if (Array.isArray(rec.elements)) {
          for (const el of rec.elements) visitPattern(el, shadowed);
        }
        return;
      case "RestElement":
        visitPattern(rec.argument, shadowed);
        return;
      case "AssignmentPattern":
        visitPattern(rec.left, shadowed);
        visitExpr(rec.right, shadowed); // Default value IS evaluated in outer scope!
        return;
      default:
        return;
    }
  };

  const checkDestructuredGlobal = (pattern: unknown, handleName: string, line: number): void => {
    if (!isPlainObject(pattern) || pattern.type !== "ObjectPattern" || !Array.isArray(pattern.properties)) return;
    for (const prop of pattern.properties) {
      if (!isPlainObject(prop) || prop.type !== "Property") continue;
      const keyName = getPropertyKeyName(prop.key);
      if (keyName && FORBIDDEN_IO_GLOBALS.has(keyName)) {
        errors.push(`${relPath}:${line} (${contextLabel}) forbids destructuring network/storage I/O '${handleName}.${keyName}'`);
      }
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

    if (type === "ImportDeclaration" || type === "ExportAllDeclaration") return;
    if (type === "ExportNamedDeclaration") {
      if (rec.declaration) visitExpr(rec.declaration, shadowed);
      return;
    }

    if (type === "VariableDeclarator") {
      const unwrappedInit = unwrapTsExpr(rec.init);
      if (unwrappedInit && unwrappedInit.type === "Identifier" && typeof unwrappedInit.name === "string" && GLOBAL_OBJECT_HANDLES.has(unwrappedInit.name)) {
        checkDestructuredGlobal(rec.id, unwrappedInit.name, line);
      }
      visitPattern(rec.id, shadowed);
      visitExpr(rec.init, shadowed);
      return;
    }

    if (type === "FunctionDeclaration" || type === "FunctionExpression" || type === "ArrowFunctionExpression") {
      const paramNames = new Set<string>(shadowed);
      if (Array.isArray(rec.params)) {
        for (const p of rec.params) {
          visitPattern(p, shadowed);
          collectPatternNames(p, paramNames);
        }
      }
      visitExpr(rec.body, paramNames);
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

    if (type === "JSXAttribute") {
      visitExpr(rec.value, shadowed);
      return;
    }

    if (type === "JSXOpeningElement") {
      visitExpr(rec.attributes, shadowed);
      return;
    }

    if (type === "JSXClosingElement") return;

    if (type === "MemberExpression") {
      const rawObj = rec.object;
      const unwrappedObj = unwrapTsExpr(rawObj);
      const wasCastOrWrapped = isPlainObject(rawObj) && unwrappedObj !== rawObj;
      const objName =
        unwrappedObj && unwrappedObj.type === "Identifier" && typeof unwrappedObj.name === "string"
          ? unwrappedObj.name
          : null;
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
        errors.push(
          `${relPath}:${line} (${contextLabel}) forbids accessing or casting global handle '${objName}${propName ? `.${propName}` : "[...]"}'`,
        );
        return;
      }

      if (objName === "document" && propName === "cookie") {
        errors.push(`${relPath}:${line} (${contextLabel}) forbids storage I/O 'document.cookie'`);
        return;
      }
      if (objName === "navigator" && propName === "sendBeacon") {
        errors.push(`${relPath}:${line} (${contextLabel}) forbids network I/O 'navigator.sendBeacon'`);
        return;
      }

      visitExpr(rec.object, shadowed);
      if (Boolean(rec.computed)) visitExpr(rec.property, shadowed);
      return;
    }

    if (type === "Identifier" && typeof rec.name === "string") {
      if (shadowed.has(rec.name)) return;
      if (FORBIDDEN_IO_GLOBALS.has(rec.name)) {
        errors.push(`${relPath}:${line} (${contextLabel}) forbids runtime network/storage I/O '${rec.name}'`);
        return;
      }
      if (GLOBAL_OBJECT_HANDLES.has(rec.name)) {
        errors.push(`${relPath}:${line} (${contextLabel}) forbids referencing or passing global handle '${rec.name}'`);
        return;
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
