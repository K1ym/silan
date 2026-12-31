import { useCallback, useEffect, useState } from "react";
import {
  LIVING_SYNTHESIS_SECTIONS, TENSION_PREDICATES,
  type LivingSynthesis, type PreferenceDimension, type ReflectionDigest,
  type ReflectionWindowKind, type SynthesisLine, type TensionCard, type TensionPredicate,
} from "@silan/contracts";
import {
  Badge, Button, CollapsibleSection, EmptyState, ErrorBanner, FloatingSidePanel,
  Icon, Input, SelectField, Switch, Tabs, Textarea, type SelectFieldOption,
} from "@silan/ui/components";
import { formatRelativeTime } from "../lib/note-ops.ts";
import {
  chooseSpacePreferenceCalibration, createSpaceSynthesis, extractSpaceTensions,
  generateSpacePreferenceCalibration, getSpaceAnalogies, getSpaceReflection,
  getSpaceSituation, getSpaceSynthesis, listSpaceTensions, overrideSpaceSynthesis,
  postSpaceSituation, reviseSpaceSynthesis, runSpaceFolderIcebreaker, runSpacePeriodicReview,
  type FolderIcebreakerResult, type PeriodicReviewResult, type PreferenceCalibrationResult,
  type PreferenceChoiceResult, type QueryCrossSpaceAnalogiesResult,
  type SituationFrameDynamicSlotResponse, type SynthesisSectionKey,
} from "../transport/space-governance-api.ts";

export type SpaceCognitionTab = "synthesis" | "tensions" | "calibration";

export interface SpaceCognitionDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly spaceId: string | null;
  readonly spaceName?: string;
  readonly labMode?: boolean;
  readonly hasMountedFolders?: boolean;
  readonly defaultTab?: SpaceCognitionTab;
  readonly onOpenNoteId?: (noteId: string) => void;
  readonly onApplyDelegationPrompt?: (prompt: string) => void;
  readonly onToast?: (message: string) => void;
}

const SECTION_LABELS: Readonly<Record<SynthesisSectionKey, string>> = {
  goalAndJudgment: "核心目标与判断",
  verifiedFacts: "已核实事实",
  openTensions: "未解张力",
  rejectedOptions: "否决方案与理由",
  blockersAndNextStep: "卡点与下一步",
  knownGaps: "已知缺口",
};

const SECTION_OPTIONS: readonly SelectFieldOption[] = LIVING_SYNTHESIS_SECTIONS.map((s) => ({ value: s, label: SECTION_LABELS[s] }));
const DIMENSION_OPTIONS: readonly SelectFieldOption[] = [
  { value: "density", label: "信息密度（精炼 / 详尽）" },
  { value: "directness", label: "表达直接度（直给 / 启发）" },
  { value: "tone", label: "语气风格（分析 / 温和 / 正式）" },
  { value: "structure", label: "组织结构（要点 / 叙述 / 矩阵）" },
];
const REVIEW_WINDOW_OPTIONS: readonly SelectFieldOption[] = [
  { value: "7", label: "近 7 天" },
  { value: "14", label: "近 14 天" },
  { value: "30", label: "近 30 天" },
];
const REFLECTION_KIND_OPTIONS: readonly SelectFieldOption[] = [
  { value: "weekly", label: "按周视角" },
  { value: "project", label: "按空间全程" },
];
const PREDICATE_FILTER_OPTIONS: readonly SelectFieldOption[] = [
  { value: "__all__", label: "全部结构张力类型" },
  ...TENSION_PREDICATES.map((p) => ({ value: p, label: p.replace(/_/g, " ") })),
];
const ANALOGY_KIND_LABELS: Readonly<Record<string, string>> = {
  tension_card: "张力卡", memory: "记忆", wiki: "知识页", note: "笔记",
};

const errMsg = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);

function buildSeedSectionsFromSituation(slot: SituationFrameDynamicSlotResponse | null) {
  const frame = slot?.frame;
  if (!frame) return undefined;
  const sections: Partial<Record<SynthesisSectionKey, Array<{ text: string; evidenceQuote: string }>>> = {};
  if (frame.activeMandateSummary) {
    sections.goalAndJudgment = [{ text: frame.activeMandateSummary, evidenceQuote: frame.activeMandateSummary }];
  }
  if (frame.activeBlockers.length > 0) {
    sections.blockersAndNextStep = frame.activeBlockers.map((b) => ({ text: b, evidenceQuote: b }));
  }
  if (frame.latestDeliberation) {
    sections.verifiedFacts = [{ text: frame.latestDeliberation.chosenOption, evidenceQuote: frame.latestDeliberation.flipWarning ?? frame.latestDeliberation.chosenOption }];
  }
  return Object.keys(sections).length > 0 ? sections : undefined;
}

export function SpaceCognitionDrawer({
  open, onOpenChange, spaceId, spaceName, labMode = false, hasMountedFolders = false,
  defaultTab = "synthesis", onOpenNoteId, onApplyDelegationPrompt, onToast,
}: SpaceCognitionDrawerProps) {
  const [activeTab, setActiveTab] = useState<SpaceCognitionTab>(defaultTab);
  const effectiveTab: SpaceCognitionTab = !labMode && activeTab === "tensions" ? "synthesis" : activeTab;
  const [situation, setSituation] = useState<SituationFrameDynamicSlotResponse | null>(null);
  const [synthesis, setSynthesis] = useState<LivingSynthesis | null>(null);
  const [loadingSyn, setLoadingSyn] = useState(false);
  const [synError, setSynError] = useState<string | null>(null);
  const [synBusy, setSynBusy] = useState(false);
  const [addSection, setAddSection] = useState<SynthesisSectionKey>("goalAndJudgment");
  const [addText, setAddText] = useState("");
  const [addEvidence, setAddEvidence] = useState("");
  const [editingLine, setEditingLine] = useState<{
    readonly section: SynthesisSectionKey; readonly line: SynthesisLine;
    readonly text: string; readonly evidenceQuote: string; readonly useOverride: boolean;
  } | null>(null);

  const [tensions, setTensions] = useState<readonly TensionCard[]>([]);
  const [loadingTensions, setLoadingTensions] = useState(false);
  const [tensionError, setTensionError] = useState<string | null>(null);
  const [extracting, setExtracting] = useState(false);
  const [extractAnchor, setExtractAnchor] = useState("");
  const [extractText, setExtractText] = useState("");
  const [analogyQuery, setAnalogyQuery] = useState("");
  const [analogyPred, setAnalogyPred] = useState("__all__");
  const [loadingAnalogies, setLoadingAnalogies] = useState(false);
  const [analogiesResult, setAnalogiesResult] = useState<QueryCrossSpaceAnalogiesResult | null>(null);
  const [analogyError, setAnalogyError] = useState<string | null>(null);

  const [reflectionKind, setReflectionKind] = useState<ReflectionWindowKind>("weekly");
  const [reflection, setReflection] = useState<ReflectionDigest | null>(null);
  const [loadingReflection, setLoadingReflection] = useState(false);
  const [calError, setCalError] = useState<string | null>(null);
  const [reviewWindowDays, setReviewWindowDays] = useState("7");
  const [createDraftNote, setCreateDraftNote] = useState(true);
  const [runningReview, setRunningReview] = useState(false);
  const [reviewResult, setReviewResult] = useState<PeriodicReviewResult | null>(null);
  const [iceFolderPath, setIceFolderPath] = useState("");
  const [iceSaveSyn, setIceSaveSyn] = useState(false);
  const [runningIce, setRunningIce] = useState(false);
  const [iceResult, setIceResult] = useState<FolderIcebreakerResult | null>(null);
  const [prefDimension, setPrefDimension] = useState<PreferenceDimension>("density");
  const [prefFeedback, setPrefFeedback] = useState("");
  const [prefRemark, setPrefRemark] = useState("");
  const [generatingPref, setGeneratingPref] = useState(false);
  const [choosingPrefId, setChoosingPrefId] = useState<string | null>(null);
  const [calibration, setCalibration] = useState<PreferenceCalibrationResult | null>(null);
  const [choiceResult, setChoiceResult] = useState<PreferenceChoiceResult | null>(null);

  const loadSynthesisTab = useCallback(async (targetSpaceId: string) => {
    setLoadingSyn(true);
    setSynError(null);
    try {
      const [sitRes, synRes] = await Promise.all([getSpaceSituation(targetSpaceId).catch(() => null), getSpaceSynthesis(targetSpaceId)]);
      setSituation(sitRes);
      setSynthesis(synRes.synthesis);
    } catch (err) {
      setSynError(errMsg(err, "读取态势摘要失败"));
    } finally {
      setLoadingSyn(false);
    }
  }, []);

  const loadTensionsTab = useCallback(async (targetSpaceId: string) => {
    setLoadingTensions(true);
    setTensionError(null);
    try {
      setTensions((await listSpaceTensions(targetSpaceId)).cards);
    } catch (err) {
      setTensionError(errMsg(err, "读取结构张力失败"));
    } finally {
      setLoadingTensions(false);
    }
  }, []);

  const loadReflectionData = useCallback(async (targetSpaceId: string, kind: ReflectionWindowKind) => {
    setLoadingReflection(true);
    setCalError(null);
    try {
      setReflection((await getSpaceReflection(targetSpaceId, { windowKind: kind })).digest);
    } catch (err) {
      setCalError(errMsg(err, "读取复盘摘要失败"));
    } finally {
      setLoadingReflection(false);
    }
  }, []);

  useEffect(() => {
    if (!open || !spaceId) return;
    if (effectiveTab === "synthesis") void loadSynthesisTab(spaceId);
    else if (effectiveTab === "tensions" && labMode) void loadTensionsTab(spaceId);
    else void loadReflectionData(spaceId, reflectionKind);
  }, [open, spaceId, effectiveTab, labMode, reflectionKind, loadSynthesisTab, loadTensionsTab, loadReflectionData]);

  const handleRefreshSituation = async () => {
    if (!spaceId) return;
    setSynBusy(true);
    setSynError(null);
    try {
      setSituation(await postSpaceSituation(spaceId, {}));
      onToast?.("已刷新当前进展概览");
    } catch (err) {
      setSynError(errMsg(err, "刷新当前进展概览失败"));
    } finally {
      setSynBusy(false);
    }
  };

  const handleGenerateSynthesis = async () => {
    if (!spaceId) return;
    setSynBusy(true);
    setSynError(null);
    try {
      const seed = buildSeedSectionsFromSituation(situation);
      const res = await createSpaceSynthesis(spaceId, seed ? { sections: seed } : {});
      setSynthesis(res.synthesis);
      onToast?.(`已生成第 ${res.synthesis.revision} 版空间摘要`);
    } catch (err) {
      setSynError(errMsg(err, "生成空间摘要失败"));
    } finally {
      setSynBusy(false);
    }
  };

  const handleAddSynthesisLine = async () => {
    if (!spaceId || !addText.trim()) return;
    setSynBusy(true);
    setSynError(null);
    const cleanText = addText.trim();
    const cleanQuote = addEvidence.trim() || cleanText;
    try {
      const res = !synthesis
        ? await createSpaceSynthesis(spaceId, { sections: { [addSection]: [{ text: cleanText, evidenceQuote: cleanQuote }] } })
        : await reviseSpaceSynthesis(spaceId, {
            expectedBaseRevision: synthesis.revision,
            operations: [{ op: "add", section: addSection, text: cleanText, evidenceQuote: cleanQuote }],
          });
      setSynthesis(res.synthesis);
      setAddText("");
      setAddEvidence("");
      onToast?.("已写入态势条目");
    } catch (err) {
      setSynError(errMsg(err, "写入态势条目失败"));
    } finally {
      setSynBusy(false);
    }
  };

  const handleSubmitEditLine = async () => {
    if (!spaceId || !synthesis || !editingLine || !editingLine.text.trim()) return;
    setSynBusy(true);
    setSynError(null);
    const payload = {
      expectedBaseRevision: synthesis.revision,
      operations: [{
        op: "update" as const,
        section: editingLine.section,
        lineId: editingLine.line.id,
        expectedLineHash: editingLine.line.lineHash,
        text: editingLine.text.trim(),
        ...(editingLine.evidenceQuote.trim() ? { evidenceQuote: editingLine.evidenceQuote.trim() } : {}),
      }],
    };
    try {
      const res = editingLine.useOverride
        ? await overrideSpaceSynthesis(spaceId, payload)
        : await reviseSpaceSynthesis(spaceId, payload);
      setSynthesis(res.synthesis);
      setEditingLine(null);
      onToast?.(editingLine.useOverride ? "已完成人工覆写" : "已完成修订");
    } catch (err) {
      setSynError(errMsg(err, "更新条目失败"));
    } finally {
      setSynBusy(false);
    }
  };

  const handleRetireLine = async (section: SynthesisSectionKey, line: SynthesisLine, useOverride: boolean) => {
    if (!spaceId || !synthesis) return;
    setSynBusy(true);
    setSynError(null);
    const payload = {
      expectedBaseRevision: synthesis.revision,
      operations: [{ op: "retire" as const, section, lineId: line.id, expectedLineHash: line.lineHash, reason: useOverride ? "人工覆写移出" : "手动修订移出" }],
    };
    try {
      const res = useOverride ? await overrideSpaceSynthesis(spaceId, payload) : await reviseSpaceSynthesis(spaceId, payload);
      setSynthesis(res.synthesis);
      if (editingLine?.line.id === line.id) setEditingLine(null);
      onToast?.("已移出该条摘要");
    } catch (err) {
      setSynError(errMsg(err, "移出条目失败"));
    } finally {
      setSynBusy(false);
    }
  };

  const handleExtractTensions = async () => {
    if (!spaceId) return;
    setExtracting(true);
    setTensionError(null);
    try {
      const hasNote = extractText.trim().length > 0;
      const res = await extractSpaceTensions(spaceId, {
        includeDeliberations: true, includeSynthesis: true, maxCards: 3,
        ...(hasNote ? { sessionNotes: [{ anchor: extractAnchor.trim() || "手动补充线索", text: extractText.trim(), evidenceQuote: extractText.trim().slice(0, 300) }] } : {}),
      });
      setExtractAnchor("");
      setExtractText("");
      await loadTensionsTab(spaceId);
      onToast?.(res.cards.length > 0 ? `新提取 ${res.cards.length} 张张力卡` : "本轮未发现新增结构张力");
    } catch (err) {
      setTensionError(errMsg(err, "提取结构张力失败"));
    } finally {
      setExtracting(false);
    }
  };

  const handleQueryAnalogies = async () => {
    if (!spaceId) return;
    setLoadingAnalogies(true);
    setAnalogyError(null);
    try {
      setAnalogiesResult(await getSpaceAnalogies(spaceId, {
        query: analogyQuery.trim() || undefined,
        predicate: analogyPred === "__all__" ? undefined : (analogyPred as TensionPredicate),
        limit: 5,
      }));
    } catch (err) {
      setAnalogyError(errMsg(err, "跨空间类比检索失败"));
    } finally {
      setLoadingAnalogies(false);
    }
  };

  const handleRunPeriodicReview = async () => {
    if (!spaceId) return;
    setRunningReview(true);
    setCalError(null);
    try {
      const res = await runSpacePeriodicReview(spaceId, {
        windowDays: Number(reviewWindowDays) || 7, createDraftNote, isManualOnDemand: true, locale: "zh",
      });
      setReviewResult(res);
      onToast?.(res.draftNoteId ? "已生成周期复盘草稿笔记" : "周期复盘已完成");
    } catch (err) {
      setCalError(errMsg(err, "周期复盘运行失败"));
    } finally {
      setRunningReview(false);
    }
  };

  const handleRunFolderIcebreaker = async () => {
    if (!spaceId) return;
    setRunningIce(true);
    setCalError(null);
    try {
      const res = await runSpaceFolderIcebreaker(spaceId, {
        ...(iceFolderPath.trim() ? { folderPath: iceFolderPath.trim() } : {}), saveSynthesis: iceSaveSyn, locale: "zh",
      });
      setIceResult(res);
      if (res.savedSynthesis) setSynthesis(res.synthesisDraft);
      onToast?.(`已扫描 ${res.totalFiles} 份文件并生成破冰建议`);
    } catch (err) {
      setCalError(errMsg(err, "目录破冰扫描失败"));
    } finally {
      setRunningIce(false);
    }
  };

  const handleGenerateCalibration = async () => {
    if (!spaceId) return;
    setGeneratingPref(true);
    setCalError(null);
    setChoiceResult(null);
    try {
      setCalibration(await generateSpacePreferenceCalibration(spaceId, {
        dimension: prefDimension, ...(prefFeedback.trim() ? { feedbackText: prefFeedback.trim() } : {}), locale: "zh",
      }));
    } catch (err) {
      setCalError(errMsg(err, "生成偏好对比样例失败"));
    } finally {
      setGeneratingPref(false);
    }
  };

  const handleChooseSample = async (sampleId: string) => {
    if (!spaceId || !calibration) return;
    setChoosingPrefId(sampleId);
    setCalError(null);
    try {
      const res = await chooseSpacePreferenceCalibration(spaceId, {
        sampleSetId: calibration.sampleSet.id, chosenSampleId: sampleId,
        ...(prefRemark.trim() ? { userRemark: prefRemark.trim() } : {}), layer: "L1",
      });
      setChoiceResult(res);
      setPrefRemark("");
      onToast?.(`已记录「${res.chosenSample.label}」至试跑偏好`);
    } catch (err) {
      setCalError(errMsg(err, "提交偏好选择失败"));
    } finally {
      setChoosingPrefId(null);
    }
  };

  const totalSynthesisLines = synthesis
    ? LIVING_SYNTHESIS_SECTIONS.reduce((sum, key) => sum + synthesis[key].length, 0)
    : 0;

  const tabItems = labMode
    ? [
        { value: "synthesis", label: "空间摘要", count: totalSynthesisLines || undefined },
        { value: "tensions", label: "结构张力", count: tensions.length || undefined },
        { value: "calibration", label: "复盘与校准" },
      ]
    : [
        { value: "synthesis", label: "空间摘要", count: totalSynthesisLines || undefined },
        { value: "calibration", label: "周期复盘" },
      ];

  return (
    <FloatingSidePanel open={open} onOpenChange={onOpenChange} title={spaceName ? `${spaceName} · 空间摘要与复盘` : "空间摘要与复盘"} width="lg">
      <div className="h-full flex flex-col min-h-0">
        <header className="px-4 py-3 border-b border-hairline flex items-center justify-between gap-2 shrink-0">
          <h2 className="text-heading font-semibold text-ink truncate">空间摘要与复盘</h2>
          <div className="flex items-center gap-1 shrink-0">
            {spaceId ? (
              <Button
                variant="ghost" size="icon" aria-label="刷新空间摘要"
                disabled={loadingSyn || loadingTensions || loadingReflection}
                onClick={() => {
                  if (effectiveTab === "synthesis") void loadSynthesisTab(spaceId);
                  else if (effectiveTab === "tensions" && labMode) void loadTensionsTab(spaceId);
                  else void loadReflectionData(spaceId, reflectionKind);
                }}
              >
                <Icon name="refresh" size="sm" />
              </Button>
            ) : null}
            <Button variant="ghost" size="icon" aria-label="关闭空间摘要抽屉" onClick={() => onOpenChange(false)}>
              <Icon name="x" size="sm" />
            </Button>
          </div>
        </header>

        <div className="px-4 pt-2 shrink-0 overflow-x-auto">
          <Tabs
            variant="underline" size="sm" className="shrink-0 whitespace-nowrap" ariaLabel="空间摘要分组"
            value={effectiveTab} onValueChange={(v) => setActiveTab(v as SpaceCognitionTab)}
            items={tabItems}
          />
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-4 py-4 space-y-4">
          {!spaceId ? (
            <EmptyState compact icon="brain" title="未选择空间" />
          ) : effectiveTab === "synthesis" ? (
            <div className="space-y-4">
              {synError ? <ErrorBanner title="空间摘要操作失败" message={synError} onDismiss={() => setSynError(null)} /> : null}

              <section aria-label="当前进展概览" className="rounded-control bg-recessed p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Icon name="scan" size="sm" className="text-accent shrink-0" />
                    <span className="text-caption font-semibold text-ink">当前进展概览</span>
                  </div>
                  <Button variant="ghost" size="xs" disabled={synBusy} onClick={() => void handleRefreshSituation()}>
                    刷新概览
                  </Button>
                </div>
                {situation ? (
                  <div className="space-y-2 text-caption text-ink-secondary">
                    {situation.frame.activeMandateSummary ? <p className="break-words">{situation.frame.activeMandateSummary}</p> : null}
                    <div className="flex flex-wrap gap-2">
                      <Badge tone="neutral" size="xs">待跟进 {situation.frame.openCommitments.length}</Badge>
                      <Badge tone="neutral" size="xs">近期文件 {situation.frame.recentFileChanges.length}</Badge>
                      {situation.frame.activeBlockers.length > 0 ? <Badge tone="confirm" size="xs">卡点 {situation.frame.activeBlockers.length}</Badge> : null}
                    </div>
                    {situation.frame.flipAlerts?.length ? (
                      <div className="space-y-1">
                        {situation.frame.flipAlerts.map((alert, idx) => (
                          <p key={idx} className="text-micro text-confirm break-words">前提变动提示：{alert}</p>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <p className="text-micro text-ink-muted">暂无当前进展数据。</p>
                )}
              </section>

              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-caption font-semibold text-ink">空间摘要</span>
                  {synthesis ? <Badge tone="accent" size="xs" className="tabular-nums">第 {synthesis.revision} 版</Badge> : null}
                </div>
                <Button variant={synthesis ? "secondary" : "primary"} size="xs" disabled={synBusy || loadingSyn} onClick={() => void handleGenerateSynthesis()}>
                  <Icon name="sparkles" size="sm" />
                  {synthesis ? "重新生成" : "生成空间摘要"}
                </Button>
              </div>

              {loadingSyn && !synthesis ? (
                <p className="text-caption text-ink-muted">正在加载空间摘要…</p>
              ) : !synthesis ? (
                <EmptyState compact icon="fileText" title="尚未建立空间摘要" />
              ) : (
                <div className="space-y-3">
                  {LIVING_SYNTHESIS_SECTIONS.map((secKey) => {
                    const lines = synthesis[secKey];
                    return (
                      <CollapsibleSection
                        key={secKey} defaultOpen={lines.length > 0}
                        triggerClassName="w-full py-2 flex items-center justify-between gap-2 text-left text-caption font-semibold text-ink cursor-pointer"
                        trigger={<><span>{SECTION_LABELS[secKey]}</span><Badge tone="neutral" size="xs" className="tabular-nums">{lines.length}</Badge></>}
                      >
                        {lines.length === 0 ? (
                          <p className="py-2 text-micro text-ink-muted">暂无条目</p>
                        ) : (
                          <div className="divide-y divide-hairline">
                            {lines.map((line) => (
                              <div key={line.id} className="py-3 space-y-2">
                                {editingLine?.line.id === line.id ? (
                                  <div className="rounded-control bg-recessed p-3 space-y-2">
                                    <Textarea aria-label="编辑摘要内容" rows={2} value={editingLine.text} onValueChange={(val) => setEditingLine({ ...editingLine, text: val })} />
                                    <Input aria-label="依据摘录" size="sm" value={editingLine.evidenceQuote} onValueChange={(val) => setEditingLine({ ...editingLine, evidenceQuote: val })} placeholder="依据摘录（可选）" />
                                    <div className="flex items-center justify-between gap-2">
                                      <span className="text-micro text-ink-secondary">人工覆写</span>
                                      <Switch ariaLabel="使用人工覆写通道" checked={editingLine.useOverride} onCheckedChange={(c) => setEditingLine({ ...editingLine, useOverride: c })} />
                                    </div>
                                    <div className="flex items-center gap-2">
                                      <Button variant="primary" size="xs" disabled={synBusy || !editingLine.text.trim()} onClick={() => void handleSubmitEditLine()}>
                                        {editingLine.useOverride ? "确认人工覆写" : "保存修订"}
                                      </Button>
                                      <Button variant="ghost" size="xs" onClick={() => setEditingLine(null)}>取消</Button>
                                    </div>
                                  </div>
                                ) : (
                                  <>
                                    <div className="flex items-start justify-between gap-2">
                                      <p className="text-caption text-ink break-words flex-1">{line.text}</p>
                                      {line.humanStated ? <Badge tone="accent" size="xs">人工陈述</Badge> : null}
                                    </div>
                                    <p className="text-micro text-ink-muted break-words">依据：{line.evidenceQuote}</p>
                                    <div className="flex items-center gap-2">
                                      <Button variant="ghost" size="xs" onClick={() => setEditingLine({ section: secKey, line, text: line.text, evidenceQuote: line.evidenceQuote, useOverride: line.humanStated })}>
                                        <Icon name="pencil" size="sm" />
                                        {line.humanStated ? "覆写" : "修订"}
                                      </Button>
                                      <Button variant="ghost" size="xs" disabled={synBusy} onClick={() => void handleRetireLine(secKey, line, line.humanStated)}>移出</Button>
                                    </div>
                                  </>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </CollapsibleSection>
                    );
                  })}
                </div>
              )}

              <section aria-label="新增摘要条目" className="rounded-control bg-recessed p-3 space-y-3">
                <span className="block text-caption font-semibold text-ink">追加摘要条目</span>
                <SelectField ariaLabel="选择摘要分区" value={addSection} onValueChange={(v) => setAddSection(v as SynthesisSectionKey)} options={SECTION_OPTIONS} />
                <Textarea aria-label="摘要条目内容" rows={2} value={addText} onValueChange={setAddText} placeholder="写下明确目标、事实、待解问题或下一步…" />
                <Input aria-label="依据摘录" size="sm" value={addEvidence} onValueChange={setAddEvidence} placeholder="依据摘录（可选）" />
                <Button variant="primary" size="sm" className="w-full" disabled={synBusy || !addText.trim()} onClick={() => void handleAddSynthesisLine()}>
                  追加到摘要
                </Button>
              </section>
            </div>
          ) : effectiveTab === "tensions" && labMode ? (
            <div className="space-y-4">
              {tensionError ? <ErrorBanner title="张力读取或提取失败" message={tensionError} onDismiss={() => setTensionError(null)} /> : null}

              <section aria-label="提取结构张力" className="rounded-control bg-recessed p-3 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-caption font-semibold text-ink">提取结构张力</span>
                  <Badge tone="neutral" size="xs" className="tabular-nums">已有 {tensions.length} 张</Badge>
                </div>
                <Input aria-label="补充线索锚点" size="sm" value={extractAnchor} onValueChange={setExtractAnchor} placeholder="线索锚点（可选）" />
                <Textarea aria-label="补充线索正文" rows={2} value={extractText} onValueChange={setExtractText} placeholder="补充权衡记录（可选）" />
                <Button variant="primary" size="sm" className="w-full" disabled={extracting} onClick={() => void handleExtractTensions()}>
                  <Icon name="gitCompare" size="sm" />
                  {extracting ? "正在提取…" : "从空间记录提取张力"}
                </Button>
              </section>

              {loadingTensions && tensions.length === 0 ? (
                <p className="text-caption text-ink-muted">正在读取张力卡…</p>
              ) : tensions.length === 0 ? (
                <EmptyState compact icon="gitCompare" title="暂无结构张力卡" />
              ) : (
                <div className="divide-y divide-hairline">
                  {tensions.map((card) => (
                    <div key={card.id} className="py-3 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <Badge tone="accent" size="xs">{card.predicate.replace(/_/g, " ")}</Badge>
                        <span className="text-micro text-ink-muted tabular-nums">置信度 {Math.round(card.confidence * 100)}%</span>
                      </div>
                      <p className="text-caption font-medium text-ink break-words">{card.deNounedSkeleton}</p>
                      <p className="text-micro text-ink-secondary break-words">锚点：{card.anchor}</p>
                      <p className="text-micro text-ink-muted break-words">摘录：{card.evidenceQuote}</p>
                    </div>
                  ))}
                </div>
              )}

              <section aria-label="跨空间结构类比" className="pt-4 border-t border-hairline space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-caption font-semibold text-ink">跨空间结构类比</span>
                  {analogiesResult ? (
                    <span className="text-micro text-ink-muted tabular-nums">
                      扫描 {analogiesResult.scannedSpacesCount} 空间 · 过滤敏感 {analogiesResult.filteredSensitiveCount}
                    </span>
                  ) : null}
                </div>
                {analogyError ? <ErrorBanner title="类比检索失败" message={analogyError} onDismiss={() => setAnalogyError(null)} /> : null}
                <div className="space-y-2">
                  <Input aria-label="类比检索关键词" size="sm" value={analogyQuery} onValueChange={setAnalogyQuery} placeholder="描述当前遇到的结构性难题（可选）" />
                  <SelectField ariaLabel="按张力谓词筛选类比" value={analogyPred} onValueChange={setAnalogyPred} options={PREDICATE_FILTER_OPTIONS} />
                  <Button variant="secondary" size="sm" className="w-full" disabled={loadingAnalogies} onClick={() => void handleQueryAnalogies()}>
                    <Icon name="search" size="sm" />
                    {loadingAnalogies ? "正在跨空间匹配…" : "检索跨空间类比"}
                  </Button>
                </div>
                {analogiesResult ? (
                  analogiesResult.silent || analogiesResult.analogies.length === 0 ? (
                    <EmptyState compact icon="sparkles" title="暂无高置信度跨空间类比" />
                  ) : (
                    <div className="divide-y divide-hairline">
                      {analogiesResult.analogies.map((item, idx) => (
                        <div key={`${item.sourceSpaceId}-${item.sourceRef}-${idx}`} className="py-3 space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <Badge tone="neutral" size="xs">{item.sourceSpaceName}</Badge>
                              <Badge tone="accent" size="xs">{ANALOGY_KIND_LABELS[item.sourceKind] ?? item.sourceKind}</Badge>
                            </div>
                            <span className="text-micro text-ink-muted tabular-nums shrink-0">{Math.round(item.score * 100)}%</span>
                          </div>
                          <p className="text-caption text-ink break-words">{item.structuralPattern}</p>
                          <p className="text-micro text-ink-secondary break-words">{item.relevanceReason}</p>
                          <p className="text-micro text-ink-muted break-words">「{item.evidenceQuote}」</p>
                        </div>
                      ))}
                    </div>
                  )
                ) : null}
              </section>
            </div>
          ) : (
            <div className="space-y-4">
              {calError ? <ErrorBanner title="复盘或校准操作失败" message={calError} onDismiss={() => setCalError(null)} /> : null}

              <section aria-label="反思摘要" className="rounded-control bg-recessed p-3 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-caption font-semibold text-ink">空间反思摘要</span>
                  <SelectField ariaLabel="反思时间窗口" value={reflectionKind} onValueChange={(v) => setReflectionKind(v as ReflectionWindowKind)} options={REFLECTION_KIND_OPTIONS} />
                </div>
                {loadingReflection && !reflection ? (
                  <p className="text-caption text-ink-muted">正在汇总反思指标…</p>
                ) : reflection ? (
                  <div className="space-y-2">
                    <div className="flex flex-wrap gap-2">
                      <Badge tone="neutral" size="xs" className="tabular-nums">审议 {reflection.deliberations.total}（翻转 {reflection.deliberations.flipped}）</Badge>
                      <Badge tone="success" size="xs" className="tabular-nums">承诺履约 {Math.round(reflection.commitments.fulfillmentRate * 100)}%</Badge>
                      <Badge tone={reflection.commitments.overdue > 0 ? "confirm" : "neutral"} size="xs" className="tabular-nums">逾期 {reflection.commitments.overdue}</Badge>
                    </div>
                    {reflection.summaryLines.map((line, idx) => (
                      <p key={idx} className="text-caption text-ink-secondary break-words">{line}</p>
                    ))}
                  </div>
                ) : (
                  <p className="text-micro text-ink-muted">暂无反思数据。</p>
                )}
              </section>

              <section aria-label="周期复盘" className="rounded-control bg-recessed p-3 space-y-3">
                <span className="block text-caption font-semibold text-ink">周期复盘</span>
                <SelectField ariaLabel="复盘天数窗口" value={reviewWindowDays} onValueChange={setReviewWindowDays} options={REVIEW_WINDOW_OPTIONS} />
                <div className="flex items-center justify-between gap-2">
                  <span className="text-caption text-ink-secondary">同步生成复盘草稿笔记</span>
                  <Switch ariaLabel="生成周期复盘草稿笔记" checked={createDraftNote} onCheckedChange={setCreateDraftNote} />
                </div>
                <Button variant="primary" size="sm" className="w-full" disabled={runningReview} onClick={() => void handleRunPeriodicReview()}>
                  <Icon name="clock" size="sm" />
                  {runningReview ? "正在复盘…" : "运行周期复盘"}
                </Button>
                {reviewResult ? (
                  <div className="pt-2 border-t border-hairline space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <Badge tone={reviewResult.budgetStatus === "completed" ? "success" : "confirm"} size="xs">
                        {reviewResult.budgetStatus === "completed" ? "已完成" : reviewResult.budgetStatus}
                      </Badge>
                      <span className="text-micro text-ink-muted">{formatRelativeTime(reviewResult.reviewWindow.generatedAtMs)}</span>
                    </div>
                    <p className="text-caption text-ink break-words">{reviewResult.summary}</p>
                    <div className="flex flex-wrap gap-2">
                      <Badge tone="neutral" size="xs" className="tabular-nums">完成承诺 {reviewResult.completedCommitments.length}</Badge>
                      <Badge tone="neutral" size="xs" className="tabular-nums">待跟进 {reviewResult.openCommitments.length}</Badge>
                      <Badge tone="neutral" size="xs" className="tabular-nums">试跑偏好 {reviewResult.preferenceTrialCandidates.length}</Badge>
                    </div>
                    {reviewResult.draftNoteId && onOpenNoteId ? (
                      <Button variant="secondary" size="xs" onClick={() => onOpenNoteId(reviewResult.draftNoteId!)}>
                        <Icon name="fileText" size="sm" />
                        打开复盘草稿
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </section>

              <section aria-label="目录破冰扫描" className="rounded-control bg-recessed p-3 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-caption font-semibold text-ink">挂载目录破冰扫描</span>
                  <Badge tone={hasMountedFolders ? "success" : "neutral"} size="xs">{hasMountedFolders ? "已挂载目录" : "只读扫描"}</Badge>
                </div>
                <Input aria-label="指定子目录路径" size="sm" value={iceFolderPath} onValueChange={setIceFolderPath} placeholder="子目录路径（留空扫全部）" />
                <div className="flex items-center justify-between gap-2">
                  <span className="text-caption text-ink-secondary">保存为初版摘要</span>
                  <Switch ariaLabel="破冰后自动保存初版摘要" checked={iceSaveSyn} onCheckedChange={setIceSaveSyn} />
                </div>
                <Button variant="secondary" size="sm" className="w-full" disabled={runningIce} onClick={() => void handleRunFolderIcebreaker()}>
                  <Icon name="folderOpen" size="sm" />
                  {runningIce ? "正在只读扫描…" : "启动目录破冰"}
                </Button>
                {iceResult ? (
                  <div className="pt-2 border-t border-hairline space-y-3">
                    <div className="flex flex-wrap gap-2">
                      <Badge tone="neutral" size="xs" className="tabular-nums">文件 {iceResult.totalFiles}</Badge>
                      <Badge tone="neutral" size="xs" className="tabular-nums">文档 {iceResult.categoryCounts.doc}</Badge>
                      <Badge tone="neutral" size="xs" className="tabular-nums">表格 {iceResult.categoryCounts.sheet}</Badge>
                      {iceResult.truncated ? <Badge tone="confirm" size="xs">已按上限截断</Badge> : null}
                    </div>
                    {iceResult.ambiguities.map((amb, idx) => (
                      <p key={idx} className="text-micro text-confirm break-words">待确认：{amb}</p>
                    ))}
                    <div className="divide-y divide-hairline">
                      {iceResult.suggestions.map((sug) => (
                        <div key={sug.id} className="py-2 space-y-1">
                          <p className="text-caption font-medium text-ink">{sug.title}</p>
                          <p className="text-micro text-ink-muted break-words">{sug.reason}</p>
                          {onApplyDelegationPrompt ? (
                            <Button variant="ghost" size="xs" onClick={() => onApplyDelegationPrompt(sug.delegationPrompt)}>发送给 Silan 执行</Button>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
              </section>

              {labMode ? (
                <section aria-label="协作偏好校准" className="rounded-control bg-recessed p-3 space-y-3">
                  <span className="block text-caption font-semibold text-ink">单维偏好对比校准</span>
                  <SelectField ariaLabel="选择校准维度" value={prefDimension} onValueChange={(v) => setPrefDimension(v as PreferenceDimension)} options={DIMENSION_OPTIONS} />
                  <Input aria-label="校准反馈说明" size="sm" value={prefFeedback} onValueChange={setPrefFeedback} placeholder="例如：回复有点太长，希望先给结论（可选）" />
                  <Button variant="secondary" size="sm" className="w-full" disabled={generatingPref} onClick={() => void handleGenerateCalibration()}>
                    <Icon name="sliders" size="sm" />
                    {generatingPref ? "正在生成对比样例…" : "生成双样例对比"}
                  </Button>
                  {calibration ? (
                    <div className="pt-2 border-t border-hairline space-y-3">
                      <div className="flex flex-wrap gap-1">
                        {Object.entries(calibration.fixedAxes).map(([axis, val]) => (
                          <Badge key={axis} tone="neutral" size="xs">固定 {axis}: {val}</Badge>
                        ))}
                      </div>
                      <Input aria-label="补充选择说明" size="sm" value={prefRemark} onValueChange={setPrefRemark} placeholder="补充适用场景或说明（可选）" />
                      <div className="divide-y divide-hairline">
                        {calibration.sampleSet.samples.map((sample) => (
                          <div key={sample.id} className="py-3 space-y-2">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-caption font-semibold text-ink">{sample.label}</span>
                              <Badge tone="neutral" size="xs">{sample.level}</Badge>
                            </div>
                            <p className="text-micro text-ink-muted">{sample.dimensionSummary}</p>
                            <p className="text-caption text-ink-secondary whitespace-pre-wrap break-words">{sample.text}</p>
                            <Button variant="primary" size="xs" disabled={choosingPrefId !== null} onClick={() => void handleChooseSample(sample.id)}>
                              {choosingPrefId === sample.id ? "记录中…" : `选择「${sample.label}」`}
                            </Button>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}
                  {choiceResult ? (
                    <div className="pt-2 border-t border-hairline space-y-1">
                      <div className="flex items-center gap-2">
                        <Badge tone="success" size="xs">{choiceResult.promotionStatus === "promoted" ? "已升格长期偏好" : "已进入试跑观察"}</Badge>
                        <span className="text-micro text-ink-muted tabular-nums">累计匹配 {choiceResult.recurrenceCount} 次</span>
                      </div>
                      <p className="text-caption text-ink">已选风格：{choiceResult.chosenSample.label}（{choiceResult.chosenSample.level}）</p>
                    </div>
                  ) : null}
                </section>
              ) : null}
            </div>
          )}
        </div>
      </div>
    </FloatingSidePanel>
  );
}
