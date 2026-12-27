import assert from "node:assert/strict";
import { chromium, type Page } from "playwright-core";

const env = (globalThis as { process?: { env?: Record<string, string | undefined>; exit?: (code?: number) => never } })
  .process;
const ENV = env?.env ?? {};

const PROXY_ORIGIN = ENV.SILAN_G2_PROXY_ORIGIN ?? "";
const DAEMON_URL = ENV.SILAN_G2_DAEMON_URL ?? "";
const DAEMON_TOKEN = ENV.SILAN_G2_DAEMON_TOKEN ?? "";
const GRANT_SPACE_ID = ENV.SILAN_G2_GRANT_SPACE_ID ?? "";
const HELD_SPACE_ID = ENV.SILAN_G2_HELD_SPACE_ID ?? "";
const MOUNT_NAME = ENV.SILAN_G2_MOUNT_NAME ?? "";
const COLLAB_NOTE_ID = ENV.SILAN_G2_COLLAB_NOTE_ID ?? "";
const UNDO_NOTE_ID = ENV.SILAN_G2_UNDO_NOTE_ID ?? "";
const CHROME_BIN = ENV.SILAN_G2_CHROME_BIN ?? "";
const SCREENSHOT_DIR = ENV.SILAN_G2_SCREENSHOT_DIR ?? "/tmp/silan-fe-w2b-g2-e2e";

interface BrowserG2Window extends Window {
  __g2UserSeen?: boolean;
  __g2UserVanished?: number;
  __g2Observer?: MutationObserver;
}

async function fetchJson<T = Record<string, any>>(
  baseUrl: string,
  method: string,
  pathname: string,
  body?: unknown,
): Promise<{ status: number; ok: boolean; data: T }> {
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      Authorization: `Bearer ${DAEMON_TOKEN}`,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const data = (text ? JSON.parse(text) : null) as T;
  return { status: res.status, ok: res.ok, data };
}

async function controlCall<T = Record<string, any>>(
  method: "GET" | "POST",
  subpath: string,
  body?: unknown,
): Promise<T> {
  const res = await fetchJson<T>(PROXY_ORIGIN, method, `/__g2_control${subpath}`, body);
  assert.equal(res.ok, true, `Control endpoint ${subpath} failed with ${res.status}: ${JSON.stringify(res.data)}`);
  return res.data;
}

async function captureAndVerifyScreenshot(
  page: Page,
  fileName: string,
): Promise<{ fileName: string; path: string; overflowPx: number }> {
  const overflowPx = await page.evaluate(() =>
    Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
  );
  assert.equal(overflowPx, 0, `Horizontal overflow detected (${overflowPx}px) before screenshot ${fileName}`);
  const dest = `${SCREENSHOT_DIR}/${fileName}`;
  const buf = await page.screenshot({ path: dest, fullPage: false });
  assert.ok(buf.byteLength > 2000, `Screenshot ${fileName} must be non-empty`);
  return { fileName, path: dest, overflowPx };
}

async function main(): Promise<void> {
  assert.ok(
    PROXY_ORIGIN && DAEMON_URL && DAEMON_TOKEN && GRANT_SPACE_ID && HELD_SPACE_ID && COLLAB_NOTE_ID && UNDO_NOTE_ID,
    "Missing isolated Gate G2 harness environment variables; run via 'npm run test:e2e:g2'.",
  );
  assert.ok(!DAEMON_URL.includes(":4731"), "Isolated test daemon must NEVER bind production port 4731");

  const executablePath = CHROME_BIN || chromium.executablePath();
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  });

  const consoleErrors: string[] = [];
  const expectedNegativeHttpLogs: string[] = [];
  const pageErrors: string[] = [];
  const screenshots: Array<{ fileName: string; path: string; overflowPx: number }> = [];
  let allowedNegativeNetworkRx: RegExp | null = null;
  let exitCode = 0;

  async function withExpectedNegativeNetwork<T>(rx: RegExp, fn: () => Promise<T>): Promise<T> {
    allowedNegativeNetworkRx = rx;
    try {
      return await fn();
    } finally {
      allowedNegativeNetworkRx = null;
    }
  }

  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);

    page.on("console", (msg) => {
      if (msg.type() === "error") {
        const text = msg.text();
        if (allowedNegativeNetworkRx && allowedNegativeNetworkRx.test(text)) {
          expectedNegativeHttpLogs.push(text);
        } else {
          consoleErrors.push(text);
        }
      }
    });
    page.on("pageerror", (err) => {
      pageErrors.push(String(err));
    });

    // =========================================================================
    // STAGE 1: Cold Start & Real Auth (Wrong Token -> Honest Error -> Live Login)
    // =========================================================================
    console.log("[G2-1] Cold start & real session authentication...");
    await page.goto(PROXY_ORIGIN, { waitUntil: "networkidle" });
    await page.locator("[data-auth-dialog]").waitFor({ state: "visible" });

    // Submit wrong token -> honest Chinese error
    const tokenInput = page.getByLabel("本机访问口令");
    await tokenInput.fill("wrong_token_should_fail");
    await withExpectedNegativeNetwork(/status of 401/i, async () => {
      await page.getByRole("button", { name: "连接工作区" }).click();
      await page.locator("[data-auth-message]").filter({ hasText: "访问凭据未通过验证" }).waitFor({ state: "visible" });
    });
    screenshots.push(await captureAndVerifyScreenshot(page, "01-live-auth-error-light-2x.png"));

    // Submit valid token -> live mode hydration with ZERO Demo remnants
    await tokenInput.fill(DAEMON_TOKEN);
    await page.getByRole("button", { name: "连接工作区" }).click();
    await page.locator(`[data-space-row="${GRANT_SPACE_ID}"]`).waitFor({ state: "visible" });
    await page.locator("[data-auth-gate]").waitFor({ state: "detached" });

    await page.locator(`[data-space-row="${GRANT_SPACE_ID}"]`).click();
    await page.waitForTimeout(300);
    const bodyTextAfterLogin = await page.locator("body").innerText();
    assert.equal(bodyTextAfterLogin.includes("花店经营空间"), false, "Demo space must NOT appear in live mode");
    assert.equal(bodyTextAfterLogin.includes("青禾花艺供货"), false, "Demo prose must NOT appear in live mode");

    // Verify real non-empty active WorkspaceGrant hydrated in Context Window popover
    await page.locator("[data-ctx-trigger]").click();
    const ctxPopover = page.locator("[data-context-window-popover]");
    await ctxPopover.waitFor({ state: "visible" });
    const ctxTextInitial = await ctxPopover.innerText();
    assert.match(ctxTextInitial, /持续托付 · 1 项/, "Real preset active WorkspaceGrant must show in Context Window");
    assert.match(ctxTextInitial, /持续有效 · 直到你撤销/, "Real grant term must hydrate cleanly");
    assert.ok(ctxTextInitial.includes(MOUNT_NAME), "Real mounted directory leaf must show");
    await page.locator("[data-ctx-trigger]").click();
    await ctxPopover.waitFor({ state: "detached" });

    // Verify ZERO phantom demo LiveActivityBar leaks into clean live workbench
    assert.equal(
      await page.locator("[data-live-activity-bar]").count(),
      0,
      "Clean live workbench with zero active tasks must not show phantom demo LiveActivityBar",
    );

    screenshots.push(await captureAndVerifyScreenshot(page, "02-live-workbench-light-2x.png"));
    console.log("  ✓ Cold start, 401 wrong-token feedback, live auth & real WorkspaceGrant hydration verified.");

    // =========================================================================
    // STAGE 2: A1 — Collaborative Note Fidelity, WS Sync & Concurrent 409 Merge
    // =========================================================================
    console.log("[G2-A1] Co-authored note edit, WS sync, adjacent surface fidelity & real 409 conflict...");
    await page.locator("[data-right-toggle]").click();
    await page.locator('[data-right-workbench][data-open="true"]').waitFor({ state: "visible" });
    await page.locator(`[data-right-tab="tab_note_${COLLAB_NOTE_ID}"]`).click();
    await page.locator('[data-surface-block="blk_surface_1"]').waitFor({ state: "visible" });
    assert.match(
      await page.locator('[data-surface-block="blk_surface_1"]').innerText(),
      /补货含损测算模块[\s\S]*模块完好/,
      "Real daemon surface block must render as intact module card",
    );

    // Edit paragraph blk_p1 directly inside live Craft Tiptap v3 Editor (preserving heading blk_h1): v1 -> v2
    const noteEditor = page.locator('[data-note-editor-segment] [role="textbox"]').first();
    await noteEditor.waitFor({ state: "visible" });
    const v2Text = "白玫瑰人工修订（v2）：青禾花艺 ¥240 / 扎，改约明早 07:15 到店。";
    const firstPara = noteEditor.locator("p").first();
    await firstPara.click({ clickCount: 3 });
    await page.keyboard.press("Backspace");
    await page.keyboard.insertText(v2Text);
    await page.locator("[data-save-note-btn]").click();
    await page.locator("[data-note-footer]").filter({ hasText: "第 2 版" }).waitFor({ state: "visible" });
    assert.equal(await page.locator('[data-surface-block="blk_surface_1"]').isVisible(), true);
    const serverV2 = await fetchJson(DAEMON_URL, "GET", `/api/spaces/${GRANT_SPACE_ID}/notes/${COLLAB_NOTE_ID}`);
    assert.equal(serverV2.data.note.revision, 2);

    // Edit blk_p1 in Tiptap at v2 (captures baseRevision=2), then external API advances v2 -> v3!
    const humanV4Text = "白玫瑰人工最新确认（本地并发手改）：07:10 优先卸货冷库一号位。";
    await noteEditor.locator("p").first().click({ clickCount: 3 });
    await page.keyboard.press("Backspace");
    await page.keyboard.insertText(humanV4Text);
    await page.locator("[data-save-note-btn]").waitFor({ state: "visible" });

    const extV3 = await fetchJson(DAEMON_URL, "POST", `/api/spaces/${GRANT_SPACE_ID}/notes/${COLLAB_NOTE_ID}/edits`, {
      baseRevision: 2,
      operations: [
        { op: "update", blockId: "blk_p1", content: "白玫瑰服务端并发更新（v3）：建议改配云栖园艺 ¥255 / 扎。" },
      ],
    });
    assert.equal(extV3.status, 200);
    assert.equal(extV3.data.note.revision, 3);
    await page.waitForTimeout(350);

    // Save from browser with stale baseRevision=2 -> triggers REAL HTTP 409 revision_conflict!
    const conflictPanel = page.locator("[data-three-way-conflict-panel]");
    await withExpectedNegativeNetwork(/status of 409/i, async () => {
      await page.locator("[data-save-note-btn]").click();
      await conflictPanel.waitFor({ state: "visible" });
    });
    assert.equal(await conflictPanel.getAttribute("data-presentation"), "inline", "inline 409 DiffPreview panel required");
    assert.equal(await conflictPanel.getAttribute("data-current-revision"), "3");
    assert.equal(await conflictPanel.locator('[data-slot="diff-preview"]').isVisible(), true, "DiffPreview must render inside 409 conflict panel");
    assert.match(await conflictPanel.innerText(), /补货含损测算模块零降级/);
    screenshots.push(await captureAndVerifyScreenshot(page, "03-a1-409-conflict-before-light-2x.png"));

    // Resolve by clicking "保留我的手改" -> real server writeback v3 -> v4
    await page.locator('[data-conflict-action="keep-human"]').click();
    await conflictPanel.waitFor({ state: "detached" });
    await page.locator("[data-note-footer]").filter({ hasText: "第 4 版" }).waitFor({ state: "visible" });
    const serverV4 = await fetchJson(DAEMON_URL, "GET", `/api/spaces/${GRANT_SPACE_ID}/notes/${COLLAB_NOTE_ID}`);
    assert.equal(serverV4.data.note.revision, 4);
    assert.equal(
      serverV4.data.note.blocks.find((b: { id: string; content: string }) => b.id === "blk_p1")?.content,
      humanV4Text,
    );
    assert.equal(
      serverV4.data.note.blocks.find((b: { id: string; kind: string }) => b.id === "blk_surface_1")?.kind,
      "surface",
    );
    screenshots.push(await captureAndVerifyScreenshot(page, "04-a1-409-conflict-after-light-2x.png"));

    // Reload entire page -> verify HttpOnly cookie restores live session, note v4 & surface block persist!
    await page.reload({ waitUntil: "networkidle" });
    await page.locator(`[data-space-row="${GRANT_SPACE_ID}"]`).waitFor({ state: "visible" });
    await page.locator(`[data-space-row="${GRANT_SPACE_ID}"]`).click();
    await page.locator("[data-right-toggle]").click();
    await page.locator(`[data-right-tab="tab_note_${COLLAB_NOTE_ID}"]`).click();
    await page.locator("[data-note-footer]").filter({ hasText: "第 4 版" }).waitFor({ state: "visible" });
    assert.match(await page.locator("[data-note-body]").innerText(), /07:10 优先卸货冷库一号位/);
    assert.equal(await page.locator('[data-surface-block="blk_surface_1"]').isVisible(), true);
    await page.locator("[data-right-toggle]").click();
    console.log("  ✓ A1 co-authoring, WS refresh, 409 single-column conflict panel, writeback v4 & reload fidelity verified.");

    // =========================================================================
    // STAGE 3: A2 — Single-Batch Reload Recovery, C3 Revoke & 6-Tier Inline Term Override
    // =========================================================================
    console.log("[G2-A2] C3 natural-language revoke & 6-tier inline term override recovery...");
    const convA2 = "conv_g2_a2_recovery";

    // Part A2-a: Seed genuine Ring-0 C3 natural-language revoke confirmation fiber targeting initialGrant
    const { fiberId: revokeFiberId } = await controlCall<{ fiberId: string }>("POST", "/seed-c3-revoke", {
      conversationId: convA2,
    });

    // Reload browser -> read-only recovery MUST restore C3 revoke card automatically without rerun!
    await page.reload({ waitUntil: "networkidle" });
    await page.locator(`[data-space-row="${GRANT_SPACE_ID}"]`).waitFor({ state: "visible" });
    await page.locator(`[data-space-row="${GRANT_SPACE_ID}"]`).click();

    const revokeCard = page.locator(`[data-c3-revoke-card][data-fiber-id="${revokeFiberId}"]`);
    await revokeCard.waitFor({ state: "visible" });
    assert.equal(await revokeCard.getAttribute("data-confirm-tone"), "primary", "#P2=A neutral primary button required");
    assert.match(await revokeCard.innerText(), /收回目录权限 · 立即中止在跑任务/);

    const activeThreadRowBeforeRevoke = page.locator(`[data-thread-row="${GRANT_SPACE_ID}::${convA2}"]`);
    await activeThreadRowBeforeRevoke.waitFor({ state: "visible" });
    assert.match(await activeThreadRowBeforeRevoke.innerText(), /待确认/, "Sidebar row must show 待确认 before settle");

    // Click primary confirm button -> real POST /resume settles & revokes WorkspaceGrant
    await revokeCard.locator('[data-revoke-action="confirm"]').click();
    await revokeCard.locator("[data-revoke-settled]").waitFor({ state: "visible" });
    assert.doesNotMatch(
      await activeThreadRowBeforeRevoke.innerText(),
      /待确认/,
      "Sidebar pending badge must clear synchronously after settlement",
    );

    // Verify Context Window popover refreshed to 0 active grants!
    await page.locator("[data-ctx-trigger]").click();
    const ctxAfterRevoke = page.locator("[data-context-window-popover]");
    await ctxAfterRevoke.waitFor({ state: "visible" });
    assert.match(await ctxAfterRevoke.innerText(), /仅按次确认/, "Context Window must reflect revoked grant");
    await page.locator("[data-ctx-trigger]").click();
    await ctxAfterRevoke.waitFor({ state: "detached" });

    // Part A2-b: Stage REAL S2 batch with `proposeDirectoryGrant: true` -> reload recovery ->
    // 6-tier inline override to "7 天内" -> verify 0ms verb sync -> approve -> real /resume creates finite grant!
    const { pricingFileSha256 } = await controlCall<{ pricingFileSha256: string }>("GET", "/stats");
    const stagedGrantBatch = await fetchJson(DAEMON_URL, "POST", `/api/spaces/${GRANT_SPACE_ID}/s2/batches`, {
      summary: "更新花材报价清单并申请目录持续整理权限",
      proposeDirectoryGrant: true,
      requestedTerm: { kind: "until_revoked" },
      files: [
        {
          path: "pricing-list.txt",
          newContent: "青禾花艺：白玫瑰 ¥235 / 扎（本周协议价）\n云栖园艺：白玫瑰 ¥255 / 扎\n",
          expectedPreState: { existed: true, sha256: pricingFileSha256 },
        },
      ],
    });
    assert.equal(stagedGrantBatch.status, 202, `Expected 202 suspended batch, got ${stagedGrantBatch.status}`);
    const grantFiberId: string = stagedGrantBatch.data.fiberId;
    assert.ok(grantFiberId && stagedGrantBatch.data.grantProposal, "Real grantProposal fiber required");
    await controlCall("POST", "/attach-fiber", { conversationId: convA2, fiberId: grantFiberId });

    // Reload browser -> read-only recovery MUST restore the grant proposal ApprovalCard!
    await page.reload({ waitUntil: "networkidle" });
    await page.locator(`[data-space-row="${GRANT_SPACE_ID}"]`).waitFor({ state: "visible" });
    await page.locator(`[data-space-row="${GRANT_SPACE_ID}"]`).click();

    const grantCard = page.locator(`[data-approval-card][data-fiber-id="${grantFiberId}"]`);
    await grantCard.waitFor({ state: "visible" });
    assert.match(
      await page.locator(`[data-thread-row="${GRANT_SPACE_ID}::${convA2}"]`).innerText(),
      /待确认/,
      "Sidebar row must show 待确认 for recovered grant proposal",
    );
    assert.match(await grantCard.locator('[data-approval-action="approve"]').innerText(), /持续授权/);

    // Open 6-tier concentric horizon dropdown and change to "7 天内" -> verify 0ms verb sync + "已调整" badge
    await grantCard.locator('button[aria-label^="调整授权期限"]').click();
    await page.getByRole("option", { name: /7 天内/ }).click();
    await grantCard.locator("[data-term-edited-badge]").waitFor({ state: "visible" });
    assert.match(await grantCard.locator('[data-approval-action="approve"]').innerText(), /授权 7 天/);

    // Click primary confirm button -> real /resume commits file AND creates real finite 7-day WorkspaceGrant!
    await grantCard.locator('[data-approval-action="approve"]').click();
    await grantCard.locator("[data-approval-settled]").waitFor({ state: "visible" });
    assert.doesNotMatch(
      await page.locator(`[data-thread-row="${GRANT_SPACE_ID}::${convA2}"]`).innerText(),
      /待确认/,
      "Sidebar pending indicator must clear on approval settlement",
    );
    const grantsAfterApprove = await fetchJson(DAEMON_URL, "GET", `/api/spaces/${GRANT_SPACE_ID}/grants?activeOnly=1`);
    assert.equal(grantsAfterApprove.data.grants.length, 1, "In-place 7d override must persist 1 active grant");
    assert.equal(grantsAfterApprove.data.grants[0].term.kind, "finite", "Overridden grant term must be finite");
    const statsAfterApprove = await controlCall<{ pricingFileText: string }>("GET", "/stats");
    assert.match(statsAfterApprove.pricingFileText, /本周协议价/);
    console.log("  ✓ A2 C3 revoke, reload recovery, 6-tier inline override (until_revoked -> 7d), 0ms lock & real /resume verified.");

    // =========================================================================
    // STAGE 4: A3 — Real Streaming Fidelity, WS Disconnect (!/stop), Manus Docking & S2 Undo
    // =========================================================================
    console.log("[G2-A3] Real streaming fidelity, disconnect (0 /stop), Manus right docking & batch undo...");
    await page.locator('[data-rail-action="new"]').click();
    await page.waitForTimeout(150);

    const promptText = "请汇总当前本机协作空间的最新笔记与目录授权进展";
    await page.evaluate((targetPrompt: string) => {
      const w = window as BrowserG2Window;
      w.__g2UserSeen = false;
      w.__g2UserVanished = 0;
      const stream = document.querySelector("[data-conversation-stream]");
      w.__g2Observer = new MutationObserver(() => {
        const hasUser = Array.from(document.querySelectorAll('[data-turn-role="user"]')).some((el) =>
          (el.textContent || "").includes(targetPrompt),
        );
        if (hasUser) w.__g2UserSeen = true;
        else if (w.__g2UserSeen) w.__g2UserVanished = (w.__g2UserVanished ?? 0) + 1;
      });
      if (stream) w.__g2Observer.observe(stream, { childList: true, subtree: true, characterData: true });
    }, promptText);

    const promptInput = page.getByLabel("给 Silan 发消息");
    await promptInput.fill(promptText);
    await promptInput.press("Enter");

    await page.locator('[data-turn-role="assistant"]').first().waitFor({ state: "visible" });
    await page.waitForTimeout(450);

    const streamStats = await page.evaluate(() => {
      const w = window as BrowserG2Window;
      w.__g2Observer?.disconnect();
      return {
        userSeen: Boolean(w.__g2UserSeen),
        userVanished: w.__g2UserVanished ?? 0,
        userCount: document.querySelectorAll('[data-turn-role="user"]').length,
        assistantCount: document.querySelectorAll('[data-turn-role="assistant"]').length,
        assistantTextLen: (document.querySelector('[data-turn-role="assistant"]')?.textContent || "").trim().length,
      };
    });
    assert.equal(streamStats.userSeen, true, "User turn bubble must render immediately");
    assert.equal(streamStats.userVanished, 0, "User turn bubble MUST NEVER disappear during streaming");
    assert.equal(streamStats.userCount, 1, `Expected exact 1 user turn, got ${streamStats.userCount}`);
    assert.equal(streamStats.assistantCount, 1, `Expected exact 1 assistant reply, got ${streamStats.assistantCount}`);
    assert.ok(streamStats.assistantTextLen > 10, "Assistant reply must be non-empty");

    // Simulate real TCP/WS disconnect -> honest banner appears & Daemon receives ZERO /stop requests!
    assert.equal((await controlCall<{ stopRequestCount: number }>("GET", "/stats")).stopRequestCount, 0);
    const detachedBanner = page.locator("[data-observer-detached-banner]");
    await withExpectedNegativeNetwork(/(?:WebSocket connection|503|ERR_CONNECTION)/i, async () => {
      await controlCall("POST", "/ws-blocked", { blocked: true });
      await detachedBanner.waitFor({ state: "visible" });
      assert.match(await detachedBanner.innerText(), /暂时断开连接 · 后台整理仍在继续/);
      assert.equal(
        (await controlCall<{ stopRequestCount: number }>("GET", "/stats")).stopRequestCount,
        0,
        "Disconnect MUST NEVER emit /stop to Daemon!",
      );

      await controlCall("POST", "/ws-blocked", { blocked: false });
      await page.locator("[data-observer-retry]").click();
      await detachedBanner.waitFor({ state: "detached" });
    });
    assert.equal(
      (await controlCall<{ stopRequestCount: number }>("GET", "/stats")).stopRequestCount,
      0,
      "Reconnect MUST NEVER emit /stop to Daemon!",
    );

    // Manus right docking: ensure 4 existing tabs so docking `实况` creates 5th tab -> 4 inline + `···`!
    await page.locator("[data-right-toggle]").click();
    await page.locator('[data-right-workbench][data-open="true"]').waitFor({ state: "visible" });
    await page.locator("[data-wb-add-tab]").click();
    await page.getByRole("menuitem", { name: "打开对比视图" }).click();
    await page.locator('[data-right-view="artifact"]').waitFor({ state: "visible" });

    // Expand bottom LiveActivityBar & click "停靠右侧"
    const liveBar = page.locator("[data-live-activity-bar]");
    await liveBar.waitFor({ state: "visible" });
    await liveBar.locator('button[aria-expanded="false"]').first().click();
    await page.locator("[data-dock-right-btn]").click();
    await page.locator('[data-right-view="live_view"]').waitFor({ state: "visible" });
    await page.locator("[data-live-docked-strip]").waitFor({ state: "visible" });

    // Verify ResizablePanel right pane strictly caps inline tabs <= 4, shows `···` overflow menu, and ZERO horizontal clipping!
    const tabMetrics = await page.evaluate(() => {
      const pane = document.querySelector("[data-right-workbench]")!;
      const tablist = document.querySelector("[data-right-tablist]")!;
      const tabs = Array.from(document.querySelectorAll('[data-right-tablist] [role="tab"]'));
      const overflowBtn = document.querySelector("[data-wb-overflow-tabs]");
      const tablistRect = tablist.getBoundingClientRect();
      const clipped = tabs.filter((t) => t.getBoundingClientRect().right > tablistRect.right + 1).length;
      return {
        paneWidth: Math.round(pane.getBoundingClientRect().width),
        inlineTabCount: tabs.length,
        hasOverflowMenu: Boolean(overflowBtn),
        clippedCount: clipped,
      };
    });
    assert.ok(tabMetrics.paneWidth >= 340 && tabMetrics.paneWidth <= 760, `Resizable right workbench width out of range: ${tabMetrics.paneWidth}`);
    assert.ok(tabMetrics.inlineTabCount <= 4, `Expected <=4 inline tabs, got ${tabMetrics.inlineTabCount}`);
    assert.equal(tabMetrics.hasOverflowMenu, true, "5th tab must surface clean `···` overflow menu");
    assert.equal(tabMetrics.clippedCount, 0, "Inline tabs must have zero horizontal clipping");

    // Switch to Dark theme + open Context Window popover while 3-column + docked Live View are visible -> Screenshot 5!
    await page.locator('[data-rail-action="settings"]').click();
    await page.locator("[data-settings-dialog]").waitFor({ state: "visible" });
    await page.getByRole("radio", { name: "深邃炭黑" }).click();
    await page.getByRole("button", { name: "完成" }).click();
    await page.locator("[data-settings-dialog]").waitFor({ state: "detached" });

    await page.locator("[data-ctx-trigger]").click();
    await page.locator("[data-context-window-popover]").waitFor({ state: "visible" });
    await page.locator("[data-wb-toast]").waitFor({ state: "detached", timeout: 4000 }).catch(() => {});
    screenshots.push(await captureAndVerifyScreenshot(page, "05-a3-dark-3col-ctx-live-docked-2x.png"));
    await page.locator("[data-ctx-trigger]").click();
    await page.locator("[data-context-window-popover]").waitFor({ state: "detached" });

    // Click "放回底栏" -> seamless switch back to bottom LiveActivityBar
    await page.locator("[data-undock-strip-btn]").click();
    await page.locator("[data-live-activity-bar]").waitFor({ state: "visible" });
    await page.locator("[data-live-docked-strip]").waitFor({ state: "detached" });

    // Real S2 note batch commit -> browser UI triggers undoLastBatch -> note restores accurately!
    const stagedNoteBatch = await fetchJson(DAEMON_URL, "POST", `/api/spaces/${GRANT_SPACE_ID}/s2/batches`, {
      summary: "向冷库验收清单追加待撤回条目",
      notes: [
        {
          noteId: UNDO_NOTE_ID,
          baseRevision: 1,
          operations: [{ op: "insert", afterBlockId: "blk_u1", kind: "paragraph", content: "批处理提交的待撤回段落" }],
        },
      ],
    });
    if (stagedNoteBatch.status === 202 && stagedNoteBatch.data?.fiberId) {
      const resumedNoteBatch = await fetchJson(
        DAEMON_URL,
        "POST",
        `/api/spaces/${GRANT_SPACE_ID}/s2/fibers/${stagedNoteBatch.data.fiberId}/resume`,
        { approved: true, continueRun: false },
      );
      assert.equal(resumedNoteBatch.data.status, "committed");
    } else {
      assert.equal(stagedNoteBatch.data.status, "committed");
    }
    const noteBeforeUndo = await fetchJson(DAEMON_URL, "GET", `/api/spaces/${GRANT_SPACE_ID}/notes/${UNDO_NOTE_ID}`);
    assert.equal(noteBeforeUndo.data.note.blocks.length, 2);

    await page.locator('[data-rail-tab="tasks"]').click();
    await page.locator('[data-settings-cat="permissions"]').click();
    await page.locator("[data-four-controls-bar]").waitFor({ state: "visible" });
    await page.locator('[data-control-trigger="undo"]').click();
    await page.locator("[data-wb-toast]").filter({ hasText: "撤回上一轮批量修改" }).waitFor({ state: "visible" });

    const noteAfterUndo = await fetchJson(DAEMON_URL, "GET", `/api/spaces/${GRANT_SPACE_ID}/notes/${UNDO_NOTE_ID}`);
    assert.equal(noteAfterUndo.data.note.blocks.length, 1, "Browser undoLastBatch must restore note accurately");
    assert.equal(noteAfterUndo.data.note.blocks[0].content, "批处理前的原始验收记录");
    console.log("  ✓ A3 live stream, disconnect (0 /stop), Manus docking (400px 4+···), and real S2 batch undo verified.");

    // =========================================================================
    // STAGE 5: A4 — Irreversible Forget (Legal Hold 409 Fidelity -> Release Hold -> Physical Shred)
    // =========================================================================
    console.log("[G2-A4] Legal Hold 409 refusal, AlertDialog focus/backdrop guards & zero-byte physical shred...");
    await page.locator('[data-rail-tab="spaces"]').click();
    await page.locator(`[data-space-card="${HELD_SPACE_ID}"]`).waitFor({ state: "visible" });

    await page.locator(`[data-space-menu="${HELD_SPACE_ID}"]`).click();
    await page.locator(`[data-space-forget-trigger="${HELD_SPACE_ID}"]`).click();
    const forgetDialog = page.locator("[data-irreversible-forget-dialog]");
    await forgetDialog.waitFor({ state: "visible" });

    const focusedAction = await page.evaluate(() => document.activeElement?.getAttribute("data-forget-action") || null);
    assert.equal(focusedAction, "cancel", `Initial focus in IrreversibleForgetDialog MUST lock on Cancel, got ${focusedAction}`);

    await page.mouse.click(10, 10);
    await page.waitForTimeout(150);
    assert.equal(await forgetDialog.isVisible(), true, "Backdrop click MUST NOT dismiss IrreversibleForgetDialog");

    await withExpectedNegativeNetwork(/status of 409/i, async () => {
      await page.locator('[data-forget-action="confirm"]').click();
      await page.locator("[data-wb-toast]").filter({ hasText: "法定保留" }).waitFor({ state: "visible" });
    });
    assert.equal(
      await page.locator(`[data-space-card="${HELD_SPACE_ID}"]`).isVisible(),
      true,
      "Space protected by Legal Hold MUST remain visible on 409 refusal",
    );

    // Release Ring-0 Legal Hold -> confirm forget again -> receive real WS compartment.shredded -> zero-byte purge!
    await controlCall("POST", "/release-hold");
    await page.locator(`[data-space-menu="${HELD_SPACE_ID}"]`).click();
    await page.locator(`[data-space-forget-trigger="${HELD_SPACE_ID}"]`).click();
    await forgetDialog.waitFor({ state: "visible" });
    await page.locator('[data-forget-action="confirm"]').click();
    await page.locator(`[data-space-card="${HELD_SPACE_ID}"]`).waitFor({ state: "detached" });

    // Reload entire page -> verify shredded space NEVER resurrects!
    await page.reload({ waitUntil: "networkidle" });
    await page.locator('[data-rail-tab="spaces"]').click();
    await page.locator(`[data-space-card="${GRANT_SPACE_ID}"]`).waitFor({ state: "visible" });
    assert.equal(
      await page.locator(`[data-space-card="${HELD_SPACE_ID}"]`).count(),
      0,
      "Shredded space MUST NEVER resurrect after full reload",
    );
    const spacesAfterShred = await fetchJson(DAEMON_URL, "GET", "/api/spaces");
    assert.equal(
      spacesAfterShred.data.spaces.some((s: { id: string }) => s.id === HELD_SPACE_ID),
      false,
    );
    console.log("  ✓ A4 AlertDialog focus/backdrop guards, 409 Legal Hold fidelity, physical shred & anti-resurrection verified.");

    // =========================================================================
    // STAGE 6: Foldable 700×1120 & Mobile 390×844 @2x Live Route A Thumb-Zone Verification
    // =========================================================================
    console.log("[G2-Mobile] Capturing 700×1120 foldable & 390×844 mobile @2x live Route A thumb-zone screenshots...");
    await page.locator('[data-rail-tab="chat"]').click();
    await page.locator(`[data-space-row="${GRANT_SPACE_ID}"]`).click();

    // [m4] Explicitly restore Light theme before capturing foldable/mobile light shots!
    await page.locator('[data-rail-action="settings"]').click();
    await page.locator("[data-settings-dialog]").waitFor({ state: "visible" });
    await page.getByRole("radio", { name: "浅色纸面" }).click();
    await page.getByRole("button", { name: "完成" }).click();
    await page.locator("[data-settings-dialog]").waitFor({ state: "detached" });

    // 6A: Foldable inner screen 700×1120 @2x
    await page.setViewportSize({ width: 700, height: 1120 });
    await page.waitForTimeout(250);
    await page.locator('[data-slot="mobile-clean-header"]').waitFor({ state: "visible" });
    await page.locator('[data-slot="mobile-bottom-thumb-dock"]').waitFor({ state: "visible" });
    assert.equal(await page.locator("[data-center-topbar]").count(), 0, "Desktop CenterTopbar must hide at <=767px");
    screenshots.push(await captureAndVerifyScreenshot(page, "06a-foldable-700-light-live-2x.png"));

    // 6B: Mobile phone 390×844 @2x Light & Dark
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(250);

    const mobileDock = page.locator('[data-slot="mobile-bottom-thumb-dock"]');
    await mobileDock.waitFor({ state: "visible" });
    const mobileTabMetrics = await page.evaluate(() => {
      const btns = Array.from(document.querySelectorAll("[data-mobile-tab]"));
      const settingsBtn = document.querySelector("[data-mobile-thumb-settings]");
      const sRect = settingsBtn?.getBoundingClientRect();
      return {
        count: btns.length,
        tabs: btns.map((b) => b.getAttribute("data-mobile-tab")),
        theme: document.documentElement.dataset.theme ?? "",
        minWidth: Math.min(...btns.map((b) => Math.round(b.getBoundingClientRect().width))),
        minHeight: Math.min(...btns.map((b) => Math.round(b.getBoundingClientRect().height))),
        settingsWidth: sRect ? Math.round(sRect.width) : 0,
        settingsHeight: sRect ? Math.round(sRect.height) : 0,
      };
    });
    assert.deepEqual(mobileTabMetrics.tabs, ["note", "chat", "docs", "today"]);
    assert.equal(mobileTabMetrics.theme, "light", "Stage 6 shot 06 must be captured in light theme");
    assert.ok(mobileTabMetrics.minWidth >= 44 && mobileTabMetrics.minHeight >= 44, "Mobile thumb tabs must be >=44x44px");
    assert.ok(
      mobileTabMetrics.settingsWidth >= 44 && mobileTabMetrics.settingsHeight >= 44,
      "Detached mobile settings button must be >=44x44px",
    );

    screenshots.push(await captureAndVerifyScreenshot(page, "06-mobile-390-light-live-2x.png"));

    await page.locator("[data-mobile-header-more]").click();
    await page.getByRole("button", { name: "设备与偏好设置" }).click();
    await page.locator("[data-settings-dialog]").waitFor({ state: "visible" });
    await page.getByRole("radio", { name: "深邃炭黑" }).click();
    await page.getByRole("button", { name: "完成" }).click();
    await page.locator("[data-settings-dialog]").waitFor({ state: "detached" });
    await page.waitForTimeout(200);
    assert.equal(
      await page.evaluate(() => document.documentElement.dataset.theme ?? ""),
      "dark",
      "Stage 6 shot 07 must be captured in dark theme",
    );
    screenshots.push(await captureAndVerifyScreenshot(page, "07-mobile-390-dark-live-2x.png"));

    assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${JSON.stringify(consoleErrors)}`);
    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${JSON.stringify(pageErrors)}`);

    const finalStats = await controlCall<{ stopRequestCount: number }>("GET", "/stats");
    console.log(
      JSON.stringify(
        {
          gateG2Passed: true,
          daemonUrl: DAEMON_URL,
          proxyOrigin: PROXY_ORIGIN,
          stopRequestCount: finalStats.stopRequestCount,
          consoleErrors,
          expectedNegativeHttpLogsCount: expectedNegativeHttpLogs.length,
          pageErrors,
          screenshots,
        },
        null,
        2,
      ),
    );
  } catch (err) {
    exitCode = 1;
    console.error("[G2-E2E-FAILURE]", err);
    if (consoleErrors.length > 0) console.error("consoleErrors:", consoleErrors);
    if (pageErrors.length > 0) console.error("pageErrors:", pageErrors);
  } finally {
    await browser.close().catch(() => {});
    env?.exit?.(exitCode);
  }
}

await main();
