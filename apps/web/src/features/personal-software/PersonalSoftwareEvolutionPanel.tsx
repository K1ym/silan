import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { evaluateSafeSurfaceFormula } from "@silan/contracts";
import { Badge, Button, Dialog, Icon, IconButton, Input } from "@silan/ui";
import type { SilanDaemonClient } from "../../transport/daemon-client.ts";
import { describeDaemonError } from "../../transport/live-actions.ts";
import { createW3bClient, type SilanW3bClient, type W3bShredded410Handler } from "../../transport/w3b-client.ts";
import type {
  PersonalSoftwareArtifactLayers,
  PersonalSoftwareParamMap,
  SurfaceRuleEvolutionPreview,
  SurfaceSpecV1,
} from "../../transport/w3b-types.ts";
import type { ConnectionMode } from "../../workbench/types.ts";
import {
  buildDefaultPricingSurfaceSpec,
  buildFreightTierEvolutionProposal,
  createDemoPersonalSoftwareLayers,
  formatFormulaParamLabel,
  simulateDemoEvolutionPreview,
} from "./personal-software-helpers.ts";

export interface PersonalSoftwareEvolutionPanelProps {
  readonly open: boolean;
  readonly connectionMode: ConnectionMode;
  readonly daemonClient?: SilanDaemonClient;
  readonly w3bClient?: SilanW3bClient;
  readonly onShredded410?: W3bShredded410Handler;
  readonly spaceId: string;
  readonly spaceName: string;
  readonly initialCanvasId?: string | null;
  readonly initialNodeId?: string | null;
  readonly onClose: () => void;
  readonly onNotify: (message: string) => void;
  readonly onEvolved?: (updatedSpec: SurfaceSpecV1, ruleVersion: number) => void;
}

/**
 * C1 Personal Software Three-Layer Separation & Zero-Privilege Rule Evolution Panel:
 * - Layer 1 (Rule Layer): declarative formulas & parameters, zero directory/egress/script privilege delta
 * - Layer 2 (Human Override Layer): locked `manualOverrides` ALWAYS win over rule updates
 * - Layer 3 (Immutable Historical Records): past records stay frozen on their original `ruleVersionUsed`
 *
 * Wired 1:1 to BE-W3:
 * - GET/POST `/api/spaces/:spaceId/canvases/:canvasId/nodes/:nodeId/records`
 * - POST `/api/spaces/:spaceId/canvases/:canvasId/nodes/:nodeId/evolve-rules/preview`
 * - POST `/api/spaces/:spaceId/canvases/:canvasId/nodes/:nodeId/evolve-rules/resolve`
 */
export function PersonalSoftwareEvolutionPanel({
  open,
  connectionMode,
  daemonClient,
  w3bClient: injectedW3bClient,
  onShredded410,
  spaceId,
  spaceName,
  initialCanvasId,
  initialNodeId,
  onClose,
  onNotify,
  onEvolved,
}: PersonalSoftwareEvolutionPanelProps) {
  const isLive = connectionMode === "live";
  const onShredded410Ref = useRef(onShredded410);
  onShredded410Ref.current = onShredded410;
  const w3bClient = useMemo(
    () =>
      injectedW3bClient ??
      createW3bClient(daemonClient!, {
        onShredded410: (s, h) => onShredded410Ref.current?.(s, h),
      }),
    [daemonClient, injectedW3bClient],
  );
  const [canvasId, setCanvasId] = useState<string | null>(initialCanvasId ?? null);
  const [nodeId, setNodeId] = useState<string | null>(initialNodeId ?? null);
  const [spec, setSpec] = useState<SurfaceSpecV1 | null>(null);
  const [layers, setLayers] = useState<PersonalSoftwareArtifactLayers | null>(null);
  const [preview, setPreview] = useState<SurfaceRuleEvolutionPreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [selectedInputId, setSelectedInputId] = useState<string>("");
  const [manualValueDraft, setManualValueDraft] = useState("");
  const [recordLabelDraft, setRecordLabelDraft] = useState("");
  const [extraFeeDraft, setExtraFeeDraft] = useState("50");
  const [lastDecisionNote, setLastDecisionNote] = useState<string | null>(null);

  const tunerInputs = useMemo(
    () => (spec?.primitive.kind === "parameter_tuner" ? spec.primitive.inputs : []),
    [spec],
  );
  const activeInput = useMemo(
    () => tunerInputs.find((i) => i.id === selectedInputId) ?? tunerInputs[0] ?? null,
    [selectedInputId, tunerInputs],
  );

  const syncFormForSpec = useCallback(
    (nextSpec: SurfaceSpecV1, overrides: PersonalSoftwareParamMap) => {
      if (nextSpec.primitive.kind !== "parameter_tuner" || nextSpec.primitive.inputs.length === 0) return;
      const firstInput = nextSpec.primitive.inputs[0]!;
      setSelectedInputId(firstInput.id);
      const lockedVal = overrides[firstInput.id];
      setManualValueDraft(String(typeof lockedVal === "number" ? lockedVal : firstInput.value));
    },
    [],
  );

  const loadPersonalSoftwareTarget = useCallback(async () => {
    if (!open) return;
    setErrorMsg(null);
    setPreview(null);
    setLastDecisionNote(null);

    if (!isLive) {
      const demo = createDemoPersonalSoftwareLayers(spaceId || "sp_travel_kyoto");
      setCanvasId(demo.layers.canvasId ?? "cnv_demo_kyoto");
      setNodeId(demo.layers.nodeId ?? "node_surface_calc");
      setSpec(demo.spec);
      setLayers(demo.layers);
      syncFormForSpec(demo.spec, demo.layers.humanOverrideLayer.manualOverrides);
      setRecordLabelDraft("本周手动调价记录");
      setExtraFeeDraft("68");
      return;
    }

    if (!spaceId) {
      setErrorMsg("请先选择一个个人空间后再查看小工具演化记录。");
      return;
    }

    setRecordLabelDraft("");
    setExtraFeeDraft("50");
    setLoading(true);
    try {
      let targetCanvasId = initialCanvasId ?? null;
      let targetNodeId = initialNodeId ?? null;
      let loadedSpec: SurfaceSpecV1 | null = null;

      if (targetCanvasId && targetNodeId) {
        const detail = await w3bClient.getCanvas(spaceId, targetCanvasId);
        const foundNode = detail.canvas.nodes.find((n) => n.id === targetNodeId);
        if (foundNode?.silan?.surfaceSpec?.primitive.kind === "parameter_tuner") {
          loadedSpec = foundNode.silan.surfaceSpec;
        }
      }

      if (!loadedSpec) {
        const listRes = await w3bClient.listCanvases(spaceId);
        for (const summary of listRes.canvases) {
          const detail = await w3bClient.getCanvas(spaceId, summary.id);
          const surfaceNode = detail.canvas.nodes.find(
            (n) => n.silan?.surfaceSpec?.primitive.kind === "parameter_tuner",
          );
          if (surfaceNode?.silan?.surfaceSpec) {
            targetCanvasId = detail.canvas.id;
            targetNodeId = surfaceNode.id;
            loadedSpec = surfaceNode.silan.surfaceSpec;
            break;
          }
        }
      }

      if (!targetCanvasId || !targetNodeId || !loadedSpec) {
        setCanvasId(null);
        setNodeId(null);
        setSpec(null);
        setLayers(null);
        return;
      }

      const recRes = await w3bClient.getPersonalAppRecords(spaceId, targetCanvasId, targetNodeId);
      setCanvasId(targetCanvasId);
      setNodeId(targetNodeId);
      setSpec(loadedSpec);
      setLayers(recRes.layers);
      syncFormForSpec(loadedSpec, recRes.manualOverrides);
    } catch (err) {
      setErrorMsg(describeDaemonError(err, "读取个人小工具规则与历史记录失败"));
    } finally {
      setLoading(false);
    }
  }, [initialCanvasId, initialNodeId, isLive, open, spaceId, syncFormForSpec, w3bClient]);

  useEffect(() => {
    void loadPersonalSoftwareTarget();
  }, [loadPersonalSoftwareTarget]);

  const handleBootstrapLiveTool = async () => {
    if (!isLive || !spaceId || busy) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const initialSpec = buildDefaultPricingSurfaceSpec(`surf_calc_${Date.now().toString(36)}`);
      const newNodeId = `node_app_${Date.now().toString(36)}`;
      const created = await w3bClient.createCanvas(spaceId, {
        title: `${spaceName} · 个人小工具画布`,
        kind: "freeform",
        nodes: [
          {
            id: newNodeId,
            type: "text",
            x: 80,
            y: 80,
            width: 320,
            height: 220,
            text: initialSpec.title,
            silan: { surfaceSpec: initialSpec },
          },
        ],
        edges: [],
      });
      const initialOverrides: Record<string, number> = {};
      if (initialSpec.primitive.kind === "parameter_tuner") {
        for (const inp of initialSpec.primitive.inputs) {
          initialOverrides[inp.id] = inp.value;
        }
      }
      await w3bClient.savePersonalAppRecord(spaceId, created.canvas.id, newNodeId, {
        label: "初始测算留存记录",
        inputOverrides: initialOverrides,
        lockManualOverrides: false,
        note: "按 v1 初始公式计算并冻结保存。",
      });
      const recRes = await w3bClient.getPersonalAppRecords(spaceId, created.canvas.id, newNodeId);
      setCanvasId(created.canvas.id);
      setNodeId(newNodeId);
      setSpec(initialSpec);
      setLayers(recRes.layers);
      syncFormForSpec(initialSpec, recRes.manualOverrides);
      onNotify("已在当前空间创建可演进的个人测算小工具。");
    } catch (err) {
      const msg = describeDaemonError(err, "创建个人小工具失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveRecordAndLockOverride = async () => {
    if (!layers || !spec || !activeInput || busy) return;
    const parsedValue = Number(manualValueDraft);
    const label = recordLabelDraft.trim() || `人工覆盖「${activeInput.label}」记录`;
    const minBound = activeInput.min;
    const maxBound = activeInput.max;
    if (!Number.isFinite(parsedValue) || parsedValue < minBound || parsedValue > maxBound) {
      setErrorMsg(`「${activeInput.label}」需为 ${minBound} 到 ${maxBound} 之间的数字。`);
      return;
    }

    setBusy(true);
    setErrorMsg(null);
    try {
      if (!isLive) {
        const nextManualOverrides = {
          ...layers.humanOverrideLayer.manualOverrides,
          [activeInput.id]: parsedValue,
        };
        const snapshotVars: Record<string, number> = {};
        for (const inp of tunerInputs) {
          const overrideVal = nextManualOverrides[inp.id];
          snapshotVars[inp.id] = typeof overrideVal === "number" ? overrideVal : inp.value;
        }
        const computedOutputs: Record<string, number> = {};
        for (const der of layers.ruleLayer.derivedFormulas) {
          const val = evaluateSafeSurfaceFormula(der.formula, snapshotVars);
          if (val !== null) computedOutputs[der.id] = Number(val.toFixed(der.precision ?? 2));
        }
        const nextRec = {
          recordId: `rec_demo_${Date.now()}`,
          label,
          ruleVersionUsed: layers.ruleLayer.ruleVersion,
          inputsSnapshot: snapshotVars,
          derivedOutputs: computedOutputs,
          manualOverridesSnapshot: nextManualOverrides,
          immutable: true as const,
          note: `你已锁定「${activeInput.label}」为 ${parsedValue}，后续新规则不会覆盖该参数。`,
          savedByActorId: "human:local",
          savedAtMs: Date.now(),
        };
        setLayers({
          ...layers,
          humanOverrideLayer: {
            ...layers.humanOverrideLayer,
            manualOverrides: nextManualOverrides,
            lockedAtMs: Date.now(),
          },
          historicalRecordsLayer: { records: [...layers.historicalRecordsLayer.records, nextRec] },
        });
        onNotify(`已锁定手改参数「${activeInput.label} = ${parsedValue}」并留存历史记录。`);
        return;
      }

      if (!canvasId || !nodeId) return;
      await w3bClient.savePersonalAppRecord(spaceId, canvasId, nodeId, {
        label,
        inputOverrides: { [activeInput.id]: parsedValue },
        lockManualOverrides: true,
        note: `人类手动锁定「${activeInput.label}」为 ${parsedValue}，演进规则时恒优先保留。`,
      });
      const refreshed = await w3bClient.getPersonalAppRecords(spaceId, canvasId, nodeId);
      setLayers(refreshed.layers);
      setPreview(null);
      onNotify(`已保存不可变历史记录，并锁定人工覆盖「${activeInput.label} = ${parsedValue}」。`);
    } catch (err) {
      const msg = describeDaemonError(err, "保存历史记录与人工覆盖失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setBusy(false);
    }
  };

  const handlePreviewEvolution = async () => {
    if (!layers || !spec || busy) return;
    const feeVal = Number(extraFeeDraft);
    if (!Number.isFinite(feeVal) || feeVal < 0 || feeVal > 100000) {
      setErrorMsg("新增附加费用需为 0 到 100000 之间的数字。");
      return;
    }
    const proposal = buildFreightTierEvolutionProposal(feeVal, spec);
    setBusy(true);
    setErrorMsg(null);
    setLastDecisionNote(null);
    try {
      if (!isLive) {
        setPreview(simulateDemoEvolutionPreview(layers, spec, proposal));
        return;
      }
      if (!canvasId || !nodeId) return;
      const res = await w3bClient.previewSurfaceRuleEvolution(spaceId, canvasId, nodeId, { proposal });
      setPreview(res.preview);
    } catch (err) {
      const msg = describeDaemonError(err, "预览规则演进差异失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setBusy(false);
    }
  };

  const handleResolveEvolution = async (decision: "adopt" | "reject") => {
    if (!layers || !spec || !preview || busy) return;
    const feeVal = Number(extraFeeDraft);
    const proposal = buildFreightTierEvolutionProposal(Number.isFinite(feeVal) ? feeVal : 50, spec);
    setBusy(true);
    setErrorMsg(null);
    try {
      if (!isLive) {
        if (decision === "adopt") {
          const nextLayers: PersonalSoftwareArtifactLayers = {
            ...layers,
            ruleLayer: {
              ...layers.ruleLayer,
              ruleVersion: preview.proposedRuleVersion,
              extraInputs:
                preview.previewSpec.primitive.kind === "parameter_tuner"
                  ? [...preview.previewSpec.primitive.inputs]
                  : layers.ruleLayer.extraInputs,
              derivedFormulas:
                preview.previewSpec.primitive.kind === "parameter_tuner"
                  ? [...preview.previewSpec.primitive.derived]
                  : layers.ruleLayer.derivedFormulas,
              updatedAtMs: Date.now(),
            },
          };
          setSpec(preview.previewSpec);
          setLayers(nextLayers);
          setPreview(null);
          setLastDecisionNote(
            `已采纳 v${preview.proposedRuleVersion} 新规则：${layers.historicalRecordsLayer.records.length} 条历史记录原样保留，人工覆盖项恒优先。`,
          );
          onEvolved?.(preview.previewSpec, preview.proposedRuleVersion);
          onNotify("已采纳新规则，历史记录与手改参数完好保留。");
        } else {
          setPreview(null);
          setLastDecisionNote(`已拒绝演进提案，继续保留 v${layers.ruleLayer.ruleVersion} 原版规则。`);
          onNotify("已拒绝新规则提案，原版规则与数据未作改动。");
        }
        return;
      }

      if (!canvasId || !nodeId) return;
      const res = await w3bClient.resolveSurfaceRuleEvolution(spaceId, canvasId, nodeId, {
        decision,
        proposal,
        applyToActiveRecord: false,
      });
      const refreshed = await w3bClient.getPersonalAppRecords(spaceId, canvasId, nodeId);
      setLayers(refreshed.layers);
      setSpec(res.result.updatedSpec);
      setPreview(null);
      if (decision === "adopt") {
        setLastDecisionNote(
          `已采纳 v${res.result.ruleVersion} 新规则：${res.result.untouchedHistoricalRecordCount} 条历史记录原封不动，人工覆盖项已完整保留。`,
        );
        onEvolved?.(res.result.updatedSpec, res.result.ruleVersion);
        onNotify(`已采纳 v${res.result.ruleVersion} 新规则（零新增权限）。`);
      } else {
        setLastDecisionNote(`已拒绝演进提案，当前仍为 v${res.result.ruleVersion} 原版规则。`);
        onNotify("已拒绝演进提案，保留原版规则。");
      }
    } catch (err) {
      const msg = describeDaemonError(err, "提交规则演进决定失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setBusy(false);
    }
  };

  const manualEntries = layers ? Object.entries(layers.humanOverrideLayer.manualOverrides) : [];
  const records = layers?.historicalRecordsLayer.records ?? [];

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Content
          className="flex max-h-[min(calc(100%-32px),760px)] w-[min(740px,calc(100%-32px))] max-w-[740px] flex-col overflow-hidden"
          aria-label="个人小工具三层分离与规则演进"
          data-personal-software-dialog=""
        >
          <Dialog.Header className="shrink-0">
            <div>
              <Dialog.Title>个人小工具 · 三层分离与规则演进</Dialog.Title>
              <Dialog.Description>
                规则公式、人工覆盖项与历史留存记录彼此独立；演进新规则绝不新增目录或外发权限，也不改写过去记录。
              </Dialog.Description>
            </div>
            <IconButton size="sm" aria-label="关闭弹窗" data-c1-header-close-btn="" onClick={onClose}>
              <Icon name="x" size="sm" />
            </IconButton>
          </Dialog.Header>

          <Dialog.Body className="min-h-0 flex-1 overflow-y-auto pr-1">
            <div className="flex flex-col gap-3.5">
              {errorMsg ? (
                <div
                  role="alert"
                  data-c1-error=""
                  className="flex items-center gap-2 rounded-xl border border-danger-border bg-danger-bg px-3.5 py-2.5 text-xs text-danger-text"
                >
                  <Icon name="alert-circle" size="xs" />
                  <span>{errorMsg}</span>
                </div>
              ) : null}

              {lastDecisionNote ? (
                <div
                  role="status"
                  data-c1-decision-note=""
                  className="flex items-center gap-2 rounded-xl border border-success-border bg-success-bg px-3.5 py-2.5 text-xs text-success-text"
                >
                  <Icon name="check-circle" size="xs" />
                  <span>{lastDecisionNote}</span>
                </div>
              ) : null}

              {loading ? (
                <div className="rounded-xl border border-dashed border-border-hairline px-4 py-6 text-center text-xs text-muted-foreground">
                  正在读取当前空间的小工具规则与历史记录…
                </div>
              ) : !layers || !spec ? (
                <div
                  data-c1-empty-state=""
                  className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border-hairline px-4 py-6 text-center text-xs text-muted-foreground"
                >
                  <Icon name="sliders" size="md" />
                  <span>「{spaceName}」还没有可演进的个人小工具画布节点。</span>
                  {isLive ? (
                    <Button
                      size="sm"
                      variant="primary"
                      loading={busy}
                      data-c1-bootstrap-btn=""
                      onClick={() => void handleBootstrapLiveTool()}
                    >
                      在当前空间建立测算小工具
                    </Button>
                  ) : null}
                </div>
              ) : (
                <>
                  {/* Three-Layer Separation Summary */}
                  <div className="grid gap-2.5 md:grid-cols-3" data-c1-three-layers="">
                    <section
                      aria-label="规则层"
                      className="flex flex-col gap-2 rounded-xl border border-border-hairline bg-muted/35 p-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-foreground">① 规则层</span>
                        <Badge variant="soft" tone="accent" data-c1-rule-version="">
                          v{layers.ruleLayer.ruleVersion}
                        </Badge>
                      </div>
                      <p className="m-0 text-[11px] text-muted-foreground">声明式安全公式 · 零权限增量</p>
                      <div className="flex flex-col gap-1.5">
                        {layers.ruleLayer.derivedFormulas.map((der) => (
                          <div key={der.id} className="flex flex-col gap-0.5">
                            <span className="text-[11px] text-muted-foreground">{der.label}</span>
                            <code className="break-all rounded border border-border-hairline bg-card px-1.5 py-0.5 font-mono text-[10.5px] text-foreground">
                              {der.formula}
                            </code>
                          </div>
                        ))}
                      </div>
                    </section>

                    <section
                      aria-label="人工覆盖层"
                      data-c1-overrides-layer=""
                      className="flex flex-col gap-2 rounded-xl border border-border-hairline bg-muted/35 p-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-foreground">② 人工覆盖层</span>
                        <Badge variant="outline">手改恒优先</Badge>
                      </div>
                      <p className="m-0 text-[11px] text-muted-foreground">
                        你锁定的参数在规则升级后依然优先生效。
                      </p>
                      {manualEntries.length === 0 ? (
                        <span className="text-[11px] text-muted-foreground">尚未锁定手改参数。</span>
                      ) : (
                        <div className="flex flex-col gap-1">
                          {manualEntries.map(([k, v]) => (
                            <div
                              key={k}
                              data-c1-override-item={k}
                              className="flex items-center justify-between gap-2 text-xs"
                            >
                              <span className="truncate text-muted-foreground">
                                {formatFormulaParamLabel(k, spec)}
                              </span>
                              <span className="font-mono font-medium text-foreground tabular-nums">
                                {String(v)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </section>

                    <section
                      aria-label="历史留存记录层"
                      data-c1-records-layer=""
                      className="flex flex-col gap-2 rounded-xl border border-border-hairline bg-muted/35 p-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-foreground">③ 历史记录层</span>
                        <Badge variant="outline">{records.length} 条已冻结</Badge>
                      </div>
                      <p className="m-0 text-[11px] text-muted-foreground">
                        历史账单按当时版本永久封存，绝不被新规则回写。
                      </p>
                      <div className="flex flex-col gap-1">
                        {records.slice(-3).map((rec) => (
                          <div
                            key={rec.recordId}
                            data-c1-history-record={rec.recordId}
                            className="flex items-center justify-between gap-2 text-xs"
                          >
                            <span className="truncate text-muted-foreground" title={rec.label}>
                              {rec.label} (v{rec.ruleVersionUsed})
                            </span>
                            <span className="shrink-0 font-mono text-foreground tabular-nums">
                              {Object.values(rec.derivedOutputs)[0] ?? "—"}
                            </span>
                          </div>
                        ))}
                      </div>
                    </section>
                  </div>

                  {/* Lock a Human Override & Freeze Record */}
                  {activeInput ? (
                    <div
                      data-c1-lock-form=""
                      className="flex flex-col gap-2.5 rounded-xl border border-border-hairline bg-muted/30 p-3.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-foreground">
                          锁定人工覆盖参数并留存一条冻结记录
                        </span>
                        <span className="text-[11px] text-muted-foreground">
                          验证手改参数在规则演进中不被冲掉
                        </span>
                      </div>
                      {tunerInputs.length > 1 ? (
                        <div
                          className="flex flex-wrap gap-1.5"
                          role="radiogroup"
                          aria-label="选择要锁定的人工覆盖参数"
                        >
                          {tunerInputs.map((inp) => (
                            <button
                              key={inp.id}
                              type="button"
                              role="radio"
                              aria-checked={activeInput.id === inp.id}
                              data-c1-param-choice={inp.id}
                              onClick={() => {
                                setSelectedInputId(inp.id);
                                const existingOverride =
                                  layers.humanOverrideLayer.manualOverrides[inp.id];
                                setManualValueDraft(
                                  String(
                                    typeof existingOverride === "number"
                                      ? existingOverride
                                      : inp.value,
                                  ),
                                );
                              }}
                              className={`cursor-pointer rounded-full border px-2.5 py-0.5 text-xs transition-colors ${
                                activeInput.id === inp.id
                                  ? "border-foreground/35 bg-fill-active font-medium text-foreground"
                                  : "border-border-hairline bg-card text-muted-foreground hover:text-foreground"
                              }`}
                            >
                              {inp.label}
                            </button>
                          ))}
                        </div>
                      ) : null}
                      <div className="grid gap-2.5 sm:grid-cols-2">
                        <div className="flex flex-col gap-1">
                          <label className="text-xs font-medium text-foreground" htmlFor="c1-manual-value">
                            手改{activeInput.label}
                            {activeInput.unit ? `（${activeInput.unit}）` : ""}
                          </label>
                          <Input
                            id="c1-manual-value"
                            size="sm"
                            value={manualValueDraft}
                            onValueChange={setManualValueDraft}
                            aria-label={`手改${activeInput.label}`}
                            data-c1-manual-value-input=""
                          />
                        </div>
                        <div className="flex flex-col gap-1">
                          <label className="text-xs font-medium text-foreground" htmlFor="c1-record-label">
                            留存记录标题
                          </label>
                          <Input
                            id="c1-record-label"
                            size="sm"
                            value={recordLabelDraft}
                            onValueChange={setRecordLabelDraft}
                            placeholder="例如：阶段手动调价记录"
                            aria-label="留存记录标题"
                          />
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <Button
                          size="sm"
                          variant="secondary"
                          loading={busy}
                          data-c1-save-override-btn=""
                          onClick={() => void handleSaveRecordAndLockOverride()}
                        >
                          保存记录并锁定手改参数
                        </Button>
                      </div>
                    </div>
                  ) : null}

                  {/* Rule Evolution Preview & Adopt/Reject */}
                  <div
                    data-c1-evolution-card=""
                    className="flex flex-col gap-3 rounded-xl border border-border-hairline bg-card p-3.5 shadow-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-xs font-semibold text-foreground">
                          规则演进提案 · 新增附加费用公式
                        </div>
                        <div className="text-[11px] text-muted-foreground">
                          仅升级纯声明式公式；不请求新增目录授权、不请求外部网络外发、不执行脚本。
                        </div>
                      </div>
                      <Badge variant="soft" tone="success" data-c1-zero-priv-badge="">
                        零新增权限
                      </Badge>
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <label className="text-xs font-medium text-foreground" htmlFor="c1-extra-fee-input">
                        新增附加费用默认值（元）
                      </label>
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="min-w-[160px] flex-1">
                          <Input
                            id="c1-extra-fee-input"
                            size="sm"
                            value={extraFeeDraft}
                            onValueChange={setExtraFeeDraft}
                            placeholder="例如：50"
                            aria-label="新增附加费用默认值（元）"
                            data-c1-extra-fee-input=""
                          />
                        </div>
                        <Button
                          size="sm"
                          variant="secondary"
                          loading={busy}
                          data-c1-preview-btn=""
                          onClick={() => void handlePreviewEvolution()}
                        >
                          预览规则差异
                        </Button>
                      </div>
                    </div>

                    {preview ? (
                      <div className="flex flex-col gap-2.5" data-c1-evolution-preview="">
                        <div className="grid gap-2.5 sm:grid-cols-2">
                          <div className="flex flex-col gap-1.5 rounded-xl border border-border-hairline bg-muted/35 p-3">
                            <span className="text-xs font-semibold text-foreground">
                              原规则 v{preview.currentRuleVersion} 测算
                            </span>
                            {Object.entries(preview.activeBeforeOutputs).map(([k, v]) => (
                              <div key={k} className="flex items-center justify-between gap-2 text-xs">
                                <span className="text-muted-foreground">
                                  {formatFormulaParamLabel(k, spec)}
                                </span>
                                <span className="font-mono text-foreground tabular-nums">
                                  {v === null ? "—" : `¥${v}`}
                                </span>
                              </div>
                            ))}
                          </div>

                          <div className="flex flex-col gap-1.5 rounded-xl border border-border-hairline bg-muted/35 p-3">
                            <span className="text-xs font-semibold text-foreground">
                              新规则 v{preview.proposedRuleVersion} 预览
                            </span>
                            {Object.entries(preview.activeAfterOutputs).map(([k, v]) => (
                              <div key={k} className="flex items-center justify-between gap-2 text-xs">
                                <span className="text-muted-foreground">
                                  {formatFormulaParamLabel(k, preview.previewSpec)}
                                </span>
                                <span className="font-mono font-semibold text-foreground tabular-nums">
                                  {v === null ? "—" : `¥${v}`}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>

                        <div className="flex items-center gap-2 rounded-xl border border-border-hairline bg-muted/35 px-3 py-2 text-xs text-muted-foreground">
                          <Icon name="shield-check" size="xs" />
                          <span>
                            预览未落盘；采纳后将原样保留 {preview.untouchedHistoricalRecordIds.length}{" "}
                            条历史记录与 {Object.keys(preview.preservedHumanOverrides).length}{" "}
                            项手改覆盖，权限增量：无。
                          </span>
                        </div>
                      </div>
                    ) : null}
                  </div>
                </>
              )}
            </div>
          </Dialog.Body>

          <Dialog.Footer
            split
            className="shrink-0 border-t border-border-hairline pt-3"
            data-c1-sticky-footer=""
          >
            <Button variant="secondary" onClick={onClose}>
              关闭
            </Button>
            {preview ? (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  data-c1-reject-btn=""
                  onClick={() => void handleResolveEvolution("reject")}
                >
                  拒绝并保留原版
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  loading={busy}
                  data-c1-adopt-btn=""
                  onClick={() => void handleResolveEvolution("adopt")}
                >
                  采纳新规则（保留历史记录与手改参数）
                </Button>
              </div>
            ) : null}
          </Dialog.Footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
