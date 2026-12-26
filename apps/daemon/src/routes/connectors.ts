import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Hono } from "hono";
import {
  ConnectorAccountIdSchema,
  ConnectorOAuthCallbackBodySchema,
  ConnectorOAuthStartBodySchema,
  ConnectorSyncBodySchema,
  CreateConnectorAccountBodySchema,
  DispatchConnectorDraftBodySchema,
  IdSchema,
  StageConnectorDraftBodySchema,
} from "../../../../packages/contracts/src/index.ts";
import { sha256Hex } from "../../../../packages/kernel/src/index.ts";
import {
  assertValidLocalAllowlist,
  connectorAppPasswordKey,
  connectorClientSecretKey,
  syncCalDavCalendar,
  syncImapMailbox,
  upsertSpaceVaultSecret,
} from "../../../../packages/ports/src/index.ts";
import { acquireEnvLease, secureDeleteFile } from "../../../../packages/secrets/src/index.ts";
import {
  assertSameConfiguredCalDavOrigin,
  buildConnectorPolicy,
  cancelStagedConnectorDraft,
  dispatchConnectorDraft,
  mapConnectorError,
  secretNameForAccount,
  stageConnectorDraft,
  verifyStagedEmailDraft,
} from "../connectors/dispatch.ts";
import {
  listPaymentApprovals,
  PAYMENT_APPROVAL_STATUSES,
  proposePaymentApproval,
  ProposePaymentApprovalBodySchema,
  resolvePaymentApproval,
  ResolvePaymentApprovalBodySchema,
  type PaymentApprovalStatus,
} from "../connectors/payment-approval.ts";
import { isUnrestrictedHuman, parseJsonBody, resolveAuthorizedSpaceId } from "./helpers.ts";
import { isSpaceCompartmentShredded } from "../runtime/basis.ts";
import type { DaemonVariables, RouteSafeDaemonDeps } from "../types.ts";
import { PRE_REDACTED_SENTINEL_SPACE_ID, redactBySpaceScope } from "../security/shared-space-policy.ts";

function unlinkAccountConnectorArtifacts(dataDir: string, compartmentId: string, relPaths: readonly string[]): void {
  const connectorsDir = path.resolve(dataDir, "artifacts", compartmentId, "connectors");
  const expectedPrefix = `artifacts/${compartmentId}/connectors/`;
  for (const rel of relPaths) {
    if (!rel.startsWith(expectedPrefix) || !rel.endsWith(".enc.json")) continue;
    const abs = path.resolve(dataDir, rel);
    if (!abs.startsWith(`${connectorsDir}${path.sep}`)) continue;
    try {
      const st = fs.lstatSync(abs);
      if (st.isFile() && !st.isSymbolicLink() && st.nlink === 1) secureDeleteFile(abs);
    } catch {
      // Already absent
    }
  }
}

/**
 * Registers Wave D2 Email (`IMAP`/`SMTP`) & Calendar (`CalDAV`) Connector routes (`F-03.06`).
 * Account CRUD, `allowPrivateLan: true`, and OAuth PKCE start/callback strictly require `isUnrestrictedHuman(auth)`.
 */
export function registerConnectorRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: RouteSafeDaemonDeps,
): void {
  app.post("/api/connectors/accounts", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: connector account creation requires unrestricted human authority" }, 403);
    }
    const parsed = await parseJsonBody(c.req.raw, CreateConnectorAccountBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const space = deps.store.getSpace(parsed.data.spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) return c.json({ error: "CompartmentShredded" }, 410);
    if (space.lifecycleState === "archived") return c.json({ error: "SpaceArchived" }, 409);

    try {
      assertValidLocalAllowlist(parsed.data.config.localAllowlist, {
        daemonHost: deps.daemonHost,
        daemonPort: deps.getDaemonPort(),
      });
      const account = deps.store.connectors.createAccount({
        id: parsed.data.id,
        spaceId: space.id,
        compartmentId: space.compartmentId,
        kind: parsed.data.kind,
        label: parsed.data.label,
        accountAddress: parsed.data.accountAddress,
        config: parsed.data.config,
        authMode: parsed.data.authMode,
        allowPrivateLan: parsed.data.allowPrivateLan,
      });
      let vaultChanged = false;
      if (parsed.data.appPassword) {
        upsertSpaceVaultSecret(deps.vault, {
          spaceId: space.id,
          name: connectorAppPasswordKey(account.id),
          kind: "password",
          value: parsed.data.appPassword,
        });
        vaultChanged = true;
      }
      if (parsed.data.oauthClientSecret) {
        upsertSpaceVaultSecret(deps.vault, {
          spaceId: space.id,
          name: connectorClientSecretKey(account.id),
          kind: "token",
          value: parsed.data.oauthClientSecret,
        });
        vaultChanged = true;
      }
      if (vaultChanged) deps.syncRedactor();
      return c.json({ account }, 201);
    } catch (err) {
      const mapped = mapConnectorError(err);
      return c.json(mapped.body, mapped.status);
    }
  });

  app.get("/api/connectors/accounts", (c) => {
    const auth = c.get("auth");
    const rawSpaceId = c.req.query("spaceId");
    if (isUnrestrictedHuman(auth)) {
      const accounts = deps.store.connectors.listAccounts({ spaceId: rawSpaceId || undefined });
      if (!rawSpaceId) {
        c.set("sharedSpaceId", PRE_REDACTED_SENTINEL_SPACE_ID);
        return c.json({ accounts: accounts.map((a) => redactBySpaceScope(deps, auth, a, a.spaceId)) });
      }
      return c.json({ accounts });
    }
    const scope = resolveAuthorizedSpaceId(auth, rawSpaceId || undefined);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    if (!scope.spaceId) return c.json({ accounts: [] });
    return c.json({ accounts: deps.store.connectors.listAccounts({ spaceId: scope.spaceId }) });
  });

  app.delete("/api/connectors/accounts/:id", (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: deleting connector accounts requires unrestricted human authority" }, 403);
    }
    const id = c.req.param("id");
    if (!ConnectorAccountIdSchema.safeParse(id).success) return c.json({ error: "InvalidConnectorAccountId" }, 400);
    const existing = deps.store.connectors.getAccount(id);
    if (!existing) return c.json({ error: "ConnectorAccountNotFound" }, 404);

    // Abort any active sync controllers for this account (`D2-NB5`)
    for (const [k, entry] of deps.activeConnectorAborts.entries()) {
      if (entry.accountId === existing.id) {
        entry.controller.abort(new Error("ConnectorAccountDeleted"));
        deps.activeConnectorAborts.delete(k);
      }
    }

    const safeSecureUnlink = (relPath: string | null | undefined): boolean => {
      if (!relPath) return false;
      const root = path.resolve(deps.dataDir, "artifacts", existing.compartmentId);
      const abs = path.resolve(deps.dataDir, relPath);
      if (abs !== root && !abs.startsWith(`${root}${path.sep}`)) return false;
      if (!fs.existsSync(abs)) return false;
      secureDeleteFile(abs);
      return true;
    };

    let cancelledEffects = 0;
    let purgedArtifacts = 0;
    for (const draft of deps.store.connectors.listDrafts(existing.id)) {
      if (draft.kernelEffectId) {
        const eff = deps.kernel.getEffect(draft.kernelEffectId);
        if (eff && (eff.state === "Prepared" || eff.state === "Authorized") && Number(eff.request_out ?? 0) === 0) {
          const cancelled = deps.kernel.cancelEffect(draft.kernelEffectId);
          if (cancelled.released) cancelledEffects += 1;
        }
        const effPath = deps.envelopeStore.getEffectEnvelopePath(existing.compartmentId, draft.kernelEffectId);
        if (fs.existsSync(effPath)) {
          secureDeleteFile(effPath);
          purgedArtifacts += 1;
        }
      }
      if (safeSecureUnlink(draft.envelopeRelPath)) purgedArtifacts += 1;
      if (safeSecureUnlink(`artifacts/${existing.compartmentId}/connectors/${draft.id}.enc.json`)) purgedArtifacts += 1;
    }
    for (const rel of deps.store.connectors.listAllItemArtifactRels(existing.id)) {
      if (safeSecureUnlink(rel)) purgedArtifacts += 1;
    }

    deps.connectorOAuth.purgeAccountSecrets(existing.id, existing.spaceId);
    const deleted = deps.store.connectors.deleteAccount(existing.id);
    return c.json({ deleted: true, account: deleted, cancelledEffects, purgedArtifacts });
  });

  app.post("/api/connectors/accounts/:id/oauth/start", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: OAuth start requires unrestricted human authority" }, 403);
    }
    const account = deps.store.connectors.getAccount(c.req.param("id"));
    if (!account) return c.json({ error: "ConnectorAccountNotFound" }, 404);
    const space = deps.store.getSpace(account.spaceId);
    if (!space || isSpaceCompartmentShredded(deps, space)) return c.json({ error: "CompartmentShredded" }, 410);
    const parsed = await parseJsonBody(c.req.raw, ConnectorOAuthStartBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    try {
      assertValidLocalAllowlist(parsed.data.localAllowlist, {
        daemonHost: deps.daemonHost,
        daemonPort: deps.getDaemonPort(),
      });
      const res = await deps.connectorOAuth.startPkce({
        account,
        redirectUri: parsed.data.redirectUri,
        scopes: parsed.data.scopes,
        localAllowlist: parsed.data.localAllowlist,
      });
      return c.json(res);
    } catch (err) {
      const mapped = mapConnectorError(err);
      return c.json(mapped.body, mapped.status);
    }
  });

  app.post("/api/connectors/accounts/:id/oauth/callback", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: OAuth callback requires unrestricted human authority" }, 403);
    }
    const account = deps.store.connectors.getAccount(c.req.param("id"));
    if (!account) return c.json({ error: "ConnectorAccountNotFound" }, 404);
    const space = deps.store.getSpace(account.spaceId);
    if (!space || isSpaceCompartmentShredded(deps, space)) return c.json({ error: "CompartmentShredded" }, 410);
    const parsed = await parseJsonBody(c.req.raw, ConnectorOAuthCallbackBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    try {
      assertValidLocalAllowlist(parsed.data.localAllowlist, {
        daemonHost: deps.daemonHost,
        daemonPort: deps.getDaemonPort(),
      });
      const res = await deps.connectorOAuth.completePkceCallback({
        account,
        code: parsed.data.code,
        state: parsed.data.state,
        localAllowlist: parsed.data.localAllowlist,
      });
      return c.json(res);
    } catch (err) {
      const mapped = mapConnectorError(err);
      return c.json(mapped.body, mapped.status);
    }
  });

  const loadScopedAccount = (c: { get(k: "auth"): DaemonVariables["auth"]; req: { param(k: string): string } }) => {
    const spaceId = c.req.param("id");
    const accountId = c.req.param("accountId");
    const scope = resolveAuthorizedSpaceId(c.get("auth"), spaceId);
    if (!scope.ok) return { ok: false as const, status: scope.status, error: scope.error };
    const space = deps.store.getSpace(spaceId);
    if (!space) return { ok: false as const, status: 404 as const, error: "SpaceNotFound" };
    if (isSpaceCompartmentShredded(deps, space)) return { ok: false as const, status: 410 as const, error: "CompartmentShredded" };
    const account = deps.store.connectors.getAccount(accountId);
    if (!account) return { ok: false as const, status: 404 as const, error: "ConnectorAccountNotFound" };
    if (account.spaceId !== space.id) return { ok: false as const, status: 403 as const, error: "CrossSpaceConnectorDenied" };
    return { ok: true as const, space, account };
  };

  app.post("/api/spaces/:id/connectors/:accountId/sync", async (c) => {
    const ctx = loadScopedAccount(c);
    if (!ctx.ok) return c.json({ error: ctx.error }, ctx.status);
    const parsed = await parseJsonBody(c.req.raw, ConnectorSyncBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const { space, account } = ctx;
    const abortCtrl = new AbortController();
    const abortKey = `${space.id}:${account.id}:${crypto.randomUUID().slice(0, 8)}`;
    deps.activeConnectorAborts.set(abortKey, { spaceId: space.id, accountId: account.id, controller: abortCtrl });
    const secretName = secretNameForAccount(account);
    const spaceRedactor = deps.getRedactorForSpace(space.id);

    try {
      const lease = await acquireEnvLease(deps.vault, {
        callerSpaceId: space.id,
        secretNames: [secretName],
        allowGlobal: false,
        ttlMs: 60_000,
        purpose: `connector_sync:${account.id}`,
        redactor: spaceRedactor,
        signal: abortCtrl.signal,
        getAuthorityEpoch: () => deps.kernel.getAuthorityEpoch(),
      });
      try {
        const secretVal = lease.getBuffer(secretName).toString("utf8");
        const username = account.config.username ?? account.accountAddress;
        const policy = buildConnectorPolicy(deps, account);

        if (account.kind === "email_imap_smtp") {
          if (!account.config.imapHost || !account.config.imapPort) return c.json({ error: "MissingImapConfig" }, 400);
          const resourceKey = parsed.data.resourceKey ?? account.config.mailbox ?? "INBOX";
          const prev = deps.store.connectors.getSyncState(account.id, resourceKey);
          const syncRes = await syncImapMailbox({
            host: account.config.imapHost,
            port: account.config.imapPort,
            secure: account.config.imapSecure,
            auth: account.authMode === "oauth_pkce" ? { user: username, accessToken: secretVal } : { user: username, pass: secretVal },
            mailbox: resourceKey,
            prevUidValidity: prev?.uidValidity,
            prevLastUid: prev?.lastUid,
            prevHighestModseq: prev?.highestModseq,
            maxItems: parsed.data.maxItems,
            tlsRejectUnauthorized: account.config.tlsRejectUnauthorized,
            signal: abortCtrl.signal,
            policy,
          });
          if (syncRes.uidValidityReset) {
            unlinkAccountConnectorArtifacts(
              deps.dataDir,
              space.compartmentId,
              deps.store.connectors.listAllItemArtifactRels(account.id),
            );
            deps.store.connectors.clearItemsForAccount(account.id);
          }
          const storedItems = syncRes.messages.map((m) => {
            const artId = `mail_${account.id}_${syncRes.uidValidity}_${m.uid}`;
            deps.envelopeStore.saveCompartmentArtifact(space.compartmentId, "connectors", artId, m, deps.nowMs());
            return deps.store.connectors.upsertItem({
              accountId: account.id,
              spaceId: space.id,
              compartmentId: space.compartmentId,
              itemKind: "email_message",
              remoteUid: `${syncRes.uidValidity}:${m.uid}`,
              remoteEtag: m.modseq,
              summaryText: spaceRedactor.redactText(m.summaryText),
              bodyArtifactRel: `artifacts/${space.compartmentId}/connectors/${artId}.enc.json`,
              occurredAtMs: m.dateMs,
            });
          });
          const syncState = deps.store.connectors.upsertSyncState({
            accountId: account.id,
            spaceId: space.id,
            compartmentId: space.compartmentId,
            resourceKey,
            uidValidity: syncRes.uidValidity,
            lastUid: syncRes.lastUid,
            highestModseq: syncRes.highestModseq,
          });
          deps.store.emitEvent({
            type: "connector.synced",
            spaceId: space.id,
            entityId: account.id,
            authorityEpoch: deps.kernel.getAuthorityEpoch(),
            payload: { kind: account.kind, itemCount: storedItems.length, uidValidityReset: syncRes.uidValidityReset },
          });
          await deps.proactiveTriggerService
            ?.ingestImapSyncResult(space.id, account.id, syncRes, { auth: c.get("auth"), signal: abortCtrl.signal })
            .catch(() => undefined);
          return c.json({
            synced: true,
            uidValidityReset: syncRes.uidValidityReset,
            changedFlagUids: syncRes.changedFlagUids,
            skippedOversizeUids: syncRes.skippedOversizeUids,
            syncState,
            items: storedItems,
          });
        }

        const calendarUrl = parsed.data.resourceKey ?? account.config.calendarUrl ?? account.config.caldavServerUrl;
        if (!calendarUrl) return c.json({ error: "MissingCalDavUrl" }, 400);
        if (parsed.data.resourceKey) {
          assertSameConfiguredCalDavOrigin(calendarUrl, account.config);
        }
        const prev = deps.store.connectors.getSyncState(account.id, calendarUrl);
        const syncRes = await syncCalDavCalendar({
          calendarUrl,
          auth: account.authMode === "oauth_pkce" ? { accessToken: secretVal } : { username, password: secretVal },
          prevSyncToken: prev?.syncToken,
          prevCtag: prev?.ctag,
          nowMs: deps.nowMs(),
          windowPastDays: parsed.data.windowPastDays,
          windowFutureDays: parsed.data.windowFutureDays,
          signal: abortCtrl.signal,
          policy,
        });
        if (syncRes.syncTokenReset) {
          unlinkAccountConnectorArtifacts(
            deps.dataDir,
            space.compartmentId,
            deps.store.connectors.listAllItemArtifactRels(account.id),
          );
          deps.store.connectors.clearItemsForAccount(account.id);
        }
        const storedItems = syncRes.events.map((ev) => {
          const artId = `cal_${sha256Hex(`${account.id}:${ev.uid}`).slice(0, 24)}`;
          deps.envelopeStore.saveCompartmentArtifact(space.compartmentId, "connectors", artId, ev, deps.nowMs());
          return deps.store.connectors.upsertItem({
            accountId: account.id,
            spaceId: space.id,
            compartmentId: space.compartmentId,
            itemKind: "calendar_event",
            remoteUid: ev.uid,
            remoteEtag: ev.remoteEtag,
            summaryText: spaceRedactor.redactText(ev.summaryText),
            bodyArtifactRel: `artifacts/${space.compartmentId}/connectors/${artId}.enc.json`,
            occurredAtMs: ev.startMs,
          });
        });
        const syncState = deps.store.connectors.upsertSyncState({
          accountId: account.id,
          spaceId: space.id,
          compartmentId: space.compartmentId,
          resourceKey: calendarUrl,
          syncToken: syncRes.syncToken,
          ctag: syncRes.ctag,
        });
        deps.store.emitEvent({
          type: "connector.synced",
          spaceId: space.id,
          entityId: account.id,
          authorityEpoch: deps.kernel.getAuthorityEpoch(),
          payload: { kind: account.kind, itemCount: storedItems.length, syncTokenReset: syncRes.syncTokenReset },
        });
        await deps.proactiveTriggerService
          ?.ingestCalDavSyncResult(space.id, account.id, syncRes, { auth: c.get("auth"), signal: abortCtrl.signal })
          .catch(() => undefined);
        return c.json({
          synced: true,
          syncTokenReset: syncRes.syncTokenReset,
          expandedInstanceCount: syncRes.expandedInstanceCount,
          skippedAdversarialUids: syncRes.skippedAdversarialUids,
          ...(syncRes.partialTimeout ? { partialTimeout: true } : {}),
          syncState,
          items: storedItems,
        });
      } finally {
        lease.dispose();
      }
    } catch (err) {
      const mapped = mapConnectorError(err);
      return c.json(mapped.body, mapped.status);
    } finally {
      deps.activeConnectorAborts.delete(abortKey);
    }
  });

  app.get("/api/spaces/:id/connectors/:accountId/items", (c) => {
    const ctx = loadScopedAccount(c);
    if (!ctx.ok) return c.json({ error: ctx.error }, ctx.status);
    const limit = Number(c.req.query("limit") ?? "100") || 100;
    return c.json({ items: deps.store.connectors.listItems(ctx.account.id, limit) });
  });

  app.get("/api/spaces/:id/connectors/:accountId/items/:itemId", (c) => {
    const ctx = loadScopedAccount(c);
    if (!ctx.ok) return c.json({ error: ctx.error }, ctx.status);
    const item = deps.store.connectors.getItem(c.req.param("itemId"));
    if (!item || item.accountId !== ctx.account.id) return c.json({ error: "ConnectorItemNotFound" }, 404);
    let body: unknown = null;
    if (item.bodyArtifactRel) {
      const artId = item.bodyArtifactRel.split("/").pop()?.replace(/\.enc\.json$/, "");
      if (artId) body = deps.envelopeStore.loadCompartmentArtifact(ctx.space.compartmentId, "connectors", artId);
    }
    return c.json({ item, body });
  });

  app.get("/api/spaces/:id/connectors/:accountId/drafts", (c) => {
    const ctx = loadScopedAccount(c);
    if (!ctx.ok) return c.json({ error: ctx.error }, ctx.status);
    return c.json({ drafts: deps.store.connectors.listDrafts(ctx.account.id) });
  });

  app.post("/api/spaces/:id/connectors/:accountId/drafts", async (c) => {
    const ctx = loadScopedAccount(c);
    if (!ctx.ok) return c.json({ error: ctx.error }, ctx.status);
    const parsed = await parseJsonBody(c.req.raw, StageConnectorDraftBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const { space, account } = ctx;
    const draftId = parsed.data.draftId ?? `cdraft_${crypto.randomUUID().slice(0, 12)}`;
    const existingDraft = parsed.data.draftId ? deps.store.connectors.getDraft(draftId) : undefined;
    if (existingDraft) {
      if (existingDraft.spaceId !== space.id || existingDraft.accountId !== account.id) {
        return c.json({ error: "DraftIdConflict" }, 409);
      }
      if (existingDraft.status === "dispatched") {
        return c.json({ error: "DraftAlreadyDispatched" }, 409);
      }
      if (existingDraft.kernelEffectId) {
        const eff = deps.kernel.getEffect(existingDraft.kernelEffectId);
        if (eff && (eff.state === "Prepared" || eff.state === "Authorized") && Number(eff.request_out ?? 0) === 0) {
          deps.kernel.cancelEffect(existingDraft.kernelEffectId);
          const effPath = deps.envelopeStore.getEffectEnvelopePath(space.compartmentId, existingDraft.kernelEffectId);
          if (fs.existsSync(effPath)) secureDeleteFile(effPath);
        }
      }
    }
    const payloadSha = sha256Hex(JSON.stringify(parsed.data));
    deps.envelopeStore.saveCompartmentArtifact(space.compartmentId, "connectors", draftId, parsed.data, deps.nowMs());
    try {
      const draft = deps.store.connectors.upsertDraft({
        id: draftId,
        accountId: account.id,
        spaceId: space.id,
        compartmentId: space.compartmentId,
        draftKind: parsed.data.draftKind,
        status: "draft",
        targetEtag: parsed.data.calendar?.targetEtag ?? null,
        payloadSha256: payloadSha,
        envelopeRelPath: `artifacts/${space.compartmentId}/connectors/${draftId}.enc.json`,
        kernelEffectId: null,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
      });
      return c.json({ draft }, 201);
    } catch (err) {
      const mapped = mapConnectorError(err);
      return c.json(mapped.body, mapped.status);
    }
  });

  app.post("/api/spaces/:id/connectors/:accountId/stage", async (c) => {
    const ctx = loadScopedAccount(c);
    if (!ctx.ok) return c.json({ error: ctx.error }, ctx.status);
    const parsed = await parseJsonBody(c.req.raw, StageConnectorDraftBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const res = await stageConnectorDraft({ deps, auth: c.get("auth"), space: ctx.space, account: ctx.account, input: parsed.data });
    return c.json(res.body, res.status);
  });

  app.post("/api/spaces/:id/connectors/:accountId/dispatch", async (c) => {
    const ctx = loadScopedAccount(c);
    if (!ctx.ok) return c.json({ error: ctx.error }, ctx.status);
    const parsed = await parseJsonBody(c.req.raw, DispatchConnectorDraftBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const res = await dispatchConnectorDraft({
      deps,
      auth: c.get("auth"),
      space: ctx.space,
      account: ctx.account,
      draftId: parsed.data.draftId,
      effectId: parsed.data.effectId,
    });
    return c.json(res.body, res.status);
  });

  // --- Email Draft Pre-Send Verification & Sovereign Cancel (`F-03.06`) ---
  app.get("/api/connectors/drafts/:draftId/preview", async (c) => {
    const res = await verifyStagedEmailDraft({ deps, auth: c.get("auth"), draftId: c.req.param("draftId") });
    return c.json(res.body, res.status);
  });

  app.post("/api/connectors/drafts/:draftId/cancel", (c) => {
    const res = cancelStagedConnectorDraft({ deps, auth: c.get("auth"), draftId: c.req.param("draftId") });
    return c.json(res.body, res.status);
  });

  // --- Simulated Payee Payment / Subscription / Budget-Increase Human Confirmation (`F-01.08`) ---
  app.post("/api/connectors/payments/propose", async (c) => {
    const auth = c.get("auth");
    const parsed = await parseJsonBody(c.req.raw, ProposePaymentApprovalBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    if (parsed.data.actionKind === "budget_increase" && parsed.data.budgetScope === "global" && !isUnrestrictedHuman(auth)) {
      return c.json(
        { error: "SovereignGateDenied: proposing a global budget increase strictly requires unrestricted human authority" },
        403,
      );
    }
    const scope = resolveAuthorizedSpaceId(auth, parsed.data.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(parsed.data.spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) return c.json({ error: "CompartmentShredded" }, 410);
    if (space.lifecycleState === "archived") return c.json({ error: "SpaceArchived" }, 409);
    const res = proposePaymentApproval({ deps, auth, space, input: parsed.data });
    return c.json(res.body, res.status);
  });

  app.get("/api/connectors/payments", (c) => {
    const auth = c.get("auth");
    const rawSpaceId = c.req.query("spaceId") || undefined;
    const rawStatus = c.req.query("status") || undefined;
    if (rawStatus && !PAYMENT_APPROVAL_STATUSES.includes(rawStatus as PaymentApprovalStatus)) {
      return c.json({ error: "InvalidPaymentStatus" }, 400);
    }
    const rawLimit = Number(c.req.query("limit") ?? "100");
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(200, Math.floor(rawLimit))) : 100;
    const status = rawStatus as PaymentApprovalStatus | undefined;

    if (isUnrestrictedHuman(auth)) {
      const listed = listPaymentApprovals({ deps, spaceId: rawSpaceId, status, limit });
      if (!rawSpaceId) {
        c.set("sharedSpaceId", PRE_REDACTED_SENTINEL_SPACE_ID);
        return c.json({
          payments: listed.payments.map((p) => redactBySpaceScope(deps, auth, p, p.spaceId)),
          budget: listed.budget,
        });
      }
      return c.json(listed);
    }
    const scope = resolveAuthorizedSpaceId(auth, rawSpaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    if (!scope.spaceId) return c.json({ payments: [], budget: null });
    return c.json(listPaymentApprovals({ deps, spaceId: scope.spaceId, status, limit }));
  });

  app.post("/api/connectors/payments/:id/resolve", async (c) => {
    const auth = c.get("auth");
    if (!isUnrestrictedHuman(auth)) {
      return c.json(
        { error: "SovereignGateDenied: resolving payment or budget proposals strictly requires unrestricted human confirmation" },
        403,
      );
    }
    const requestId = c.req.param("id");
    if (!IdSchema.safeParse(requestId).success) return c.json({ error: "InvalidPaymentRequestId" }, 400);
    const parsed = await parseJsonBody(c.req.raw, ResolvePaymentApprovalBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const res = await resolvePaymentApproval({ deps, auth, requestId, input: parsed.data });
    return c.json(res.body, res.status);
  });
}
