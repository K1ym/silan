import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  ApprovalTimeHorizonSchema,
  IdSchema,
  type ApprovalTimeHorizon,
  type ConnectorAccount,
  type ConnectorAccountConfig,
  type OutboundLeakFinding,
  type OutboundLeakVerdict,
  type StageConnectorDraftBody,
} from "../../../../packages/contracts/src/index.ts";
import { sha256Hex, type CapToken } from "../../../../packages/kernel/src/index.ts";
import {
  buildCalendarIcs,
  buildEmailMime,
  CALDAV_WRITE_PORT_ID,
  connectorAccessTokenKey,
  connectorAppPasswordKey,
  ConnectorPortError,
  EMAIL_SMTP_PORT_ID,
  executeCalDavWrite,
  fetchRemoteCalendarEtag,
  normalizeOriginTuple,
  sendStagedEmailSmtp,
  SsrfBlockedError,
} from "../../../../packages/ports/src/index.ts";
import { acquireEnvLease, secureDeleteFile } from "../../../../packages/secrets/src/index.ts";
import { isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { resolveAuthorizedSpaceId } from "../routes/helpers.ts";
import type { DaemonAuthContext, RouteSafeDaemonDeps } from "../types.ts";

const CONNECTOR_STAGE_TTL_MS = 30 * 60_000;
const inFlightDraftDispatches = new Set<string>();

/**
 * Enforces strict same-origin binding for CalDAV target URLs (`resourceKey`, `calendarUrl`, `objectUrl`)
 * against the human-configured connector account origin (`calendarUrl ?? caldavServerUrl`), failing closed
 * with `403 CrossOriginConnectorTargetDenied`.
 */
export function assertSameConfiguredCalDavOrigin(targetUrl: string, config: ConnectorAccountConfig): string {
  const configured = config.calendarUrl ?? config.caldavServerUrl;
  const baseNorm = configured ? normalizeOriginTuple(configured) : null;
  const targetNorm = normalizeOriginTuple(targetUrl);
  if (!baseNorm || !targetNorm || baseNorm.origin !== targetNorm.origin) {
    throw new ConnectorPortError(
      403,
      "CrossOriginConnectorTargetDenied",
      `Target CalDAV URL origin does not match configured connector origin`,
    );
  }
  const u = new URL(targetUrl);
  return `${targetNorm.origin}${u.pathname}`;
}

export function mapConnectorError(
  err: unknown,
): { status: 400 | 403 | 404 | 409 | 422 | 500 | 502; body: { error: string; message?: string } } {
  if (err instanceof SsrfBlockedError) return { status: 403, body: { error: "SsrfBlocked", message: err.message } };
  if (err instanceof ConnectorPortError) {
    const st = (err.status === 403 || err.status === 404 || err.status === 409 || err.status === 422 || err.status === 502
      ? err.status
      : 400) as 400 | 403 | 404 | 409 | 422 | 502;
    return { status: st, body: { error: err.code, message: err.message } };
  }
  const msg = err instanceof Error ? err.message : "ConnectorOperationFailed";
  if (msg.includes("DraftIdConflict")) return { status: 409, body: { error: "DraftIdConflict", message: msg } };
  if (msg.includes("DraftAlreadyDispatched")) return { status: 409, body: { error: "DraftAlreadyDispatched", message: msg } };
  if (msg.includes("UNIQUE")) return { status: 409, body: { error: "ConnectorAccountAlreadyExists", message: msg } };
  if (msg.includes("CredentialNotFound") || msg.includes("NotFound")) {
    return { status: 400, body: { error: "MissingConnectorCredential", message: msg } };
  }
  return { status: 400, body: { error: msg } };
}

export function secretNameForAccount(account: ConnectorAccount): string {
  return account.authMode === "oauth_pkce" ? connectorAccessTokenKey(account.id) : connectorAppPasswordKey(account.id);
}

export function buildConnectorPolicy(deps: RouteSafeDaemonDeps, account: ConnectorAccount) {
  return {
    allowPrivateLan: account.allowPrivateLan,
    localAllowlist: account.config.localAllowlist,
    daemonHost: deps.daemonHost,
    daemonPort: deps.getDaemonPort(),
    dnsLookup: deps.netDnsLookup,
  };
}

function buildStagedExportCap(params: { compartmentId: string; sinkId: string; bootNow: number; epoch: number }): CapToken {
  const exp = params.bootNow + CONNECTOR_STAGE_TTL_MS;
  return {
    id: `cap_conn_${crypto.randomUUID().slice(0, 12)}`,
    issuer: "daemon-port",
    subject: "connector-stage",
    compartment: params.compartmentId,
    allowedActions: [{ right: "Export", target: params.sinkId, purpose: "external_effect", worldScope: "real" }],
    issuedEpoch: params.epoch,
    execExpiresBootMs: exp,
    kekExpiresBootMs: exp,
    worldScope: "real",
    maxDisclosureBits: 64,
  };
}

export interface ConnectorHandlerResult {
  status: 200 | 202 | 400 | 402 | 403 | 404 | 409 | 410 | 422 | 500 | 502;
  body: Record<string, unknown>;
}

export interface StagedEmailDraftPreview {
  readonly draftId: string;
  readonly accountId: string;
  readonly spaceId: string;
  readonly draftKind: "email_send";
  readonly status: string;
  readonly from: string;
  readonly to: string[];
  readonly cc: string[];
  readonly bcc: string[];
  readonly recipients: string[];
  readonly subject: string;
  readonly bodyPreview: string;
  readonly attachments: Array<{ readonly filename: string; readonly contentType: string; readonly byteLength: number }>;
  readonly mimeSha256: string;
  readonly payloadSha256: string;
  readonly leakFirewall: {
    readonly action: OutboundLeakVerdict["action"];
    readonly safeToSend: boolean;
    readonly findings: OutboundLeakFinding[];
  };
  readonly effectId: string | null;
  readonly effectState: string | null;
  readonly requestOut: boolean;
  readonly authorityEpoch: number;
  readonly epochMatches: boolean;
  readonly approvalHorizon: ApprovalTimeHorizon;
  readonly canDispatch: boolean;
}

/** Stages an outbound email or calendar write behind auth-scoped OutboundLeakFirewall + Space-KEK envelope + Ring-0 Prepared 2PC. */
export async function stageConnectorDraft(params: {
  deps: RouteSafeDaemonDeps;
  auth: DaemonAuthContext;
  space: { id: string; compartmentId: string };
  account: ConnectorAccount;
  input: StageConnectorDraftBody;
}): Promise<ConnectorHandlerResult> {
  const { deps, auth, space, account, input } = params;
  const { draftKind } = input;
  const firewall = deps.getLeakFirewallForAuth(auth);
  try {
    const existingDraft = input.draftId ? deps.store.connectors.getDraft(input.draftId) : undefined;
    if (existingDraft) {
      if (existingDraft.spaceId !== space.id || existingDraft.accountId !== account.id) {
        return { status: 409, body: { error: "DraftIdConflict" } };
      }
      if (existingDraft.status === "dispatched") {
        return { status: 409, body: { error: "DraftAlreadyDispatched" } };
      }
    }

    let finalPayloadText = "";
    let targetEtag: string | null = null;
    let sinkId: string;
    let portId: string;
    let summaryCard: string;
    let envelopePayload: Record<string, unknown>;

    if (draftKind === "email_send") {
      if (account.kind !== "email_imap_smtp" || !input.email) {
        return { status: 400, body: { error: "InvalidEmailDraftPayload" } };
      }
      const built = await buildEmailMime({ fromAddress: account.accountAddress, draft: input.email });
      finalPayloadText = built.mimeBuffer.toString("utf8");
      const scanTarget = [
        built.from,
        ...built.recipients,
        input.email.subject,
        input.email.text,
        input.email.html ?? "",
        ...input.email.attachments.map((a) => `${a.filename}\n${a.content}`),
        finalPayloadText,
      ].join("\n");
      const verdict = firewall.inspect(scanTarget);
      if (verdict.action === "block") {
        return {
          status: 422,
          body: {
            error: "SecretLeakBlocked",
            message: "Outbound email blocked by OutboundLeakFirewall",
            findings: verdict.findings,
          },
        };
      }
      sinkId = "email_outbound_send";
      portId = EMAIL_SMTP_PORT_ID;
      summaryCard = `待确认发送邮件给 ${built.recipients.join(", ")} | 主题: ${input.email.subject}`.slice(0, 900);
      envelopePayload = {
        draftKind,
        from: built.from,
        to: [...input.email.to],
        cc: [...input.email.cc],
        bcc: [...input.email.bcc],
        recipients: built.recipients,
        mimeBase64: built.mimeBuffer.toString("base64"),
        subject: input.email.subject,
        text: input.email.text,
        attachments: input.email.attachments.map((a) => ({
          filename: a.filename,
          contentType: a.contentType ?? "application/octet-stream",
          byteLength: Buffer.from(a.content, a.encoding).byteLength,
        })),
      };
    } else {
      if (account.kind !== "calendar_caldav" || !input.calendar) {
        return { status: 400, body: { error: "InvalidCalendarDraftPayload" } };
      }
      const calDraft = input.calendar;
      const calendarUrl = calDraft.calendarUrl ?? account.config.calendarUrl ?? account.config.caldavServerUrl;
      if (!calendarUrl) return { status: 400, body: { error: "MissingCalDavUrl" } };
      const calOriginPath = assertSameConfiguredCalDavOrigin(calendarUrl, account.config);
      let objOriginPath: string | null = null;
      if (calDraft.objectUrl) {
        objOriginPath = assertSameConfiguredCalDavOrigin(calDraft.objectUrl, account.config);
      }
      if (draftKind === "calendar_update" || draftKind === "calendar_delete") {
        if (!calDraft.objectUrl?.trim()) {
          return { status: 400, body: { error: "MissingObjectUrl", message: `${draftKind} requires objectUrl` } };
        }
        if (!calDraft.targetEtag?.trim()) {
          return { status: 400, body: { error: "MissingTargetEtag", message: `${draftKind} requires targetEtag` } };
        }
      }
      targetEtag = calDraft.targetEtag?.trim() || null;
      let icsString = "";
      let filename = calDraft.filename ?? "";
      if (draftKind !== "calendar_delete") {
        const built = buildCalendarIcs(calDraft);
        icsString = built.icsString;
        filename = built.filename;
        finalPayloadText = icsString;
      } else {
        finalPayloadText = `DELETE ${calDraft.objectUrl ?? ""}`;
      }
      const verdict = firewall.inspect(
        [calDraft.summary ?? "", calDraft.description ?? "", calDraft.location ?? "", finalPayloadText].join("\n"),
      );
      if (verdict.action === "block") {
        return {
          status: 422,
          body: {
            error: "SecretLeakBlocked",
            message: "Outbound calendar write blocked by OutboundLeakFirewall",
            findings: verdict.findings,
          },
        };
      }
      sinkId = "caldav_external_write";
      portId = CALDAV_WRITE_PORT_ID;
      const targetDisplay = objOriginPath ?? calOriginPath;
      summaryCard = `待确认日程变更 (${draftKind}) [${targetDisplay}]: ${calDraft.summary ?? targetDisplay}`.slice(0, 900);
      envelopePayload = {
        draftKind,
        calendarUrl,
        objectUrl: calDraft.objectUrl ?? null,
        filename,
        icsString,
        targetEtag,
      };
    }

    // Cancel any prior Prepared/Authorized kernel effect when re-staging an existing draftId
    if (existingDraft?.kernelEffectId) {
      const priorEff = deps.kernel.getEffect(existingDraft.kernelEffectId);
      if (priorEff && (priorEff.state === "Prepared" || priorEff.state === "Authorized") && Number(priorEff.request_out ?? 0) === 0) {
        deps.kernel.cancelEffect(existingDraft.kernelEffectId);
        const priorPath = deps.envelopeStore.getEffectEnvelopePath(space.compartmentId, existingDraft.kernelEffectId);
        if (fs.existsSync(priorPath)) secureDeleteFile(priorPath);
      }
    }

    const draftId = input.draftId ?? `cdraft_${crypto.randomUUID().slice(0, 12)}`;
    const effectId = `eff_conn_${crypto.randomUUID().slice(0, 14)}`;
    const canonicalSha256 = sha256Hex(`${finalPayloadText}\n${draftKind}\n${targetEtag ?? ""}`);
    const epoch = deps.kernel.getAuthorityEpoch();
    const bootNow = deps.kernel.clock.bootNowMs();

    deps.envelopeStore.saveEffectEnvelope({
      version: 1,
      effectId,
      spaceId: space.id,
      compartmentId: space.compartmentId,
      portId,
      sinkId,
      effectClass: "irreversible",
      summary: summaryCard,
      witnessSha256: canonicalSha256,
      payload: envelopePayload,
      createdAtMs: deps.nowMs(),
    });

    const cap = buildStagedExportCap({ compartmentId: space.compartmentId, sinkId, bootNow, epoch });
    const prepared = deps.kernel.prepareExternalEffect({
      effectId,
      portId,
      declaredClass: "irreversible",
      mutexTuple: sha256Hex(`${space.id}:${account.id}:${draftId}`),
      sinkId,
      idempotent: false,
      probeMode: "monotonic_cursor",
      preWatermark: `sha256:${canonicalSha256}`,
      payload: { draftHash: sha256Hex(draftId), canonicalSha256 },
      cap,
      cost: { disclosure: 1 },
    });

    const draft = deps.store.connectors.upsertDraft({
      id: draftId,
      accountId: account.id,
      spaceId: space.id,
      compartmentId: space.compartmentId,
      draftKind,
      status: "prepared",
      targetEtag,
      payloadSha256: canonicalSha256,
      envelopeRelPath: `artifacts/${space.compartmentId}/effects/${effectId}.envelope.json`,
      kernelEffectId: effectId,
      authorityEpoch: epoch,
    });

    // Source-level orphan cleanup (D2-R2-NB2): securely delete superseded connectors/<draftId>.enc.json
    if (existingDraft?.envelopeRelPath) {
      const oldRel = existingDraft.envelopeRelPath;
      const expectedPrefix = `artifacts/${space.compartmentId}/connectors/`;
      if (oldRel.startsWith(expectedPrefix) && oldRel.endsWith(".enc.json")) {
        const connectorsDir = path.resolve(deps.dataDir, "artifacts", space.compartmentId, "connectors");
        const candidate = path.resolve(deps.dataDir, oldRel);
        if (candidate.startsWith(`${connectorsDir}${path.sep}`)) {
          try {
            const st = fs.lstatSync(candidate);
            if (st.isFile() && !st.isSymbolicLink() && st.nlink === 1) secureDeleteFile(candidate);
          } catch {
            // Already absent
          }
        }
      }
    }

    deps.store.emitEvent({
      type: "effect.prepared",
      spaceId: space.id,
      entityId: effectId,
      authorityEpoch: epoch,
      payload: { portId, sinkId, witnessSha256: canonicalSha256 },
    });
    deps.store.emitEvent({
      type: "connector.draft_staged",
      spaceId: space.id,
      entityId: draft.id,
      authorityEpoch: epoch,
      payload: { accountId: account.id, draftKind, effectId, state: prepared.state },
    });

    return {
      status: 202,
      body: {
        staged: true,
        draft,
        effectId,
        state: prepared.state,
        canonicalSha256,
        confirmationCard: { summary: summaryCard, draftKind, targetEtag },
      },
    };
  } catch (err) {
    return mapConnectorError(err);
  }
}

/** Witness-verified dispatch: pre-flight ETag re-fetch BEFORE Ring-0 dispatch + in-flight `If-Match` / SMTP strictly inside `dispatchExternalEffect`. */
export async function dispatchConnectorDraft(params: {
  deps: RouteSafeDaemonDeps;
  auth?: DaemonAuthContext;
  space: { id: string; compartmentId: string };
  account: ConnectorAccount;
  draftId: string;
  effectId: string;
}): Promise<ConnectorHandlerResult> {
  const { deps, space, account, draftId, effectId } = params;
  if (inFlightDraftDispatches.has(draftId)) {
    return { status: 409, body: { error: "DraftDispatchInProgress" } };
  }
  inFlightDraftDispatches.add(draftId);
  try {
    return await executeSingleFlightDispatch(params);
  } finally {
    inFlightDraftDispatches.delete(draftId);
  }
}

async function executeSingleFlightDispatch(params: {
  deps: RouteSafeDaemonDeps;
  auth?: DaemonAuthContext;
  space: { id: string; compartmentId: string };
  account: ConnectorAccount;
  draftId: string;
  effectId: string;
}): Promise<ConnectorHandlerResult> {
  const { deps, space, account, draftId, effectId } = params;
  const draft = deps.store.connectors.getDraft(draftId);
  if (!draft || draft.accountId !== account.id || draft.spaceId !== space.id || draft.kernelEffectId !== effectId) {
    return { status: 404, body: { error: "DraftEffectBindingMismatch" } };
  }
  if (draft.status === "dispatched") {
    return { status: 409, body: { error: "DraftAlreadyDispatched" } };
  }
  if (draft.status === "cancelled") {
    return { status: 409, body: { error: "DraftCancelled" } };
  }
  const effect = deps.kernel.getEffect(effectId);
  if (!effect) return { status: 404, body: { error: "EffectNotFound" } };
  if (effect.state !== "Authorized") {
    return { status: 409, body: { error: "EffectNotAuthorized", state: effect.state } };
  }
  const currentEpoch = deps.kernel.getAuthorityEpoch();
  if (draft.authorityEpoch !== currentEpoch) {
    return { status: 409, body: { error: "StaleAuthorityEpoch", expectedEpoch: currentEpoch, draftEpoch: draft.authorityEpoch } };
  }

  let envelope;
  try {
    envelope = deps.envelopeStore.loadEffectEnvelope(space.id, space.compartmentId, effectId);
  } catch {
    return { status: 409, body: { error: "EnvelopeDecryptFailed" } };
  }
  const payload = envelope.payload;
  const finalPayloadText =
    draft.draftKind === "email_send"
      ? Buffer.from(String(payload.mimeBase64 ?? ""), "base64").toString("utf8")
      : draft.draftKind === "calendar_delete"
        ? `DELETE ${String(payload.objectUrl ?? "")}`
        : String(payload.icsString ?? "");
  const recomputedSha = sha256Hex(`${finalPayloadText}\n${draft.draftKind}\n${draft.targetEtag ?? ""}`);
  if (recomputedSha !== draft.payloadSha256 || recomputedSha !== envelope.witnessSha256) {
    return { status: 409, body: { error: "CanonicalDigestMismatch" } };
  }

  // Re-run real OutboundLeakFirewall right before dispatch (catches Vault secrets added after staging).
  const attachmentFilenames = Array.isArray(payload.attachments)
    ? payload.attachments
        .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === "object"))
        .map((a) => String(a.filename ?? ""))
    : [];
  const liveInspectSample = [
    finalPayloadText,
    typeof payload.subject === "string" ? payload.subject : "",
    typeof payload.text === "string" ? payload.text : "",
    ...attachmentFilenames,
  ].join("\n");
  const spaceFwVerdict = deps.getLeakFirewallForSpace(space.id).inspect(liveInspectSample);
  const authFirewall = params.auth ? deps.getLeakFirewallForAuth(params.auth) : deps.leakFirewall;
  const preDispatchVerdict = spaceFwVerdict.action === "block" ? spaceFwVerdict : authFirewall.inspect(liveInspectSample);
  if (preDispatchVerdict.action === "block") {
    const cancelled = deps.kernel.cancelEffect(effectId);
    if (cancelled.released) {
      deps.store.connectors.updateDraftStatus(draft.id, "cancelled");
      const envPath = deps.envelopeStore.getEffectEnvelopePath(space.compartmentId, effectId);
      if (fs.existsSync(envPath)) secureDeleteFile(envPath);
      deps.store.emitEvent({
        type: "effect.cancelled",
        spaceId: space.id,
        entityId: effectId,
        authorityEpoch: currentEpoch,
        payload: { released: cancelled.released, state: cancelled.state, reason: "SecretLeakBlocked" },
      });
    }
    return {
      status: 422,
      body: {
        error: "SecretLeakBlocked",
        message: "Connector draft blocked by OutboundLeakFirewall prior to dispatch",
        findings: preDispatchVerdict.findings,
        cancelled,
      },
    };
  }

  const secretName = secretNameForAccount(account);
  const spaceRedactor = deps.getRedactorForSpace(space.id);
  try {
    if (draft.draftKind !== "email_send") {
      if (typeof payload.calendarUrl === "string" && payload.calendarUrl) {
        assertSameConfiguredCalDavOrigin(payload.calendarUrl, account.config);
      }
      if (typeof payload.objectUrl === "string" && payload.objectUrl) {
        assertSameConfiguredCalDavOrigin(payload.objectUrl, account.config);
      }
      if (draft.draftKind === "calendar_update" || draft.draftKind === "calendar_delete") {
        if (typeof payload.objectUrl !== "string" || !payload.objectUrl.trim()) {
          return { status: 400, body: { error: "MissingObjectUrl" } };
        }
        if (!draft.targetEtag?.trim()) {
          return { status: 400, body: { error: "MissingTargetEtag" } };
        }
      }
    }
    const lease = await acquireEnvLease(deps.vault, {
      callerSpaceId: space.id,
      secretNames: [secretName],
      allowGlobal: false,
      ttlMs: 60_000,
      purpose: `connector_dispatch:${account.id}:${draft.id}`,
      redactor: spaceRedactor,
      getAuthorityEpoch: () => deps.kernel.getAuthorityEpoch(),
    });
    try {
      const secretVal = lease.getBuffer(secretName).toString("utf8");
      const username = account.config.username ?? account.accountAddress;
      const policy = buildConnectorPolicy(deps, account);

      // (a) Pre-Flight ETag Re-Fetch BEFORE kernel.dispatchExternalEffect:
      if (
        (draft.draftKind === "calendar_update" || draft.draftKind === "calendar_delete") &&
        typeof payload.objectUrl === "string" &&
        payload.objectUrl.length > 0 &&
        draft.targetEtag
      ) {
        const remote = await fetchRemoteCalendarEtag({
          objectUrl: payload.objectUrl,
          auth: account.authMode === "oauth_pkce" ? { accessToken: secretVal } : { username, password: secretVal },
          policy,
        });
        if (!remote.exists || remote.etag !== draft.targetEtag) {
          const cancelled = deps.kernel.cancelEffect(effectId);
          if (cancelled.released) {
            deps.store.connectors.updateDraftStatus(draft.id, "cancelled");
            deps.store.emitEvent({
              type: "effect.cancelled",
              spaceId: space.id,
              entityId: effectId,
              authorityEpoch: currentEpoch,
              payload: { released: cancelled.released, state: cancelled.state, reason: "PreDispatchStateDrifted" },
            });
          }
          return {
            status: 409,
            body: {
              error: "PreDispatchStateDrifted",
              phase: "pre_flight",
              expectedEtag: draft.targetEtag,
              observedEtag: remote.etag,
              cancelled,
            },
          };
        }
      }

      // (b) Actual SMTP Send or CalDAV If-Match Write STRICTLY INSIDE kernel.dispatchExternalEffect:
      let narrowRace412 = false;
      let ssrfErr: SsrfBlockedError | null = null;
      let lastStatusCode = 0;

      const dispatchRes = await deps.kernel.dispatchExternalEffect(effectId, async () => {
        try {
          if (draft.draftKind === "email_send") {
            if (!account.config.smtpHost || !account.config.smtpPort) return { ok: false };
            const res = await sendStagedEmailSmtp({
              host: account.config.smtpHost,
              port: account.config.smtpPort,
              secure: account.config.smtpSecure,
              auth: account.authMode === "oauth_pkce" ? { user: username, accessToken: secretVal } : { user: username, pass: secretVal },
              from: String(payload.from ?? account.accountAddress),
              recipients: Array.isArray(payload.recipients) ? (payload.recipients as string[]) : [],
              mimeBuffer: Buffer.from(String(payload.mimeBase64 ?? ""), "base64"),
              tlsRejectUnauthorized: account.config.tlsRejectUnauthorized,
              policy,
            });
            lastStatusCode = res.responseCode;
            return {
              ok: res.ok,
              witness: {
                messageIdSha256: res.messageIdSha256,
                acceptedCount: res.acceptedCount,
                responseCode: res.responseCode,
              },
            };
          } else {
            const res = await executeCalDavWrite({
              kind: draft.draftKind,
              calendarUrl: String(payload.calendarUrl ?? ""),
              objectUrl: typeof payload.objectUrl === "string" ? payload.objectUrl : undefined,
              filename: typeof payload.filename === "string" ? payload.filename : undefined,
              icsString: typeof payload.icsString === "string" ? payload.icsString : undefined,
              targetEtag: draft.targetEtag,
              auth: account.authMode === "oauth_pkce" ? { accessToken: secretVal } : { username, password: secretVal },
              policy,
            });
            lastStatusCode = res.statusCode;
            if (res.preconditionFailed) {
              narrowRace412 = true;
              return { ok: false };
            }
            return {
              ok: res.ok,
              witness: { statusCode: res.statusCode, ...(res.etagSha256 ? { etagSha256: res.etagSha256 } : {}) },
            };
          }
        } catch (err) {
          if (err instanceof SsrfBlockedError) ssrfErr = err;
          return { ok: false };
        }
      });

      if (ssrfErr) {
        deps.store.connectors.updateDraftStatus(draft.id, "failed");
        return { status: 403, body: { error: "SsrfBlocked", message: (ssrfErr as SsrfBlockedError).message } };
      }
      if (narrowRace412) {
        deps.store.connectors.updateDraftStatus(draft.id, "failed");
        return {
          status: 409,
          body: { error: "PreDispatchStateDrifted", phase: "in_flight_412", statusCode: 412, ring0State: dispatchRes.state },
        };
      }
      if (dispatchRes.state !== "Confirmed") {
        deps.store.connectors.updateDraftStatus(draft.id, "failed");
        return { status: 502, body: { error: "ConnectorDispatchFailed", ring0State: dispatchRes.state, statusCode: lastStatusCode } };
      }

      const updatedDraft = deps.store.connectors.updateDraftStatus(draft.id, "dispatched");
      deps.store.emitEvent({
        type: "effect.dispatched",
        spaceId: space.id,
        entityId: effectId,
        authorityEpoch: currentEpoch,
        payload: { portId: envelope.portId, sinkId: envelope.sinkId, state: dispatchRes.state },
      });
      deps.store.emitEvent({
        type: "connector.dispatched",
        spaceId: space.id,
        entityId: draft.id,
        authorityEpoch: currentEpoch,
        payload: { accountId: account.id, draftKind: draft.draftKind, effectId, state: dispatchRes.state },
      });
      return {
        status: 200,
        body: { dispatched: true, draft: updatedDraft, effectId, state: dispatchRes.state, statusCode: lastStatusCode },
      };
    } finally {
      lease.dispose();
    }
  } catch (err) {
    return mapConnectorError(err);
  }
}

function parseAddressHeaderList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseMimeHeadersAndTextFallback(mimeText: string): {
  from: string;
  to: string[];
  cc: string[];
  subject: string;
  bodyText: string;
} {
  const splitIdx = mimeText.indexOf("\n\n");
  const splitCrlfIdx = mimeText.indexOf("\r\n\r\n");
  const sepIdx = splitCrlfIdx >= 0 && (splitIdx < 0 || splitCrlfIdx < splitIdx) ? splitCrlfIdx : splitIdx;
  const headerPart = sepIdx >= 0 ? mimeText.slice(0, sepIdx) : mimeText;
  const bodyPart = sepIdx >= 0 ? mimeText.slice(sepIdx + (mimeText[sepIdx] === "\r" ? 4 : 2)) : "";
  const unfolded = headerPart.replace(/\r?\n[ \t]+/g, " ");
  const headers = new Map<string, string>();
  for (const line of unfolded.split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
  }
  return {
    from: headers.get("from") ?? "",
    to: parseAddressHeaderList(headers.get("to")),
    cc: parseAddressHeaderList(headers.get("cc")),
    subject: headers.get("subject") ?? "",
    bodyText: bodyPart.trim(),
  };
}

/**
 * Produces a sovereign pre-send verification view for a staged email draft (`F-03.06`),
 * re-checking canonical MIME SHA-256 integrity, real `OutboundLeakFirewall`, Ring-0 2PC
 * effect state, and frozen `ApprovalTimeHorizonIrreversible` metadata before human dispatch.
 */
export async function verifyStagedEmailDraft(params: {
  deps: RouteSafeDaemonDeps;
  auth: DaemonAuthContext;
  draftId: string;
}): Promise<ConnectorHandlerResult> {
  const { deps, auth, draftId } = params;
  if (!auth.isHuman) {
    return { status: 403, body: { error: "SovereignGateDenied: email draft pre-send preview requires human authority" } };
  }
  if (!IdSchema.safeParse(draftId).success) {
    return { status: 400, body: { error: "InvalidDraftId" } };
  }

  const draft = deps.store.connectors.getDraft(draftId);
  if (!draft) return { status: 404, body: { error: "ConnectorDraftNotFound" } };

  const scope = resolveAuthorizedSpaceId(auth, draft.spaceId);
  if (!scope.ok) return { status: scope.status, body: { error: scope.error } };
  const space = deps.store.getSpace(draft.spaceId);
  if (!space) return { status: 404, body: { error: "SpaceNotFound" } };
  if (isSpaceCompartmentShredded(deps, space)) return { status: 410, body: { error: "CompartmentShredded" } };
  const account = deps.store.connectors.getAccount(draft.accountId);
  if (!account) return { status: 404, body: { error: "ConnectorAccountNotFound" } };
  if (draft.draftKind !== "email_send") {
    return { status: 400, body: { error: "UnsupportedDraftKind: preview currently supports email_send drafts" } };
  }
  if (draft.status === "cancelled") {
    const eff = draft.kernelEffectId ? deps.kernel.getEffect(draft.kernelEffectId) : undefined;
    return {
      status: 409,
      body: {
        error: "DraftCancelled",
        draftId: draft.id,
        status: draft.status,
        effectId: draft.kernelEffectId,
        effectState: eff ? String(eff.state) : null,
      },
    };
  }

  let from = account.accountAddress;
  let to: string[] = [];
  let cc: string[] = [];
  let bcc: string[] = [];
  let recipients: string[] = [];
  let subject = "";
  let bodyText = "";
  let mimeBuffer: Buffer;
  let attachments: Array<{ readonly filename: string; readonly contentType: string; readonly byteLength: number }> = [];

  if (draft.kernelEffectId) {
    let envelope;
    try {
      envelope = deps.envelopeStore.loadEffectEnvelope(space.id, space.compartmentId, draft.kernelEffectId);
    } catch {
      return { status: 409, body: { error: "EnvelopeDecryptFailed" } };
    }
    const payload = envelope.payload;
    mimeBuffer = Buffer.from(String(payload.mimeBase64 ?? ""), "base64");
    const mimeText = mimeBuffer.toString("utf8");
    const recomputedSha = sha256Hex(`${mimeText}\n${draft.draftKind}\n${draft.targetEtag ?? ""}`);
    if (recomputedSha !== draft.payloadSha256 || recomputedSha !== envelope.witnessSha256) {
      return { status: 409, body: { error: "CanonicalDigestMismatch" } };
    }
    const mimeFallback = parseMimeHeadersAndTextFallback(mimeText);
    from = typeof payload.from === "string" && payload.from ? payload.from : mimeFallback.from || account.accountAddress;
    to = Array.isArray(payload.to) ? payload.to.map(String) : mimeFallback.to;
    cc = Array.isArray(payload.cc) ? payload.cc.map(String) : mimeFallback.cc;
    bcc = Array.isArray(payload.bcc) ? payload.bcc.map(String) : [];
    recipients = Array.isArray(payload.recipients)
      ? payload.recipients.map(String)
      : [...new Set([...to, ...cc, ...bcc])];
    subject = typeof payload.subject === "string" ? payload.subject : mimeFallback.subject;
    bodyText = typeof payload.text === "string" ? payload.text : mimeFallback.bodyText;
    if (Array.isArray(payload.attachments)) {
      attachments = payload.attachments
        .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === "object"))
        .map((a) => ({
          filename: String(a.filename ?? "attachment.bin"),
          contentType: String(a.contentType ?? "application/octet-stream"),
          byteLength: Number(a.byteLength ?? 0),
        }));
    }
  } else {
    const saved = deps.envelopeStore.loadCompartmentArtifact<StageConnectorDraftBody>(space.compartmentId, "connectors", draft.id);
    if (!saved?.email) return { status: 404, body: { error: "DraftPayloadNotFound" } };
    const built = await buildEmailMime({ fromAddress: account.accountAddress, draft: saved.email });
    mimeBuffer = built.mimeBuffer;
    from = built.from;
    to = [...saved.email.to];
    cc = [...saved.email.cc];
    bcc = [...saved.email.bcc];
    recipients = built.recipients;
    subject = saved.email.subject;
    bodyText = saved.email.text;
    attachments = saved.email.attachments.map((a) => ({
      filename: a.filename,
      contentType: a.contentType ?? "application/octet-stream",
      byteLength: Buffer.from(a.content, a.encoding).byteLength,
    }));
  }

  const mimeText = mimeBuffer.toString("utf8");
  const mimeSha256 = sha256Hex(mimeBuffer);
  const firewall = deps.getLeakFirewallForAuth(auth);
  const attachmentNames = attachments.map((a) => a.filename);
  const verdict = firewall.inspect([from, ...recipients, subject, ...attachmentNames, bodyText, mimeText].join("\n"));
  const spaceRedactor = deps.getRedactorForSpace(space.id);
  const redactField = (value: string): string => spaceRedactor.redactText(firewall.inspect(value).scrubbedText);
  const redactedSubject = redactField(subject);
  const redactedAttachments = attachments.map((a) => ({ ...a, filename: redactField(a.filename) }));
  const bodyPreview = redactField(bodyText).slice(0, 600);

  const effect = draft.kernelEffectId ? deps.kernel.getEffect(draft.kernelEffectId) : undefined;
  const effectState = effect ? String(effect.state) : null;
  const requestOut = effect ? Number(effect.request_out ?? 0) === 1 : false;
  const currentEpoch = deps.kernel.getAuthorityEpoch();
  const epochMatches = draft.authorityEpoch === currentEpoch;

  const approvalHorizon = ApprovalTimeHorizonSchema.parse({
    kind: "irreversible_immediate",
    actionKind: "external_send",
    revocable: false,
    recipientOrTarget: (recipients.length > 0 ? recipients.join(", ") : account.accountAddress).slice(0, 300),
  });

  const preview: StagedEmailDraftPreview = {
    draftId: draft.id,
    accountId: draft.accountId,
    spaceId: draft.spaceId,
    draftKind: "email_send",
    status: draft.status,
    from,
    to,
    cc,
    bcc,
    recipients,
    subject: redactedSubject,
    bodyPreview,
    attachments: redactedAttachments,
    mimeSha256,
    payloadSha256: draft.payloadSha256,
    leakFirewall: { action: verdict.action, safeToSend: verdict.action !== "block", findings: verdict.findings },
    effectId: draft.kernelEffectId,
    effectState,
    requestOut,
    authorityEpoch: draft.authorityEpoch,
    epochMatches,
    approvalHorizon,
    canDispatch:
      draft.status === "prepared" &&
      effectState === "Authorized" &&
      !requestOut &&
      epochMatches &&
      verdict.action !== "block",
  };

  return { status: 200, body: { preview } };
}

/** Rejects/cancels a staged connector draft, guaranteeing 0 external send and releasing the Ring-0 2PC effect. */
export function cancelStagedConnectorDraft(params: {
  deps: RouteSafeDaemonDeps;
  auth: DaemonAuthContext;
  draftId: string;
}): ConnectorHandlerResult {
  const { deps, auth, draftId } = params;
  if (!auth.isHuman) {
    return { status: 403, body: { error: "SovereignGateDenied: cancelling connector drafts requires human authority" } };
  }
  if (!IdSchema.safeParse(draftId).success) return { status: 400, body: { error: "InvalidDraftId" } };
  const draft = deps.store.connectors.getDraft(draftId);
  if (!draft) return { status: 404, body: { error: "ConnectorDraftNotFound" } };

  const scope = resolveAuthorizedSpaceId(auth, draft.spaceId);
  if (!scope.ok) return { status: scope.status, body: { error: scope.error } };
  const space = deps.store.getSpace(draft.spaceId);
  if (!space) return { status: 404, body: { error: "SpaceNotFound" } };
  if (isSpaceCompartmentShredded(deps, space)) return { status: 410, body: { error: "CompartmentShredded" } };

  if (draft.status === "dispatched") return { status: 409, body: { error: "DraftAlreadyDispatched" } };
  if (draft.status === "cancelled") {
    return { status: 200, body: { cancelled: true, alreadyCancelled: true, draft, effectReleased: false } };
  }

  let effectReleased = false;
  let effectState: string | null = null;
  if (draft.kernelEffectId) {
    const cancelled = deps.kernel.cancelEffect(draft.kernelEffectId);
    effectReleased = cancelled.released;
    effectState = cancelled.state;
    if (!cancelled.released && (cancelled.state === "Dispatched" || cancelled.state === "OutcomeUnknown" || cancelled.state === "Confirmed")) {
      return { status: 409, body: { error: "EffectAlreadyDispatched", effectState: cancelled.state } };
    }
    const envPath = deps.envelopeStore.getEffectEnvelopePath(space.compartmentId, draft.kernelEffectId);
    if (fs.existsSync(envPath)) secureDeleteFile(envPath);
    deps.store.emitEvent({
      type: "effect.cancelled",
      spaceId: space.id,
      entityId: draft.kernelEffectId,
      authorityEpoch: deps.kernel.getAuthorityEpoch(),
      payload: { released: cancelled.released, state: cancelled.state, reason: "HumanCancelledConnectorDraft" },
    });
  }

  const updatedDraft = deps.store.connectors.updateDraftStatus(draft.id, "cancelled");
  return {
    status: 200,
    body: { cancelled: true, draft: updatedDraft, effectId: draft.kernelEffectId, effectReleased, effectState },
  };
}
