import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { BANNED_BRAND_TERMS } from "../scripts/brand-terms.ts";
import {
  CANONICAL_ASSETS,
  CANONICAL_CSS_POLICY,
  CANONICAL_LAYERS,
  CANONICAL_PRIMITIVES_ADAPTER_PACKAGES,
  GENERATOR_REL_PATH,
  MANIFEST_REL_PATH,
  generateUiManifest,
  validateDesignSystem,
} from "../scripts/generate-ui-manifest.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const IGNORED_NAMES = new Set(["node_modules", "dist", "coverage", ".silan", ".DS_Store"]);

function writeFixtureFile(rootDir: string, relPath: string, content: string): void {
  const full = path.join(rootDir, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, "utf8");
}

function createLogoOnlyFixture(t: TestContext): string {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "silan-design-system-v2-"));
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));
  const manifestDest = path.join(tmpRoot, MANIFEST_REL_PATH);
  fs.mkdirSync(path.dirname(manifestDest), { recursive: true });
  fs.copyFileSync(path.join(ROOT, MANIFEST_REL_PATH), manifestDest);
  for (const rel of CANONICAL_ASSETS) {
    const dest = path.join(tmpRoot, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(ROOT, rel), dest);
  }
  return tmpRoot;
}

function regenerateManifestInFixture(rootDir: string): void {
  const { manifest, errors } = generateUiManifest(rootDir);
  assert.deepStrictEqual(errors, [], `Expected clean manifest generation, got:\n${errors.join("\n")}`);
  writeFixtureFile(rootDir, MANIFEST_REL_PATH, `${JSON.stringify(manifest, null, 2)}\n`);
}

function createValid7LayerFixture(t: TestContext): string {
  const tmpRoot = createLogoOnlyFixture(t);

  writeFixtureFile(
    tmpRoot,
    "packages/ui/package.json",
    `${JSON.stringify(
      {
        name: "@silan/ui",
        version: "0.0.0",
        type: "module",
        exports: {
          "./foundation": "./src/foundation/tokens.css",
          "./brand": "./src/brand/index.ts",
          "./primitives": "./src/primitives/index.ts",
          "./components": "./src/components/index.ts",
          "./ai": "./src/ai/index.ts",
          "./patterns": "./src/patterns/index.ts",
        },
      },
      null,
      2,
    )}\n`,
  );

  // Layer 0: foundation/tokens.css (sole source of raw color/radius values)
  writeFixtureFile(
    tmpRoot,
    "packages/ui/src/foundation/tokens.css",
    `:root {
  --color-bg-canvas: #FFFFFF;
  --color-bg-elevated: #FFFFFF;
  --color-text-primary: #141619;
  --color-border-hairline: rgba(20, 22, 25, 0.08);
  --color-accent-solid: #1D689E;
  --color-accent-on-solid: #FFFFFF;
  --radius-md: 8px;
  --radius-lg: 12px;
  --radius-xl: 16px;
  --space-1-5: 6px;
  --space-2: 8px;
  --space-3: 12px;
  --space-4: 16px;
  --weight-regular: 400;
  --weight-medium: 500;
  --weight-semibold: 600;
  --weight-bold: 700;
}

[data-theme="dark"] {
  --color-bg-canvas: #17181B;
  --color-bg-elevated: #26282D;
  --color-text-primary: #F2F3F6;
  --color-accent-solid: #226DA3;
}

strong, b {
  font-weight: var(--weight-semibold);
}
`,
  );

  // Layer 1: primitives (sole layer allowed to wrap @base-ui/react)
  writeFixtureFile(
    tmpRoot,
    "packages/ui/src/primitives/ButtonBase.tsx",
    `import type { ReactNode } from "react";
import { Button as BaseButton } from "@base-ui/react/button";

export interface ButtonBaseProps {
  className?: string;
  disabled?: boolean;
  onClick?: () => void;
  children?: ReactNode;
}

export function ButtonBase({ className, disabled, onClick, children }: ButtonBaseProps) {
  return (
    <BaseButton className={className} disabled={disabled} onClick={onClick}>
      {children}
    </BaseButton>
  );
}
`,
  );
  writeFixtureFile(
    tmpRoot,
    "packages/ui/src/primitives/index.ts",
    `export { ButtonBase } from "./ButtonBase.tsx";
export type { ButtonBaseProps } from "./ButtonBase.tsx";
`,
  );

  // Layer 2: components (consumes primitives + semantic CSS variables)
  writeFixtureFile(
    tmpRoot,
    "packages/ui/src/components/Button.module.css",
    `.root {
  background-color: var(--color-accent-solid);
  color: var(--color-accent-on-solid);
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  font-weight: var(--weight-medium);
  padding: var(--space-2) var(--space-3);
}

.inner {
  border-radius: calc(var(--radius-lg) - var(--space-1-5));
}

.pill {
  border-radius: 9999px;
}

.circle {
  border-radius: 50%;
}

.square {
  border-radius: 0;
}
`,
  );
  writeFixtureFile(
    tmpRoot,
    "packages/ui/src/components/Button.tsx",
    `import type { ReactNode } from "react";
import { ButtonBase } from "../primitives/index.ts";
import styles from "./Button.module.css";

export interface ButtonProps {
  label: string;
  icon?: ReactNode;
  children?: ReactNode;
  onPress?: () => void;
}

export function Button({ label, icon, children, onPress }: ButtonProps) {
  return (
    <ButtonBase className={styles.root} onClick={onPress}>
      {icon}
      {label}
      {children}
    </ButtonBase>
  );
}
`,
  );
  writeFixtureFile(
    tmpRoot,
    "packages/ui/src/components/Button.examples.tsx",
    `import { Button } from "./Button.tsx";

export function PrimaryAction() {
  return <Button label="Confirm" />;
}
`,
  );
  writeFixtureFile(
    tmpRoot,
    "packages/ui/src/components/index.ts",
    `export { Button } from "./Button.tsx";
export type { ButtonProps } from "./Button.tsx";
`,
  );

  // Layer 3: ai (consumes components; example hosted in Studio)
  writeFixtureFile(
    tmpRoot,
    "packages/ui/src/ai/ApprovalCard.module.css",
    `.card {
  background-color: var(--color-bg-elevated);
  color: var(--color-text-primary);
  border-radius: var(--radius-xl);
  padding: var(--space-4);
  font-weight: 600;
}
`,
  );
  writeFixtureFile(
    tmpRoot,
    "packages/ui/src/ai/ApprovalCard.tsx",
    `import { Button } from "../components/index.ts";
import styles from "./ApprovalCard.module.css";

export interface ApprovalCardProps {
  question: string;
  confirmLabel: string;
  onConfirm?: () => void;
}

export function ApprovalCard({ question, confirmLabel, onConfirm }: ApprovalCardProps) {
  return (
    <section className={styles.card}>
      <p>{question}</p>
      <Button label={confirmLabel} onPress={onConfirm} />
    </section>
  );
}
`,
  );
  writeFixtureFile(
    tmpRoot,
    "packages/ui/src/ai/index.ts",
    `export { ApprovalCard } from "./ApprovalCard.tsx";
export type { ApprovalCardProps } from "./ApprovalCard.tsx";
`,
  );

  // Studio-hosted deterministic example for ai/ApprovalCard
  writeFixtureFile(
    tmpRoot,
    "apps/ui-docs/src/examples/ai/ApprovalCard.examples.tsx",
    `import { ApprovalCard } from "../../../../../packages/ui/src/ai/index.ts";

export function SingleShotApproval() {
  return <ApprovalCard question="Update draft title?" confirmLabel="Approve once" />;
}
`,
  );
  writeFixtureFile(
    tmpRoot,
    "apps/ui-docs/src/Studio.module.css",
    `.shell {
  background-color: var(--color-bg-canvas);
  color: var(--color-text-primary);
  height: 100%;
}
`,
  );
  writeFixtureFile(
    tmpRoot,
    "apps/ui-docs/src/App.tsx",
    `import "../../../packages/ui/src/foundation/tokens.css";
import { PrimaryAction } from "../../../packages/ui/src/components/Button.examples.tsx";
import { SingleShotApproval } from "./examples/ai/ApprovalCard.examples.tsx";
import styles from "./Studio.module.css";

export function StudioApp() {
  return (
    <main className={styles.shell}>
      <PrimaryAction />
      <SingleShotApproval />
    </main>
  );
}
`,
  );

  // Layer 5: application (consumes ONLY public exports of components / ai / foundation tokens)
  writeFixtureFile(
    tmpRoot,
    "apps/web/src/App.module.css",
    `.viewport {
  background-color: var(--color-bg-canvas);
  color: var(--color-text-primary);
  height: 100%;
}
`,
  );
  writeFixtureFile(
    tmpRoot,
    "apps/web/src/App.tsx",
    `import "@silan/ui/foundation/tokens.css";
import { Button } from "@silan/ui/components";
import { ApprovalCard } from "../../../packages/ui/src/ai/index.ts";
import styles from "./App.module.css";

export function App() {
  return (
    <div className={styles.viewport}>
      <Button label="Save" />
      <ApprovalCard question="Send summary?" confirmLabel="Approve once" />
    </div>
  );
}
`,
  );

  regenerateManifestInFixture(tmpRoot);
  return tmpRoot;
}

function mutateManifest(rootDir: string, fn: (manifest: Record<string, unknown>) => void): void {
  const dest = path.join(rootDir, MANIFEST_REL_PATH);
  const manifest = JSON.parse(fs.readFileSync(dest, "utf8")) as Record<string, unknown>;
  fn(manifest);
  fs.writeFileSync(dest, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
}

function assertLogoOnlyFails(t: TestContext, label: string, mutate: (dir: string) => void, expected: RegExp): void {
  const tmpRoot = createLogoOnlyFixture(t);
  mutate(tmpRoot);
  const result = validateDesignSystem(tmpRoot);
  assert.ok(
    result.errors.some((err) => expected.test(err)),
    `Case '${label}' expected error matching ${expected}, got: ${JSON.stringify(result.errors)}`,
  );
}

function assert7LayerFails(t: TestContext, label: string, mutate: (dir: string) => void, expected: RegExp): void {
  const tmpRoot = createValid7LayerFixture(t);
  mutate(tmpRoot);
  const result = validateDesignSystem(tmpRoot);
  assert.ok(
    result.errors.some((err) => expected.test(err)),
    `Case '${label}' expected error matching ${expected}, got: ${JSON.stringify(result.errors)}`,
  );
}

function listNonIgnoredFilesUnder(rootDir: string, relDir: string): string[] {
  const absDir = path.join(rootDir, relDir);
  if (!fs.existsSync(absDir)) return [];
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const name of fs.readdirSync(dir).sort()) {
      if (IGNORED_NAMES.has(name) || name === ".env" || name.startsWith(".env.")) continue;
      const full = path.join(dir, name);
      const st = fs.lstatSync(full);
      if (st.isDirectory()) walk(full);
      else out.push(path.relative(rootDir, full).split(path.sep).join("/"));
    }
  };
  walk(absDir);
  return out;
}

test("DESIGN-SYSTEM-V2: Repository manifest v2, 7-layer contract, 6 retained logos, 0 components reality, and CLI --check pass", () => {
  const result = validateDesignSystem(ROOT);
  assert.deepStrictEqual(result.errors, [], `Design system v2 gate failed:\n${result.errors.join("\n")}`);
  assert.ok(result.manifest !== null);
  assert.equal(result.manifest.schemaVersion, 2);
  assert.equal(result.manifest.generator, GENERATOR_REL_PATH);
  assert.deepStrictEqual(Object.keys(result.manifest.layers), CANONICAL_LAYERS);
  assert.deepStrictEqual(result.manifest.primitivesAdapterPackages, [...CANONICAL_PRIMITIVES_ADAPTER_PACKAGES]);
  assert.deepStrictEqual(result.manifest.cssPolicy, CANONICAL_CSS_POLICY);
  assert.deepStrictEqual([...result.manifest.assets].sort(), [...CANONICAL_ASSETS].sort());
  assert.deepStrictEqual(result.manifest.tokens, []);
  assert.deepStrictEqual(result.manifest.components, []);

  // Guard Stage 2 precondition: workspace currently retains ONLY the 6 standalone logos (0 components)
  const actualFrontendFiles = [
    ...listNonIgnoredFilesUnder(ROOT, "packages/ui"),
    ...listNonIgnoredFilesUnder(ROOT, "apps/web"),
    ...listNonIgnoredFilesUnder(ROOT, "apps/ui-docs"),
  ].sort();
  assert.deepStrictEqual(actualFrontendFiles, [...CANONICAL_ASSETS].sort());

  // Verify generator CLI --check passes directly
  const stdout = execFileSync(process.execPath, [path.join(ROOT, GENERATOR_REL_PATH), "--check"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.match(stdout, /Design System Gate v2 check PASSED/);
});

test("DESIGN-SYSTEM-V2 (positive): Empty future source directories under packages/ui/src, apps/web/src, and apps/ui-docs/src pass", (t) => {
  const tmpRoot = createLogoOnlyFixture(t);
  for (const layer of ["foundation", "brand", "primitives", "components", "ai", "patterns"]) {
    fs.mkdirSync(path.join(tmpRoot, "packages/ui/src", layer), { recursive: true });
  }
  fs.mkdirSync(path.join(tmpRoot, "apps/web/src"), { recursive: true });
  fs.mkdirSync(path.join(tmpRoot, "apps/ui-docs/src"), { recursive: true });
  fs.writeFileSync(path.join(tmpRoot, "packages/ui/src/.DS_Store"), "", "utf8");
  assert.deepStrictEqual(validateDesignSystem(tmpRoot).errors, []);
});

test("DESIGN-SYSTEM-V2 (positive): Valid 7-layer micro-fixture (tokens.css + primitives/@base-ui + components + ai + Studio examples + apps/web) passes real oxc-parser + postcss gate", (t) => {
  const tmpRoot = createValid7LayerFixture(t);
  const result = validateDesignSystem(tmpRoot);
  assert.deepStrictEqual(result.errors, [], `Valid 7-layer fixture unexpectedly failed:\n${result.errors.join("\n")}`);
  assert.ok(result.manifest !== null);
  assert.equal(result.manifest.schemaVersion, 2);
  assert.ok(result.manifest.tokens.includes("--color-accent-solid"));
  assert.ok(result.manifest.tokens.includes("--radius-md"));
  assert.ok(result.manifest.tokens.includes("--weight-medium"));

  const byId = new Map(result.manifest.components.map((c) => [c.id, c]));
  assert.deepStrictEqual([...byId.keys()].sort(), ["ai/ApprovalCard", "components/Button"]);

  const btn = byId.get("components/Button")!;
  assert.equal(btn.layer, "components");
  assert.equal(btn.entry, "packages/ui/src/components/Button.tsx");
  assert.equal(btn.barrel, "packages/ui/src/components/index.ts");
  assert.deepStrictEqual(btn.slots, ["children", "icon"]);
  assert.ok(btn.props.some((p) => p.name === "label" && p.required === true));
  assert.deepStrictEqual(btn.examples, [
    { name: "PrimaryAction", file: "packages/ui/src/components/Button.examples.tsx", exportName: "PrimaryAction" },
  ]);

  const card = byId.get("ai/ApprovalCard")!;
  assert.deepStrictEqual(card.examples, [
    { name: "SingleShotApproval", file: "apps/ui-docs/src/examples/ai/ApprovalCard.examples.tsx", exportName: "SingleShotApproval" },
  ]);

  // Verify CLI --check passes against the populated 7-layer fixture
  const cliOut = execFileSync(
    process.execPath,
    [path.join(ROOT, GENERATOR_REL_PATH), "--check", "--root", tmpRoot],
    { cwd: ROOT, encoding: "utf8" },
  );
  assert.match(cliOut, /Design System Gate v2 check PASSED.*components=2/);
});

test("DESIGN-SYSTEM-V2 (negative): Rejects malformed manifest, schema/policy drift, layer DAG violations, and brand terms", (t) => {
  assertLogoOnlyFails(t, "malformed JSON", (d) => writeFixtureFile(d, MANIFEST_REL_PATH, "{ broken"), /Invalid JSON/);
  assertLogoOnlyFails(t, "v1 schemaVersion", (d) => mutateManifest(d, (m) => { m.schemaVersion = 1; }), /schemaVersion must be 2/);
  assertLogoOnlyFails(t, "wrong generator", (d) => mutateManifest(d, (m) => { m.generator = "scripts/fake.ts"; }), /manifest\.generator must be/);
  assertLogoOnlyFails(t, "unknown top-level key", (d) => mutateManifest(d, (m) => { m.themePreset = "cobalt"; }), /Unknown top-level key 'themePreset'/);
  assertLogoOnlyFails(t, "missing layer", (d) => mutateManifest(d, (m) => { delete (m.layers as Record<string, string[]>).patterns; }), /Missing required layer 'patterns'/);
  assertLogoOnlyFails(t, "unknown layer", (d) => mutateManifest(d, (m) => { (m.layers as Record<string, string[]>).legacy = []; }), /Unknown layer 'legacy'/);
  assertLogoOnlyFails(t, "reverse dep (foundation -> brand)", (d) => mutateManifest(d, (m) => { (m.layers as Record<string, string[]>).foundation = ["brand"]; }), /Reverse dependency forbidden: 'foundation'/);
  assertLogoOnlyFails(t, "cycle detection", (d) => mutateManifest(d, (m) => { (m.layers as Record<string, string[]>).foundation = ["brand"]; }), /Cycle detected in manifest\.layers/);
  assertLogoOnlyFails(t, "sibling cross-dep (brand -> primitives)", (d) => mutateManifest(d, (m) => { (m.layers as Record<string, string[]>).brand.push("primitives"); }), /Forbidden cross-layer dependency: 'brand' cannot depend on 'primitives'/);
  assertLogoOnlyFails(t, "application -> primitives in manifest", (d) => mutateManifest(d, (m) => { (m.layers as Record<string, string[]>).application.push("primitives"); }), /cannot depend directly on 'primitives'/);
  assertLogoOnlyFails(t, "self-dependency", (d) => mutateManifest(d, (m) => { (m.layers as Record<string, string[]>).components.push("components"); }), /Self-dependency is forbidden/);
  assertLogoOnlyFails(t, "dropped canonical edge", (d) => mutateManifest(d, (m) => { (m.layers as Record<string, string[]>).brand = []; }), /Missing canonical dependency 'foundation'/);
  assertLogoOnlyFails(t, "weakened cssPolicy", (d) => mutateManifest(d, (m) => { (m.cssPolicy as Record<string, unknown>).forbidBackdropBlur = false; }), /manifest\.cssPolicy drifted/);
  assertLogoOnlyFails(t, "removed @base-ui/react adapter guard", (d) => mutateManifest(d, (m) => { m.primitivesAdapterPackages = []; }), /primitivesAdapterPackages must match/);

  const sampleTerm = BANNED_BRAND_TERMS[0];
  assert.ok(sampleTerm);
  assertLogoOnlyFails(t, "raw banned brand term in manifest", (d) => mutateManifest(d, (m) => { (m.assets as string[]).push(`packages/ui/logo/${sampleTerm}.svg`); }), /banned legacy brand term/);
  const escaped = [...sampleTerm].map((ch) => `\\u${ch.codePointAt(0)!.toString(16).padStart(4, "0")}`).join("");
  assertLogoOnlyFails(t, "escaped banned brand term in manifest", (d) => {
    const manifestPath = path.join(d, MANIFEST_REL_PATH);
    fs.writeFileSync(manifestPath, fs.readFileSync(manifestPath, "utf8").replace('"tokens": []', `"tokens": ["--${escaped}"]`), "utf8");
  }, /escaped banned legacy brand term/);
});

test("DESIGN-SYSTEM-V2 (negative): Rejects asset path escapes, symlinks, corrupt/missing logos, and unregistered logos", (t) => {
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-ds-outside-"));
  t.after(() => fs.rmSync(outsideDir, { recursive: true, force: true }));
  const outsideSvg = path.join(outsideDir, "escape.svg");
  fs.writeFileSync(outsideSvg, "<svg></svg>\n", "utf8");

  assertLogoOnlyFails(t, "parent traversal", (d) => mutateManifest(d, (m) => { (m.assets as string[]).push("../escape.svg"); }), /Invalid or escaping asset path/);
  assertLogoOnlyFails(t, "absolute path", (d) => mutateManifest(d, (m) => { (m.assets as string[]).push(outsideSvg); }), /Invalid or escaping asset path/);
  assertLogoOnlyFails(t, "ignored dir segment", (d) => mutateManifest(d, (m) => { (m.assets as string[]).push("packages/ui/logo/dist/fake.svg"); }), /Invalid or escaping asset path/);
  assertLogoOnlyFails(t, "non-logo repo file", (d) => {
    writeFixtureFile(d, "README.md", "# Silan\n");
    mutateManifest(d, (m) => { (m.assets as string[]).push("README.md"); });
  }, /not a valid retained logo file/);
  assertLogoOnlyFails(t, "nonexistent logo", (d) => mutateManifest(d, (m) => { (m.assets as string[]).push("packages/ui/logo/silan-logo-ghost.svg"); }), /Declared logo asset does not exist/);
  assertLogoOnlyFails(t, "symlink logo escape", (d) => {
    fs.symlinkSync(outsideSvg, path.join(d, "packages/ui/logo/silan-logo-link.svg"));
    mutateManifest(d, (m) => { (m.assets as string[]).push("packages/ui/logo/silan-logo-link.svg"); });
  }, /must not be a symlink/);
  assertLogoOnlyFails(t, "corrupt ICO header", (d) => writeFixtureFile(d, "apps/web/public/favicon.ico", "not-a-real-ico"), /Invalid ICO binary signature/);
  assertLogoOnlyFails(t, "omitted retained logo", (d) => mutateManifest(d, (m) => { m.assets = (m.assets as string[]).slice(0, -1); }), /unregistered in manifest\.assets/);
});

test("DESIGN-SYSTEM-V2 (negative 1): Rejects fabricated components, fake/type-only exports, missing barrel export, and manifest drift", (t) => {
  assertLogoOnlyFails(
    t,
    "fabricated nonexistent component",
    (d) =>
      mutateManifest(d, (m) => {
        m.components = [
          {
            id: "ai/GhostCard",
            name: "GhostCard",
            layer: "ai",
            entry: "packages/ui/src/ai/GhostCard.tsx",
            barrel: "packages/ui/src/ai/index.ts",
            exportName: "GhostCard",
            props: [],
            slots: [],
            examples: [{ name: "Default", file: "packages/ui/src/ai/GhostCard.examples.tsx", exportName: "Default" }],
          },
        ];
      }),
    /entry file does not exist \(fabricated declaration\)/,
  );

  assert7LayerFails(
    t,
    "type-only fake export declared as component",
    (d) => {
      writeFixtureFile(d, "packages/ui/src/components/Ghost.tsx", "export type Ghost = { id: string };\n");
      writeFixtureFile(
        d,
        "packages/ui/src/components/index.ts",
        `export { Button } from "./Button.tsx";\nexport type { Ghost } from "./Ghost.tsx";\n`,
      );
      mutateManifest(d, (m) => {
        (m.components as unknown[]).push({
          id: "components/Ghost",
          name: "Ghost",
          layer: "components",
          entry: "packages/ui/src/components/Ghost.tsx",
          barrel: "packages/ui/src/components/index.ts",
          exportName: "Ghost",
          props: [],
          slots: [],
          examples: [{ name: "PrimaryAction", file: "packages/ui/src/components/Button.examples.tsx", exportName: "PrimaryAction" }],
        });
      });
    },
    /does not have a real non-type-only export 'Ghost'/,
  );

  assertLogoOnlyFails(
    t,
    "illegal component layer 'application'",
    (d) =>
      mutateManifest(d, (m) => {
        m.components = [
          {
            id: "application/AppShell",
            name: "AppShell",
            layer: "application",
            entry: "apps/web/src/App.tsx",
            barrel: "apps/web/src/index.ts",
            exportName: "AppShell",
            props: [],
            slots: [],
            examples: [{ name: "Default", file: "apps/ui-docs/src/examples/AppShell.examples.tsx", exportName: "Default" }],
          },
        ];
      }),
    /has invalid layer 'application'/,
  );

  assert7LayerFails(
    t,
    "stealth component exported from barrel without updating manifest",
    (d) => {
      writeFixtureFile(d, "packages/ui/src/components/Badge.tsx", `export function Badge({ text }: { text: string }) { return <span>{text}</span>; }\n`);
      writeFixtureFile(d, "packages/ui/src/components/Badge.examples.tsx", `import { Badge } from "./Badge.tsx";\nexport function Default() { return <Badge text="New" />; }\n`);
      writeFixtureFile(
        d,
        "packages/ui/src/components/index.ts",
        `export { Button } from "./Button.tsx";\nexport { Badge } from "./Badge.tsx";\n`,
      );
    },
    /out of sync with generated manifest/,
  );
});

test("DESIGN-SYSTEM-V2 (negative 2): Rejects missing deterministic examples and examples/Studio leaking fetch, daemon, WebSocket, or storage I/O", (t) => {
  assert7LayerFails(
    t,
    "component missing deterministic example file",
    (d) => {
      fs.rmSync(path.join(d, "packages/ui/src/components/Button.examples.tsx"));
    },
    /missing a deterministic \*\.examples\.tsx file/,
  );

  assert7LayerFails(
    t,
    "empty example file with zero exports",
    (d) => {
      writeFixtureFile(d, "packages/ui/src/components/Button.examples.tsx", "export {};\n");
    },
    /missing a deterministic \*\.examples\.tsx file with at least one exported example/,
  );

  assert7LayerFails(
    t,
    "example calling fetch()",
    (d) => {
      writeFixtureFile(
        d,
        "packages/ui/src/components/Button.examples.tsx",
        `import { Button } from "./Button.tsx";
export function PrimaryAction() {
  void fetch("/api/notes");
  return <Button label="Confirm" />;
}
`,
      );
    },
    /deterministic component example.*forbids runtime network\/storage I\/O 'fetch'/,
  );

  assert7LayerFails(
    t,
    "example destructuring globalThis.fetch",
    (d) => {
      writeFixtureFile(
        d,
        "packages/ui/src/components/Button.examples.tsx",
        `import { Button } from "./Button.tsx";
export function PrimaryAction() {
  const { fetch: run } = globalThis;
  void run("/api/notes");
  return <Button label="Confirm" />;
}
`,
      );
    },
    /forbids destructuring network\/storage I\/O 'globalThis\.fetch'/,
  );

  assert7LayerFails(
    t,
    "example reading localStorage",
    (d) => {
      writeFixtureFile(
        d,
        "packages/ui/src/components/Button.examples.tsx",
        `import { Button } from "./Button.tsx";
export function PrimaryAction() {
  const label = localStorage.getItem("btn") ?? "Confirm";
  return <Button label={label} />;
}
`,
      );
    },
    /deterministic component example.*forbids runtime network\/storage I\/O 'localStorage'/,
  );

  assert7LayerFails(
    t,
    "example importing apps/daemon",
    (d) => {
      writeFixtureFile(
        d,
        "packages/ui/src/components/Button.examples.tsx",
        `import { daemon } from "../../../../apps/daemon/src/index.ts";
import { Button } from "./Button.tsx";
export function PrimaryAction() {
  return <Button label={String(daemon)} />;
}
`,
      );
    },
    /imported forbidden app\/state\/daemon dependency/,
  );

  assert7LayerFails(
    t,
    "Studio app calling fetch()",
    (d) => {
      writeFixtureFile(
        d,
        "apps/ui-docs/src/App.tsx",
        `export function StudioApp() {
  void fetch("http://localhost:4731/health");
  return <main />;
}
`,
      );
    },
    /apps\/ui-docs Studio.*forbids runtime network\/storage I\/O 'fetch'/,
  );

  assert7LayerFails(
    t,
    "Studio app importing zustand / daemon client",
    (d) => {
      writeFixtureFile(
        d,
        "apps/ui-docs/src/App.tsx",
        `import { create } from "zustand";
export const useStore = create(() => ({ ok: true }));
`,
      );
    },
    /imported forbidden app\/state\/daemon dependency 'zustand'/,
  );
});

test("DESIGN-SYSTEM-V2 (negative 3): Rejects application bypassing components to import primitives or @base-ui/react / adapter packages", (t) => {
  assert7LayerFails(
    t,
    "apps/web relative import to primitives",
    (d) => {
      writeFixtureFile(
        d,
        "apps/web/src/App.tsx",
        `import { ButtonBase } from "../../../packages/ui/src/primitives/index.ts";
export function App() { return <ButtonBase>Raw</ButtonBase>; }
`,
      );
    },
    /forbidden bypass dependency: 'application' cannot import 'primitives' directly/,
  );

  assert7LayerFails(
    t,
    "apps/web bare @silan/ui/primitives import",
    (d) => {
      writeFixtureFile(
        d,
        "apps/web/src/App.tsx",
        `import { ButtonBase } from "@silan/ui/primitives";
export function App() { return <ButtonBase>Raw</ButtonBase>; }
`,
      );
    },
    /forbidden bypass dependency: 'application' cannot import 'primitives' directly/,
  );

  assert7LayerFails(
    t,
    "apps/web direct @base-ui/react import",
    (d) => {
      writeFixtureFile(
        d,
        "apps/web/src/App.tsx",
        `import { Button } from "@base-ui/react/button";
export function App() { return <Button>Bypass</Button>; }
`,
      );
    },
    /directly imported primitives adapter package '@base-ui\/react\/button'/,
  );

  assert7LayerFails(
    t,
    "apps/web dynamic import('@base-ui/react/dialog')",
    (d) => {
      writeFixtureFile(
        d,
        "apps/web/src/App.tsx",
        `export const load = () => import("@base-ui/react/dialog");
`,
      );
    },
    /directly imported primitives adapter package '@base-ui\/react\/dialog'/,
  );

  assert7LayerFails(
    t,
    "apps/web reaching into internal non-barrel component file",
    (d) => {
      writeFixtureFile(
        d,
        "apps/web/src/App.tsx",
        `import { Button } from "../../../packages/ui/src/components/Button.tsx";
export function App() { return <Button label="Bypass" />; }
`,
      );
    },
    /must consume public layer exports/,
  );

  assert7LayerFails(
    t,
    "packages/ui root index.ts re-exporting primitives (application bypass attempt)",
    (d) => {
      writeFixtureFile(d, "packages/ui/src/index.ts", `export { ButtonBase } from "./primitives/index.ts";\n`);
    },
    /root barrel '@silan\/ui' cannot re-export layer 'primitives'/,
  );

  assert7LayerFails(
    t,
    "components bypassing primitives to import @base-ui/react directly",
    (d) => {
      writeFixtureFile(
        d,
        "packages/ui/src/components/Button.tsx",
        `import { Button as BaseButton } from "@base-ui/react/button";
export function Button({ label }: { label: string }) { return <BaseButton>{label}</BaseButton>; }
`,
      );
    },
    /directly imported primitives adapter package '@base-ui\/react\/button'/,
  );
});

test("DESIGN-SYSTEM-V2 (negative 4): Rejects reverse/cross-layer imports inside packages/ui, node:* builtins, backend rings, stores, and network I/O", (t) => {
  assert7LayerFails(
    t,
    "reverse layer import (components -> ai)",
    (d) => {
      writeFixtureFile(
        d,
        "packages/ui/src/components/Button.tsx",
        `import { ApprovalCard } from "../ai/index.ts";
export function Button({ label }: { label: string }) {
  return <ApprovalCard question={label} confirmLabel={label} />;
}
`,
      );
    },
    /reverse layer dependency forbidden: 'components' \(rank 2\) cannot import higher layer 'ai' \(rank 3\)/,
  );

  assert7LayerFails(
    t,
    "CSS @import reverse layer bypass (components -> ai)",
    (d) => {
      writeFixtureFile(
        d,
        "packages/ui/src/components/Button.module.css",
        `@import "../ai/ApprovalCard.module.css";
.root { color: var(--color-text-primary); }
`,
      );
    },
    /reverse layer dependency forbidden: 'components' \(rank 2\) cannot import higher layer 'ai' \(rank 3\)/,
  );

  assert7LayerFails(
    t,
    "sibling cross-layer import (brand -> primitives)",
    (d) => {
      writeFixtureFile(
        d,
        "packages/ui/src/brand/Mark.tsx",
        `import { ButtonBase } from "../primitives/index.ts";
export function Mark() { return <ButtonBase>Silan</ButtonBase>; }
`,
      );
      writeFixtureFile(d, "packages/ui/src/brand/Mark.examples.tsx", `import { Mark } from "./Mark.tsx";\nexport function Default() { return <Mark />; }\n`);
      writeFixtureFile(d, "packages/ui/src/brand/index.ts", `export { Mark } from "./Mark.tsx";\n`);
    },
    /forbidden cross-layer dependency: 'brand' cannot import 'primitives'/,
  );

  assert7LayerFails(
    t,
    "packages/ui importing node:fs",
    (d) => {
      writeFixtureFile(
        d,
        "packages/ui/src/components/Button.tsx",
        `import fs from "node:fs";
export function Button({ label }: { label: string }) { return <button>{label}{String(Boolean(fs))}</button>; }
`,
      );
    },
    /forbidden Node builtin 'node:fs'/,
  );

  assert7LayerFails(
    t,
    "packages/ui importing packages/kernel",
    (d) => {
      writeFixtureFile(
        d,
        "packages/ui/src/components/Button.tsx",
        `import { kernel } from "../../../kernel/src/index.ts";
export function Button({ label }: { label: string }) { return <button>{label}{String(kernel)}</button>; }
`,
      );
    },
    /imported forbidden backend\/kernel ring 'packages\/kernel'/,
  );

  assert7LayerFails(
    t,
    "packages/ui importing packages/vm",
    (d) => {
      writeFixtureFile(
        d,
        "packages/ui/src/components/Button.tsx",
        `import { vm } from "../../../vm/src/index.ts";
export function Button({ label }: { label: string }) { return <button>{label}{String(vm)}</button>; }
`,
      );
    },
    /imported forbidden backend\/kernel ring 'packages\/vm'/,
  );

  assert7LayerFails(
    t,
    "packages/ui importing apps/daemon",
    (d) => {
      writeFixtureFile(
        d,
        "packages/ui/src/components/Button.tsx",
        `import { daemon } from "../../../../apps/daemon/src/index.ts";
export function Button({ label }: { label: string }) { return <button>{label}{String(daemon)}</button>; }
`,
      );
    },
    /imported forbidden app\/state\/daemon dependency/,
  );

  assert7LayerFails(
    t,
    "packages/ui calling fetch()",
    (d) => {
      writeFixtureFile(
        d,
        "packages/ui/src/components/Button.tsx",
        `export function Button({ label }: { label: string }) {
  return <button onClick={() => void fetch("/api/run")}>{label}</button>;
}
`,
      );
    },
    /packages\/ui pure UI layer.*forbids runtime network\/storage I\/O 'fetch'/,
  );

  {
    const tmpRoot = createValid7LayerFixture(t);
    writeFixtureFile(
      tmpRoot,
      "packages/ui/src/components/Button.tsx",
      `export function Button({ label }: { label: string }) {
  const open = () => {
    new WebSocket("ws://localhost:4731/ws");
    new EventSource("/events");
  };
  return <button onClick={open}>{label}</button>;
}
`,
    );
    const result = validateDesignSystem(tmpRoot);
    assert.ok(result.errors.some((e) => /forbids runtime network\/storage I\/O 'WebSocket'/.test(e)));
    assert.ok(result.errors.some((e) => /forbids runtime network\/storage I\/O 'EventSource'/.test(e)));
  }

  assert7LayerFails(
    t,
    "packages/ui importing zustand store",
    (d) => {
      writeFixtureFile(
        d,
        "packages/ui/src/components/Button.tsx",
        `import { useStore } from "zustand";
export function Button({ label }: { label: string }) { return <button>{label}{String(Boolean(useStore))}</button>; }
`,
      );
    },
    /imported forbidden app\/state\/daemon dependency 'zustand'/,
  );
});

test("DESIGN-SYSTEM-V2 (negative 5): CSS AST & JSX inline style guard catches hardcoded colors, border-radius, backdrop blur, vh/dvh/svh/lvh, out-of-range font-weight, and ghost tokens", (t) => {
  const cssCases: ReadonlyArray<readonly [string, string, RegExp]> = [
    ["hardcoded hex #2563EB", `.root { background: #2563EB; }\n`, /hardcoded color '#2563EB'/],
    ["hardcoded rgb()", `.root { color: rgb(20, 22, 25); }\n`, /hardcoded color 'rgb\('/],
    ["hardcoded hsl()", `.root { color: hsl(210, 50%, 50%); }\n`, /hardcoded color 'hsl\('/],
    ["hardcoded oklch()", `.root { color: oklch(0.5 0.11 245); }\n`, /hardcoded color 'oklch\('/],
    ["hardcoded named color", `.root { color: red; }\n`, /hardcoded named color 'red'/],
    ["hardcoded border-radius: 14px", `.root { border-radius: 14px; }\n`, /hardcoded border-radius value '14px'/],
    ["hardcoded raw px inside calc border-radius", `.root { border-radius: calc(var(--radius-lg) - 4px); }\n`, /hardcoded border-radius value '4px'/],
    ["backdrop-filter: blur(12px)", `.root { backdrop-filter: blur(12px); }\n`, /forbids 'backdrop-filter: blur\(12px\)'/],
    ["-webkit-backdrop-filter: blur(8px)", `.root { -webkit-backdrop-filter: saturate(180%) blur(8px); }\n`, /forbids '-webkit-backdrop-filter:/],
    ["filter: blur(4px)", `.root { filter: blur(4px); }\n`, /forbids 'filter: blur\(4px\)'/],
    ["height: 100vh", `.root { height: 100vh; }\n`, /forbids viewport height unit '100vh'/],
    ["min-height: 100dvh", `.root { min-height: 100dvh; }\n`, /forbids viewport height unit '100dvh'/],
    ["max-height: 90svh", `.root { max-height: 90svh; }\n`, /forbids viewport height unit '90svh'/],
    ["height: calc(100lvh - 48px)", `.root { height: calc(100lvh - 48px); }\n`, /forbids viewport height unit '100lvh'/],
    ["font-weight: 100", `.root { font-weight: 100; }\n`, /out-of-range font-weight '100'/],
    ["font-weight: 200", `.root { font-weight: 200; }\n`, /out-of-range font-weight '200'/],
    ["font-weight: 300", `.root { font-weight: 300; }\n`, /out-of-range font-weight '300'/],
    ["font-weight: 800", `.root { font-weight: 800; }\n`, /out-of-range font-weight '800'/],
    ["font-weight: 900", `.root { font-weight: 900; }\n`, /out-of-range font-weight '900'/],
    ["ghost undeclared CSS token", `.root { color: var(--color-nonexistent); }\n`, /undeclared CSS token '--color-nonexistent'/],
  ];

  for (const [label, css, expected] of cssCases) {
    assert7LayerFails(
      t,
      `CSS (${label})`,
      (d) => writeFixtureFile(d, "packages/ui/src/components/Button.module.css", css),
      expected,
    );
  }

  // Also ensure apps/web CSS and foundation/tokens.css enforce forbidden viewport height & blur rules
  assert7LayerFails(
    t,
    "apps/web CSS hardcoded #2563EB",
    (d) => writeFixtureFile(d, "apps/web/src/App.module.css", `.viewport { background: #2563EB; }\n`),
    /hardcoded color '#2563EB'/,
  );
  assert7LayerFails(
    t,
    "foundation/tokens.css smuggling 100vh",
    (d) => {
      const p = path.join(d, "packages/ui/src/foundation/tokens.css");
      fs.appendFileSync(p, "\n:root { --bad-height: 100vh; }\n", "utf8");
    },
    /forbids viewport height unit '100vh'/,
  );

  assert7LayerFails(
    t,
    "foundation/tokens.css smuggling blur(12px) in custom property",
    (d) => {
      const p = path.join(d, "packages/ui/src/foundation/tokens.css");
      fs.appendFileSync(p, "\n:root { --glass-blur: blur(12px); }\n", "utf8");
    },
    /forbids blur\(\.\.\.\) inside custom property '--glass-blur:/,
  );

  // JSX inline style anti-bypass check: assert ALL 5 drift classes are individually caught
  {
    const tmpRoot = createValid7LayerFixture(t);
    writeFixtureFile(
      tmpRoot,
      "packages/ui/src/components/Button.tsx",
      `export function Button({ label }: { label: string }) {
  return (
    <button style={{ backgroundColor: "#2563EB", borderRadius: 14, backdropFilter: "blur(12px)", height: "100vh", fontWeight: 300 }}>
      {label}
    </button>
  );
}
`,
    );
    const result = validateDesignSystem(tmpRoot);
    assert.ok(result.errors.some((e) => /JSX inline style hardcoded color '#2563EB'/.test(e)));
    assert.ok(result.errors.some((e) => /JSX inline style 'borderRadius: 14' forbids hardcoded numeric border-radius/.test(e)));
    assert.ok(result.errors.some((e) => /JSX inline style 'backdropFilter' forbids blur/.test(e)));
    assert.ok(result.errors.some((e) => /JSX inline style 'height' forbids viewport height unit/.test(e)));
    assert.ok(result.errors.some((e) => /JSX inline style out-of-range font-weight '300'/.test(e)));
  }
});

test("DESIGN-SYSTEM-V2 (negative 6): Rejects unauthorized directories, extensions, stray files, and symlinks under packages/ui, apps/web, and apps/ui-docs", (t) => {
  for (const [label, relPath, content, expected] of [
    ["packages/ui outside src/logo", "packages/ui/components/Button.tsx", "export const Button = () => null;\n", /Unauthorized directory under packages\/ui/],
    ["unknown layer dir under packages/ui/src", "packages/ui/src/nested/script", "#!/bin/sh\n", /Unauthorized layer directory 'nested'/],
    ["unlisted .vue extension", "packages/ui/src/components/Card.vue", "<template></template>\n", /Unauthorized file extension '\.vue'/],
    ["unlisted .mdx extension in Studio", "apps/ui-docs/src/button.mdx", "# Button\n", /Unauthorized file extension '\.mdx'/],
    ["stray root file under packages/ui/src", "packages/ui/src/stray.ts", "export const x = 1;\n", /Unauthorized file directly under packages\/ui\/src/],
    ["stray file at packages/ui root", "packages/ui/hack.sh", "#!/bin/sh\n", /Unauthorized file at packages\/ui root/],
    ["unregistered logo beside retained logos", "apps/web/public/extra.svg", "<svg></svg>\n", /unregistered in manifest\.assets/],
  ] as const) {
    assert7LayerFails(
      t,
      label,
      (d) => writeFixtureFile(d, relPath, content),
      expected,
    );
  }

  assert7LayerFails(
    t,
    "symlink inside packages/ui/src/components",
    (d) => {
      fs.symlinkSync(
        path.join(d, "packages/ui/src/components/Button.tsx"),
        path.join(d, "packages/ui/src/components/LinkButton.tsx"),
      );
    },
    /Unauthorized symlink in frontend root 'packages\/ui'/,
  );
});
