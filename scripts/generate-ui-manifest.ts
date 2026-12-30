import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  type ParsedFileCacheEntry,
  collectRuntimeExports,
  extractAllSpecifiers,
  extractExamplesFromFiles,
  extractPropsAndSlots,
  findExampleFilesForComponent,
  getParsedCached,
  scanForbiddenJsxClassNames,
  scanForbiddenRawJsxElements,
  scanForbiddenRuntimeIo,
  validateUiRootBarrel,
} from "./design-system/ast-guard.ts";
import {
  extractFoundationTokens,
  validateCssFile,
  validateJsxInlineStyles,
} from "./design-system/css-guard.ts";
import { isFrontendTestFile, scanFrontendRoots } from "./design-system/fs-guard.ts";
import {
  detectSourceScope,
  validateGlobPatternEdge,
  validateImportEdge,
} from "./design-system/import-graph.ts";
import {
  CANONICAL_CSS_POLICY,
  CANONICAL_PRIMITIVES_ADAPTER_PACKAGES,
  COMPONENT_OWNING_LAYERS,
  GENERATOR_REL_PATH,
  MANIFEST_REL_PATH,
  REQUIRED_TOP_LEVEL_KEYS,
  UI_PACKAGE_LAYERS,
  type DesignSystemValidationResult,
  type ManifestGenerationResult,
  type UiComponentEntry,
  type UiManifestV2,
  cloneCanonicalCssPolicy,
  cloneCanonicalLayers,
  discoverRetainedAssets,
  isComponentOwningLayer,
  isIgnoredEntry,
  isPascalCaseComponentName,
  isPlainObject,
  isPublicComponentLayer,
  isSafeRepoRelativePosixPath,
  scanBannedBrandTermsInText,
  toPosix,
  validateAssets,
  validateCssPolicyField,
  validateLayers,
  validatePrimitivesAdapterPackagesField,
} from "./design-system/schema.ts";

export * from "./design-system/schema.ts";

function validateDeclaredComponents(
  rawComponents: unknown,
  rootDir: string,
  realRoot: string,
  cache: Map<string, ParsedFileCacheEntry | null>,
  errors: string[],
): void {
  if (!Array.isArray(rawComponents)) {
    errors.push("manifest.components must be an array");
    return;
  }

  let uiPkgExists = false;
  let uiPkgExports: Record<string, unknown> | null = null;
  const uiPkgPath = path.join(rootDir, "packages/ui/package.json");
  if (fs.existsSync(uiPkgPath)) {
    uiPkgExists = true;
    try {
      const pkg = JSON.parse(fs.readFileSync(uiPkgPath, "utf8")) as { exports?: unknown };
      if (isPlainObject(pkg.exports)) uiPkgExports = pkg.exports;
    } catch (err) {
      errors.push(`Invalid JSON in packages/ui/package.json: ${(err as Error).message}`);
    }
  }

  let hasPublicComponent = false;
  const seenIds = new Set<string>();
  for (const item of rawComponents) {
    if (!isPlainObject(item)) {
      errors.push("manifest.components contains a non-object entry");
      continue;
    }
    const { id, name, layer, entry, barrel, exportName, examples } = item;
    if (typeof id !== "string" || typeof name !== "string" || typeof exportName !== "string") {
      errors.push(`Invalid component entry in manifest.components (missing string id/name/exportName): ${JSON.stringify(item)}`);
      continue;
    }
    if (seenIds.has(id)) {
      errors.push(`Duplicate component id '${id}' in manifest.components`);
      continue;
    }
    seenIds.add(id);

    if (typeof layer !== "string" || !isComponentOwningLayer(layer)) {
      errors.push(
        `Component '${id}' has invalid layer '${String(layer)}' (allowed component layers: ${COMPONENT_OWNING_LAYERS.join(", ")})`,
      );
      continue;
    }
    if (typeof entry !== "string" || !isSafeRepoRelativePosixPath(entry) || !entry.startsWith(`packages/ui/src/${layer}/`) || isFrontendTestFile(entry)) {
      errors.push(`Component '${id}' has invalid entry path '${String(entry)}' (must be a non-test file under packages/ui/src/${layer}/)`);
      continue;
    }
    if (
      typeof barrel !== "string" ||
      !isSafeRepoRelativePosixPath(barrel) ||
      (barrel !== `packages/ui/src/${layer}/index.ts` && barrel !== `packages/ui/src/${layer}/index.tsx`)
    ) {
      errors.push(`Component '${id}' has invalid barrel path '${String(barrel)}' (expected packages/ui/src/${layer}/index.ts)`);
      continue;
    }

    const entryAbs = path.join(rootDir, entry);
    let entryOk = false;
    try {
      const st = fs.lstatSync(entryAbs);
      if (st.isSymbolicLink() || !st.isFile()) {
        errors.push(`Component '${id}' entry must be a regular non-symlink file: '${entry}'`);
      } else if (!fs.realpathSync(entryAbs).startsWith(`${realRoot}${path.sep}`)) {
        errors.push(`Component '${id}' entry escapes repository root: '${entry}'`);
      } else {
        entryOk = true;
      }
    } catch {
      errors.push(`Component '${id}' entry file does not exist (fabricated declaration): '${entry}'`);
    }

    if (entryOk) {
      const entryExports = collectRuntimeExports(rootDir, entry, cache, errors);
      if (!entryExports.has(exportName)) {
        errors.push(`Component '${id}' does not have a real non-type-only export '${exportName}' in '${entry}'`);
      }
    }

    const barrelAbs = path.join(rootDir, barrel);
    if (!fs.existsSync(barrelAbs)) {
      errors.push(`Component '${id}' barrel file does not exist: '${barrel}'`);
    } else {
      const barrelExports = collectRuntimeExports(rootDir, barrel, cache, errors, {
        enforceLayerOwnership: { layer, barrelRel: barrel },
      });
      const resolved = barrelExports.get(exportName);
      if (!resolved) {
        errors.push(`Component '${id}' is not publicly exported as '${exportName}' from layer barrel '${barrel}'`);
      } else if (resolved.sourceFile !== entry) {
        errors.push(
          `Component '${id}' barrel export '${exportName}' resolves to '${resolved.sourceFile}' instead of declared entry '${entry}'`,
        );
      }
    }

    // m3 & R2-m2: Require package.json exports subpath for PUBLIC_COMPONENT_LAYERS (and require "exports" field itself when package.json exists)
    if (isPublicComponentLayer(layer)) {
      hasPublicComponent = true;
      if (uiPkgExports && !Object.hasOwn(uiPkgExports, `./${layer}`)) {
        errors.push(`packages/ui/package.json exports is missing public subpath './${layer}' required by component '${id}'`);
      }
    }

    if (!Array.isArray(examples) || examples.length === 0) {
      errors.push(`Component '${id}' must declare at least one deterministic example`);
      continue;
    }
    for (const ex of examples) {
      if (!isPlainObject(ex) || typeof ex.file !== "string" || typeof ex.exportName !== "string" || typeof ex.name !== "string") {
        errors.push(`Component '${id}' has malformed example entry: ${JSON.stringify(ex)}`);
        continue;
      }
      const inSameLayer = ex.file.startsWith(`packages/ui/src/${layer}/`) && ex.file.endsWith(".examples.tsx");
      const inStudio = ex.file.startsWith("apps/ui-docs/src/examples/") && ex.file.endsWith(".examples.tsx");
      if (!isSafeRepoRelativePosixPath(ex.file) || (!inSameLayer && !inStudio)) {
        errors.push(
          `Component '${id}' example '${ex.file}' must be a *.examples.tsx file in layer '${layer}' or under 'apps/ui-docs/src/examples/'`,
        );
        continue;
      }
      const exAbs = path.join(rootDir, ex.file);
      if (!fs.existsSync(exAbs) || fs.lstatSync(exAbs).isSymbolicLink()) {
        errors.push(`Component '${id}' deterministic example file does not exist: '${ex.file}'`);
        continue;
      }
      const exExports = collectRuntimeExports(rootDir, ex.file, cache, errors);
      if (!exExports.has(ex.exportName)) {
        errors.push(`Component '${id}' example file '${ex.file}' does not export '${ex.exportName}'`);
      }
    }
  }

  if (uiPkgExists && hasPublicComponent && !uiPkgExports) {
    errors.push(`packages/ui/package.json must declare an "exports" map exposing public component layers`);
  }
}

export function generateUiManifest(rootDir: string): ManifestGenerationResult {
  const errors: string[] = [];
  const cache = new Map<string, ParsedFileCacheEntry | null>();

  const assets = discoverRetainedAssets(rootDir, errors);
  const tokens = extractFoundationTokens(rootDir, CANONICAL_CSS_POLICY.tokenSourceAllowlist, errors);
  const components: UiComponentEntry[] = [];

  for (const layer of UI_PACKAGE_LAYERS) {
    const layerDir = path.join(rootDir, "packages/ui/src", layer);
    if (!fs.existsSync(layerDir)) continue;
    const st = fs.lstatSync(layerDir);
    if (st.isSymbolicLink() || !st.isDirectory()) continue;

    const layerScripts: string[] = [];
    const walkScripts = (dir: string): void => {
      for (const name of fs.readdirSync(dir).sort()) {
        if (isIgnoredEntry(name)) continue;
        const full = path.join(dir, name);
        const fst = fs.lstatSync(full);
        if (fst.isSymbolicLink()) continue;
        if (fst.isDirectory()) walkScripts(full);
        else if (fst.isFile() && (full.endsWith(".ts") || full.endsWith(".tsx")) && !full.endsWith(".d.ts") && !isFrontendTestFile(toPosix(path.relative(rootDir, full)))) {
          layerScripts.push(toPosix(path.relative(rootDir, full)));
        }
      }
    };
    walkScripts(layerDir);

    if (layer === "foundation" || layerScripts.length === 0) continue;

    const barrelRel = fs.existsSync(path.join(rootDir, `packages/ui/src/${layer}/index.ts`))
      ? `packages/ui/src/${layer}/index.ts`
      : fs.existsSync(path.join(rootDir, `packages/ui/src/${layer}/index.tsx`))
        ? `packages/ui/src/${layer}/index.tsx`
        : null;

    if (!barrelRel) {
      errors.push(`Layer '${layer}' contains source files but is missing public barrel 'packages/ui/src/${layer}/index.ts'`);
      continue;
    }

    // B1: Strictly enforce layer ownership + forbid export default & cross-layer/external re-exports on every barrel
    const exported = collectRuntimeExports(rootDir, barrelRel, cache, errors, {
      enforceLayerOwnership: { layer, barrelRel },
    });
    const isPublicLayer = isPublicComponentLayer(layer);

    for (const exportName of [...exported.keys()].sort()) {
      if (!isPascalCaseComponentName(exportName)) continue;
      const resolved = exported.get(exportName)!;
      if (!resolved.sourceFile.startsWith(`packages/ui/src/${layer}/`)) continue;

      const exampleFiles = findExampleFilesForComponent(rootDir, layer, exportName, resolved.sourceFile);
      const examples = extractExamplesFromFiles(rootDir, exampleFiles, cache, errors);

      if (layer === "primitives" && examples.length === 0) continue;

      if (isPublicLayer && examples.length === 0) {
        errors.push(
          `Public component '${layer}/${exportName}' (exported from '${barrelRel}') is missing a deterministic *.examples.tsx file with at least one exported example`,
        );
      }

      const sourceParsed = getParsedCached(rootDir, resolved.sourceFile, cache, errors);
      const { props, slots } = sourceParsed
        ? extractPropsAndSlots(sourceParsed, resolved.localExportName, exportName)
        : { props: [], slots: [] };

      components.push({
        id: `${layer}/${exportName}`,
        name: exportName,
        layer,
        entry: resolved.sourceFile,
        barrel: barrelRel,
        exportName,
        props,
        slots,
        examples,
      });
    }
  }

  components.sort((a, b) => a.id.localeCompare(b.id));

  return {
    manifest: {
      schemaVersion: 2,
      generator: GENERATOR_REL_PATH,
      layers: cloneCanonicalLayers(),
      primitivesAdapterPackages: [...CANONICAL_PRIMITIVES_ADAPTER_PACKAGES],
      cssPolicy: cloneCanonicalCssPolicy(),
      assets,
      tokens,
      components,
    },
    errors,
  };
}

export function validateDesignSystem(rootDir: string): DesignSystemValidationResult {
  const errors: string[] = [];
  const realRoot = fs.realpathSync(rootDir);
  const manifestAbs = path.join(rootDir, MANIFEST_REL_PATH);

  let manifestStat: fs.Stats;
  try {
    manifestStat = fs.lstatSync(manifestAbs);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { errors: [`Missing design system manifest: ${MANIFEST_REL_PATH}`], manifest: null, generatedManifest: null };
    }
    throw err;
  }
  if (manifestStat.isSymbolicLink() || !manifestStat.isFile()) {
    return {
      errors: [`Design system manifest must be a regular non-symlink file: ${MANIFEST_REL_PATH}`],
      manifest: null,
      generatedManifest: null,
    };
  }
  const realManifestAbs = fs.realpathSync(manifestAbs);
  const expectedRealManifestAbs = path.join(realRoot, ...MANIFEST_REL_PATH.split("/"));
  if (!realManifestAbs.startsWith(`${realRoot}${path.sep}`) || realManifestAbs !== expectedRealManifestAbs) {
    return {
      errors: [`Design system manifest escapes repository root or traverses a symlink: ${MANIFEST_REL_PATH}`],
      manifest: null,
      generatedManifest: null,
    };
  }

  const rawJson = fs.readFileSync(manifestAbs, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    scanBannedBrandTermsInText(MANIFEST_REL_PATH, rawJson, undefined, errors);
    errors.push(`Invalid JSON in ${MANIFEST_REL_PATH}: ${(err as Error).message}`);
    return { errors, manifest: null, generatedManifest: null };
  }

  scanBannedBrandTermsInText(MANIFEST_REL_PATH, rawJson, parsed, errors);
  if (!isPlainObject(parsed)) {
    errors.push(`${MANIFEST_REL_PATH} root must be a JSON object`);
    return { errors, manifest: null, generatedManifest: null };
  }

  const allowedKeys = new Set<string>(REQUIRED_TOP_LEVEL_KEYS);
  for (const key of REQUIRED_TOP_LEVEL_KEYS) {
    if (!Object.hasOwn(parsed, key)) errors.push(`Missing required top-level key '${key}' in ${MANIFEST_REL_PATH}`);
  }
  for (const key of Object.keys(parsed)) {
    if (!allowedKeys.has(key)) errors.push(`Unknown top-level key '${key}' in ${MANIFEST_REL_PATH}`);
  }
  if (parsed.schemaVersion !== 2) {
    errors.push(`manifest.schemaVersion must be 2 (got ${JSON.stringify(parsed.schemaVersion)})`);
  }
  if (parsed.generator !== GENERATOR_REL_PATH) {
    errors.push(`manifest.generator must be '${GENERATOR_REL_PATH}' (got ${JSON.stringify(parsed.generator)})`);
  }

  const validLayers = validateLayers(parsed.layers, errors);
  const effectiveLayers = validLayers ?? cloneCanonicalLayers();
  const primitivesAdapterPackages = validatePrimitivesAdapterPackagesField(parsed.primitivesAdapterPackages, errors);
  const cssPolicy = validateCssPolicyField(parsed.cssPolicy, errors);
  const declaredAssets = validateAssets(parsed.assets, rootDir, realRoot, errors);

  if (!Array.isArray(parsed.tokens) || !parsed.tokens.every((t) => typeof t === "string" && t.startsWith("--"))) {
    errors.push("manifest.tokens must be an array of CSS custom property names starting with '--'");
  }

  const inventory = scanFrontendRoots(rootDir, declaredAssets, errors);
  const parseCache = new Map<string, ParsedFileCacheEntry | null>();
  const tsconfigCache = new Map();

  validateDeclaredComponents(parsed.components, rootDir, realRoot, parseCache, errors);

  const generated = generateUiManifest(rootDir);
  for (const genErr of generated.errors) {
    if (!errors.includes(genErr)) errors.push(genErr);
  }

  const declaredFoundationTokens = new Set<string>(generated.manifest.tokens);
  const themeMappingTokens = new Set<string>(
    extractFoundationTokens(rootDir, cssPolicy.themeMappingAllowlist, errors),
  );

  // Runtime source scripts
  for (const rel of inventory.scriptFiles) {
    const scope = detectSourceScope(rel, false);
    if (!scope) continue;
    const entry = getParsedCached(rootDir, rel, parseCache, errors);
    if (!entry) continue;

    scanBannedBrandTermsInText(rel, entry.src, undefined, errors);

    // R2-B1: Enforce packages/ui/src/index.ts as a pure public-layer barrel re-exporter only
    if (rel === "packages/ui/src/index.ts") {
      validateUiRootBarrel(rootDir, rel, effectiveLayers.application, parseCache, errors);
    }

    const specifiers = extractAllSpecifiers(entry, rel, errors);
    for (const s of specifiers) {
      if (s.kind === "import-meta-glob") {
        validateGlobPatternEdge(
          rootDir,
          rel,
          scope,
          s.specifier,
          s.line,
          effectiveLayers,
          primitivesAdapterPackages,
          declaredAssets,
          tsconfigCache,
          errors,
        );
      } else {
        validateImportEdge(
          rootDir,
          rel,
          scope,
          s.specifier,
          s.line,
          effectiveLayers,
          primitivesAdapterPackages,
          declaredAssets,
          tsconfigCache,
          errors,
        );
      }
    }

    const isExample = rel.endsWith(".examples.tsx");
    if (isExample) {
      scanForbiddenRuntimeIo(entry, rel, "deterministic component example", true, errors);
    } else if (scope.kind === "ui" || scope.kind === "ui-lib" || scope.kind === "ui-root") {
      scanForbiddenRuntimeIo(entry, rel, "packages/ui pure UI layer", true, errors);
    } else if (scope.kind === "studio") {
      scanForbiddenRuntimeIo(entry, rel, "apps/ui-docs Studio", true, errors);
    }

    if (rel.endsWith(".tsx")) {
      validateJsxInlineStyles(entry, rel, cssPolicy, errors);
      scanForbiddenJsxClassNames(entry, rel, errors);
      if (scope.kind === "application" && !scope.isTest) {
        scanForbiddenRawJsxElements(entry, rel, errors);
      }
    }
  }

  // Test scripts: exempt node:test & node:assert, still enforce layer boundaries, forbidden pkgs, and brand hygiene
  for (const rel of inventory.testScriptFiles) {
    const scope = detectSourceScope(rel, true);
    if (!scope) continue;
    const entry = getParsedCached(rootDir, rel, parseCache, errors);
    if (!entry) continue;

    scanBannedBrandTermsInText(rel, entry.src, undefined, errors);
    const specifiers = extractAllSpecifiers(entry, rel, errors);
    for (const s of specifiers) {
      if (s.kind === "import-meta-glob") {
        validateGlobPatternEdge(
          rootDir,
          rel,
          scope,
          s.specifier,
          s.line,
          effectiveLayers,
          primitivesAdapterPackages,
          declaredAssets,
          tsconfigCache,
          errors,
        );
      } else {
        validateImportEdge(
          rootDir,
          rel,
          scope,
          s.specifier,
          s.line,
          effectiveLayers,
          primitivesAdapterPackages,
          declaredAssets,
          tsconfigCache,
          errors,
        );
      }
    }
  }

  // R2-M3: Ambient declaration files (*.d.ts): brand hygiene, syntax, AND specifier/import-graph guard!
  for (const rel of inventory.declarationFiles) {
    const entry = getParsedCached(rootDir, rel, parseCache, errors);
    if (!entry) continue;
    scanBannedBrandTermsInText(rel, entry.src, undefined, errors);
    const scope = detectSourceScope(rel, false);
    if (!scope) continue;
    const specifiers = extractAllSpecifiers(entry, rel, errors);
    for (const s of specifiers) {
      validateImportEdge(
        rootDir,
        rel,
        scope,
        s.specifier,
        s.line,
        effectiveLayers,
        primitivesAdapterPackages,
        declaredAssets,
        tsconfigCache,
        errors,
      );
    }
  }

  // CSS AST policy + @import layer check
  for (const rel of inventory.cssFiles) {
    const scope = detectSourceScope(rel, false);
    const rawCss = fs.readFileSync(path.join(rootDir, rel), "utf8");
    scanBannedBrandTermsInText(rel, rawCss, undefined, errors);
    validateCssFile(
      rootDir,
      rel,
      cssPolicy,
      declaredFoundationTokens,
      (spec, line) => {
        if (scope) {
          validateImportEdge(
            rootDir,
            rel,
            scope,
            spec,
            line,
            effectiveLayers,
            primitivesAdapterPackages,
            declaredAssets,
            tsconfigCache,
            errors,
          );
        }
      },
      errors,
      themeMappingTokens,
    );
  }

  // Zero-drift lock against deterministic manifest generator
  const expectedJson = `${JSON.stringify(generated.manifest, null, 2)}\n`;
  const actualCanonicalJson = `${JSON.stringify(parsed, null, 2)}\n`;
  if (actualCanonicalJson !== expectedJson) {
    errors.push(
      `${MANIFEST_REL_PATH} is out of sync with generated manifest (run 'node ${GENERATOR_REL_PATH}' to regenerate without hand-editing)`,
    );
  }

  return {
    errors,
    manifest: errors.length === 0 ? (parsed as unknown as UiManifestV2) : null,
    generatedManifest: generated.manifest,
  };
}

function runCli(argv: string[]): number {
  const checkOnly = argv.includes("--check");
  const rootFlagIdx = argv.indexOf("--root");
  const rootDir =
    rootFlagIdx !== -1 && argv[rootFlagIdx + 1]
      ? path.resolve(argv[rootFlagIdx + 1]!)
      : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

  if (checkOnly) {
    const result = validateDesignSystem(rootDir);
    if (result.errors.length > 0) {
      console.error(`Design System Gate v2 check FAILED (${result.errors.length} issue(s)):`);
      for (const err of result.errors) console.error(`  - ${err}`);
      return 1;
    }
    const m = result.manifest!;
    console.log(
      `Design System Gate v2 check PASSED (schemaVersion=${m.schemaVersion}, assets=${m.assets.length}, tokens=${m.tokens.length}, components=${m.components.length})`,
    );
    return 0;
  }

  const generated = generateUiManifest(rootDir);
  if (generated.errors.length > 0) {
    console.error(`Failed to generate ${MANIFEST_REL_PATH} (${generated.errors.length} issue(s)):`);
    for (const err of generated.errors) console.error(`  - ${err}`);
    return 1;
  }
  const dest = path.join(rootDir, MANIFEST_REL_PATH);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, `${JSON.stringify(generated.manifest, null, 2)}\n`, "utf8");
  console.log(
    `Generated ${MANIFEST_REL_PATH} (schemaVersion=${generated.manifest.schemaVersion}, assets=${generated.manifest.assets.length}, tokens=${generated.manifest.tokens.length}, components=${generated.manifest.components.length})`,
  );
  return 0;
}

function isMainModule(): boolean {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  process.exitCode = runCli(process.argv.slice(2));
}
