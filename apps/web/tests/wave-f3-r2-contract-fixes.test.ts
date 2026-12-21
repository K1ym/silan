import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import module from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const srcRoot = path.resolve(import.meta.dirname, "../src");

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const base = path.join(srcRoot, specifier.slice(2));
      for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && url.endsWith(".tsx")) {
      const filePath = fileURLToPath(url);
      const raw = fs.readFileSync(filePath, "utf8");
      const out = ts.transpileModule(raw, {
        fileName: filePath,
        compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      });
      return { format: "module", source: out.outputText, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const { isDeepReadRecalcPlaybook, summarizeDeepReadResult } = await import("../src/features/playbooks/PlaybooksWorkspace.tsx");
const { isHeterogeneousModelRequiredError } = await import("../src/components/workbench/CollaborationPanel.tsx");
const { labelForScrubStore } = await import("../src/features/settings/EmergencyScrubModal.tsx");
const { extractSecretSegment } = await import("../src/components/PasteSecretCard.tsx");
const { buildAbortedPartialTurn } = await import("../src/hooks/threadStreamHelpers.ts");
const { SilanApiError } = await import("../src/api/silanTransport.ts");

test("Wave F3 R2 (RT-B2/QA-B2): deep-read-recalc-v1 matching and PlaybookRunResult Chinese summary", () => {
  assert.equal(isDeepReadRecalcPlaybook("deep-read-recalc-v1"), true);
  assert.equal(isDeepReadRecalcPlaybook("deep-read-recalc"), true);
  assert.equal(isDeepReadRecalcPlaybook("other-playbook"), false);

  const rows = summarizeDeepReadResult({
    status: "needs_replan",
    sourcesIngested: 2,
    extractedClaims: [{}, {}, {}],
    verifications: [{ passed: true }, { passed: false }],
    discrepancies: [{}],
    acceptanceResults: [{ passed: true }, { passed: false }],
  });
  assert.deepEqual(rows.map((r) => r.label), ["核验状态", "已读取资料", "提取数据声明", "重算规则", "核对差异", "验收清单"]);
  assert.equal(rows[0].value, "存在差异，建议核对");
  assert.equal(rows[3].value, "2 项（1 项未通过）");
});

test("Wave F3 R2 (RT-NB1): EmergencyScrubModal maps all 17 daemon store keys to canonical Chinese without raw snake_case or 'bot'", () => {
  const all17 = [
    "daemon_chat_turns", "daemon_bot_chat_turns", "daemon_events", "daemon_connectors",
    "daemon_collaborations", "daemon_mandates_deliberations", "cognition_memory", "cognition_notes",
    "cognition_checkpoints", "cognition_batch_items", "cognition_synthesis", "cognition_margin_notes",
    "cognition_plans", "cognition_commitments_deliberations", "cognition_tensions", "preimages", "artifacts_swept",
  ];
  for (const key of all17) {
    const label = labelForScrubStore(key);
    assert.notEqual(label, key, `Store key ${key} must not leak raw identifier`);
    assert.notEqual(label, "其他本地记录", `Store key ${key} must have explicit canonical label`);
    assert.doesNotMatch(label, /bot|_/i, `Label for ${key} must stay canonical Chinese`);
  }
});

test("Wave F3 R2 (RT-NB2 & RT-NB4): PasteSecretCard preserves full multiline PEM blocks & pre-token abort materializes aborted turn", () => {
  const pem = "-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA1234567890\n-----END RSA PRIVATE KEY-----";
  assert.equal(extractSecretSegment(`prefix ${pem} suffix`, "prefix [REDACTED] suffix"), pem);

  const aborted = buildAbortedPartialTurn(undefined, {
    speaker: { id: "silan", name: "Silan", roleLabel: "主脑", isRole: false },
    spaceId: "sp-1",
  }, 12345);
  assert.equal(aborted.stopReason, "aborted");
  assert.equal(aborted.content.kind, "answer");
  assert.equal(aborted.content.text, "");
});

test("Wave F3 R2 (QA-B1, RT-B1, RT-B3..B7, QA-NB1): source-level contract invariants across all R2 fixes", () => {
  const wb = fs.readFileSync(path.join(srcRoot, "features/space/FolderWorkbench.tsx"), "utf8");
  assert.match(wb, /id:\s*"execution"[\s\S]*show:\s*true/, "QA-B1: execution tab must stay visible when idle");

  const browser = fs.readFileSync(path.join(srcRoot, "components/workbench/ManagedBrowserPanel.tsx"), "utf8");
  const authIdx = browser.indexOf("silanClient.authorizeEffect(stagedEffectId)");
  const dispIdx = browser.indexOf("dispatchBrowserAction(spaceId");
  assert.ok(authIdx > 0 && dispIdx > authIdx, "RT-B1: ManagedBrowserPanel must authorizeEffect before dispatchBrowserAction");
  assert.match(browser, /useEffect\(\(\)\s*=>\s*\{[\s\S]*setSessionId\(null\)[\s\S]*\},\s*\[spaceId\]\)/, "RT-NB5a: reset sessionId on spaceId change");

  const connModal = fs.readFileSync(path.join(srcRoot, "features/settings/ConnectionAddModal.tsx"), "utf8");
  assert.match(connModal, /imapPort:\s*parsedImapPort/, "RT-B4: email connector config must include imapPort");
  assert.match(connModal, /smtpPort:\s*parsedSmtpPort/, "RT-B4: email connector config must include smtpPort");
  assert.match(connModal, /oauthIssuerUrl/, "RT-B4: separate OAuth issuer URL from IMAP/CalDAV host");

  const connSec = fs.readFileSync(path.join(srcRoot, "features/settings/ConnectionsDevicesSection.tsx"), "utf8");
  assert.match(connSec, /connectedMcpIds/, "RT-B5: track live MCP session state instead of inverting lifecycleState");
  assert.doesNotMatch(connSec, /handleMcpConnectToggle\(mcp,\s*mcp\.lifecycleState\s*!==\s*"active"\)/, "RT-B5: must not invert lifecycleState");

  const collab = fs.readFileSync(path.join(srcRoot, "components/workbench/CollaborationPanel.tsx"), "utf8");
  assert.match(collab, /activeSpaceIds\.includes\(spaceId\)/, "RT-B6: restrict collaborators to active space-mounted bots");
  assert.match(collab, /chosen\.length\s*<\s*2/, "RT-B6: enforce min 2 participants");
  assert.match(collab, /\.slice\(0,\s*120\)/, "RT-B6: clamp roleLabel <= 120 chars");

  const plans = fs.readFileSync(path.join(srcRoot, "components/workbench/PlanStepsPanel.tsx"), "utf8");
  assert.match(plans, /hysteresis_blocked/, "RT-B7: handle hysteresis_blocked recovery");
  assert.match(plans, /confirmCompensatingAction:\s*true/, "RT-B7: pass confirmCompensatingAction on hysteresis recovery");
  assert.doesNotMatch(plans, /step\.status\s*===\s*"running"\s*\|\|\s*step\.status\s*===\s*"ready"/, "RT-B7: restrict verifyStep strictly to running");

  const verify = fs.readFileSync(path.join(srcRoot, "components/workbench/VerificationRecipesPanel.tsx"), "utf8");
  assert.doesNotMatch(verify, /alert\.sourceWorkstreamId\s*\?\?\s*alert\.mountId/, "RT-NB5b: never fall back to alert.mountId for ack");
  assert.match(verify, /space\?\.capabilities\?\.verificationRecipes/, "RT-B3: list space-installed recipes");

  const uiComponentsCss = fs.readFileSync(path.resolve(srcRoot, "../../../packages/ui/src/styles/components.css"), "utf8");
  assert.match(uiComponentsCss, /\.silan-toast-item\s*\{[\s\S]*pointer-events:\s*none;/, "QA-NB1: passive toasts must not block clicks");
});

test("Wave F3 R3 (QA-R2-B1, QA-R2-NB1, R2-NB1..R2-NB4): homogeneous override opt-in & residual R2 polish invariants", () => {
  assert.equal(isHeterogeneousModelRequiredError(new SilanApiError(409, "HeterogeneousModelRequired", "HeterogeneousModelRequired")), true);
  assert.equal(isHeterogeneousModelRequiredError(new Error("HeterogeneousModelRequired")), true);
  assert.equal(isHeterogeneousModelRequiredError(new SilanApiError(409, "BotArchived", "BotArchived")), false);

  const collab = fs.readFileSync(path.join(srcRoot, "components/workbench/CollaborationPanel.tsx"), "utf8");
  assert.match(collab, /useState\(false\)/, "QA-R2-B1: heterogeneity remains enforced by default");
  assert.match(collab, /allowHomogeneousOverride:\s*true/, "QA-R2-B1: explicit opt-in sends allowHomogeneousOverride: true");
  assert.match(collab, /确认同模型参与并重试/, "QA-R2-B1: inline Chinese recovery action on HeterogeneousModelRequired");

  const connModal = fs.readFileSync(path.join(srcRoot, "features/settings/ConnectionAddModal.tsx"), "utf8");
  assert.match(connModal, /setAuthMode\("oauth_pkce"\)/, "QA-R2-NB1: reset authMode when modal reopens");
  assert.match(connModal, /Math\.trunc\(Number\(imapPort\)\)/, "R2-NB4: integer port truncation");

  const browser = fs.readFileSync(path.join(srcRoot, "components/workbench/ManagedBrowserPanel.tsx"), "utf8");
  assert.match(browser, /PreDispatchStateDrifted/, "R2-NB2: clear stagedEffectId on 409 state drift");

  const plans = fs.readFileSync(path.resolve(srcRoot, "../../../packages/ui/src/workspace/PlanStepsView.tsx"), "utf8");
  assert.match(plans, /runCanDispatch/, "R2-NB3: gate step dispatch on runnable run status");
  assert.match(plans, /ps === "superseded" \|\| ps === "skipped"/, "R2-NB3: allow superseded/skipped incoming edges");

  const verify = fs.readFileSync(path.join(srcRoot, "components/workbench/VerificationRecipesPanel.tsx"), "utf8");
  assert.match(verify, /\$\{spaceId \?\? "_"\}\:\$\{recipeId\}/, "R2-NB1: scope checklist/results per spaceId:recipeId");
  assert.match(verify, /await queryClient\.invalidateQueries/, "R2-NB1: await bootstrap invalidation after template install");
});
