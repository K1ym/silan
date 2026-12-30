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

function writeFixtureFile(rootDir: string, relPath: string, content: string): void {
  const full = path.join(rootDir, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, "utf8");
}

function createLogoOnlyFixture(t: TestContext): string {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "silan-design-system-v2-"));
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));
  for (const rel of CANONICAL_ASSETS) {
    const dest = path.join(tmpRoot, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(ROOT, rel), dest);
  }
  regenerateManifestInFixture(tmpRoot);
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
          "./foundation/tokens.css": "./src/foundation/tokens.css",
          "./brand": "./src/brand/index.ts",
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

test("DESIGN-SYSTEM-V2: Repository manifest v2, 7-layer contract, 6 retained logos, and CLI --check pass", () => {
  const result = validateDesignSystem(ROOT);
  assert.deepStrictEqual(result.errors, [], `Design system v2 gate failed:\n${result.errors.join("\n")}`);
  assert.ok(result.manifest !== null);
  assert.equal(result.manifest.schemaVersion, 2);
  assert.equal(result.manifest.generator, GENERATOR_REL_PATH);
  assert.deepStrictEqual(Object.keys(result.manifest.layers), CANONICAL_LAYERS);
  assert.deepStrictEqual(result.manifest.primitivesAdapterPackages, [...CANONICAL_PRIMITIVES_ADAPTER_PACKAGES]);
  assert.deepStrictEqual(result.manifest.cssPolicy, CANONICAL_CSS_POLICY);
  assert.deepStrictEqual([...result.manifest.assets].sort(), [...CANONICAL_ASSETS].sort());

  if (fs.existsSync(path.join(ROOT, "packages/ui/src/foundation/tokens.css"))) {
    assert.ok(result.manifest.tokens.length > 0, "Expected populated tokens when tokens.css exists");
  } else {
    assert.equal(result.manifest.tokens.length, 0);
    assert.equal(result.manifest.components.length, 0);
  }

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
    "brand layer importing @base-ui/react directly",
    (d) => {
      writeFixtureFile(
        d,
        "packages/ui/src/brand/Mark.tsx",
        `import { Button as BaseButton } from "@base-ui/react/button";
export function Mark() { return <BaseButton>Silan</BaseButton>; }
`,
      );
      writeFixtureFile(d, "packages/ui/src/brand/Mark.examples.tsx", `import { Mark } from "./Mark.tsx";\nexport function Default() { return <Mark />; }\n`);
      writeFixtureFile(d, "packages/ui/src/brand/index.ts", `export { Mark } from "./Mark.tsx";\n`);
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

test("DESIGN-SYSTEM-V2 (R1 positive): FE-W1 legal workspace files, retained logo imports, Button({ fetch }) prop, renamed exports (m1), tsconfig paths, and test node:test pass", (t) => {
  const tmpRoot = createValid7LayerFixture(t);

  // B3: FE-W1 legal config/ambient/test/public files + brand importing retained logo SVG
  writeFixtureFile(tmpRoot, "packages/ui/src/vite-env.d.ts", `/// <reference types="vite/client" />\n`);
  writeFixtureFile(tmpRoot, "packages/ui/AGENTS.md", "# packages/ui\n");
  writeFixtureFile(tmpRoot, "apps/web/tsconfig.app.json", `${JSON.stringify({ compilerOptions: { paths: { "@/*": ["./src/*"] } } }, null, 2)}\n`);
  writeFixtureFile(tmpRoot, "apps/web/AGENTS.md", "# apps/web\n");
  writeFixtureFile(tmpRoot, "apps/ui-docs/public/preview-icon.svg", "<svg viewBox=\"0 0 16 16\"></svg>\n");

  writeFixtureFile(
    tmpRoot,
    "packages/ui/src/brand/Logo.tsx",
    `import cobaltUrl from "../../logo/silan-logo-cobalt.svg?url";

export interface LogoProps {
  alt: string;
}

export function Logo({ alt }: LogoProps) {
  return <img src={cobaltUrl} alt={alt} />;
}
`,
  );
  writeFixtureFile(
    tmpRoot,
    "packages/ui/src/brand/Logo.examples.tsx",
    `import { Logo } from "./Logo.tsx";
export function DefaultLogo() { return <Logo alt="Silan" />; }
`,
  );
  writeFixtureFile(tmpRoot, "packages/ui/src/brand/index.ts", `export { Logo } from "./Logo.tsx";\n`);

  // M1: Destructured prop named `fetch` must NOT false-positive as globalThis.fetch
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
  fetch?: () => void;
}

export function Button({ label, icon, children, fetch }: ButtonProps) {
  return (
    <ButtonBase className={styles.root} onClick={fetch}>
      {icon}
      {label}
      {children}
    </ButtonBase>
  );
}
`,
  );

  // m1: Locally renamed export `export { InternalChip as Chip }` extracts Props/Slots from InternalChip
  writeFixtureFile(
    tmpRoot,
    "packages/ui/src/components/Chip.tsx",
    `import type { ReactNode } from "react";

interface InternalChipProps {
  text: string;
  leadingSlot?: ReactNode;
}

function InternalChip({ text, leadingSlot }: InternalChipProps) {
  return <span>{leadingSlot}{text}</span>;
}

export { InternalChip as Chip };
`,
  );
  writeFixtureFile(
    tmpRoot,
    "packages/ui/src/components/Chip.examples.tsx",
    `import { Chip } from "./Chip.tsx";
export function DefaultChip() { return <Chip text="Active" />; }
`,
  );
  writeFixtureFile(
    tmpRoot,
    "packages/ui/src/components/index.ts",
    `export { Button } from "./Button.tsx";
export type { ButtonProps } from "./Button.tsx";
export { Chip } from "./Chip.tsx";
`,
  );

  // Legitimate pure UI window.matchMedia in primitives
  writeFixtureFile(
    tmpRoot,
    "packages/ui/src/primitives/Motion.tsx",
    `export function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
`,
  );
  writeFixtureFile(
    tmpRoot,
    "packages/ui/src/primitives/index.ts",
    `export { ButtonBase } from "./ButtonBase.tsx";
export type { ButtonBaseProps } from "./ButtonBase.tsx";
export { prefersReducedMotion } from "./Motion.tsx";
`,
  );

  // Valid tsconfig path alias + unit test using node:test & node:assert/strict
  writeFixtureFile(tmpRoot, "apps/web/src/localHelper.ts", `export const appTitle = "Silan";\n`);
  writeFixtureFile(
    tmpRoot,
    "apps/web/src/App.tsx",
    `import "@silan/ui/foundation/tokens.css";
import cobaltLogo from "@silan/ui/logo/silan-logo-cobalt.svg";
import { Button, Chip } from "@silan/ui/components";
import { ApprovalCard } from "../../../packages/ui/src/ai/index.ts";
import { appTitle } from "@/localHelper.ts";
import styles from "./App.module.css";

export function App() {
  return (
    <div className={styles.viewport}>
      <img src={cobaltLogo} alt={appTitle} />
      <Button label="Save" />
      <Chip text="Ready" />
      <ApprovalCard question="Send summary?" confirmLabel="Approve once" />
    </div>
  );
}
`,
  );
  writeFixtureFile(
    tmpRoot,
    "apps/web/tests/ledger.test.ts",
    `import assert from "node:assert/strict";
import test from "node:test";
import { appTitle } from "../src/localHelper.ts";

test("ledger helper smoke", () => {
  assert.equal(appTitle, "Silan");
});
`,
  );

  regenerateManifestInFixture(tmpRoot);
  const result = validateDesignSystem(tmpRoot);
  assert.deepStrictEqual(result.errors, [], `FE-W1 positive fixture failed:\n${result.errors.join("\n")}`);
  assert.ok(result.manifest !== null);
  const chip = result.manifest.components.find((c) => c.id === "components/Chip");
  assert.ok(chip, "Expected components/Chip in generated manifest");
  assert.deepStrictEqual(chip.props, [
    { name: "leadingSlot", type: "ReactNode", required: false },
    { name: "text", type: "string", required: true },
  ]);
  assert.deepStrictEqual(chip.slots, ["leadingSlot"]);
});

test("DESIGN-SYSTEM-V2 (R1 negative B1): Rejects cross-layer forwarding, external re-export, export * as, export default, and two-hop smuggling in layer barrels", (t) => {
  assert7LayerFails(
    t,
    "barrel forwarding lower-layer named export (components -> primitives)",
    (d) => {
      writeFixtureFile(
        d,
        "packages/ui/src/components/index.ts",
        `export { Button } from "./Button.tsx";\nexport { ButtonBase } from "../primitives/index.ts";\n`,
      );
    },
    /cannot forward exports from outside layer 'components'/,
  );

  assert7LayerFails(
    t,
    "barrel star re-export from lower layer (components -> primitives)",
    (d) => {
      writeFixtureFile(
        d,
        "packages/ui/src/components/index.ts",
        `export { Button } from "./Button.tsx";\nexport * from "../primitives/index.ts";\n`,
      );
    },
    /cannot forward exports from outside layer 'components'/,
  );

  assert7LayerFails(
    t,
    "barrel cross-layer namespace re-export (export * as)",
    (d) => {
      writeFixtureFile(
        d,
        "packages/ui/src/components/index.ts",
        `export { Button } from "./Button.tsx";\nexport * as Prim from "../primitives/index.ts";\n`,
      );
    },
    /forbids namespace re-export 'export \* as Prim/,
  );

  assert7LayerFails(
    t,
    "barrel export default",
    (d) => {
      writeFixtureFile(
        d,
        "packages/ui/src/components/index.ts",
        `export { Button } from "./Button.tsx";\nexport default function DefaultLeak() { return null; }\n`,
      );
    },
    /forbids 'export default'/,
  );

  assert7LayerFails(
    t,
    "barrel re-exporting external npm package",
    (d) => {
      writeFixtureFile(
        d,
        "packages/ui/src/primitives/index.ts",
        `export { ButtonBase } from "./ButtonBase.tsx";\nexport { Button } from "@base-ui/react/button";\n`,
      );
    },
    /cannot re-export external module '@base-ui\/react\/button'/,
  );

  assert7LayerFails(
    t,
    "two-hop transitive cross-layer re-export smuggling",
    (d) => {
      writeFixtureFile(
        d,
        "packages/ui/src/components/Button.tsx",
        `export { ButtonBase } from "../primitives/index.ts";\nexport function Button({ label }: { label: string }) { return <button>{label}</button>; }\n`,
      );
      writeFixtureFile(d, "packages/ui/src/components/index.ts", `export * from "./Button.tsx";\n`);
    },
    /cannot forward exports from outside layer 'components'.*via 'packages\/ui\/src\/components\/Button\.tsx'/,
  );
});

test("DESIGN-SYSTEM-V2 (R1 negative B2 & m2): Rejects CSS custom-prop token spoofing, 148 W3C named colors, var(--hack) clarity, fail-closed font-weight, pure-space border-radius calc, unquoted @import, and advanced JSX inline styles", (t) => {
  const cases: ReadonlyArray<readonly [string, string, RegExp]> = [
    ["declaring --color-* outside tokens.css", `.root { --color-hack: var(--color-accent-solid); }\n`, /cannot declare reserved design token '--color-hack'/],
    ["declaring --radius-* outside tokens.css", `.root { --radius-hack: 8px; }\n`, /cannot declare reserved design token '--radius-hack'/],
    ["declaring --weight-* outside tokens.css", `.root { --weight-hack: 500; }\n`, /cannot declare reserved design token '--weight-hack'/],
    ["local custom prop with hex color", `.root { --btn-bg: #2563EB; }\n`, /hardcoded color '#2563EB' in '--btn-bg'/],
    ["local custom prop with W3C named color", `.root { --btn-bg: cornflowerblue; }\n`, /hardcoded named color 'cornflowerblue' in '--btn-bg'/],
    ["background-image linear-gradient named colors", `.root { background-image: linear-gradient(red, blue); }\n`, /hardcoded named color 'red' in 'background-image'/],
    ["border-image linear-gradient named colors", `.root { border-image: linear-gradient(rebeccapurple, white) 1; }\n`, /hardcoded named color 'rebeccapurple' in 'border-image'/],
    ["scrollbar-color raw hex", `.root { scrollbar-color: #333 #fff; }\n`, /hardcoded color '#333' in 'scrollbar-color'/],
    ["text-emphasis-color named color", `.root { text-emphasis-color: crimson; }\n`, /hardcoded named color 'crimson' in 'text-emphasis-color'/],
    ["color: var(--hack) accurate non-color-var diagnostic", `.root { --hack: 12px; color: var(--hack); }\n`, /color property 'color' must reference var\(--color-\*\) \(found var\(--hack\)\)/],
    ["font-weight calc(100 + 200)", `.root { font-weight: calc(100 + 200); }\n`, /unsupported or non-standard font-weight 'calc\(100 \+ 200\)'/],
    ["font-weight var fallback 300", `.root { font-weight: var(--weight-regular, 300); }\n`, /unsupported or non-standard font-weight 'var\(--weight-regular, 300\)'/],
    ["font-weight non-weight var(--fw)", `.root { --fw: 300; font-weight: var(--fw); }\n`, /unsupported or non-standard font-weight 'var\(--fw\)'/],
    ["m2 border-radius calc with only --space-*", `.root { border-radius: calc(var(--space-2) + var(--space-2)); }\n`, /must include at least one var\(--radius-\*\) token/],
    ["unquoted CSS @import url(...) reverse layer", `@import url(../ai/ApprovalCard.module.css);\n.root { color: var(--color-text-primary); }\n`, /reverse layer dependency forbidden: 'components' \(rank 2\) cannot import higher layer 'ai' \(rank 3\)/],
  ];

  for (const [label, css, expected] of cases) {
    assert7LayerFails(
      t,
      label,
      (d) => writeFixtureFile(d, "packages/ui/src/components/Button.module.css", css),
      expected,
    );
  }

  // Advanced JSX inline style bypasses: const binding, TSAsExpression, ConditionalExpression, border/boxShadow, backdropFilter var()
  {
    const tmpRoot = createValid7LayerFixture(t);
    writeFixtureFile(
      tmpRoot,
      "packages/ui/src/components/Button.tsx",
      `const badBox = { border: "1px solid red", boxShadow: "0 2px 4px #000" } as const;
export function Button({ label, active }: { label: string; active?: boolean }) {
  return (
    <>
      <button style={badBox}>{label}</button>
      <div style={(active ? { backgroundColor: "#2563EB" } : { backdropFilter: "var(--glass)" }) as Record<string, unknown>} />
      <span style={{ borderRadius: (14 as number) }} />
    </>
  );
}
`,
    );
    const result = validateDesignSystem(tmpRoot);
    assert.ok(result.errors.some((e) => /JSX inline style hardcoded named color 'red' in 'border'/.test(e)));
    assert.ok(result.errors.some((e) => /JSX inline style hardcoded color '#000' in 'box-shadow'/.test(e)));
    assert.ok(result.errors.some((e) => /JSX inline style hardcoded color '#2563EB'/.test(e)));
    assert.ok(result.errors.some((e) => /JSX inline style 'backdropFilter' forbids blur\(\.\.\.\) or indirect var\(\)/.test(e)));
    assert.ok(result.errors.some((e) => /JSX inline style 'borderRadius: 14' forbids hardcoded numeric border-radius/.test(e)));
  }
});

test("DESIGN-SYSTEM-V2 (R1 negative B3, M1, M3): Rejects @silan/ui traversal, TSImportType, non-literal dynamic import/require in app, unknown/bypass tsconfig aliases, globalThis/window handles, test boundary violations, and b243fd7 excluded packages", (t) => {
  // B3: @silan/ui/ path traversal & query spoofing
  for (const badSpec of [
    "@silan/ui/components/../primitives",
    "@silan/ui/components/./index.ts",
    "@silan/ui/components?raw",
  ]) {
    assert7LayerFails(
      t,
      `bad @silan/ui specifier ${badSpec}`,
      (d) => writeFixtureFile(d, "apps/web/src/App.tsx", `import x from "${badSpec}";\nexport const App = () => x;\n`),
      /invalid or path-traversing '@silan\/ui\/' specifier/,
    );
  }

  // B3: Test files STILL cannot bypass layer boundaries or import non-test Node builtins
  assert7LayerFails(
    t,
    "apps/web test bypassing into primitives",
    (d) => writeFixtureFile(d, "apps/web/tests/bad.test.ts", `import { ButtonBase } from "../../../packages/ui/src/primitives/index.ts";\nexport const x = ButtonBase;\n`),
    /forbidden bypass dependency: 'application' cannot import 'primitives' directly/,
  );
  assert7LayerFails(
    t,
    "apps/web test importing node:fs",
    (d) => writeFixtureFile(d, "apps/web/tests/bad.test.ts", `import fs from "node:fs";\nexport const x = fs;\n`),
    /forbidden Node builtin 'node:fs'/,
  );

  // M1: application non-literal import()/require(), TSImportType, unresolved alias, and tsconfig alias bypass
  assert7LayerFails(
    t,
    "application non-literal dynamic import()",
    (d) => writeFixtureFile(d, "apps/web/src/App.tsx", `export const load = (p: string) => import(p);\n`),
    /non-literal dynamic import\(\)/,
  );
  assert7LayerFails(
    t,
    "application non-literal require()",
    (d) => writeFixtureFile(d, "apps/web/src/App.tsx", `declare const require: (s: string) => unknown;\nexport const load = (p: string) => require(p);\n`),
    /non-literal require\(\)/,
  );
  assert7LayerFails(
    t,
    "application TSImportType bypassing to @base-ui/react",
    (d) => writeFixtureFile(d, "apps/web/src/App.tsx", `export type Leaked = import("@base-ui/react").ButtonProps;\n`),
    /directly imported primitives adapter package '@base-ui\/react'/,
  );
  assert7LayerFails(
    t,
    "application unresolved @/primitives alias (fail-closed)",
    (d) => writeFixtureFile(d, "apps/web/src/App.tsx", `import { ButtonBase } from "@/primitives/ButtonBase";\nexport const App = () => ButtonBase;\n`),
    /unresolved path alias '@\/primitives\/ButtonBase'/,
  );
  assert7LayerFails(
    t,
    "application tsconfig paths alias pointing to packages/ui/src/primitives",
    (d) => {
      writeFixtureFile(d, "apps/web/tsconfig.json", `${JSON.stringify({ compilerOptions: { paths: { "@prim/*": ["../../packages/ui/src/primitives/*"] } } }, null, 2)}\n`);
      writeFixtureFile(d, "apps/web/src/App.tsx", `import { ButtonBase } from "@prim/index.ts";\nexport const App = () => ButtonBase;\n`);
    },
    /forbidden bypass dependency: 'application' cannot import 'primitives' directly/,
  );

  // M1: globalThis / window / self handle escape & TSAsExpression cast inside packages/ui
  assert7LayerFails(
    t,
    "packages/ui aliasing globalThis handle",
    (d) => writeFixtureFile(d, "packages/ui/src/components/Button.tsx", `export function Button({ label }: { label: string }) { const g = globalThis; return <button>{label}{String(Boolean(g))}</button>; }\n`),
    /forbids referencing or passing global handle 'globalThis'/,
  );
  assert7LayerFails(
    t,
    "packages/ui casting (globalThis as any).fetch",
    (d) => writeFixtureFile(d, "packages/ui/src/components/Button.tsx", `export function Button({ label }: { label: string }) { void (globalThis as unknown as { fetch: (u: string) => void }).fetch("/api"); return <button>{label}</button>; }\n`),
    /forbids runtime network\/storage I\/O 'globalThis\.fetch'/,
  );
  assert7LayerFails(
    t,
    "packages/ui passing window handle to helper",
    (d) => writeFixtureFile(d, "packages/ui/src/components/Button.tsx", `function leak(w: unknown) { return w; }\nexport function Button({ label }: { label: string }) { leak(window); return <button>{label}</button>; }\n`),
    /forbids referencing or passing global handle 'window'/,
  );

  // M3: Full excluded package list synced with origin/main (b243fd7)
  for (const badPkg of [
    "tldraw",
    "@tldraw/editor",
    "expr-eval",
    "filtrex",
    "mathjs",
    "elkjs",
    "react-grid-layout",
    "sqlite-vec",
    "yjs",
  ]) {
    assert7LayerFails(
      t,
      `forbidden package '${badPkg}'`,
      (d) => writeFixtureFile(d, "apps/web/src/App.tsx", `import x from "${badPkg}";\nexport const App = () => x;\n`),
      /imported forbidden\/excluded package/,
    );
  }
});

test("DESIGN-SYSTEM-V2 (R2 positive): Nested CSS var() fallbacks, local `const fetch = onPress`, clean root barrel packages/ui/src/index.ts, Studio import.meta.glob, and exact tsconfig paths pass", (t) => {
  const tmpRoot = createValid7LayerFixture(t);

  // R2-M1: Legal nested var() fallbacks in CSS (must NOT false-positive!)
  writeFixtureFile(
    tmpRoot,
    "packages/ui/src/components/Button.module.css",
    `.root {
  background-color: var(--color-accent-solid, var(--color-text-primary));
  color: var(--color-accent-on-solid, var(--color-bg-canvas));
  border-radius: var(--radius-md, var(--radius-lg));
  font-weight: var(--weight-medium);
  padding: var(--space-2) var(--space-3);
}

.nestedCalc {
  border-radius: calc(var(--radius-lg, var(--radius-md)) - var(--space-1-5));
}
`,
  );

  // R2-m1: Local variable shadowing `const fetch = onPress` must NOT false-positive!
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
  const fetch = onPress;
  const trigger = () => {
    fetch?.();
  };
  return (
    <ButtonBase className={styles.root} onClick={trigger}>
      {icon}
      {label}
      {children}
    </ButtonBase>
  );
}
`,
  );

  // R2-B1: Clean root barrel re-exporting ONLY public application-allowed layer barrels
  writeFixtureFile(
    tmpRoot,
    "packages/ui/src/index.ts",
    `export * from "./components/index.ts";
export * from "./ai/index.ts";
`,
  );

  // R2-M3: Studio legitimately using import.meta.glob for *.examples.tsx
  writeFixtureFile(
    tmpRoot,
    "apps/ui-docs/src/App.tsx",
    `import "../../../packages/ui/src/foundation/tokens.css";
import styles from "./Studio.module.css";

export const exampleModules = import.meta.glob([
  "../../../packages/ui/src/**/*.examples.tsx",
  "./examples/**/*.examples.tsx",
]);

export function StudioApp() {
  return <main className={styles.shell}>{Object.keys(exampleModules).length}</main>;
}
`,
  );

  // R2-m3: Exact (non-wildcard) tsconfig path matches exact key only (not prefix collision!)
  writeFixtureFile(
    tmpRoot,
    "apps/web/tsconfig.json",
    `${JSON.stringify({ compilerOptions: { paths: { "@config": ["./src/config.ts"] } } }, null, 2)}\n`,
  );
  writeFixtureFile(tmpRoot, "apps/web/src/config.ts", `export const appName = "Silan";\n`);
  writeFixtureFile(
    tmpRoot,
    "apps/web/src/App.tsx",
    `import "@silan/ui/foundation/tokens.css";
import { Button } from "@silan/ui";
import { appName } from "@config";
import styles from "./App.module.css";

export function App() {
  return <div className={styles.viewport}><Button label={appName} /></div>;
}
`,
  );

  regenerateManifestInFixture(tmpRoot);
  const result = validateDesignSystem(tmpRoot);
  assert.deepStrictEqual(result.errors, [], `R2 positive fixture unexpectedly failed:\n${result.errors.join("\n")}`);
});

test("DESIGN-SYSTEM-V2 (R2 negative B1): Rejects two-hop non-relative/namespace barrel smuggling and impure packages/ui/src/index.ts root barrel", (t) => {
  assert7LayerFails(
    t,
    "two-hop non-relative re-export via helper (components -> @silan/ui/primitives)",
    (d) => {
      writeFixtureFile(d, "packages/ui/src/components/reexport.ts", `export { ButtonBase } from "@silan/ui/primitives";\n`);
      writeFixtureFile(d, "packages/ui/src/components/index.ts", `export { Button } from "./Button.tsx";\nexport * from "./reexport.ts";\n`);
    },
    /cannot re-export external module '@silan\/ui\/primitives'/,
  );

  assert7LayerFails(
    t,
    "two-hop primitives re-exporting @base-ui/react via helper",
    (d) => {
      writeFixtureFile(d, "packages/ui/src/primitives/reexport.ts", `export { Button } from "@base-ui/react/button";\n`);
      writeFixtureFile(d, "packages/ui/src/primitives/index.ts", `export { ButtonBase } from "./ButtonBase.tsx";\nexport * from "./reexport.ts";\n`);
    },
    /cannot re-export external module '@base-ui\/react\/button'/,
  );

  assert7LayerFails(
    t,
    "same-layer barrel namespace re-export hiding stealth component (export * as LocalNs)",
    (d) => {
      writeFixtureFile(d, "packages/ui/src/components/Stealth.tsx", `export function Stealth() { return <div />; }\n`);
      writeFixtureFile(d, "packages/ui/src/components/index.ts", `export { Button } from "./Button.tsx";\nexport * as LocalNs from "./Stealth.tsx";\n`);
    },
    /forbids namespace re-export 'export \* as LocalNs/,
  );

  assert7LayerFails(
    t,
    "root barrel packages/ui/src/index.ts local declaration",
    (d) => writeFixtureFile(d, "packages/ui/src/index.ts", `export function RootSneak() { return null; }\n`),
    /root barrel '@silan\/ui' cannot define local declarations/,
  );

  assert7LayerFails(
    t,
    "root barrel packages/ui/src/index.ts export default",
    (d) => writeFixtureFile(d, "packages/ui/src/index.ts", `export default function BadRoot() { return null; }\n`),
    /root barrel '@silan\/ui' forbids 'export default'/,
  );

  assert7LayerFails(
    t,
    "root barrel packages/ui/src/index.ts pointing to internal non-barrel file",
    (d) => writeFixtureFile(d, "packages/ui/src/index.ts", `export { Button } from "./components/Button.tsx";\n`),
    /root barrel '@silan\/ui' may only re-export public layer barrels/,
  );

  assert7LayerFails(
    t,
    "root barrel packages/ui/src/index.ts external re-export",
    (d) => writeFixtureFile(d, "packages/ui/src/index.ts", `export { Button } from "@base-ui/react/button";\n`),
    /root barrel '@silan\/ui' cannot re-export external module '@base-ui\/react\/button'/,
  );
});

test("DESIGN-SYSTEM-V2 (R2 negative B2, B3, m2, m3): Rejects runtime importing tests, multi-target tsconfig fallback escape, array extends, #subpath, bare ?query bypass, exact path non-prefix, and omitted package.json exports", (t) => {
  // R2-B2: Non-test runtime importing test files (with & without extension) + barrel exporting test file
  assert7LayerFails(
    t,
    "apps/web runtime importing extensionless ../tests/leak.test",
    (d) => {
      writeFixtureFile(d, "apps/web/tests/leak.test.ts", `export const leaked = 1;\n`);
      writeFixtureFile(d, "apps/web/src/App.tsx", `import { leaked } from "../tests/leak.test";\nexport const App = () => leaked;\n`);
    },
    /non-test runtime source cannot import test file/,
  );
  assert7LayerFails(
    t,
    "packages/ui component importing colocated ./evil.test",
    (d) => {
      writeFixtureFile(d, "packages/ui/src/components/evil.test.ts", `export const evil = 1;\n`);
      writeFixtureFile(d, "packages/ui/src/components/Button.tsx", `import { evil } from "./evil.test";\nexport function Button({ label }: { label: string }) { return <button>{label}{evil}</button>; }\n`);
    },
    /non-test runtime source cannot import test file/,
  );
  assert7LayerFails(
    t,
    "layer barrel re-exporting test file",
    (d) => {
      writeFixtureFile(d, "packages/ui/src/components/evil.test.ts", `export const Evil = () => null;\n`);
      writeFixtureFile(d, "packages/ui/src/components/index.ts", `export { Button } from "./Button.tsx";\nexport { Evil } from "./evil.test.ts";\n`);
    },
    /cannot re-export test file/,
  );

  // R2-B3: Multi-target tsconfig paths fallback escape
  assert7LayerFails(
    t,
    "tsconfig multi-target paths with second candidate escaping to primitives",
    (d) => {
      writeFixtureFile(
        d,
        "apps/web/tsconfig.json",
        `${JSON.stringify({ compilerOptions: { paths: { "@safe/*": ["./src/*", "../../packages/ui/src/primitives/*"] } } }, null, 2)}\n`,
      );
      writeFixtureFile(d, "apps/web/src/App.tsx", `import { ButtonBase } from "@safe/index.ts";\nexport const App = () => ButtonBase;\n`);
    },
    /forbidden bypass dependency: 'application' cannot import 'primitives' directly/,
  );

  // R2-B3: TS 5+ array `extends`
  assert7LayerFails(
    t,
    "tsconfig array extends pointing to primitives",
    (d) => {
      writeFixtureFile(d, "apps/web/tsconfig.base-a.json", `${JSON.stringify({ compilerOptions: { paths: { "@prim/*": ["../../packages/ui/src/primitives/*"] } } }, null, 2)}\n`);
      writeFixtureFile(d, "apps/web/tsconfig.base-b.json", `${JSON.stringify({ compilerOptions: { paths: { "@local/*": ["./src/*"] } } }, null, 2)}\n`);
      writeFixtureFile(d, "apps/web/tsconfig.json", `${JSON.stringify({ extends: ["./tsconfig.base-a.json", "./tsconfig.base-b.json"] }, null, 2)}\n`);
      writeFixtureFile(d, "apps/web/src/App.tsx", `import { ButtonBase } from "@prim/index.ts";\nexport const App = () => ButtonBase;\n`);
    },
    /forbidden bypass dependency: 'application' cannot import 'primitives' directly/,
  );

  // R2-B3: Unresolved `#*` subpath import fail-closed
  assert7LayerFails(
    t,
    "unresolved #primitives subpath import",
    (d) => writeFixtureFile(d, "apps/web/src/App.tsx", `import { ButtonBase } from "#primitives/button";\nexport const App = () => ButtonBase;\n`),
    /unresolved path alias '#primitives\/button'/,
  );

  // R2-B3: Bare package `?query` suffix bypass (`@base-ui/react?url`, `tldraw?import`, `node:fs?raw`)
  assert7LayerFails(
    t,
    "bare @base-ui/react?url query bypass",
    (d) => writeFixtureFile(d, "apps/web/src/App.tsx", `import x from "@base-ui/react?url";\nexport const App = () => x;\n`),
    /directly imported primitives adapter package '@base-ui\/react\?url'/,
  );
  assert7LayerFails(
    t,
    "bare tldraw?import query bypass",
    (d) => writeFixtureFile(d, "apps/web/src/App.tsx", `import x from "tldraw?import";\nexport const App = () => x;\n`),
    /imported forbidden\/excluded package 'tldraw\?import'/,
  );
  assert7LayerFails(
    t,
    "bare node:fs?raw query bypass",
    (d) => writeFixtureFile(d, "apps/web/src/App.tsx", `import x from "node:fs?raw";\nexport const App = () => x;\n`),
    /forbidden Node builtin 'node:fs\?raw'/,
  );

  // R2-m2: packages/ui/package.json omitting "exports" when public components exist
  assert7LayerFails(
    t,
    "packages/ui/package.json omitting exports map",
    (d) => writeFixtureFile(d, "packages/ui/package.json", `${JSON.stringify({ name: "@silan/ui", version: "0.0.0", type: "module" }, null, 2)}\n`),
    /packages\/ui\/package\.json must declare an "exports" map/,
  );

  // R2-m3: Exact (non-wildcard) tsconfig path must NOT match longer prefix `@base-ui/react`
  assert7LayerFails(
    t,
    "non-wildcard tsconfig key '@base' must not swallow '@base-ui/react'",
    (d) => {
      writeFixtureFile(d, "apps/web/tsconfig.json", `${JSON.stringify({ compilerOptions: { paths: { "@base": ["./src/safe.ts"] } } }, null, 2)}\n`);
      writeFixtureFile(d, "apps/web/src/App.tsx", `import { Button } from "@base-ui/react/button";\nexport const App = () => Button;\n`);
    },
    /directly imported primitives adapter package '@base-ui\/react\/button'/,
  );
});

test("DESIGN-SYSTEM-V2 (R2 negative M1, M2, M3): Rejects @IMPORT/comments, nested bad var fallbacks, filter drop-shadow, @property, let/var/spread/identifier JSX styles, TSImportEquals, bad import.meta.glob, .d.ts leaks, and document/navigator/top/eval I/O", (t) => {
  // R2-M1: CSS @IMPORT uppercase + comment, nested bad var fallbacks, filter drop-shadow, @property
  const cssCases: ReadonlyArray<readonly [string, string, RegExp]> = [
    ["uppercase @IMPORT with leading comment", `@IMPORT /* sneaky */ url(../ai/ApprovalCard.module.css);\n.root { color: var(--color-text-primary); }\n`, /reverse layer dependency forbidden/],
    ["nested var() with raw hex fallback", `.root { color: var(--color-text-primary, #ff0000); }\n`, /hardcoded color '#ff0000'/],
    ["nested var() with raw radius fallback", `.root { border-radius: var(--radius-md, 14px); }\n`, /hardcoded border-radius value '14px'/],
    ["filter drop-shadow named color", `.root { filter: drop-shadow(0 2px 4px red); }\n`, /hardcoded named color 'red' in 'filter'/],
    ["@property declaring reserved --color-*", `@property --color-sneak { syntax: "<color>"; inherits: false; initial-value: transparent; }\n`, /cannot declare reserved @property '--color-sneak'/],
    ["@property with hardcoded initial-value color", `@property --btn-glow { syntax: "<color>"; inherits: false; initial-value: #2563EB; }\n`, /@property initial-value hardcoded color '#2563EB'/],
  ];
  for (const [label, css, expected] of cssCases) {
    assert7LayerFails(t, label, (d) => writeFixtureFile(d, "packages/ui/src/components/Button.module.css", css), expected);
  }

  // R2-M2: JSX inline styles — let/var, duplicate-name shadowing, identifier prop values, JSXSpreadAttribute, reserved --color-*
  {
    const tmpRoot = createValid7LayerFixture(t);
    writeFixtureFile(
      tmpRoot,
      "packages/ui/src/components/Button.tsx",
      `let dynStyle = { color: "#2563EB" };
const c = "#112233";
const r = 14;
export function Button({ label }: { label: string }) {
  const s = { backgroundColor: "red" };
  return (
    <>
      <button style={dynStyle}>{label}</button>
      <div style={{ color: c, borderRadius: r, ["--color-hack" as string]: "var(--color-accent-solid)" }} />
      <span {...{ style: { backdropFilter: "blur(12px)" } }} />
      <p style={s} />
    </>
  );
}
export function Other() {
  const s = { backgroundColor: "var(--color-bg-canvas)" };
  return <p style={s} />;
}
`,
    );
    const result = validateDesignSystem(tmpRoot);
    assert.ok(result.errors.some((e) => /JSX inline style hardcoded color '#2563EB'/.test(e)));
    assert.ok(result.errors.some((e) => /JSX inline style hardcoded color '#112233'/.test(e)));
    assert.ok(result.errors.some((e) => /JSX inline style 'borderRadius: 14'/.test(e)));
    assert.ok(result.errors.some((e) => /JSX inline style cannot declare reserved design token '--color-hack'/.test(e)));
    assert.ok(result.errors.some((e) => /JSX inline style 'backdropFilter' forbids blur/.test(e)));
    assert.ok(result.errors.some((e) => /JSX inline style hardcoded named color 'red'/.test(e)));
  }

  // R2-M3: TSImportEqualsDeclaration, import.meta.glob escapes, ambient .d.ts leaks, host handles & eval/Function
  assert7LayerFails(
    t,
    "TSImportEqualsDeclaration importing @base-ui/react",
    (d) => writeFixtureFile(d, "apps/web/src/App.tsx", `import base = require("@base-ui/react");\nexport const App = () => base;\n`),
    /directly imported primitives adapter package '@base-ui\/react'/,
  );
  assert7LayerFails(
    t,
    "apps/web import.meta.glob targeting primitives",
    (d) => writeFixtureFile(d, "apps/web/src/App.tsx", `export const mods = import.meta.glob("../../../packages/ui/src/primitives/*.tsx");\n`),
    /forbidden bypass dependency: 'application' cannot import 'primitives' directly/,
  );
  assert7LayerFails(
    t,
    "apps/web non-literal import.meta.glob",
    (d) => writeFixtureFile(d, "apps/web/src/App.tsx", `const p = "./*.tsx";\nexport const mods = import.meta.glob(p);\n`),
    /non-literal import\.meta\.glob\(\)/,
  );
  assert7LayerFails(
    t,
    "ambient apps/web/src/ambient.d.ts importing tldraw and @base-ui/react",
    (d) => writeFixtureFile(d, "apps/web/src/ambient.d.ts", `export type Bad1 = import("tldraw").Editor;\nexport type Bad2 = import("@base-ui/react").ButtonProps;\n`),
    /imported forbidden\/excluded package 'tldraw'/,
  );

  const ioCases: ReadonlyArray<readonly [string, string, RegExp]> = [
    ["document.defaultView", `export function Button({ label }: { label: string }) { const v = document.defaultView; return <button>{label}{String(Boolean(v))}</button>; }\n`, /forbids sensitive host access 'document\.defaultView'/],
    ["aliasing document handle", `export function Button({ label }: { label: string }) { const d = document; return <button>{label}{String(Boolean(d))}</button>; }\n`, /forbids aliasing or passing host handle 'document'/],
    ["destructuring navigator.sendBeacon", `export function Button({ label }: { label: string }) { const { sendBeacon } = navigator; return <button onClick={() => void sendBeacon("/x")}>{label}</button>; }\n`, /forbids destructuring sensitive member 'navigator\.sendBeacon'/],
    ["top.fetch escape", `export function Button({ label }: { label: string }) { void top.fetch("/api"); return <button>{label}</button>; }\n`, /forbids runtime network\/storage I\/O 'top\.fetch'/],
    ["parent handle escape", `export function Button({ label }: { label: string }) { const p = parent; return <button>{label}{String(Boolean(p))}</button>; }\n`, /forbids referencing or passing global handle 'parent'/],
    ["frames handle escape", `export function Button({ label }: { label: string }) { const f = frames; return <button>{label}{String(Boolean(f))}</button>; }\n`, /forbids referencing or passing global handle 'frames'/],
    ["eval() call", `export function Button({ label }: { label: string }) { eval("1+1"); return <button>{label}</button>; }\n`, /forbids runtime network\/storage I\/O 'eval'/],
    ["new Function() call", `export function Button({ label }: { label: string }) { const fn = new Function("return 1"); return <button>{label}{String(fn())}</button>; }\n`, /forbids runtime network\/storage I\/O 'Function'/],
  ];
  for (const [label, src, expected] of ioCases) {
    assert7LayerFails(t, label, (d) => writeFixtureFile(d, "packages/ui/src/components/Button.tsx", src), expected);
  }
});

test("DESIGN-SYSTEM-V2 (R3 positive & negative): Safe local `{ top, left }` / `parent` / `frames` bindings pass; R3-B1, R3-M2, R3-M3, R3-m1 all fail closed", (t) => {
  // R3-M1 positive: FE-W1 DOM geometry & local bindings (`{ top, left } = el.getBoundingClientRect()`, `parent = el.parentElement`, `frames = [1, 2, 3]`)
  {
    const tmpRoot = createValid7LayerFixture(t);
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

export function measureAnchor(el: { getBoundingClientRect: () => { top: number; left: number }; parentElement: { tagName: string } | null }) {
  const { top, left } = el.getBoundingClientRect();
  const parent = el.parentElement;
  const frames = [1, 2, 3];
  return top + left + frames.length + (parent ? parent.tagName.length : 0);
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
    const result = validateDesignSystem(tmpRoot);
    assert.deepStrictEqual(result.errors, [], `R3-M1 positive fixture failed:\n${result.errors.join("\n")}`);
  }

  // R3-M1 negative: tainted initializers for `top` still fail closed!
  assert7LayerFails(
    t,
    "R3-M1 tainted const top = window.top",
    (d) => writeFixtureFile(d, "packages/ui/src/components/Button.tsx", `export function Button({ label }: { label: string }) { const top = window.top; return <button>{label}{String(Boolean(top))}</button>; }\n`),
    /forbids accessing or casting global handle 'window\.top'/,
  );
  assert7LayerFails(
    t,
    "R3-M1 tainted const top = top",
    (d) => writeFixtureFile(d, "packages/ui/src/components/Button.tsx", `export function Button({ label }: { label: string }) { const top = top; return <button>{label}{String(Boolean(top))}</button>; }\n`),
    /forbids referencing or passing global handle 'top'/,
  );
  assert7LayerFails(
    t,
    "R3-M1 tainted const top = document.defaultView",
    (d) => writeFixtureFile(d, "packages/ui/src/components/Button.tsx", `export function Button({ label }: { label: string }) { const top = document.defaultView; return <button>{label}{String(Boolean(top))}</button>; }\n`),
    /forbids sensitive host access 'document\.defaultView'/,
  );

  // R3-B1: packages/ui internal layer importing root barrel `@silan/ui` or `../index.ts`
  assert7LayerFails(
    t,
    "R3-B1 components importing @silan/ui root barrel",
    (d) => {
      writeFixtureFile(d, "packages/ui/src/index.ts", `export * from "./ai/index.ts";\n`);
      writeFixtureFile(d, "packages/ui/src/components/Button.tsx", `import { ApprovalCard } from "@silan/ui";\nexport function Button({ label }: { label: string }) { return <ApprovalCard question={label} confirmLabel={label} />; }\n`);
    },
    /cannot import root barrel '@silan\/ui'/,
  );
  assert7LayerFails(
    t,
    "R3-B1 primitives importing ../index.ts root barrel",
    (d) => {
      writeFixtureFile(d, "packages/ui/src/index.ts", `export * from "./components/index.ts";\n`);
      writeFixtureFile(d, "packages/ui/src/primitives/ButtonBase.tsx", `import { Button } from "../index.ts";\nexport function ButtonBase() { return <Button label="loop" />; }\n`);
    },
    /cannot import root barrel '@silan\/ui'/,
  );

  // R3-M2: import.meta.glob post-wildcard `..`, package root glob covering tests/, brace expansion `{tests,src}`
  assert7LayerFails(
    t,
    "R3-M2 import.meta.glob post-wildcard .. traversal",
    (d) => writeFixtureFile(d, "apps/web/src/App.tsx", `export const mods = import.meta.glob("./*/../../../packages/ui/src/primitives/*.tsx");\n`),
    /forbids '\.\.' traversal after wildcard segment/,
  );
  assert7LayerFails(
    t,
    "R3-M2 import.meta.glob package root covering apps/web/tests/",
    (d) => writeFixtureFile(d, "apps/web/src/App.tsx", `export const mods = import.meta.glob("../**/*.ts");\n`),
    /non-test source cannot import\.meta\.glob package root or test files/,
  );
  assert7LayerFails(
    t,
    "R3-M2 import.meta.glob brace expansion {tests,src}",
    (d) => writeFixtureFile(d, "apps/web/src/App.tsx", `export const mods = import.meta.glob("../{tests,src}/*.ts");\n`),
    /non-test source cannot import\.meta\.glob package root or test files/,
  );

  // R3-M3: Non-test source importing `../tests` directory barrel
  assert7LayerFails(
    t,
    "R3-M3 non-test source importing ../tests directory barrel",
    (d) => {
      writeFixtureFile(d, "apps/web/tests/index.ts", `export const testOnly = 1;\n`);
      writeFixtureFile(d, "apps/web/src/App.tsx", `import { testOnly } from "../tests";\nexport const App = () => testOnly;\n`);
    },
    /non-test runtime source cannot import test file/,
  );

  // R3-m1: uppercase VAR(--color-ghost) & @silan/ui?url / @silan/ui#frag
  assert7LayerFails(
    t,
    "R3-m1 uppercase VAR(--color-ghost)",
    (d) => writeFixtureFile(d, "packages/ui/src/components/Button.module.css", `.root { color: VAR(--color-ghost); }\n`),
    /undeclared CSS token '--color-ghost'/,
  );
  assert7LayerFails(
    t,
    "R3-m1 @silan/ui?url query spoofing",
    (d) => writeFixtureFile(d, "apps/web/src/App.tsx", `import x from "@silan/ui?url";\nexport const App = () => x;\n`),
    /invalid or path-traversing '@silan\/ui\/' specifier '@silan\/ui\?url'/,
  );
  assert7LayerFails(
    t,
    "R3-m1 @silan/ui#frag hash spoofing",
    (d) => writeFixtureFile(d, "apps/web/src/App.tsx", `import x from "@silan/ui#frag";\nexport const App = () => x;\n`),
    /invalid or path-traversing '@silan\/ui\/' specifier '@silan\/ui#frag'/,
  );
});

test("DESIGN-SYSTEM-V2 (Step 0 Plan A positive & negative): Allows MIT UI libs, tailwind-theme.css token mapping, lib/fonts/notices/components.json, safe UI APIs, and @/ aliases; blocks @radix-ui, raw colors in tailwind-theme.css, and bad woff2", (t) => {
  const tmpRoot = createValid7LayerFixture(t);

  // Whitelisted root files & lib/ & fonts/
  writeFixtureFile(tmpRoot, "packages/ui/components.json", `${JSON.stringify({ style: "coss", aliases: { utils: "@/lib/utils" } }, null, 2)}\n`);
  writeFixtureFile(tmpRoot, "packages/ui/THIRD_PARTY_NOTICES.md", "# Third-Party Notices\n- coss ui (MIT)\n");
  writeFixtureFile(
    tmpRoot,
    "packages/ui/tsconfig.json",
    `${JSON.stringify({ compilerOptions: { paths: { "@/*": ["./src/*"] } } }, null, 2)}\n`,
  );
  writeFixtureFile(
    tmpRoot,
    "packages/ui/src/lib/utils.ts",
    `import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
export function cn(...inputs: ClassValue[]) { return twMerge(clsx(inputs)); }
`,
  );
  // Valid WOFF2 magic header ("wOF2")
  const woff2Abs = path.join(tmpRoot, "packages/ui/src/foundation/fonts/inter-var.woff2");
  fs.mkdirSync(path.dirname(woff2Abs), { recursive: true });
  fs.writeFileSync(woff2Abs, Buffer.from([0x77, 0x4f, 0x46, 0x32, 0x00, 0x01, 0x00, 0x00]));

  // Token-only Tailwind v4 theme mapping (ZERO raw hex/rgb colors)
  writeFixtureFile(
    tmpRoot,
    "packages/ui/src/foundation/tailwind-theme.css",
    `@custom-variant dark (&:where([data-theme="dark"], [data-theme="dark"] *));

:root {
  --background: var(--color-bg-canvas);
  --foreground: var(--color-text-primary);
  --radius: var(--radius-md);
}

@theme inline {
  --color-background: var(--background);
  --color-foreground: var(--foreground);
  --radius-md: var(--radius);
}
`,
  );

  // Registered third-party CSS variable prefixes pass while unknown Silan tokens still fail
  writeFixtureFile(
    tmpRoot,
    "packages/ui/src/components/Button.module.css",
    `.root {
  background-color: var(--background);
  color: var(--color-text-primary);
  border-radius: var(--radius-md);
  font-family: var(--font-sans);
  box-shadow: var(--shadow-sm);
  padding: var(--spacing);
  --code-fg: var(--shiki-foreground);
  --rdp-accent-color: var(--color-accent-solid);
  --tw-shadow: var(--shadow-sm);
}
`,
  );

  // components/ consuming primitives/ButtonBase, cva, @/lib/utils, navigator.clipboard, ResizeObserver, IntersectionObserver, setTimeout
  writeFixtureFile(
    tmpRoot,
    "packages/ui/src/components/Button.tsx",
    `import type { ReactNode } from "react";
import { cva } from "class-variance-authority";
import { cn } from "@/lib/utils.ts";
import { ButtonBase } from "../primitives/index.ts";
import styles from "./Button.module.css";

const btnVariants = cva("inline-flex items-center");

export interface ButtonProps {
  label: string;
  icon?: ReactNode;
  children?: ReactNode;
  onPress?: () => void;
}

export function Button({ label, icon, children, onPress }: ButtonProps) {
  const copy = () => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(label);
    }
    if (typeof window !== "undefined") {
      const id = window.setTimeout(() => onPress?.(), 0);
      window.clearTimeout(id);
    }
    void ResizeObserver;
    void IntersectionObserver;
  };
  return (
    <ButtonBase className={cn(styles.root, btnVariants())} onClick={copy}>
      {icon}
      {label}
      {children}
    </ButtonBase>
  );
}
`,
  );

  regenerateManifestInFixture(tmpRoot);
  const posRes = validateDesignSystem(tmpRoot);
  assert.deepStrictEqual(posRes.errors, [], `Step 0 positive fixture failed:\n${posRes.errors.join("\n")}`);

  // Negative checks: @radix-ui/*, ai-elements, animate-ui, raw colors in tailwind-theme.css, invalid woff2, lib I/O
  for (const banned of [
    "@radix-ui/react-dialog",
    "@radix-ui/react-slot",
    "@ai-elements/core",
    "ai-elements",
    "animate-ui",
    "@kibo-ui/kanban",
    "@tambo-ai/react",
  ]) {
    assert7LayerFails(
      t,
      `banned UI package '${banned}'`,
      (d) => writeFixtureFile(d, "packages/ui/src/components/Button.tsx", `import x from "${banned}";\nexport function Button({ label }: { label: string }) { return <button>{label}{String(x)}</button>; }\n`),
      /imported forbidden\/excluded package/,
    );
  }

  assert7LayerFails(
    t,
    "tailwind-theme.css raw hex color forbidden",
    (d) => writeFixtureFile(d, "packages/ui/src/foundation/tailwind-theme.css", `:root {\n  --background: #ffffff;\n}\n`),
    /hardcoded color '#ffffff'/,
  );

  assert7LayerFails(
    t,
    "tailwind-theme.css backdrop-filter blur forbidden",
    (d) => writeFixtureFile(d, "packages/ui/src/foundation/tailwind-theme.css", `.glass { backdrop-filter: blur(12px); }\n`),
    /forbids 'backdrop-filter: blur\(12px\)'/,
  );

  assert7LayerFails(
    t,
    "invalid WOFF2 font header rejected",
    (d) => writeFixtureFile(d, "packages/ui/src/foundation/fonts/fake.woff2", "not-a-woff2-font"),
    /Invalid WOFF2 binary signature/,
  );

  assert7LayerFails(
    t,
    "packages/ui/src/lib calling fetch() rejected",
    (d) => writeFixtureFile(d, "packages/ui/src/lib/net.ts", `export const bad = () => fetch("/api");\n`),
    /forbids runtime network\/storage I\/O 'fetch'/,
  );

  assert7LayerFails(
    t,
    "apps/web importing packages/ui/src/lib rejected",
    (d) => {
      writeFixtureFile(d, "packages/ui/src/lib/utils.ts", `export const cn = (s: string) => s;\n`);
      writeFixtureFile(d, "apps/web/src/App.tsx", `import { cn } from "../../../packages/ui/src/lib/utils.ts";\nexport const App = () => cn("x");\n`);
    },
    /cannot import internal packages\/ui helper/,
  );

  assert7LayerFails(
    t,
    "JSX className raw Tailwind palette color rejected",
    (d) =>
      writeFixtureFile(
        d,
        "packages/ui/src/components/Button.tsx",
        `export function Button({ label }: { label: string }) { return <button className="bg-blue-100 text-blue-700">{label}</button>; }\n`,
      ),
    /JSX className uses raw Tailwind color utility/,
  );

  assert7LayerFails(
    t,
    "JSX className backdrop-blur rejected",
    (d) =>
      writeFixtureFile(
        d,
        "packages/ui/src/components/Button.tsx",
        `export function Button({ label }: { label: string }) { return <button className="backdrop-blur-md">{label}</button>; }\n`,
      ),
    /JSX className forbids backdrop blur utility/,
  );

  assert7LayerFails(
    t,
    "JSX className h-screen rejected",
    (d) =>
      writeFixtureFile(
        d,
        "packages/ui/src/components/Button.tsx",
        `export function Button({ label }: { label: string }) { return <button className="min-h-screen">{label}</button>; }\n`,
      ),
    /JSX className forbids viewport height utility/,
  );

  for (const [badLabel, badClass, expectedRx] of [
    ["Tailwind arbitrary min-h-[100dvh] rejected", "min-h-[100dvh]", /JSX className forbids viewport height utility/],
    ["Tailwind arbitrary md:h-[90vh] rejected", "md:h-[90vh]", /JSX className forbids viewport height utility/],
    ["Tailwind arbitrary max-h-[calc(100svh-48px)] rejected", "max-h-[calc(100svh-48px)]", /JSX className forbids viewport height utility/],
    ["Tailwind arbitrary [backdrop-filter:blur(20px)] rejected", "[backdrop-filter:blur(20px)]", /JSX className forbids backdrop blur utility/],
    ["Tailwind arbitrary hover:[filter:blur(8px)] rejected", "hover:[filter:blur(8px)]", /JSX className forbids backdrop blur utility/],
    ["Tailwind arbitrary bg-[#F6F5F2] rejected", "bg-[#F6F5F2]", /JSX className uses raw Tailwind color utility/],
    ["Tailwind arbitrary text-[rgb(24,23,20)] rejected", "text-[rgb(24,23,20)]", /JSX className uses raw Tailwind color utility/],
    ["Tailwind arbitrary border-[rgba(255,255,255,0.8)] rejected", "border-[rgba(255,255,255,0.8)]", /JSX className uses raw Tailwind color utility/],
  ] as const) {
    assert7LayerFails(
      t,
      badLabel,
      (d) =>
        writeFixtureFile(
          d,
          "packages/ui/src/components/Button.tsx",
          `export function Button({ label }: { label: string }) { return <button className="${badClass}">{label}</button>; }\n`,
        ),
      expectedRx,
    );
  }

  assert7LayerFails(
    t,
    "unapproved external npm package in packages/ui rejected",
    (d) =>
      writeFixtureFile(
        d,
        "packages/ui/src/components/Button.tsx",
        `import something from "random-unlisted-ui-kit";\nexport function Button({ label }: { label: string }) { return <button>{label}{String(something)}</button>; }\n`,
      ),
    /imported unapproved external package/,
  );
});

test("DESIGN-SYSTEM-V2 (B1 CSS cascade order): HTML entrypoints and tokens.css lock @layer order against Vite/Rolldown chunk reordering", () => {
  const expectedLayerOrder = "@layer reset, theme, tokens, base, components, utilities;";
  for (const rel of ["apps/ui-docs/index.html", "apps/web/index.html"]) {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) continue;
    const html = fs.readFileSync(abs, "utf8");
    const styleIdx = html.indexOf(`<style>${expectedLayerOrder}</style>`);
    const headIdx = html.indexOf("<head>");
    const headCloseIdx = html.indexOf("</head>");
    assert.ok(
      headIdx !== -1 && styleIdx > headIdx && styleIdx < headCloseIdx,
      `${rel} must declare <style>${expectedLayerOrder}</style> inside <head> to prevent production @layer components < base inversion`,
    );
    const firstLinkIdx = html.indexOf("<link");
    if (firstLinkIdx !== -1) {
      assert.ok(
        styleIdx < firstLinkIdx,
        `${rel} must declare @layer order <style> before any <link> tag`,
      );
    }
  }
  const tokensPath = path.join(ROOT, "packages/ui/src/foundation/tokens.css");
  if (fs.existsSync(tokensPath)) {
    const tokensCss = fs.readFileSync(tokensPath, "utf8");
    assert.ok(
      tokensCss.startsWith(expectedLayerOrder),
      `packages/ui/src/foundation/tokens.css must start with '${expectedLayerOrder}'`,
    );
  }
});

test("DESIGN-SYSTEM-V2 (Route A Control-Layer True Liquid Glass): Allows semantic --glass-filter-* & --blur-glass-* tokens, directional specular ::before rim & reduced-transparency fallback while blocking raw blur(40px), fallback smuggling, and spoofed tokens outside tokens.css", (t) => {
  const tmpRoot = createValid7LayerFixture(t);

  // Declare semantic control-layer True Liquid Glass tokens in tokens.css
  const tokensPath = path.join(tmpRoot, "packages/ui/src/foundation/tokens.css");
  fs.appendFileSync(
    tokensPath,
    `
:root {
  --blur-glass-control: 24px;
  --blur-glass-overlay: 32px;
  --saturate-glass-control: 190%;
  --glass-filter-control: blur(24px) saturate(1.9) brightness(1.03);
  --glass-filter-overlay: blur(32px) saturate(1.95) brightness(1.04);
  --color-cp-black: #000000;
  --color-glass-control-bg: rgba(255, 255, 255, 0.72);
  --color-liquid-glass-bg: linear-gradient(180deg, rgba(255, 255, 255, 0.64) 0%, rgba(255, 255, 255, 0.44) 100%);
  --color-liquid-glass-rim: linear-gradient(135deg, rgba(255, 255, 255, 0.96) 0%, rgba(255, 255, 255, 0.4) 45%, rgba(255, 255, 255, 0.85) 100%);
}
`,
    "utf8",
  );

  // Consume semantic True Liquid Glass in tailwind-theme.css & component CSS with ::before specular rim + reduced-transparency fallback
  writeFixtureFile(
    tmpRoot,
    "packages/ui/src/foundation/tailwind-theme.css",
    `.silan-liquid-glass {
  position: relative;
  background: var(--color-liquid-glass-bg);
  -webkit-backdrop-filter: var(--glass-filter-control);
  backdrop-filter: var(--glass-filter-control);
}
.silan-liquid-glass::before {
  content: "";
  position: absolute;
  inset: 0;
  padding: 1px;
  border-radius: inherit;
  pointer-events: none;
  background: var(--color-liquid-glass-rim);
  -webkit-mask: linear-gradient(var(--color-cp-black) 0 0) content-box, linear-gradient(var(--color-cp-black) 0 0);
  mask: linear-gradient(var(--color-cp-black) 0 0) content-box, linear-gradient(var(--color-cp-black) 0 0);
  -webkit-mask-composite: xor;
  mask-composite: exclude;
}
@media (prefers-reduced-transparency: reduce) {
  .silan-liquid-glass {
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
  }
}
`,
  );

  writeFixtureFile(
    tmpRoot,
    "packages/ui/src/components/Button.module.css",
    `.root {
  background-color: var(--color-glass-control-bg);
  color: var(--color-text-primary);
  border-radius: var(--radius-lg);
  -webkit-backdrop-filter: blur(var(--blur-glass-overlay)) saturate(180%) brightness(1.04);
  backdrop-filter: blur(var(--blur-glass-overlay)) saturate(180%) brightness(1.04);
}
`,
  );

  regenerateManifestInFixture(tmpRoot);
  const posRes = validateDesignSystem(tmpRoot);
  assert.deepStrictEqual(posRes.errors, [], `Semantic control-layer glass fixture failed:\n${posRes.errors.join("\n")}`);

  // Negative 1: Raw backdrop-filter: blur(40px) in component CSS remains blocked
  assert7LayerFails(
    t,
    "Route A raw blur(40px) blocked",
    (d) => writeFixtureFile(d, "packages/ui/src/components/Button.module.css", `.root { backdrop-filter: blur(40px); }\n`),
    /forbids 'backdrop-filter: blur\(40px\)'/,
  );

  // Negative 2: Fallback px smuggling inside blur(var(--blur-glass-control, 40px)) blocked
  assert7LayerFails(
    t,
    "Route A blur var fallback px smuggling blocked",
    (d) =>
      writeFixtureFile(
        d,
        "packages/ui/src/components/Button.module.css",
        `.root { backdrop-filter: blur(var(--blur-glass-control, 40px)); }\n`,
      ),
    /forbids 'backdrop-filter:/,
  );

  // Negative 3: Non-glass token inside blur(var(--space-4)) or var(--space-4) blocked
  assert7LayerFails(
    t,
    "Route A blur(var(--space-4)) non-glass token blocked",
    (d) =>
      writeFixtureFile(
        d,
        "packages/ui/src/components/Button.module.css",
        `.root { backdrop-filter: blur(var(--space-4)); }\n`,
      ),
    /forbids 'backdrop-filter:/,
  );

  // Negative 4: Declaring reserved --blur-glass-* or --glass-filter-* outside tokens.css blocked
  assert7LayerFails(
    t,
    "Route A spoofing --blur-glass-* in component CSS blocked",
    (d) =>
      writeFixtureFile(
        d,
        "packages/ui/src/components/Button.module.css",
        `.root { --blur-glass-hack: 40px; }\n`,
      ),
    /cannot declare reserved design token '--blur-glass-hack'/,
  );
  assert7LayerFails(
    t,
    "Route A spoofing --glass-filter-* in component CSS blocked",
    (d) =>
      writeFixtureFile(
        d,
        "packages/ui/src/components/Button.module.css",
        `.root { --glass-filter-hack: blur(40px); }\n`,
      ),
    /forbids blur\(\.\.\.\) inside custom property '--glass-filter-hack:/,
  );
});

test("DESIGN-SYSTEM-V2 (Anti-Hand-Rolling & Single-Port Vendor Isolation): Allows @silan/ui ports + react/zod/fontsource in apps/web and designated vendor ports in packages/ui; blocks raw form/tablist/toast JSX and out-of-port vendor imports", (t) => {
  // Positive: apps/web consuming @silan/ui + react + zod + @fontsource-variable/* and rendering <Input /> / <InfiniteCanvas />,
  // plus designated single-port adapters inside packages/ui (Icon -> lucide-react, InfiniteCanvas/engines/xyflow -> @xyflow/react).
  {
    const tmpRoot = createValid7LayerFixture(t);

    writeFixtureFile(
      tmpRoot,
      "packages/ui/src/components/Icon/Icon.tsx",
      `import { Check } from "lucide-react";

export interface IconProps {
  size?: number;
}

export function Icon({ size = 16 }: IconProps) {
  return <Check size={size} />;
}
`,
    );
    writeFixtureFile(
      tmpRoot,
      "packages/ui/src/components/Icon/Icon.examples.tsx",
      `import { Icon } from "./Icon.tsx";
export function DefaultIcon() {
  return <Icon />;
}
`,
    );
    writeFixtureFile(
      tmpRoot,
      "packages/ui/src/components/Input/Input.tsx",
      `export interface InputProps {
  value?: string;
  placeholder?: string;
}

export function Input({ value, placeholder }: InputProps) {
  return <input value={value} placeholder={placeholder} readOnly />;
}
`,
    );
    writeFixtureFile(
      tmpRoot,
      "packages/ui/src/components/Input/Input.examples.tsx",
      `import { Input } from "./Input.tsx";
export function DefaultInput() {
  return <Input placeholder="Search" />;
}
`,
    );
    writeFixtureFile(
      tmpRoot,
      "packages/ui/src/components/index.ts",
      `export { Button } from "./Button.tsx";
export type { ButtonProps } from "./Button.tsx";
export { Icon } from "./Icon/Icon.tsx";
export type { IconProps } from "./Icon/Icon.tsx";
export { Input } from "./Input/Input.tsx";
export type { InputProps } from "./Input/Input.tsx";
`,
    );

    writeFixtureFile(
      tmpRoot,
      "packages/ui/src/patterns/InfiniteCanvas/engines/xyflow/XyflowAdapter.tsx",
      `import { ReactFlow } from "@xyflow/react";
import "@xyflow/react/dist/style.css";

export function XyflowAdapter() {
  return <ReactFlow nodes={[]} edges={[]} />;
}
`,
    );
    writeFixtureFile(
      tmpRoot,
      "packages/ui/src/patterns/InfiniteCanvas/InfiniteCanvas.tsx",
      `import { XyflowAdapter } from "./engines/xyflow/XyflowAdapter.tsx";

export interface InfiniteCanvasProps {
  title?: string;
}

export function InfiniteCanvas({ title }: InfiniteCanvasProps) {
  return (
    <section aria-label={title ?? "Canvas"}>
      <XyflowAdapter />
    </section>
  );
}
`,
    );
    writeFixtureFile(
      tmpRoot,
      "packages/ui/src/patterns/InfiniteCanvas/InfiniteCanvas.examples.tsx",
      `import { InfiniteCanvas } from "./InfiniteCanvas.tsx";
export function DefaultCanvas() {
  return <InfiniteCanvas title="Board" />;
}
`,
    );
    writeFixtureFile(
      tmpRoot,
      "packages/ui/src/patterns/index.ts",
      `export { InfiniteCanvas } from "./InfiniteCanvas/InfiniteCanvas.tsx";
export type { InfiniteCanvasProps } from "./InfiniteCanvas/InfiniteCanvas.tsx";
`,
    );
    writeFixtureFile(
      tmpRoot,
      "packages/ui/src/index.ts",
      `export * from "./components/index.ts";
export * from "./ai/index.ts";
export * from "./patterns/index.ts";
`,
    );

    writeFixtureFile(
      tmpRoot,
      "apps/web/src/App.tsx",
      `import { useState } from "react";
import { z } from "zod";
import "@fontsource-variable/noto-serif-sc/wght.css";
import "@silan/ui/foundation/tokens.css";
import { InfiniteCanvas, Input } from "@silan/ui";
import styles from "./App.module.css";

const querySchema = z.string();

export function App() {
  const [query] = useState(() => querySchema.parse(""));
  return (
    <div className={styles.viewport}>
      <Input value={query} placeholder="Filter" />
      <InfiniteCanvas title="Workspace" />
      <span role="status" className="text-micro">Saved</span>
    </div>
  );
}
`,
    );

    regenerateManifestInFixture(tmpRoot);
    const posRes = validateDesignSystem(tmpRoot);
    assert.deepStrictEqual(
      posRes.errors,
      [],
      `Anti-Hand-Rolling & Single-Port Vendor Isolation positive fixture failed:\n${posRes.errors.join("\n")}`,
    );
  }

  // Negative 1: apps/web importing third-party UI/icon/canvas/editor/diff vendors directly
  assert7LayerFails(
    t,
    "apps/web importing @xyflow/react directly",
    (d) =>
      writeFixtureFile(
        d,
        "apps/web/src/views/Bad.tsx",
        `import { ReactFlow } from "@xyflow/react";\nexport function Bad() { return <ReactFlow />; }\n`,
      ),
    /application vendor isolation.*cannot import third-party package '@xyflow\/react' directly/,
  );
  assert7LayerFails(
    t,
    "apps/web importing lucide-react directly",
    (d) =>
      writeFixtureFile(
        d,
        "apps/web/src/views/Bad.tsx",
        `import { Check } from "lucide-react";\nexport function Bad() { return <Check />; }\n`,
      ),
    /directly imported primitives adapter package 'lucide-react'/,
  );
  assert7LayerFails(
    t,
    "apps/web importing @base-ui/react directly",
    (d) =>
      writeFixtureFile(
        d,
        "apps/web/src/views/Bad.tsx",
        `import { Dialog } from "@base-ui/react/dialog";\nexport function Bad() { return <Dialog.Root />; }\n`,
      ),
    /directly imported primitives adapter package '@base-ui\/react\/dialog'/,
  );
  assert7LayerFails(
    t,
    "apps/web importing diff directly",
    (d) =>
      writeFixtureFile(
        d,
        "apps/web/src/views/Bad.tsx",
        `import { diffLines } from "diff";\nexport const run = () => diffLines("a", "b");\n`,
      ),
    /application vendor isolation.*cannot import third-party package 'diff' directly/,
  );

  // Negative 2: apps/web hand-rolling raw form/dialog elements, role="tablist", or fixed role="status" toast chrome
  const rawJsxCases: ReadonlyArray<readonly [string, string, RegExp]> = [
    ["raw <input />", `export function Bad() { return <input type="text" />; }\n`, /forbids raw HTML form\/dialog element '<input>'/],
    ["raw <textarea />", `export function Bad() { return <textarea rows={3} />; }\n`, /forbids raw HTML form\/dialog element '<textarea>'/],
    ["raw <select />", `export function Bad() { return <select><option value="a">A</option></select>; }\n`, /forbids raw HTML form\/dialog element '<select>'/],
    ["raw <dialog />", `export function Bad() { return <dialog open>Hi</dialog>; }\n`, /forbids raw HTML form\/dialog element '<dialog>'/],
    ["raw <datalist />", `export function Bad() { return <datalist id="m"><option value="a" /></datalist>; }\n`, /forbids raw HTML form\/dialog element '<datalist>'/],
    ["hand-rolled role=\"tablist\"", `export function Bad() { return <div role="tablist" />; }\n`, /forbids hand-rolled '<div role="tablist">'/],
    ["hand-rolled expression role={\"tablist\"}", `export function Bad() { return <nav role={"tablist"} />; }\n`, /forbids hand-rolled '<nav role="tablist">'/],
    ["hand-rolled fixed role=\"status\" toast", `export function Bad() { return <div role="status" className="fixed top-4 right-4 z-50">Saved</div>; }\n`, /forbids hand-rolled fixed '<div role="status">' toast overlay/],
  ];
  for (const [label, src, expected] of rawJsxCases) {
    assert7LayerFails(
      t,
      `apps/web ${label}`,
      (d) => writeFixtureFile(d, "apps/web/src/views/Bad.tsx", src),
      expected,
    );
  }

  // Negative 3: packages/ui importing vendor packages outside their designated single-port adapter folders
  assert7LayerFails(
    t,
    "packages/ui Button importing lucide-react outside Icon/primitives",
    (d) =>
      writeFixtureFile(
        d,
        "packages/ui/src/components/Button/Button.tsx",
        `import { Check } from "lucide-react";\nexport function Button() { return <button><Check /></button>; }\n`,
      ),
    /single-port vendor isolation.*cannot import 'lucide-react' outside designated 'lucide-react' adapter scope/,
  );
  assert7LayerFails(
    t,
    "packages/ui Button importing @xyflow/react outside InfiniteCanvas/engines/xyflow",
    (d) =>
      writeFixtureFile(
        d,
        "packages/ui/src/components/Button/Button.tsx",
        `import { ReactFlow } from "@xyflow/react";\nexport function Button() { return <ReactFlow />; }\n`,
      ),
    /single-port vendor isolation.*cannot import '@xyflow\/react' outside designated '@xyflow\/react' adapter scope/,
  );
  assert7LayerFails(
    t,
    "packages/ui Button importing @base-ui/react outside primitives/",
    (d) =>
      writeFixtureFile(
        d,
        "packages/ui/src/components/Button/Button.tsx",
        `import { Button as BaseButton } from "@base-ui/react/button";\nexport function Button() { return <BaseButton>Hi</BaseButton>; }\n`,
      ),
    /single-port vendor isolation.*cannot import '@base-ui\/react\/button' outside designated '@base-ui\/react' adapter scope/,
  );
  assert7LayerFails(
    t,
    "packages/ui InfiniteCanvas facade importing @xyflow/react outside engines/xyflow/",
    (d) =>
      writeFixtureFile(
        d,
        "packages/ui/src/patterns/InfiniteCanvas/InfiniteCanvas.tsx",
        `import { ReactFlow } from "@xyflow/react";\nexport function InfiniteCanvas() { return <ReactFlow />; }\n`,
      ),
    /single-port vendor isolation.*cannot import '@xyflow\/react' outside designated '@xyflow\/react' adapter scope/,
  );
  assert7LayerFails(
    t,
    "packages/ui Button importing diff outside DiffView/",
    (d) =>
      writeFixtureFile(
        d,
        "packages/ui/src/components/Button/Button.tsx",
        `import { diffLines } from "diff";\nexport function Button() { return <button>{diffLines("a", "b").length}</button>; }\n`,
      ),
    /single-port vendor isolation.*cannot import 'diff' outside designated 'diff' adapter scope/,
  );
});
