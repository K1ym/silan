import crypto from "node:crypto";
import type { Hono } from "hono";
import {
  ConnectorAccountIdSchema,
  ConnectorOAuthCallbackBodySchema,
  ConnectorOAuthStartBodySchema,
  ConnectorSyncBodySchema,
  CreateConnectorAccountBodySchema,
  DispatchConnectorDraftBodySchema,
  StageConnectorDraftBodySchema,
} from "../../../packages/contracts/src/index.ts";
import { sha256Hex } from "../../../packages/kernel/src/index.ts";
import {
  assertValidLocalAllowlist,
  connectorAppPasswordKey,
  connectorClientSecretKey,
  syncCalDavCalendar,
  syncImapMailbox,
  upsertSpaceVaultSecret,
} from "../../../packages/ports/src/index.ts";
import { acquireEnvLease } from "../../../packages/secrets/src/index.ts";
import {
  buildConnectorPolicy,
  dispatchConnectorDraft,
  mapConnectorError,
  secretNameForAccount,
  stageConnectorDraft,
} from "./connector-dispatch.ts";
import { isUnrestrictedHuman, parseJsonBody, resolveAuthorizedSpaceId } from "./route-helpers.ts";
import type { DaemonRouterDeps, DaemonVariables } from "./routes.ts";
import { isSpaceCompartmentShredded } from "./runtime-basis.ts";

/**
 * Registers Wave D2 Email (`IMAP`/`SMTP`) & Calendar (`CalDAV`) Connector routes (`F-03.06`).
 * Account CRUD, `allowPrivateLan: true`, and OAuth PKCE start/callback strictly require `isUnrestrictedHuman(auth)`.
 */
export function registerConnectorRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: DaemonRouterDeps,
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
      return c.json({ accounts: deps.store.connectors.listAccounts({ spaceId: rawSpaceId || undefined }) });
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
    deps.connectorOAuth.purgeAccountSecrets(existing.id, existing.spaceId);
    const deleted = deps.store.connectors.deleteAccount(existing.id);
    return c.json({ deleted: true, account: deleted });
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
    deps.activeConnectorAborts.set(abortKey, { spaceId: space.id, controller: abortCtrl });
    const secretName = secretNameForAccount(account);

    try {
      const lease = await acquireEnvLease(deps.vault, {
        callerSpaceId: space.id,
        secretNames: [secretName],
        allowGlobal: false,
        ttlMs: 60_000,
        purpose: `connector_sync:${account.id}`,
        redactor: deps.redactor,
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
          if (syncRes.uidValidityReset) deps.store.connectors.clearItemsForAccount(account.id);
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
              summaryText: deps.redactor.redactText(m.summaryText),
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
        const prev = deps.store.connectors.getSyncState(account.id, calendarUrl);
        const syncRes = await syncCalDavCalendar({
          calendarUrl,
          auth: account.authMode === "oauth_pkce" ? { accessToken: secretVal } : { username, password: secretVal },
          prevSyncToken: prev?.syncToken,
          prevCtag: prev?.ctag,
          nowMs: deps.nowMs(),
          windowPastDays: parsed.data.windowPastDays,
          windowFutureDays: parsed.data.windowFutureDays,
          policy,
        });
        if (syncRes.syncTokenReset) deps.store.connectors.clearItemsForAccount(account.id);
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
            summaryText: deps.redactor.redactText(ev.summaryText),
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
        return c.json({
          synced: true,
          syncTokenReset: syncRes.syncTokenReset,
          expandedInstanceCount: syncRes.expandedInstanceCount,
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
    const payloadSha = sha256Hex(JSON.stringify(parsed.data));
    deps.envelopeStore.saveCompartmentArtifact(space.compartmentId, "connectors", draftId, parsed.data, deps.nowMs());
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
  });

  app.post("/api/spaces/:id/connectors/:accountId/stage", async (c) => {
    const ctx = loadScopedAccount(c);
    if (!ctx.ok) return c.json({ error: ctx.error }, ctx.status);
    const parsed = await parseJsonBody(c.req.raw, StageConnectorDraftBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const res = await stageConnectorDraft({ deps, space: ctx.space, account: ctx.account, input: parsed.data });
    return c.json(res.body, res.status);
  });

  app.post("/api/spaces/:id/connectors/:accountId/dispatch", async (c) => {
    const ctx = loadScopedAccount(c);
    if (!ctx.ok) return c.json({ error: ctx.error }, ctx.status);
    const parsed = await parseJsonBody(c.req.raw, DispatchConnectorDraftBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const res = await dispatchConnectorDraft({
      deps,
      space: ctx.space,
      account: ctx.account,
      draftId: parsed.data.draftId,
      effectId: parsed.data.effectId,
    });
    return c.json(res.body, res.status);
  });
}
