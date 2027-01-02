import crypto from "node:crypto";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createConnection } from "@playwright/mcp";
import { chromium, type Browser, type BrowserContext, type Page, type WebSocketRoute } from "playwright-core";
import type { BotCapPreset, BrowserActionBody, BrowserActionRisk, DomWitness } from "../../../contracts/src/index.ts";
import type { Microkernel } from "../../../kernel/src/index.ts";
import { scrubSecretPatterns, type CredentialVault, type OutputRedactor, type PreSendSecretScanner } from "../../../secrets/src/index.ts";
import type { CompartmentEnvelopeStore } from "../effects/envelope-store.ts";
import {
  assertValidLocalAllowlist,
  isDaemonSelfTarget,
  isPublicUnicastIp,
  isStrictLoopbackHost,
  LocalPinningProxy,
  matchesExactLocalAllowlist,
  normalizeOriginTuple,
  SsrfBlockedError,
  type NetDnsLookupFn,
} from "../net/index.ts";
import {
  DomWitnessError,
  extractLiveDomWitness,
  inspectTargetMetadata,
  resolveTargetLocator,
  SENSITIVE_SCREENSHOT_MASK_SELECTOR,
  type TargetLocatorSpec,
} from "./dom-witness.ts";
import { classifyBrowserAction } from "./risk-gate.ts";
import {
  assertAllowedNavigationScheme,
  assertNoExternalEgressOnTarget,
  BROWSER_EXTERNAL_SINK_ID,
  BrowserPortError,
  buildUploadWitnessFields,
  handleBrowserContextRoute,
  isAllowlistedConnectAuthorized,
  MANAGED_BROWSER_PORT_ID,
  mintBrowserEffectCap,
  performBrowserDomMutation,
  resolveChromiumExecutablePath,
  sha256Hex,
  validateAndHashUploadFiles,
  type ValidatedUploadFile,
} from "./session-helpers.ts";

export * from "./risk-gate.ts";
export * from "./dom-witness.ts";
export { BROWSER_EXTERNAL_SINK_ID, BrowserPortError, MANAGED_BROWSER_PORT_ID, resolveChromiumExecutablePath };

export interface ManagedBrowserPortOptions {
  kernel: Microkernel;
  envelopeStore: CompartmentEnvelopeStore;
  vault: CredentialVault;
  dataDir?: string;
  secretsDir?: string;
  preimageDir?: string;
  redactor?: OutputRedactor;
  scanner?: PreSendSecretScanner;
  getDaemonHost: () => string;
  getDaemonPort: () => number;
  dnsLookup?: NetDnsLookupFn;
  executablePath?: string;
  onEffectPrepared?: (ev: { effectId: string; spaceId: string; portId: string; sinkId: string; witnessSha256: string }) => void;
  onEffectDispatched?: (ev: { effectId: string; spaceId: string; portId: string; sinkId: string; state: string }) => void;
  nowMs?: () => number;
}

interface ManagedBrowserSession {
  id: string;
  spaceId: string;
  compartmentId: string;
  authorityEpoch: number;
  localAllowlist: string[];
  proxy: LocalPinningProxy;
  context: BrowserContext;
  page: Page;
  mcpServer: Awaited<ReturnType<typeof createConnection>>;
  mcpClient: Client;
  wsRoutes: Set<WebSocketRoute>;
  wsAuditOrigins: string[];
  blockedRequests: Array<{ target: string; reason: string }>;
  explicitNav: { origin: string | null };
  closed: boolean;
}

/**
 * Zero-IPC In-Process Managed Browser Port:
 * - Links `@playwright/mcp` `createConnection` via `@modelcontextprotocol/sdk` `InMemoryTransport` (0 subprocesses)
 * - Enforces mandatory Chromium hardening flags (`bypass: "<-loopback>"`, DNS/WebRTC/QUIC lockdown)
 * - Routes 100% of traffic through per-session authenticated `LocalPinningProxy` + `routeWebSocket` secondary audit
 * - Stages last-inch irreversible actions as zero-plaintext Ring-0 effects + Space-KEK encrypted envelopes
 */
export class ManagedBrowserPort {
  private readonly opts: ManagedBrowserPortOptions;
  private readonly nowMs: () => number;
  private readonly sessions = new Map<string, ManagedBrowserSession>();
  private browserPromise: Promise<Browser> | null = null;
  private browserInstance: Browser | null = null;

  constructor(opts: ManagedBrowserPortOptions) {
    this.opts = opts;
    this.nowMs = opts.nowMs ?? (() => Date.now());
  }

  private redact(text: string): string {
    let out = text;
    if (this.opts.redactor && this.opts.redactor.size() > 0) out = this.opts.redactor.redactText(out);
    return scrubSecretPatterns(out, this.opts.scanner);
  }

  private async ensureBrowser(): Promise<Browser> {
    if (this.browserInstance && this.browserInstance.isConnected()) return this.browserInstance;
    if (!this.browserPromise) {
      const executablePath = resolveChromiumExecutablePath(this.opts.executablePath);
      this.browserPromise = chromium
        .launch({
          executablePath,
          headless: true,
          proxy: { server: "per-context", bypass: "<-loopback>" },
          args: [
            "--proxy-bypass-list=<-loopback>",
            "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
            "--webrtc-ip-handling-policy=disable_non_proxied_udp",
            "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
            "--disable-quic",
          ],
        })
        .then((b) => {
          this.browserInstance = b;
          b.once("disconnected", () => { this.browserInstance = null; this.browserPromise = null; });
          return b;
        })
        .catch((err) => { this.browserPromise = null; throw err; });
    }
    return this.browserPromise;
  }

  private resolvePathGuardDirs(): { dataDir: string; secretsDir: string; preimageDir: string } {
    const dataDir = this.opts.dataDir ?? path.dirname(this.opts.kernel.dbPath);
    const secretsDir = this.opts.secretsDir ?? this.opts.vault.secretsDir;
    const preimageDir = this.opts.preimageDir ?? path.join(dataDir, "preimages");
    return { dataDir, secretsDir, preimageDir };
  }

  private refreshActivePage(session: ManagedBrowserSession): Page {
    const livePages = session.context.pages().filter((p) => !p.isClosed());
    const latest = livePages.at(-1);
    if (latest) session.page = latest;
    return session.page;
  }

  private handleWebSocketRoute(session: ManagedBrowserSession, ws: WebSocketRoute, initiatingPage: Page): void {
    if (session.closed || this.opts.kernel.getAuthorityEpoch() !== session.authorityEpoch) {
      void ws.close({ code: 1008, reason: "AuthorityRevoked" });
      return;
    }
    const wsNorm = normalizeOriginTuple(ws.url());
    if (!wsNorm) {
      void ws.close({ code: 1008, reason: "InvalidWebSocketUrl" });
      return;
    }
    if (isDaemonSelfTarget(wsNorm.hostname, wsNorm.port, [], this.opts.getDaemonHost(), this.opts.getDaemonPort())) {
      if (session.blockedRequests.length < 64) session.blockedRequests.push({ target: `${wsNorm.hostname}:${wsNorm.port}`, reason: "daemon_self_port" });
      void ws.close({ code: 1008, reason: "DaemonSelfPortBlocked" });
      return;
    }
    const isIpLiteral = wsNorm.hostname.includes(":") || /^\d+(?:\.\d+){3}$/.test(wsNorm.hostname);
    const isAllowlisted = matchesExactLocalAllowlist({
      scheme: wsNorm.scheme,
      hostname: wsNorm.hostname,
      port: wsNorm.port,
      allowlist: session.localAllowlist,
    });
    const isLocalOrNonPublic =
      isStrictLoopbackHost(wsNorm.hostname) ||
      wsNorm.hostname.endsWith(".localhost") ||
      (isIpLiteral && !isPublicUnicastIp(wsNorm.hostname)) ||
      isAllowlisted;
    if (isLocalOrNonPublic) {
      const pageNorm = normalizeOriginTuple(initiatingPage.url());
      const hasUntrustedIframeForWss =
        ws.url().toLowerCase().startsWith("wss:") &&
        initiatingPage.frames().some(
          (f) => f !== initiatingPage.mainFrame() && (/^(about:|data:|blob:)/i.test(f.url()) || normalizeOriginTuple(f.url())?.origin !== wsNorm.origin),
        );
      if (!isAllowlisted || !pageNorm || pageNorm.origin !== wsNorm.origin || hasUntrustedIframeForWss) {
        if (session.blockedRequests.length < 64) session.blockedRequests.push({ target: `${wsNorm.hostname}:${wsNorm.port}`, reason: "cross_origin_local_ws" });
        void ws.close({ code: 1008, reason: "CrossOriginLocalWebSocketBlocked" });
        return;
      }
    }
    try {
      const u = new URL(ws.url());
      if (session.wsAuditOrigins.length < 64) session.wsAuditOrigins.push(`${u.protocol}//${u.host}`);
    } catch { /* ignore */ }
    session.wsRoutes.add(ws);
    ws.connectToServer();
  }

  private async attachPageGuards(session: ManagedBrowserSession, page: Page): Promise<void> {
    page.on("close", () => { this.refreshActivePage(session); });
    await page.routeWebSocket("**/*", (ws) => { this.handleWebSocketRoute(session, ws, page); });
  }

  async createSession(params: {
    spaceId: string;
    compartmentId: string;
    localAllowlist?: readonly string[];
    viewport?: { width: number; height: number };
  }): Promise<{ sessionId: string; proxyPort: number; authorityEpoch: number }> {
    const localAllowlist = [...(params.localAllowlist ?? [])];
    assertValidLocalAllowlist(localAllowlist, { daemonHost: this.opts.getDaemonHost(), daemonPort: this.opts.getDaemonPort() });
    const blockedRequests: Array<{ target: string; reason: string }> = [];
    const explicitNav: { origin: string | null } = { origin: null };
    let context: BrowserContext | null = null;
    const proxy = new LocalPinningProxy({
      daemonHost: this.opts.getDaemonHost(), daemonPort: this.opts.getDaemonPort(),
      localAllowlist, dnsLookup: this.opts.dnsLookup,
      onBlocked: (ev) => { if (blockedRequests.length < 64) blockedRequests.push(ev); },
      canConnectAllowlistedTarget: ({ hostname, port }) => isAllowlistedConnectAuthorized({
        hostname, port, explicitNavOrigin: explicitNav.origin,
        pageUrls: (context?.pages() ?? []).filter((p) => !p.isClosed()).map((p) => p.url()),
      }),
    });
    const proxyInfo = await proxy.start();
    try {
      const browser = await this.ensureBrowser();
      context = await browser.newContext({
        proxy: { server: proxyInfo.proxyUrl, username: proxyInfo.username, password: proxyInfo.password, bypass: "<-loopback>" },
        viewport: params.viewport ?? { width: 1280, height: 720 },
        acceptDownloads: false,
      });
      await context.route("**/*", (route) => {
        handleBrowserContextRoute({
          route, localAllowlist, daemonHost: this.opts.getDaemonHost(), daemonPort: this.opts.getDaemonPort(),
          blockedRequests, getExplicitNavigateOrigin: () => explicitNav.origin,
        });
      });
      const sessionId = `brw_${crypto.randomUUID().slice(0, 12)}`;
      const authorityEpoch = this.opts.kernel.getAuthorityEpoch();
      const wsRoutes = new Set<WebSocketRoute>();
      const wsAuditOrigins: string[] = [];
      const page = await context.newPage();

      const mcpServer = await createConnection({ imageResponses: "omit" }, async () => context!);
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const mcpClient = new Client({ name: "silan-managed-browser", version: "2.0.0-alpha.7" });
      await mcpServer.connect(serverTransport);
      await mcpClient.connect(clientTransport);

      const session: ManagedBrowserSession = {
        id: sessionId, spaceId: params.spaceId, compartmentId: params.compartmentId, authorityEpoch,
        localAllowlist, proxy, context, page, mcpServer, mcpClient, wsRoutes, wsAuditOrigins, blockedRequests, explicitNav, closed: false,
      };
      await context.routeWebSocket("**/*", (ws) => {
        this.handleWebSocketRoute(session, ws, this.refreshActivePage(session));
      });
      await this.attachPageGuards(session, page);
      context.on("page", (newPage) => {
        session.page = newPage;
        void this.attachPageGuards(session, newPage).catch(() => {});
      });
      this.sessions.set(sessionId, session);
      return { sessionId, proxyPort: proxyInfo.port, authorityEpoch };
    } catch (err) {
      await context?.close().catch(() => {});
      await proxy.close().catch(() => {});
      throw err;
    }
  }

  private requireSession(sessionId: string, spaceId: string): ManagedBrowserSession {
    const s = this.sessions.get(sessionId);
    if (!s || s.closed || s.spaceId !== spaceId) {
      throw new BrowserPortError("BrowserSessionNotFound", `Active browser session '${sessionId}' not found`, 404);
    }
    if (this.opts.kernel.getAuthorityEpoch() !== s.authorityEpoch) {
      void this.closeSession(sessionId);
      throw new BrowserPortError("RevokedByAuthorityEpoch", "Browser session revoked after authority epoch change", 409);
    }
    return s;
  }

  getSessionDiagnostics(sessionId: string, spaceId: string): { proxyPort: number; activeSockets: number; blockedCount: number; wsAuditOrigins: string[] } | null {
    const s = this.sessions.get(sessionId);
    if (!s || s.closed || s.spaceId !== spaceId) return null;
    return { proxyPort: s.proxy.port, activeSockets: s.proxy.activeSocketCount, blockedCount: s.blockedRequests.length, wsAuditOrigins: [...s.wsAuditOrigins] };
  }

  private async callMcpTool(session: ManagedBrowserSession, name: string, args: Record<string, unknown>): Promise<string> {
    const res = await session.mcpClient.callTool({ name, arguments: args });
    const content = Array.isArray(res.content) ? res.content : [];
    const text = content.map((i) => (i && typeof i === "object" && "text" in i ? String((i as { text: unknown }).text) : "")).filter(Boolean).join("\n");
    if (res.isError) throw new BrowserPortError("BrowserActionFailed", this.redact(text || `Tool ${name} failed`), 400);
    return this.redact(text);
  }

  async executeAction(params: {
    spaceId: string;
    compartmentId: string;
    body: BrowserActionBody;
    capCeiling?: BotCapPreset;
    mountedFolders?: readonly string[];
  }): Promise<Record<string, unknown>> {
    const { spaceId, compartmentId, body, capCeiling } = params;
    const mountedFolders = params.mountedFolders ?? [];
    if (capCeiling && !capCeiling.allowBrowser) throw new BrowserPortError("CapCeilingDenied", "Browser access denied by capCeiling.allowBrowser", 403);
    const session = this.requireSession(body.sessionId, spaceId);
    if (session.page.isClosed()) this.refreshActivePage(session);

    if (this.opts.scanner) {
      if (body.url && !this.opts.scanner.scan(body.url).clean) {
        throw new BrowserPortError("OutboundSecretBlocked", "Outbound browser URL contains a detected secret", 403);
      }
      if (body.text && !this.opts.scanner.scan(body.text).clean) {
        throw new BrowserPortError("OutboundSecretBlocked", "Outbound browser text contains a detected secret", 403);
      }
    }

    if (body.action === "navigate") {
      if (!body.url) throw new BrowserPortError("MissingUrl", "navigate requires url", 400);
      const navUrl = assertAllowedNavigationScheme(body.url);
      const navPort = navUrl.port ? Number(navUrl.port) : navUrl.protocol === "https:" ? 443 : 80;
      const isAllowlistedNav = matchesExactLocalAllowlist({
        scheme: navUrl.protocol, hostname: navUrl.hostname, port: navPort, allowlist: session.localAllowlist,
      });
      if (capCeiling && !capCeiling.allowExternalEgress && !isAllowlistedNav) {
        throw new BrowserPortError("CapCeilingDenied", "External browser navigation denied by capCeiling.allowExternalEgress", 403);
      }
      const expectedTarget = `${navUrl.hostname}:${navPort}`.toLowerCase();
      const blockedBefore = session.blockedRequests.length;
      const findMatchingBlock = (ignoreSubresource: boolean) =>
        session.blockedRequests.slice(blockedBefore).find((b) =>
          b.target.toLowerCase() === expectedTarget &&
          (!ignoreSubresource || (b.reason !== "cross_origin_local_ws" && b.reason !== "cross_origin_local_subresource")));
      let output: string;
      session.explicitNav.origin = normalizeOriginTuple(body.url)?.origin ?? null;
      try {
        output = await this.callMcpTool(session, "browser_navigate", { url: body.url });
      } catch (err) {
        const hit = findMatchingBlock(false);
        if (hit) {
          await session.page.waitForLoadState("load", { timeout: 500 }).catch(() => {});
          throw new SsrfBlockedError(hit.reason, hit.target);
        }
        throw err;
      } finally { session.explicitNav.origin = null; }
      const hit = findMatchingBlock(true);
      if (hit) {
        await session.page.waitForLoadState("load", { timeout: 500 }).catch(() => {});
        throw new SsrfBlockedError(hit.reason, hit.target);
      }
      this.refreshActivePage(session);
      return { executed: true, risk: "pure_read" as BrowserActionRisk, url: this.redact(session.page.url()), output: output.slice(0, 8000) };
    }
    if (body.action === "snapshot") return { executed: true, risk: "pure_read" as BrowserActionRisk, snapshot: (await this.callMcpTool(session, "browser_snapshot", {})).slice(0, 16_000) };
    if (body.action === "get_text") {
      const target = resolveTargetLocator(session.page, { selector: body.selector, elementLabel: body.elementLabel, ref: body.ref });
      const raw = await target.innerText().catch(async () => session.page.locator("body").innerText());
      return { executed: true, risk: "pure_read" as BrowserActionRisk, text: this.redact(raw).slice(0, 16_000) };
    }
    if (body.action === "screenshot") {
      const mask = session.page.locator(SENSITIVE_SCREENSHOT_MASK_SELECTOR);
      const png = await session.page.screenshot({ fullPage: body.fullPage === true, animations: "disabled", caret: "hide", mask: [mask] });
      return { executed: true, risk: "pure_read" as BrowserActionRisk, screenshotSha256: crypto.createHash("sha256").update(png).digest("hex"), byteLength: png.byteLength };
    }
    if (body.action === "scroll") { await session.page.mouse.wheel(0, body.deltaY ?? 400); return { executed: true, risk: "pure_read" as BrowserActionRisk }; }
    if (body.action === "wait_for") {
      const args: Record<string, unknown> = {};
      if (body.waitMs !== undefined) args.time = Math.max(0.05, body.waitMs / 1000);
      if (body.waitText) args.text = body.waitText;
      return { executed: true, risk: "pure_read" as BrowserActionRisk, output: await this.callMcpTool(session, "browser_wait_for", args) };
    }
    if (body.action === "list_tabs") return { executed: true, risk: "pure_read" as BrowserActionRisk, output: await this.callMcpTool(session, "browser_tabs", { action: "list" }) };
    if (body.action === "close_tab") {
      const output = await this.callMcpTool(session, "browser_tabs", { action: "close" });
      this.refreshActivePage(session);
      return { executed: true, risk: "pure_read" as BrowserActionRisk, output };
    }

    if (body.action === "press_key" && !body.key) {
      throw new BrowserPortError("MissingKey", "press_key requires key", 400);
    }
    const hasExplicitTarget = Boolean(body.selector || body.elementLabel || body.ref);
    const targetSpec: TargetLocatorSpec = {
      selector: body.selector, elementLabel: body.elementLabel, ref: body.ref,
      ...((body.action === "press_key" || body.action === "type") && !hasExplicitTarget ? { preferFocused: true } : {}),
    };
    const meta = await inspectTargetMetadata(session.page, targetSpec);
    const verdict = classifyBrowserAction({
      action: body.action, targetRole: meta.ariaRole, targetName: meta.accessibleName || body.elementLabel,
      targetType: meta.targetType, targetAutocomplete: meta.targetAutocomplete, targetFieldName: meta.targetFieldName,
      formAction: meta.formAction, formMethod: meta.formMethod, pageOrigin: meta.pageOrigin,
      isFormSubmit: meta.isFormSubmit, inForm: meta.inForm, key: body.key, text: body.text, submit: body.submit,
      hasSecretRef: Boolean(body.secretRef),
    });

    if (verdict.risk === "irreversible") {
      if (capCeiling && !capCeiling.allowExternalEgress) throw new BrowserPortError("CapCeilingDenied", "External browser action denied by capCeiling.allowExternalEgress", 403);
      return this.stageIrreversibleAction(session, spaceId, compartmentId, body, targetSpec, verdict.reason, mountedFolders);
    }
    if (capCeiling && !capCeiling.allowExternalEgress) {
      assertNoExternalEgressOnTarget({ pageUrl: session.page.url(), targetHref: meta.targetHref, localAllowlist: session.localAllowlist });
    }

    await performBrowserDomMutation({
      page: session.page, vault: this.opts.vault, spaceId, action: body.action, targetSpec,
      text: body.text, secretRef: body.secretRef, key: body.key, values: body.values, submit: body.submit,
    });
    return { executed: true, risk: verdict.risk, reason: verdict.reason };
  }

  private async stageIrreversibleAction(
    session: ManagedBrowserSession, spaceId: string, compartmentId: string,
    body: BrowserActionBody, targetSpec: TargetLocatorSpec, reason: string,
    mountedFolders: readonly string[],
  ): Promise<Record<string, unknown>> {
    let validatedUploads: ValidatedUploadFile[] = [];
    if (body.action === "file_upload") {
      validatedUploads = validateAndHashUploadFiles({
        rawPaths: body.paths,
        mountedFolders,
        ...this.resolvePathGuardDirs(),
        scanner: this.opts.scanner,
      });
    }
    const extraWitnessFields = validatedUploads.length > 0 ? buildUploadWitnessFields(validatedUploads) : undefined;
    let witness: DomWitness;
    let reviewScreenshotBase64: string | undefined;
    try {
      const extracted = await extractLiveDomWitness(session.page, targetSpec, {
        redactor: this.opts.redactor,
        scanner: this.opts.scanner,
        includeReviewScreenshot: true,
        extraWitnessFields,
      });
      witness = extracted.witness;
      reviewScreenshotBase64 = extracted.reviewScreenshotBase64;
    } catch (err) {
      if (err instanceof DomWitnessError) throw new BrowserPortError(err.code, err.message, err.status);
      throw err;
    }
    const effectId = `eff_brw_${crypto.randomUUID().slice(0, 12)}`;
    const reviewArtifactId = `browser_${effectId}_review`;
    if (reviewScreenshotBase64) {
      this.opts.envelopeStore.saveCompartmentArtifact(compartmentId, "evidence", reviewArtifactId, { mimeType: "image/png", base64: reviewScreenshotBase64 }, this.nowMs());
    }
    this.opts.kernel.prepareExternalEffect({
      effectId, portId: MANAGED_BROWSER_PORT_ID, declaredClass: "irreversible",
      mutexTuple: sha256Hex(`${spaceId}:${BROWSER_EXTERNAL_SINK_ID}:${witness.domWitnessSha256}`),
      sinkId: BROWSER_EXTERNAL_SINK_ID, idempotent: false, probeMode: "monotonic_cursor",
      preWatermark: `sha256:${witness.domWitnessSha256}`, payload: { witnessSha256: witness.domWitnessSha256 },
      cap: mintBrowserEffectCap(this.opts.kernel, spaceId, compartmentId), cost: { money: 0 }, taintLabels: ["space_context"], authorizedByHuman: false,
    });
    const uploadDesc = validatedUploads.length > 0 ? ` [${validatedUploads.map((u) => u.mountRelativePath).join(", ")}]` : "";
    const safeSummary = this.redact(`Browser ${body.action}${uploadDesc} on ${witness.canonicalUrl} (${witness.accessibleName || witness.ariaRole})`).slice(0, 500);
    this.opts.envelopeStore.saveEffectEnvelope({
      version: 1, effectId, spaceId, compartmentId, portId: MANAGED_BROWSER_PORT_ID, sinkId: BROWSER_EXTERNAL_SINK_ID,
      effectClass: "irreversible", summary: safeSummary, witnessSha256: witness.domWitnessSha256,
      payload: {
        sessionId: session.id, action: body.action, targetSpec, reason,
        text: body.text ?? null, submit: body.submit ?? null,
        key: body.key ?? null, values: body.values ?? null,
        paths: validatedUploads.length > 0 ? validatedUploads.map((u) => u.canonicalPath) : null,
        uploadDigests: validatedUploads.length > 0
          ? validatedUploads.map((u) => ({ canonicalPath: u.canonicalPath, mountRelativePath: u.mountRelativePath, sha256: u.sha256 }))
          : null,
        secretRef: body.secretRef ?? null, reviewArtifactId, witness,
      },
      createdAtMs: this.nowMs(),
    });
    this.opts.onEffectPrepared?.({ effectId, spaceId, portId: MANAGED_BROWSER_PORT_ID, sinkId: BROWSER_EXTERNAL_SINK_ID, witnessSha256: witness.domWitnessSha256 });
    return { staged: true, effectId, state: "Prepared", risk: "irreversible" as BrowserActionRisk, reason, summary: safeSummary, witnessSha256: witness.domWitnessSha256, witness };
  }

  async dispatchStagedAction(params: {
    spaceId: string;
    compartmentId: string;
    effectId: string;
    sessionId: string;
    mountedFolders?: readonly string[];
  }): Promise<{ effectId: string; state: string; witnessSha256: string; outcomeDetail?: string }> {
    const { spaceId, compartmentId, effectId, sessionId } = params;
    const mountedFolders = params.mountedFolders ?? [];
    const effect = this.opts.kernel.getEffect(effectId);
    if (!effect) throw new BrowserPortError("EffectNotFound", `Effect '${effectId}' not found`, 404);
    if (effect.port_id !== MANAGED_BROWSER_PORT_ID) throw new BrowserPortError("EffectPortMismatch", "Effect port mismatch", 409);
    if (effect.state !== "Authorized") throw new BrowserPortError("EffectNotAuthorized", `Effect '${effectId}' state is '${String(effect.state)}'`, 409);
    if (Number(effect.authorize_epoch) !== this.opts.kernel.getAuthorityEpoch()) {
      const revoked = await this.opts.kernel.dispatchExternalEffect(effectId, async () => ({ ok: false }));
      throw new BrowserPortError("RevokedPreDispatch", `Effect revoked: ${revoked.outcomeDetail ?? "authority_epoch changed"}`, 409);
    }
    const session = this.requireSession(sessionId, spaceId);
    if (session.page.isClosed()) this.refreshActivePage(session);
    const envelope = this.opts.envelopeStore.loadEffectEnvelope(spaceId, compartmentId, effectId);
    const payload = envelope.payload as {
      sessionId?: string;
      action: string;
      targetSpec: TargetLocatorSpec;
      text?: string | null;
      submit?: boolean | null;
      key?: string | null;
      values?: string[] | null;
      paths?: string[] | null;
      uploadDigests?: Array<{ canonicalPath: string; mountRelativePath: string; sha256: string }> | null;
      secretRef?: string | null;
    };
    if (payload.sessionId !== sessionId) {
      throw new BrowserPortError("SessionMismatch", `Staged effect '${effectId}' belongs to another browser session`, 409);
    }
    let validatedUploads: ValidatedUploadFile[] = [];
    if (payload.action === "file_upload") {
      try {
        validatedUploads = validateAndHashUploadFiles({
          rawPaths: payload.paths,
          mountedFolders,
          ...this.resolvePathGuardDirs(),
          scanner: this.opts.scanner,
        });
      } catch (err) {
        this.opts.kernel.cancelEffect(effectId);
        throw new BrowserPortError("PreDispatchStateDrifted", `Upload file validation drifted before dispatch: ${err instanceof Error ? err.message : "invalid"}`, 409);
      }
      const expected = payload.uploadDigests ?? [];
      const digestsMatch =
        expected.length === validatedUploads.length &&
        validatedUploads.every((u, i) => u.canonicalPath === expected[i]?.canonicalPath && u.sha256 === expected[i]?.sha256);
      if (!digestsMatch) {
        this.opts.kernel.cancelEffect(effectId);
        throw new BrowserPortError("PreDispatchStateDrifted", "Upload file path or SHA-256 drifted before dispatch; Ring-0 effect cancelled", 409);
      }
    }
    let liveWitness: DomWitness;
    try {
      liveWitness = (await extractLiveDomWitness(session.page, payload.targetSpec, {
        redactor: this.opts.redactor,
        scanner: this.opts.scanner,
        extraWitnessFields: validatedUploads.length > 0 ? buildUploadWitnessFields(validatedUploads) : undefined,
      })).witness;
    } catch {
      this.opts.kernel.cancelEffect(effectId);
      throw new BrowserPortError("PreDispatchStateDrifted", "Target element missing, hidden, or occluded before dispatch", 409);
    }
    if (liveWitness.domWitnessSha256 !== envelope.witnessSha256) {
      this.opts.kernel.cancelEffect(effectId);
      throw new BrowserPortError("PreDispatchStateDrifted", "Live 5-dimension DOM witness drifted before dispatch; Ring-0 effect cancelled", 409);
    }
    const disp = await this.opts.kernel.dispatchExternalEffect(effectId, async () => {
      await performBrowserDomMutation({
        page: session.page, vault: this.opts.vault, spaceId, action: payload.action, targetSpec: payload.targetSpec,
        text: payload.text ?? undefined, submit: payload.submit ?? undefined,
        key: payload.key ?? undefined, values: payload.values ?? undefined,
        uploadFiles: validatedUploads.length > 0
          ? validatedUploads.map((u) => ({ name: path.basename(u.mountRelativePath), mimeType: "application/octet-stream", buffer: u.bytes }))
          : undefined,
        secretRef: payload.secretRef ?? undefined,
      });
      return { ok: true, witness: { witnessSha256: liveWitness.domWitnessSha256, statusCode: 200 } };
    });
    this.opts.onEffectDispatched?.({ effectId, spaceId, portId: MANAGED_BROWSER_PORT_ID, sinkId: BROWSER_EXTERNAL_SINK_ID, state: disp.state });
    if (disp.outcomeDetail === "RevokedPreDispatch" || disp.outcomeDetail === "LeaseExpiredPreDispatch") {
      throw new BrowserPortError(disp.outcomeDetail, `Dispatch blocked by Ring-0: ${disp.outcomeDetail}`, 409);
    }
    return { effectId, state: disp.state, witnessSha256: liveWitness.domWitnessSha256, outcomeDetail: disp.outcomeDetail };
  }

  private async cleanupDetachedSession(s: ManagedBrowserSession): Promise<void> {
    for (const ws of s.wsRoutes) {
      try { await ws.close({ code: 1001, reason: "SessionClosed" }); } catch { /* ignore */ }
    }
    s.wsRoutes.clear();
    s.proxy.destroyAllSockets();
    await s.mcpClient.close().catch(() => {});
    await s.mcpServer.close().catch(() => {});
    await s.context.close().catch(() => {});
    await s.proxy.close().catch(() => {});
  }

  async closeSession(sessionId: string): Promise<boolean> {
    const s = this.sessions.get(sessionId);
    if (!s) return false;
    s.closed = true;
    this.sessions.delete(sessionId);
    s.proxy.destroyAllSockets();
    await this.cleanupDetachedSession(s);
    return true;
  }

  async teardownSpace(spaceId: string): Promise<number> {
    const targets = [...this.sessions.values()].filter((s) => s.spaceId === spaceId);
    for (const s of targets) {
      s.closed = true;
      this.sessions.delete(s.id);
      s.proxy.destroyAllSockets();
    }
    await Promise.allSettled(targets.map((s) => this.cleanupDetachedSession(s)));
    return targets.length;
  }

  async closeAll(): Promise<void> {
    const targets = [...this.sessions.values()];
    for (const s of targets) {
      s.closed = true;
      this.sessions.delete(s.id);
      s.proxy.destroyAllSockets();
    }
    await Promise.allSettled(targets.map((s) => this.cleanupDetachedSession(s)));
    if (this.browserInstance) {
      const b = this.browserInstance;
      this.browserInstance = null;
      this.browserPromise = null;
      await b.close().catch(() => {});
    }
  }
}
