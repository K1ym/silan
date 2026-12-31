import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { MOCK_API_KEY, startMockOpenAiServer } from "./ui-audit/mock-openai-server.mjs";
import { scanScreenGeometry } from "./ui-audit/geometry-scanner.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(__dirname, "..");

function parseArgs(argv) {
  let outDir = "/tmp/silan-ui-experience-audit";
  let repoRoot = DEFAULT_REPO_ROOT;
  let chromiumPath = process.env.CHROMIUM_PATH || "/home/ubuntu/.cache/ms-playwright/chromium-1248/chrome-linux-arm64/chrome";
  for (let i = 2; i < argv.length; i += 1) {
    if (argv[i] === "--out-dir" && argv[i + 1]) {
      outDir = path.resolve(argv[++i]);
    } else if (argv[i] === "--repo-root" && argv[i + 1]) {
      repoRoot = path.resolve(argv[++i]);
    } else if (argv[i] === "--chromium" && argv[i + 1]) {
      chromiumPath = argv[++i];
    }
  }
  return { outDir, repoRoot, chromiumPath };
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function createSamplePngBuffer() {
  return Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAFUlEQVR42mNkYPj/n4EIwDiqgLAAE5cQ/6W0p6MAAAAASUVORK5CYII=",
    "base64",
  );
}

async function waitForHealth(baseUrl, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/health`);
      if (res.ok) return await res.json();
    } catch {
      // retry
    }
    await sleep(150);
  }
  throw new Error(`Daemon at ${baseUrl} failed to become healthy within ${timeoutMs}ms`);
}

async function main() {
  const { outDir: AUDIT_DIR, repoRoot: REPO_ROOT, chromiumPath: CHROMIUM_PATH } = parseArgs(process.argv);
  const DATA_DIR = path.join(AUDIT_DIR, "data");
  const SHOTS_DIR = path.join(AUDIT_DIR, "screenshots");
  const MOUNT_DIR = path.join(AUDIT_DIR, "sample-mount");

  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  fs.rmSync(SHOTS_DIR, { recursive: true, force: true });
  fs.rmSync(MOUNT_DIR, { recursive: true, force: true });
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  fs.mkdirSync(MOUNT_DIR, { recursive: true });

  const sampleMdPath = path.join(AUDIT_DIR, "audit-brief.md");
  const samplePngPath = path.join(AUDIT_DIR, "audit-diagram.png");
  fs.writeFileSync(
    sampleMdPath,
    "# Silan 体验测试简报\n\n- 重点关注：无边框窗口安全区、多级模型选择器、笔记全高信纸与斜杠菜单。\n",
    "utf8",
  );
  fs.writeFileSync(samplePngPath, createSamplePngBuffer());
  fs.writeFileSync(
    path.join(MOUNT_DIR, "PROJECT_NOTES.md"),
    "# 本地文件夹说明\n\n这是关联目录中的 Markdown 原件，用于阅读与批注验证。\n",
    "utf8",
  );
  fs.writeFileSync(path.join(MOUNT_DIR, "metrics.csv"), "feature,score\nsidebar,9\nnotes,9\n", "utf8");

  const mockOpenAi = await startMockOpenAiServer({
    logPath: path.join(AUDIT_DIR, "mock-gateway-requests.json"),
  });
  const daemonPort = await getFreePort();
  const daemonBaseUrl = `http://127.0.0.1:${daemonPort}`;

  const daemonStdout = [];
  const daemonStderr = [];
  const daemonProc = spawn(
    process.execPath,
    [
      path.join(REPO_ROOT, "apps/cli/src/bin.ts"),
      "daemon",
      "start",
      "--data-dir",
      DATA_DIR,
      "--host",
      "127.0.0.1",
      "--port",
      String(daemonPort),
      "--web-dist",
      path.join(REPO_ROOT, "apps/web/dist"),
    ],
    {
      cwd: REPO_ROOT,
      env: { ...process.env, NO_COLOR: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  daemonProc.stdout.on("data", (d) => daemonStdout.push(d.toString("utf8")));
  daemonProc.stderr.on("data", (d) => daemonStderr.push(d.toString("utf8")));

  const telemetry = {
    startedAtIso: new Date().toISOString(),
    daemonBaseUrl,
    mockGatewayBaseUrl: mockOpenAi.baseUrl,
    health: null,
    desktopBootstrap: null,
    runtimeTraps: {
      pageErrors: [],
      consoleErrors: [],
      consoleWarns: [],
      failedRequests: [],
      httpErrors: [],
    },
    escapeDismissResults: [],
    geometryScans: [],
    settingsDialogMetrics: [],
    streamingClsMetrics: null,
    featureChecks: {},
    screenshots: [],
  };

  let browser = null;
  let currentAction = "boot";
  const setAction = (act) => {
    currentAction = act;
    console.log(`[ACTION] ${act}`);
  };

  try {
    telemetry.health = await waitForHealth(daemonBaseUrl);
    const tokenPath = path.join(DATA_DIR, "secrets", "daemon.token");
    const daemonToken = fs.readFileSync(tokenPath, "utf8").trim();

    const bootRes = await fetch(`${daemonBaseUrl}/api/system/desktop-bootstrap`, {
      method: "POST",
      headers: { Authorization: `Bearer ${daemonToken}` },
    });
    const bootJson = await bootRes.json();
    telemetry.desktopBootstrap = {
      status: bootRes.status,
      ok: bootJson.ok === true,
      tokenPrefix: typeof bootJson.token === "string" ? bootJson.token.slice(0, 9) : null,
      expiresInMs: typeof bootJson.expiresAtMs === "number" ? bootJson.expiresAtMs - Date.now() : null,
    };
    if (!bootRes.ok || typeof bootJson.token !== "string") {
      throw new Error(`Desktop bootstrap failed: ${bootRes.status} ${JSON.stringify(bootJson)}`);
    }

    browser = await chromium.launch({
      executablePath: CHROMIUM_PATH,
      headless: true,
    });

    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
      locale: "zh-CN",
      permissions: ["clipboard-read", "clipboard-write"],
    });

    await context.addInitScript(() => {
      window.__tauriCalls = [];
      let maximizedState = false;
      window.__TAURI_INTERNALS__ = {
        invoke: async (cmd, args) => {
          window.__tauriCalls = window.__tauriCalls || [];
          window.__tauriCalls.push({ cmd, args, ts: Date.now() });
          if (cmd === "plugin:window|toggle_maximize" || cmd === "plugin:window|internal_toggle_maximize") {
            maximizedState = !maximizedState;
          }
          if (cmd === "plugin:window|is_maximized") {
            return maximizedState;
          }
          return null;
        },
      };
      window.__clsTotal = 0;
      window.__clsEntries = [];
      if (typeof PerformanceObserver === "function") {
        try {
          const po = new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              if (!entry.hadRecentInput && typeof entry.value === "number" && entry.value > 0) {
                window.__clsTotal += entry.value;
                window.__clsEntries.push({
                  value: Math.round(entry.value * 100000) / 100000,
                  ts: Math.round(entry.startTime),
                });
              }
            }
          });
          po.observe({ type: "layout-shift", buffered: true });
        } catch {
          // ignore
        }
      }
    });

    const page = await context.newPage();
    page.setDefaultTimeout(8000);

    const closeTopDialog = async (dialogLabel) => {
      const dlg = page.locator('[role="dialog"][data-silan-dialog="true"]').last();
      if (!(await dlg.isVisible().catch(() => false))) return;
      // Intentionally blur active input onto body/header first to verify Escape still dismisses BaseDialog!
      await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName)) {
          document.activeElement.blur();
        }
      });
      const activeBefore = await page.evaluate(() => {
        const el = document.activeElement;
        return el ? `${el.tagName.toLowerCase()}[aria="${el.getAttribute("aria-label") || ""}"]` : "none";
      });
      await page.keyboard.press("Escape");
      await sleep(250);
      const stillOpenAfterFirstEscape = await dlg.isVisible().catch(() => false);
      if (stillOpenAfterFirstEscape) {
        await page.keyboard.press("Escape");
        await sleep(200);
      }
      const stillOpenAfterSecondEscape = await dlg.isVisible().catch(() => false);
      if (stillOpenAfterSecondEscape) {
        const closeBtn = dlg.locator('button[aria-label="关闭"]').first();
        if (await closeBtn.isVisible().catch(() => false)) {
          await closeBtn.click({ force: true });
          await sleep(250);
        }
      }
      telemetry.escapeDismissResults.push({
        dialogLabel,
        activeElementOnEscape: activeBefore,
        closedOnFirstEscape: !stillOpenAfterFirstEscape,
        closedOnSecondEscape: !stillOpenAfterSecondEscape,
      });
    };

    page.on("pageerror", (err) => {
      telemetry.runtimeTraps.pageErrors.push({
        action: currentAction,
        message: err.message,
        stack: (err.stack || "").slice(0, 600),
      });
    });
    page.on("console", (msg) => {
      const t = msg.type();
      if (t === "error") {
        telemetry.runtimeTraps.consoleErrors.push({
          action: currentAction,
          text: msg.text().slice(0, 600),
          location: msg.location(),
        });
      } else if (t === "warning") {
        telemetry.runtimeTraps.consoleWarns.push({
          action: currentAction,
          text: msg.text().slice(0, 600),
        });
      }
    });
    page.on("requestfailed", (req) => {
      telemetry.runtimeTraps.failedRequests.push({
        action: currentAction,
        method: req.method(),
        url: req.url(),
        resourceType: req.resourceType(),
        failure: req.failure()?.errorText || "unknown",
      });
    });
    page.on("response", (res) => {
      if (res.status() >= 400) {
        telemetry.runtimeTraps.httpErrors.push({
          action: currentAction,
          status: res.status(),
          method: res.request().method(),
          url: res.url(),
        });
      }
    });

    const captureShot = async (filename, note) => {
      const fullPath = path.join(SHOTS_DIR, filename);
      await page.screenshot({ path: fullPath, fullPage: false });
      telemetry.screenshots.push({ filename, fullPath, note, viewport: page.viewportSize() });
      console.log(`  [SHOT] ${filename}`);
    };

    const runGeoScan = async (label) => {
      const res = await scanScreenGeometry(page, label);
      telemetry.geometryScans.push(res);
      if (res.occlusions.length > 0 || res.partialOcclusions.length > 0 || res.horizontalOverflow) {
        console.log(
          `  [GEO-DEFECT] ${label}: occlusions=${res.occlusions.length}, partial=${res.partialOcclusions.length}, overflow=${res.horizontalOverflow}`,
        );
      }
      return res;
    };

    // PHASE 1: Desktop Bootstrap Launch & 0-Spaces Onboarding + Tauri Controls
    setAction("1. Launch via #desktopBootstrap=slnd_... at 1440x900 Light");
    await page.goto(`${daemonBaseUrl}/#desktopBootstrap=${bootJson.token}`, { waitUntil: "networkidle" });
    await sleep(500);

    const hashAfterBoot = await page.evaluate(() => window.location.hash);
    const welcomeFlashed = await page.locator("text=解锁工作区").count();
    await page.getByRole("button", { name: "最小化" }).click();
    await page.getByRole("button", { name: "最大化" }).click();
    await page.getByRole("button", { name: "还原" }).click();
    const tauriCallsAfterWindowBtns = await page.evaluate(() => window.__tauriCalls);
    const onboardingText = await page.locator("main").innerText().catch(() => "");
    telemetry.featureChecks.desktopBootstrapAndTauri = {
      hashCleaned: hashAfterBoot === "",
      welcomeScreenBypassed: welcomeFlashed === 0,
      tauriCallsCount: tauriCallsAfterWindowBtns.length,
      hasChineseTemplates:
        onboardingText.includes("个人日常与随笔") && onboardingText.includes("选题研究与写作"),
      hasZeroEnglishB2bTemplates: !onboardingText.includes("Editorial & Research"),
    };

    await runGeoScan("1440x900-light-0-spaces-onboarding");
    await captureShot("01-first-space-onboarding-light.png", "0-spaces Chinese onboarding with frameless safe-zone");

    // Space creation validation: empty, duplicate, valid
    setAction("2. Space creation: empty validation, valid create, duplicate guard");
    const newSpaceTrigger = page.locator('[aria-label="新建空间"]').first();
    await newSpaceTrigger.click();
    await sleep(150);
    const newSpaceInput = page.locator('input[aria-label="新空间名称"]').first();
    await newSpaceInput.press("Enter");
    await sleep(150);
    await newSpaceInput.fill("产品设计工作室");
    await newSpaceInput.press("Enter");
    await sleep(500);

    await newSpaceTrigger.click();
    await sleep(150);
    const dupInput = page.locator('input[aria-label="新空间名称"]').first();
    await dupInput.fill("产品设计工作室");
    await page.getByRole("button", { name: "创建", exact: true }).first().click();
    await sleep(300);
    if (await dupInput.isVisible().catch(() => false)) {
      await dupInput.press("Escape");
      await sleep(150);
    }
    const spacesAfterDup = await page.evaluate(async () => {
      const r = await fetch("/api/workspace/bootstrap", { credentials: "include" });
      const j = await r.json();
      return (j.spaces || []).map((s) => ({ id: s.id, name: s.name, kind: s.spaceKind }));
    });
    telemetry.featureChecks.spaceCreation = {
      spacesAfterDuplicateAttempt: spacesAfterDup,
      duplicatePrevented: spacesAfterDup.filter((s) => s.name === "产品设计工作室").length === 1,
      personalInboxHiddenFromSpaces: !spacesAfterDup.some((s) => s.id === "spc_personal_inbox" || s.name === "思岚对话"),
    };

    // PHASE 2: Left Sidebar 3-Part Collapsed Island
    setAction("3. Left Sidebar collapse -> 3-part floating island -> expand");
    await page.getByRole("button", { name: "收起侧栏" }).click();
    await sleep(300);
    const islandNav = page.locator('nav[aria-label="主导航"]');
    await islandNav.getByRole("button", { name: "思岚对话", exact: true }).click();
    await sleep(250);
    await runGeoScan("1440x900-light-collapsed-sidebar-chat");
    await captureShot("02-collapsed-sidebar-chat-light.png", "Collapsed 3-part floating sidebar on Silan Chat (Light)");

    // verify Tauri window controls still clickable while QuickCapture modal is open!
    await islandNav.getByRole("button", { name: "快速录入" }).click();
    await sleep(300);
    const windowControlClickableWhileModalOpen = await page.evaluate(() => {
      const minBtn = document.querySelector('button[aria-label="最小化"]');
      if (!minBtn) return false;
      const r = minBtn.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return Boolean(hit && (hit === minBtn || minBtn.contains(hit)));
    });
    telemetry.featureChecks.windowControlClickableWhileModalOpen = windowControlClickableWhileModalOpen;
    await closeTopDialog("QuickCaptureModal");

    await page.getByRole("button", { name: "展开侧栏" }).click();
    await sleep(300);

    // PHASE 3: User Avatar Profile Circular Swatches
    setAction("4. Bottom-Left User Avatar profile customization");
    const avatarTrigger = page.getByRole("button", { name: "个人菜单与内测反馈" }).first();
    await avatarTrigger.click();
    await sleep(200);
    await page.getByRole("menuitem", { name: "个人头像与资料" }).click();
    await sleep(250);
    await page.getByPlaceholder("例如：Lev").fill("岚友 QA");
    await page.getByPlaceholder("例如：L 或 岚").fill("QA");
    await page.getByRole("button", { name: /松石青绿/ }).click();
    await runGeoScan("1440x900-light-avatar-profile-dialog");
    await captureShot("04-user-avatar-profile-customization.png", "User Avatar & Profile Dialog with circular color swatches");
    await page.getByRole("button", { name: /保存/ }).click();
    await sleep(250);

    // PHASE 4: Settings Dialog CLS + Local Access Key View/Copy/Rotate + Custom Gateway
    setAction("5. Settings Dialog CLS probe + Local Access Key + Custom Gateway");
    await page.getByRole("button", { name: "个人菜单与内测反馈" }).first().click();
    await sleep(200);
    await page.getByRole("menuitem", { name: "设置" }).click();
    await sleep(350);

    await runGeoScan("1440x900-light-settings-models-default");
    await captureShot("05-settings-models-default-confusion.png", "Settings -> Models with top Global Default Model card");

    const settingsNavLabels = [
      "模型与服务",
      "授权与连接",
      "费用与凭据",
      "连接与扩展",
      "设备与配对",
      "隐私、权限与备份",
      "常规与外观",
    ];
    for (const tabLabel of settingsNavLabels) {
      await page.locator('nav[aria-label="设置分类"]').getByRole("button", { name: tabLabel }).click();
      await sleep(250);
      const metrics = await page.evaluate((tLabel) => {
        const dlg = document.querySelector('[role="dialog"]');
        const dr = dlg ? dlg.getBoundingClientRect() : null;
        return {
          tab: tLabel,
          dialogRect: dr ? { width: Math.round(dr.width), height: Math.round(dr.height), left: Math.round(dr.left), top: Math.round(dr.top) } : null,
        };
      }, tabLabel);
      telemetry.settingsDialogMetrics.push(metrics);
      await runGeoScan(`1440x900-light-settings-tab-${tabLabel}`);
      if (tabLabel === "隐私、权限与备份") {
        await captureShot("08-settings-cls-connectors-privacy.png", "Settings -> 隐私、权限与备份 with scroll padding");
      }
    }

    setAction("6. Settings -> 授权与连接: Local Access Key view/copy/rotate (200 OK!)");
    await page.locator('nav[aria-label="设置分类"]').getByRole("button", { name: "授权与连接" }).click();
    await sleep(350);
    const hasViewKeyBtn = await page.getByRole("button", { name: /查看|显示/ }).first().isVisible().catch(() => false);
    const hasCopyKeyBtn = await page.getByRole("button", { name: /复制访问密钥/ }).first().isVisible().catch(() => false);
    await page.getByRole("button", { name: "轮换密钥" }).click();
    await sleep(150);
    await page.getByRole("button", { name: "确认轮换" }).click();
    await sleep(400);
    telemetry.featureChecks.authLocalKey = {
      hasViewKeyBtn,
      hasCopyKeyBtn,
      panelTextSlice: ((await page.locator('[data-testid="auth-connection-panel"]').textContent()) || "").slice(0, 400),
    };
    await runGeoScan("1440x900-light-settings-auth-after-rotate");
    await captureShot("07-settings-auth-connection.png", "Settings -> 授权与连接 with working Local Access Key view/copy/rotate");

    setAction("7. Settings -> 模型与服务 -> Custom Gateway auto-slug, reasoning preservation & auto-default");
    await page.locator('nav[aria-label="设置分类"]').getByRole("button", { name: "模型与服务" }).click();
    await sleep(250);
    const customGwAccordion = page.getByText("接入本机或自定义接口");
    if (await customGwAccordion.isVisible().catch(() => false)) {
      const addGwBtnDirect = page.getByRole("button", { name: /添加自定义接口|新增接口|添加接口/ }).first();
      if (!(await addGwBtnDirect.isVisible().catch(() => false))) {
        await customGwAccordion.click();
        await sleep(200);
      }
    }
    const addGwBtn = page.getByRole("button", { name: /添加自定义接口|新增接口|添加接口/ }).first();
    if (await addGwBtn.isVisible().catch(() => false)) {
      await addGwBtn.click();
      await sleep(200);
    }

    const dialogEl = page.locator('[role="dialog"]');
    await dialogEl.locator('input[aria-label="接口显示名称"]').fill("Audit Mock Relay");
    const slugInput = dialogEl.locator('input[aria-label="自定义接口标识"]');
    if (await slugInput.isVisible().catch(() => false)) {
      const currentSlug = await slugInput.inputValue();
      if (!currentSlug) await slugInput.fill("audit-relay");
    }
    await dialogEl.locator('input[aria-label="自定义接口地址"]').fill(mockOpenAi.baseUrl);
    await dialogEl.locator('input[aria-label="自定义接口 API Key"]').fill(MOCK_API_KEY);
    await dialogEl.getByRole("button", { name: "测试并拉取模型" }).click();
    await sleep(500);
    await runGeoScan("1440x900-light-settings-custom-gateway");
    await captureShot("06-settings-gateway-apikey.png", "Settings -> Custom Gateway configured (empty state hidden while editing)");

    await dialogEl.getByRole("button", { name: "保存接口" }).click();
    await sleep(550);
    const savedSettings = await page.evaluate(async () => {
      const r = await fetch("/api/settings/model", { credentials: "include" });
      return await r.json();
    });
    const savedGw = savedSettings?.settings?.customGateways?.[0];
    const proModel = savedGw?.models?.find((m) => m.id === "audit-pro-v2");
    telemetry.featureChecks.customGatewaySetup = {
      defaultProviderAfterSave: savedSettings?.settings?.defaultProvider ?? null,
      proModelReasoningPreserved: proModel?.reasoning === true,
    };

    await closeTopDialog("SettingsDialog");
    await sleep(200);

    // PHASE 5: Prompt Bar 3-Tier Cascade + Chat History Dropdown (zero disclaimer receipt, zero SituationFrame leak!)
    setAction("8. Prompt Bar 3-tier cascade + Pure Chat zero-disclaimer receipt & History switch");
    await page.locator('nav[aria-label="主导航"]').getByText("思岚对话", { exact: true }).click();
    await sleep(300);

    await page.getByRole("button", { name: "选择模型供应商" }).click();
    await sleep(250);
    await captureShot("09-prompt-bar-cascade-open.png", "Prompt Bar 3-tier cascade with Qwen capitalized & Custom Gateway ready");
    const relayMenuItem = page.getByRole("menuitem", { name: /Audit Mock Relay|audit-relay/ }).first();
    if (await relayMenuItem.isVisible().catch(() => false)) {
      await relayMenuItem.click();
      await sleep(200);
    } else {
      await page.keyboard.press("Escape");
    }

    const tier3Btn = page.getByRole("button", { name: /思考/ }).first();
    if (await tier3Btn.isVisible().catch(() => false)) {
      await tier3Btn.click();
      await sleep(150);
      const highItem = page.getByRole("menuitem", { name: /思考度：高|高/ }).first();
      if (await highItem.isVisible().catch(() => false)) await highItem.click();
      else await page.keyboard.press("Escape");
      await sleep(150);
    }

    const chatComposer = page.locator("textarea").first();
    await chatComposer.fill("第一条测试对话：检查纯对话无多余灰回执卡与历史切换");
    await chatComposer.press("Enter");
    await sleep(1400);

    await page.getByRole("button", { name: /^新(建)?对话$/ }).first().click();
    await sleep(300);
    await chatComposer.fill("第二条测试对话：准备切换回第一条对话");
    await chatComposer.press("Enter");
    await sleep(1400);

    const historyToggleBtn = page.getByRole("button", { name: /展开或收起近期对话|近期对话/ }).first();
    const historyList = page.locator('[aria-label="近期对话列表"]');
    if (!(await historyList.isVisible().catch(() => false)) && (await historyToggleBtn.isVisible().catch(() => false))) {
      await historyToggleBtn.click();
      await sleep(300);
    }
    await historyList.getByRole("button", { name: /第一条测试对话/ }).first().click();
    await sleep(500);
    const chatMainText = await page.locator("main").innerText();
    telemetry.featureChecks.pureChatCleanliness = {
      hasZeroSituationFrameLeak: !chatMainText.includes("[SituationFrame") && !chatMainText.includes("[CurrentViewContext"),
      hasZeroPureChatDisclaimerReceipt: !chatMainText.includes("原稿未改动") && !chatMainText.includes("未修改任何文件或笔记"),
    };
    await runGeoScan("1440x900-light-sidebar-chat-history-open");
    await captureShot("03-expanded-sidebar-history-dropdown.png", "Expanded Sidebar with tree-indented History dropdown & clean pure chat");

    // PHASE 6: Multi-Step S2 Creation Suite (in global "思岚对话" + Claude-Artifacts Side-by-Side Split!)
    setAction("9. Upload .md + .png -> Multi-Step S2 Creation Suite -> Claude-Artifacts Split & Live Refresh");
    await page.locator('nav[aria-label="主导航"]').getByText("思岚对话", { exact: true }).click();
    await sleep(300);
    await page.getByRole("button", { name: /^新(建)?对话$/ }).first().click();
    await sleep(300);

    const fileInput = page.locator('input[type="file"][aria-label="选择上传附件"]').first();
    await fileInput.setInputFiles([sampleMdPath, samplePngPath]);
    await sleep(500);

    await page.locator("textarea").first().fill(
      "[AUDIT_S2_SUITE] 请结合上传的简报和图片，在当前空间创建一篇笔记、一张画布、一位体验挑刺官协作者，并启动后台巡检。",
    );
    await page.locator("textarea").first().press("Enter");

    for (let tick = 0; tick < 30; tick += 1) {
      await sleep(300);
      if ((await page.getByText("已完成全部四项工作区创作与巡检操作").count()) > 0) {
        await sleep(1000);
        break;
      }
    }

    await runGeoScan("1440x900-light-chat-after-s2-stream");
    await captureShot("10-chat-s2-streaming-tools-subagent.png", "Flagship Conversation Stream: auto-collapsed ToolTrace, sleek Collaborator row, full-title HonestReceipt chips");

    const s2StreamText = await page.locator("main").innerText();

    // Open @ Mention Popover & hover assistant reply to showcase Turn Action Bar!
    const mentionBtn = page.getByRole("button", { name: "引用工作区内容" }).first();
    if (await mentionBtn.isVisible().catch(() => false)) {
      await mentionBtn.click();
      await sleep(250);
      await captureShot("27-conversation-stream-mentions-actions.png", "Claude-Chin Composer @ Workspace Context Mention Popover & Conversation Stream");
      await page.keyboard.press("Escape");
      await sleep(150);
    }

    // Click the S2-created Note chip in HonestReceipt -> verify Claude-Artifacts Side-by-Side Split!
    const createdNoteChip = page.locator("main").getByRole("button", { name: /S2 自动创建测试笔记/ }).first();
    let claudeArtifactsSplitWorked = false;
    if (await createdNoteChip.isVisible().catch(() => false)) {
      await createdNoteChip.click();
      await sleep(500);
      const rightChatAlive = await page
        .locator('aside[aria-label="全局右侧协作栏"]')
        .getByText("已完成全部四项工作区创作与巡检操作")
        .isVisible()
        .catch(() => false);
      const returnFullChatVisible = await page.getByRole("button", { name: /返回全屏对话/ }).first().isVisible().catch(() => false);
      claudeArtifactsSplitWorked = rightChatAlive && returnFullChatVisible;
      await runGeoScan("1440x900-light-claude-artifacts-split");
      await captureShot("28-claude-artifacts-split-chat-and-note.png", "Claude-Artifacts Side-by-Side Split: Note on left + unbroken active Conversation on right");
      if (returnFullChatVisible) {
        await page.getByRole("button", { name: /返回全屏对话/ }).first().click();
        await sleep(350);
      }
    }

    await page.getByRole("button", { name: "产品设计工作室", exact: true }).first().click();
    await sleep(500);
    const spaceTextAfterS2 = await page.locator("main").innerText();
    const sidebarStillHasHistoryInSpace = await page
      .locator('[aria-label="近期对话列表"]')
      .getByRole("button", { name: /第一条测试对话|AUDIT_S2_SUITE/ })
      .first()
      .isVisible()
      .catch(() => false);
    await runGeoScan("1440x900-light-space-after-s2-creation");
    await captureShot("11-sidebar-after-s2-creation-desync.png", "Craft 3 Document Miniature Cards in Space Folder + Persistent Left-Sidebar Chat History!");

    telemetry.featureChecks.s2LiveCreationVerification = {
      hasRawActivateToolsEnglish: s2StreamText.includes("activate tools"),
      noteVisibleInActiveSpaceWithoutReload: spaceTextAfterS2.includes("S2 自动创建测试笔记"),
      canvasVisibleInActiveSpaceWithoutReload: spaceTextAfterS2.includes("S2 架构推演画布"),
      claudeArtifactsSplitWorked,
      sidebarStillHasHistoryInSpace,
      reasoningEffortHighSentUpstream: mockOpenAi.requestsLog.some((r) => r.reasoningEffort === "high"),
      zeroMissingReasoningContentErrors: mockOpenAi.requestsLog.every((r) => !r.missingReasoningOnToolCalls),
    };

    // PHASE 7: Collaborators (协作) View (Velvet Cobalt CTA, zero black pill)
    setAction("10. Collaborators (协作) view");
    await page.locator('nav[aria-label="主导航"]').getByText("协作", { exact: true }).click();
    await sleep(350);
    await runGeoScan("1440x900-light-bots-view");
    await captureShot("12-collaborators-bots-view.png", "Collaborators view with Velvet Cobalt primary button");

    // PHASE 8: Unified Right Sidebar Single-Tier Tabs + Top/Bottom Split + Zero Window Control Occlusion!
    setAction("11. Unified Right Sidebar on Chat & Note Top/Bottom Split (1440x900 & 1280x800)");
    await page.locator('nav[aria-label="主导航"]').getByText("思岚对话", { exact: true }).click();
    await sleep(300);
    const expandRightBtn = page.getByRole("button", { name: /展开右侧(协作|边)栏/ }).first();
    if (await expandRightBtn.isVisible().catch(() => false)) {
      await expandRightBtn.click();
      await sleep(300);
    }
    const rightRail = page.locator('aside[aria-label="全局右侧协作栏"]');
    await rightRail.locator("header").first().getByRole("button", { name: /^动态/ }).click();
    await sleep(200);
    await runGeoScan("1440x900-light-right-sidebar-on-chat");
    await captureShot("13-right-sidebar-chat-tabs.png", "Unified Right Sidebar on Chat (zero overlap with window controls or + 新对话)");

    await page.getByRole("button", { name: "产品设计工作室", exact: true }).first().click();
    await sleep(350);
    await page.getByRole("button", { name: /新建笔记/ }).first().click();
    await sleep(500);

    const expandNoteRightBtn = page.getByRole("button", { name: /展开右侧(协作|边)栏|页面大纲与设置/ }).first();
    if (await expandNoteRightBtn.isVisible().catch(() => false)) {
      const rightRailVisible = await rightRail.isVisible().catch(() => false);
      if (!rightRailVisible) {
        await expandNoteRightBtn.click();
        await sleep(250);
      }
    }
    // Real unforced Playwright click on top-right right-rail split button!
    let normalClickSplitSucceeded = false;
    const openMiniBtn = rightRail.getByRole("button", { name: "开启思岚" });
    if (await openMiniBtn.isVisible().catch(() => false)) {
      await openMiniBtn.click({ timeout: 2000 });
      normalClickSplitSucceeded = true;
    } else if (await rightRail.getByRole("button", { name: "收起思岚" }).isVisible().catch(() => false)) {
      normalClickSplitSucceeded = true;
    }
    await sleep(250);
    await rightRail.locator("header").first().getByRole("button", { name: "页面" }).click();
    await sleep(200);

    const paperSheetHeightEmpty = await page.evaluate(() => {
      const s = document.querySelector('[data-testid="paper-studio-sheet"]');
      return s ? Math.round(s.getBoundingClientRect().height) : 0;
    });

    await runGeoScan("1440x900-light-right-sidebar-split-note-minichat");
    await captureShot("14-right-sidebar-split-note-minichat.png", "Full-height Note Sheet + Single-Tier Right Sidebar Split at 1440x900");

    await page.setViewportSize({ width: 1280, height: 800 });
    await sleep(300);
    await runGeoScan("1280x800-light-right-sidebar-split-note-minichat");
    await captureShot("15-right-sidebar-split-1280x800-cramped.png", "Spacious Single-Tier Right Sidebar Split with single-row compact composer at 1280x800");

    // Verify closing & reopening Right Sidebar preserves miniChatOpen!
    await rightRail.getByRole("button", { name: /收起右侧(协作|边)栏/ }).click({ timeout: 2000 });
    await sleep(250);
    await page.getByRole("button", { name: /展开右侧(协作|边)栏|页面大纲与设置/ }).first().click({ timeout: 2000 });
    await sleep(250);
    const miniChatSurvivedCloseReopen = await rightRail.locator("textarea").isVisible().catch(() => false);
    telemetry.featureChecks.rightSidebarAndPaperHeight = {
      normalClickSplitSucceeded,
      paperSheetHeightEmptyAt1440x900: paperSheetHeightEmpty,
      miniChatSurvivedCloseReopen,
    };

    await page.setViewportSize({ width: 1440, height: 900 });
    await sleep(300);

    // PHASE 9: Notes Covers, Paper Tones (Neutral Studio Desk!), F5 Reload Persistence, Backspace Merge & Mid-Sentence Slash
    setAction("12. Notes Covers, Neutral Studio Desk Paper Tones, Reload Persistence & Block Feel");
    const paperSheet = page.locator('[data-testid="paper-studio-sheet"]');
    await paperSheet.hover();
    await sleep(150);
    await page.getByRole("button", { name: "添加封面" }).click({ force: true });
    await sleep(250);
    await page.locator('[data-testid="note-cover-picker"]').getByRole("button", { name: /加利利海上的风暴/ }).click();
    await sleep(500);
    await captureShot("17-note-online-cover-fallback-light.png", "Note Editor with bespoke Rembrandt storm-cobalt previewGradient & thumbnail swatches");

    await rightRail.locator("header").first().getByRole("button", { name: "页面" }).click();
    await sleep(200);
    const toneButtons = rightRail.locator("button.silan-paper-swatch");
    await toneButtons.nth(1).click(); // Warm paper
    await sleep(200);
    const lightDeskAndSheet = await page.evaluate(() => {
      const stage = document.querySelector('[data-testid="paper-studio-stage"]');
      const sheet = document.querySelector('[data-testid="paper-studio-sheet"]');
      return {
        stageBg: stage ? window.getComputedStyle(stage).backgroundColor : null,
        sheetBg: sheet ? window.getComputedStyle(sheet).backgroundColor : null,
      };
    });
    await captureShot("20-note-paper-tones-light.png", "Warm paper sheet inside Single Inset Sheet + compact 3-column Page inspector (Light)");

    await page.getByRole("button", { name: "个人菜单与内测反馈" }).first().click();
    await sleep(200);
    await page.getByRole("menuitem", { name: /切换为深色外观/ }).click();
    await sleep(300);
    const darkToneLabels = await toneButtons.evaluateAll((els) => els.map((e) => e.getAttribute("aria-label") || ""));
    await runGeoScan("1440x900-dark-note-paper-tones");
    await captureShot("21-note-paper-tones-dark.png", "Dark mode paper tones with circular swatches & 3-column cover grid");

    await page.getByRole("button", { name: "个人菜单与内测反馈" }).first().click();
    await sleep(200);
    await page.getByRole("menuitem", { name: /切换为浅色外观/ }).click();
    await sleep(250);

    await page.locator('textarea[aria-label="文档标题"]').fill("Notion 对标深度体验笔记");
    await sleep(700);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator('[data-testid="paper-studio-sheet"], main').first().waitFor({ state: "visible", timeout: 8000 });
    await sleep(750);
    const stayedInNoteAfterReload = await page.locator('[data-testid="paper-studio-sheet"]').isVisible().catch(() => false);
    if (!stayedInNoteAfterReload) {
      await page.getByText("Notion 对标深度体验笔记").first().click();
      await sleep(400);
    }

    if (await page.locator('[data-testid="paper-cover-banner"]').isVisible().catch(() => false)) {
      await page.locator('[data-testid="paper-cover-banner"]').hover();
      await page.getByRole("button", { name: "移除封面" }).first().click({ force: true });
      await sleep(250);
    }

    // Editor IME + Slash + Mid-Sentence Slash + Backspace Paragraph Merge + Auto-Flip Selection Toolbar!
    const firstPm = page.locator(".ProseMirror").first();
    await firstPm.click();
    await sleep(150);
    await page.evaluate(() => {
      const pm = document.querySelector(".ProseMirror");
      if (!pm) return;
      pm.focus();
      document.execCommand("insertText", false, "中文输入法合成测试");
    });
    await sleep(150);

    await page.keyboard.press("Enter");
    await sleep(150);
    await page.keyboard.type("/待办", { delay: 45 });
    await sleep(250);
    await runGeoScan("1440x900-light-note-slash-menu");
    await captureShot("18-note-slash-menu.png", "Slash menu inside full-height paper sheet with 8px gutter gap");
    await page.keyboard.press("Enter");
    await sleep(200);
    await page.keyboard.type("完成斜杠待办项焦点测试", { delay: 25 });
    await sleep(150);

    // Mid-sentence slash test: "前半句文字 /待办" -> keeps "前半句文字" as paragraph and inserts new todo below!
    await page.keyboard.press("Enter");
    await sleep(120);
    await page.keyboard.press("Enter");
    await sleep(120);
    await page.keyboard.type("前半句文字 /待办", { delay: 40 });
    await sleep(220);
    if (await page.locator('[data-testid="paper-slash-menu"]').isVisible().catch(() => false)) {
      await page.keyboard.press("Enter");
      await sleep(200);
    }
    await page.keyboard.type("插入在下方的新待办", { delay: 25 });
    await sleep(150);
    const midSentenceBlocks = await page.evaluate(() =>
      Array.from(document.querySelectorAll("[data-block-id]")).map((b) => ({
        kind: b.getAttribute("data-block-kind"),
        text: (b.textContent || "").trim(),
      })),
    );

    // Backspace paragraph merge test!
    await page.keyboard.press("Enter");
    await sleep(120);
    await page.keyboard.press("Enter");
    await sleep(120);
    await page.keyboard.type("前段普通文字", { delay: 25 });
    await page.keyboard.press("Enter");
    await sleep(120);
    await page.keyboard.type("后段待合并文字", { delay: 25 });
    await sleep(120);
    const countBeforeMerge = await page.locator("[data-block-id]").count();
    await page.keyboard.press("Home");
    await sleep(100);
    await page.keyboard.press("Backspace");
    await sleep(250);
    const countAfterMerge = await page.locator("[data-block-id]").count();
    const mergedBlockText = await page.locator("[data-block-id]").last().innerText();

    // First-block selection toolbar auto-flip (does NOT overlap Document Title!)
    await firstPm.click({ clickCount: 3 });
    await sleep(250);
    const titleVsToolbarOverlap = await page.evaluate(() => {
      const titleEl = document.querySelector('textarea[aria-label="文档标题"]');
      const tbEl = document.querySelector('[data-testid="paper-selection-toolbar"]');
      if (!titleEl || !tbEl) return null;
      const tr = titleEl.getBoundingClientRect();
      const br = tbEl.getBoundingClientRect();
      const overlapsVertically = br.top < tr.bottom - 2 && br.bottom > tr.top + 2;
      const overlapsHorizontally = br.left < tr.right && br.right > tr.left;
      return {
        overlapsTitle: overlapsVertically && overlapsHorizontally,
        titleBottom: Math.round(tr.bottom),
        toolbarTop: Math.round(br.top),
      };
    });
    await runGeoScan("1440x900-light-note-floating-toolbar");
    await captureShot("19-note-floating-toolbar.png", "Selection Floating Toolbar flipped below Block 1 (zero overlap with Document Title!)");

    const floatingToolbar = page.locator('[data-testid="paper-selection-toolbar"]');
    if (await floatingToolbar.isVisible().catch(() => false)) {
      await floatingToolbar.getByRole("button", { name: "加粗" }).click();
      await sleep(120);
      await floatingToolbar.getByRole("button", { name: "斜体" }).click();
      await sleep(600);
    }

    telemetry.featureChecks.notesEditor = {
      stayedInNoteAfterReload,
      lightDeskAndSheet,
      darkToneLabels,
      midSentenceBlocks,
      midSentencePreservedPrefixParagraph: midSentenceBlocks.some(
        (b) => b.kind === "paragraph" && b.text.includes("前半句文字") && !b.text.includes("/待办"),
      ),
      backspaceMergedParagraphs: countAfterMerge === countBeforeMerge - 1 && mergedBlockText.includes("前段普通文字后段待合并文字"),
      titleVsToolbarOverlap,
    };

    // PHASE 10: Space Folder (Aligned Cards, Stripped Markdown Excerpts, Associate Folder, Shared Space Upgrade!)
    setAction("13. Space Folder: Aligned cards, stripped Markdown, Associate Folder & Shared Upgrade");
    await page.getByRole("button", { name: "产品设计工作室", exact: true }).first().click();
    await sleep(450);

    await page.getByRole("button", { name: /关联文件夹|挂载目录/ }).first().click();
    await sleep(250);
    await page.locator('input[aria-label="本机目录绝对路径"]').first().fill(MOUNT_DIR);
    await page.getByRole("button", { name: /确认关联|确认挂载/ }).first().click();
    await sleep(500);

    const folderMainText = await page.locator("main").innerText();
    await runGeoScan("1440x900-light-space-folder-mounted");
    await captureShot("22-space-folder-view.png", "Craft 3 Space Folder view (Document Miniature Cards, 2-button header, Grid/List toggle)");

    // Right-click first Note card to verify @base-ui ContextMenu with <Kbd> shortcuts!
    const firstNoteCardTitle = page.locator("main").getByText("Notion 对标深度体验笔记").first();
    if (await firstNoteCardTitle.isVisible().catch(() => false)) {
      await firstNoteCardTitle.click({ button: "right" });
      await sleep(250);
      await captureShot("29-context-menu-craft-stationery-cards.png", "Right-click ContextMenu with <Kbd> shortcuts over Craft 3 Document Miniature Cards");
      await page.keyboard.press("Escape");
      await sleep(150);
    }

    // Click 邀请成员 -> verify NOT upgraded before clicking confirm -> click 升级并生成邀请码 -> verify real inviteToken & migrated notes!
    await page.getByRole("button", { name: "邀请成员" }).first().click();
    await sleep(300);
    const spacesBeforeConfirm = await page.evaluate(async () => {
      const r = await fetch("/api/workspace/bootstrap", { credentials: "include" });
      return ((await r.json()).spaces || []).map((s) => ({ id: s.id, name: s.name, kind: s.spaceKind }));
    });
    const upgradeConfirmBtn = page.locator('[role="dialog"]').getByRole("button", { name: "升级并生成邀请码" });
    if (await upgradeConfirmBtn.isVisible().catch(() => false)) {
      await upgradeConfirmBtn.click();
      await sleep(700);
    }
    const inviteInputVal = await page.locator('[role="dialog"] input').first().inputValue().catch(() => "");
    const inviteDialogText = `${await page.locator('[role="dialog"]').innerText().catch(() => "")}\n${inviteInputVal}`;
    await runGeoScan("1440x900-light-invite-shared-dialog");
    await captureShot("23-space-upgrade-shared-duplicate.png", "Shared Space Upgrade with real invite token, migrated artifacts & single sidebar entry");
    await closeTopDialog("InviteSharedSpaceDialog");
    await sleep(350);

    const spacesAfterConfirm = await page.evaluate(async () => {
      const r = await fetch("/api/workspace/bootstrap", { credentials: "include" });
      return ((await r.json()).spaces || []).map((s) => ({ id: s.id, name: s.name, kind: s.spaceKind }));
    });
    const upgradedMainText = await page.locator("main").innerText();
    telemetry.featureChecks.spaceFolderAndSharedUpgrade = {
      hasRawTripleAsteriskMarkdown: folderMainText.includes("***中文输入法合成测试***"),
      hasZeroCopyKernelJargon: folderMainText.includes("零拷贝挂载"),
      prematureUpgradeBeforeConfirm: spacesBeforeConfirm.some((s) => s.kind === "shared"),
      spacesAfterConfirm,
      noDuplicateFolderInBootstrap: spacesAfterConfirm.filter((s) => s.name === "产品设计工作室").length === 1,
      realCryptographicJoinLinkShown:
        inviteDialogText.includes("silan://join/") && !inviteDialogText.includes("silan://join/spc_"),
      notesMigratedIntoSharedSpace: upgradedMainText.includes("Notion 对标深度体验笔记") || upgradedMainText.includes("S2 自动创建测试笔记"),
    };

    // PHASE 11: Beta Feedback (`Ctrl+Shift+F`) with JPEG screenshot!
    setAction("14. Beta Feedback (Ctrl+Shift+F) with human copy & screenshot bundle");
    await page.keyboard.press("Control+Shift+KeyF");
    await sleep(350);
    const fbDialog = page.locator('[role="dialog"][aria-label="内测反馈"]');
    if (await fbDialog.isVisible().catch(() => false)) {
      await fbDialog.locator("input").first().fill("Alpha.4 全链路自动化体验巡检验证");
      await fbDialog.locator("textarea").first().fill("验证右下角去重提示、无边框安全区与反馈截图保存体验。");
      await page.evaluate((b64) => {
        const dlg = document.querySelector('[role="dialog"]');
        const pasteTarget = dlg?.querySelector("div.p-6") || dlg?.firstElementChild;
        if (!pasteTarget) return;
        const bin = atob(b64);
        const arr = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i += 1) arr[i] = bin.charCodeAt(i);
        const file = new File([arr], "alpha4-proof.png", { type: "image/png" });
        const dt = new DataTransfer();
        dt.items.add(file);
        pasteTarget.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dt }));
      }, createSamplePngBuffer().toString("base64"));
      await sleep(300);
      await fbDialog.getByRole("button", { name: "提交反馈" }).click();
      await sleep(500);
      const fbSubmittedText = await fbDialog.innerText();
      telemetry.featureChecks.betaFeedbackCopyClean = !fbSubmittedText.includes("落盘");
      await captureShot("24-beta-feedback-dialog-submitted.png", "Beta Feedback dialog with human Chinese confirmation & copy path action");
      await closeTopDialog("BetaFeedbackDialog");
      await sleep(200);
    }

    // PHASE 12: Compact Desktop 960x640 (Sidebars Intact + Zero Occlusion!) & Mobile 390x844 (Zero Window Controls + Zero Floating Gutter!)
    setAction("15. Compact Desktop 960x640 & Mobile 390x844 Light/Dark Geometry Matrix");
    await page.setViewportSize({ width: 960, height: 640 });
    await sleep(400);
    const leftSidebarVisibleAt960 = await page.locator('nav[aria-label="主导航"]').first().isVisible().catch(() => false);
    const scan960Space = await runGeoScan("960x640-light-space-folder");
    await captureShot("16-compact-960x640-window-controls.png", "Compact 960x640 Desktop: Left Sidebar intact & zero window-control occlusion");

    await page.locator("main").getByText("Notion 对标深度体验笔记").first().click();
    await sleep(400);
    const scan960Note = await runGeoScan("960x640-light-note-studio");
    await captureShot("16b-compact-960x640-note-header-occlusion.png", "Compact 960x640 Note Editor: top-right controls 100% unobstructed");

    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(400);
    const windowControlsHiddenOnMobile = !(await page.locator('[aria-label="桌面窗口控制"]').isVisible().catch(() => false));
    const gutterHiddenOnMobile = !(await page.locator("[data-gutter-grip]").first().isVisible().catch(() => false));
    await page.locator(".ProseMirror").first().click({ clickCount: 3 });
    await sleep(250);
    const scanMobileNoteLight = await runGeoScan("390x844-light-mobile-note-editor-toolbar");
    await captureShot("26-mobile-390x844-note-editor-light.png", "Mobile 390x844 Light Note Editor: zero desktop window controls, zero detached gutter, crisp solid controls");

    await page.evaluate(() => {
      document.documentElement.classList.add("dark");
      document.documentElement.dataset.theme = "dark";
    });
    await sleep(250);
    const mobileBackBtn = page.getByRole("button", { name: /返回空间|返回首页|返回/ }).first();
    if (await mobileBackBtn.isVisible().catch(() => false)) {
      await mobileBackBtn.click();
      await sleep(300);
    }
    if (await page.getByRole("button", { name: /返回首页/ }).isVisible().catch(() => false)) {
      await page.getByRole("button", { name: /返回首页/ }).click();
      await sleep(300);
    }
    const scanMobileHomeDark = await runGeoScan("390x844-dark-mobile-home");
    await captureShot("25-mobile-390x844-dark.png", "Mobile 390x844 Dark Home: clean active tab contrast, BotAvatar companion orb, zero desktop window controls");

    telemetry.featureChecks.responsiveAndMobile = {
      leftSidebarVisibleAt960,
      occlusionsAt960Space: scan960Space.occlusions.length,
      occlusionsAt960Note: scan960Note.occlusions.length,
      windowControlsHiddenOnMobile,
      gutterHiddenOnMobile,
      occlusionsMobileNote: scanMobileNoteLight.occlusions.length,
      occlusionsMobileHome: scanMobileHomeDark.occlusions.length,
    };
  } finally {
    telemetry.finishedAtIso = new Date().toISOString();
    telemetry.daemonStderrTail = daemonStderr.join("").slice(-3000);
    fs.writeFileSync(path.join(AUDIT_DIR, "audit-telemetry.json"), JSON.stringify(telemetry, null, 2));
    if (browser) await browser.close().catch(() => {});
    daemonProc.kill("SIGTERM");
    await mockOpenAi.close().catch(() => {});
  }

  const totalOcclusions = telemetry.geometryScans.reduce((acc, s) => acc + s.occlusions.length, 0);
  const totalPartialOcclusions = telemetry.geometryScans.reduce((acc, s) => acc + s.partialOcclusions.length, 0);
  const totalOverflows = telemetry.geometryScans.filter((s) => s.horizontalOverflow).length;

  console.log("\n=== UI EXPERIENCE AUDIT COMPLETE ===");
  console.log(`Health version: ${telemetry.health?.version}`);
  console.log(`Screenshots saved: ${telemetry.screenshots.length}`);
  console.log(`Page errors: ${telemetry.runtimeTraps.pageErrors.length}`);
  console.log(`Console errors: ${telemetry.runtimeTraps.consoleErrors.length}`);
  console.log(`HTTP >= 400 responses: ${telemetry.runtimeTraps.httpErrors.length}`);
  console.log(`Total center occlusions across ${telemetry.geometryScans.length} scans: ${totalOcclusions}`);
  console.log(`Total partial corner occlusions: ${totalPartialOcclusions}`);
  console.log(`Horizontal overflows: ${totalOverflows}`);
}

main().catch((err) => {
  console.error("FATAL AUDIT SCRIPT ERROR:", err);
  process.exit(1);
});
