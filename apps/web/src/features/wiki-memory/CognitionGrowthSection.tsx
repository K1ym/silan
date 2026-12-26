import { useCallback, useEffect, useState } from "react";
import { Badge, Button, Icon, Input, SegmentedControl } from "@silan/ui";
import type { SilanW3aClient } from "../../transport/w3a-client.ts";
import { describeDaemonError } from "../../transport/live-actions.ts";
import type {
  MemoryListEntryView,
  PreferenceDimension,
  PreferenceSampleSet,
  ReflectionDigest,
  ReflectionWindowKind,
  TensionCard,
  TensionHitView,
} from "../../transport/w3a-types.ts";
import {
  createDemoMemories,
  createDemoPreferenceSampleSet,
  createDemoReflection,
  createDemoTensions,
  extractTrialPreferenceFromMemory,
  formatTensionPredicateLabel,
  PREFERENCE_DIMENSION_LABELS,
  PREFERENCE_LEVEL_LABELS,
} from "./wiki-memory-helpers.ts";

export interface CognitionGrowthSectionProps {
  isLive: boolean;
  w3a: SilanW3aClient;
  activeSpaceId: string | null;
  onNotify: (message: string) => void;
}

export function CognitionGrowthSection({
  isLive,
  w3a,
  activeSpaceId,
  onNotify,
}: CognitionGrowthSectionProps) {
  const [selectedDim, setSelectedDim] = useState<PreferenceDimension>("density");
  const [sampleTopic, setSampleTopic] = useState("日常协作总结与汇报");
  const [sampleSet, setSampleSet] = useState<PreferenceSampleSet | null>(() =>
    isLive ? null : createDemoPreferenceSampleSet(activeSpaceId ?? "sp_travel_kyoto"),
  );
  const [trialMemories, setTrialMemories] = useState<readonly MemoryListEntryView[]>(() =>
    isLive ? [] : createDemoMemories().filter((m) => extractTrialPreferenceFromMemory(m) !== null),
  );
  const [generatingSamples, setGeneratingSamples] = useState(false);
  const [promotingKey, setPromotingKey] = useState<string | null>(null);

  const [tensionQuery, setTensionQuery] = useState("");
  const [spaceTensions, setSpaceTensions] = useState<readonly TensionCard[]>(() =>
    isLive ? [] : createDemoTensions(activeSpaceId ?? "sp_travel_kyoto"),
  );
  const [analogyHits, setAnalogyHits] = useState<readonly TensionHitView[] | null>(null);
  const [searchingTensions, setSearchingTensions] = useState(false);

  const [reflectionKind, setReflectionKind] = useState<ReflectionWindowKind>("weekly");
  const [reflection, setReflection] = useState<ReflectionDigest | null>(() =>
    isLive ? null : createDemoReflection(activeSpaceId),
  );
  const [loadingGrowth, setLoadingGrowth] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [tensionsError, setTensionsError] = useState<string | null>(null);

  const loadGrowthData = useCallback(async () => {
    if (!isLive) {
      setTrialMemories(createDemoMemories().filter((m) => extractTrialPreferenceFromMemory(m) !== null));
      setSpaceTensions(createDemoTensions(activeSpaceId ?? "sp_travel_kyoto"));
      setReflection(createDemoReflection(activeSpaceId));
      setTensionsError(null);
      setErrorMsg(null);
      return;
    }
    setLoadingGrowth(true);
    setErrorMsg(null);
    setTensionsError(null);
    try {
      const [memRes, refRes, tensionSettled] = await Promise.all([
        w3a.listMemories({ spaceId: activeSpaceId ?? undefined, allowCrossSpace: !activeSpaceId, limit: 50 }),
        w3a.getReflectionDigest({ spaceId: activeSpaceId ?? undefined, windowKind: reflectionKind }),
        activeSpaceId
          ? w3a.listSpaceTensions(activeSpaceId).then(
              (value) => ({ ok: true as const, value }),
              (reason: unknown) => ({ ok: false as const, reason }),
            )
          : Promise.resolve({ ok: true as const, value: { cards: [] as readonly TensionCard[] } }),
      ]);
      setTrialMemories(memRes.entries.filter((m) => extractTrialPreferenceFromMemory(m) !== null));
      setReflection(refRes.digest);
      if (tensionSettled.ok) {
        setSpaceTensions(tensionSettled.value.cards);
      } else {
        setSpaceTensions([]);
        setTensionsError(describeDaemonError(tensionSettled.reason, "加载当前空间跨领域联想卡片失败"));
      }
    } catch (err) {
      setErrorMsg(describeDaemonError(err, "加载认知成长与复盘数据失败"));
    } finally {
      setLoadingGrowth(false);
    }
  }, [activeSpaceId, isLive, reflectionKind, w3a]);

  useEffect(() => {
    void loadGrowthData();
  }, [loadGrowthData]);

  const handleGenerateSamples = async () => {
    if (!isLive) {
      setSampleSet(createDemoPreferenceSampleSet(activeSpaceId ?? "sp_travel_kyoto"));
      onNotify("已生成单维偏好对比小样，选定后可试跑或一键晋升为长期偏好。");
      return;
    }
    if (!activeSpaceId) {
      onNotify("请先选择一个空间后再生成偏好对比小样。");
      return;
    }
    setGeneratingSamples(true);
    setErrorMsg(null);
    try {
      const res = await w3a.createPreferenceSamples(activeSpaceId, {
        dimension: selectedDim,
        promptContext: sampleTopic.trim() || "日常协作汇报与整理",
        sampleCount: 2,
        locale: "zh",
      });
      setSampleSet(res.sampleSet);
      onNotify("已生成单维对比小样，先挑选更顺手的一版。");
    } catch (err) {
      const msg = describeDaemonError(err, "生成偏好对比小样失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setGeneratingSamples(false);
    }
  };

  const handleChooseSample = async (chosenSampleId: string) => {
    if (!sampleSet) return;
    if (!isLive) {
      const sample = sampleSet.samples.find((s) => s.id === chosenSampleId);
      if (sample) {
        setTrialMemories((prev) => [
          {
            id: `mem_trial_${Date.now()}`,
            compartmentId: sampleSet.compartmentId,
            scope: "space",
            spaceId: sampleSet.spaceId,
            layer: "L1",
            title: `偏好试跑：${PREFERENCE_DIMENSION_LABELS[sample.dimension]} · ${PREFERENCE_LEVEL_LABELS[sample.level] ?? sample.level}`,
            content: sample.dimensionSummary,
            validFromMs: Date.now(),
            validToMs: null,
            recordedAtMs: Date.now(),
            supersededAtMs: null,
            provenance: "stated",
            worldScope: "real",
            evidenceQuote: `对比小样选择：${sample.label}`,
            confidence: 0.9,
            pinned: false,
            decayScore: 1,
            lifecycleState: "active",
            archivedAtMs: null,
            tags: ["preference:trial", `dimension:${sample.dimension}`, `level:${sample.level}`, "trial:count:1"],
          },
          ...prev,
        ]);
      }
      onNotify("已记录为试跑小样，可随时一键采纳晋升为长期偏好。");
      return;
    }
    if (!activeSpaceId) return;
    setErrorMsg(null);
    try {
      await w3a.choosePreferenceSample(activeSpaceId, {
        sampleSetId: sampleSet.id,
        chosenSampleId,
        promotionMode: "trial",
      });
      await loadGrowthData();
      onNotify("已记为试跑偏好，确认顺手后可点击「采纳晋升」固定为长期习惯。");
    } catch (err) {
      const msg = describeDaemonError(err, "记录偏好小样选择失败");
      setErrorMsg(msg);
      onNotify(msg);
    }
  };

  const handlePromotePreference = async (
    dimension: PreferenceDimension,
    level: string,
    key: string,
    remark?: string,
  ) => {
    setPromotingKey(key);
    setErrorMsg(null);
    if (!isLive) {
      setTrialMemories((prev) =>
        prev.filter((m) => {
          const parsed = extractTrialPreferenceFromMemory(m);
          return !(parsed && parsed.dimension === dimension && parsed.level === level);
        }),
      );
      setPromotingKey(null);
      onNotify(`已将「${PREFERENCE_DIMENSION_LABELS[dimension]} · ${PREFERENCE_LEVEL_LABELS[level] ?? level}」晋升为长期偏好。`);
      return;
    }
    if (!activeSpaceId) {
      setPromotingKey(null);
      return;
    }
    try {
      const res = await w3a.promotePreferenceSample(activeSpaceId, {
        dimension,
        level,
        explicitPermanentConfirm: true,
        ...(remark ? { userRemark: remark } : {}),
      });
      await loadGrowthData();
      onNotify(
        res.promoted
          ? `已采纳并晋升为长期偏好（${PREFERENCE_DIMENSION_LABELS[dimension]}：${PREFERENCE_LEVEL_LABELS[level] ?? level}）。`
          : "已记录一次偏好复现。",
      );
    } catch (err) {
      const msg = describeDaemonError(err, "晋升偏好小样失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setPromotingKey(null);
    }
  };

  const handleRetrieveTensions = async () => {
    const text = tensionQuery.trim();
    if (!text) {
      setAnalogyHits(null);
      return;
    }
    if (!isLive) {
      setAnalogyHits(
        createDemoTensions(activeSpaceId ?? "sp_travel_kyoto").map((card) => ({
          card,
          score: 0.86,
          sharedKeywords: ["成本", "隐性损耗"],
          crossSpace: true,
          sourceDisclosed: false,
        })),
      );
      return;
    }
    setSearchingTensions(true);
    setErrorMsg(null);
    try {
      const res = await w3a.retrieveTensions({
        text,
        spaceId: activeSpaceId ?? undefined,
        crossSpace: true,
        discloseSourceAnchors: false,
        limit: 5,
      });
      setAnalogyHits(res.hits);
    } catch (err) {
      setErrorMsg(describeDaemonError(err, "跨领域结构联想查询失败"));
    } finally {
      setSearchingTensions(false);
    }
  };

  return (
    <div className="w3a-stack" data-cognition-growth-section="">
      {errorMsg ? (
        <div className="w3a-banner w3a-banner-danger" role="alert">
          <div className="w3a-banner-left">
            <Icon name="alert-circle" size="xs" />
            <span>{errorMsg}</span>
          </div>
          <Button size="sm" variant="ghost" onClick={() => setErrorMsg(null)}>
            关闭
          </Button>
        </div>
      ) : null}

      {/* 1. Preference Trial Samples & One-Click Promote */}
      <section className="wb-section-card" aria-label="偏好小样与晋升" data-preference-samples-panel="">
        <div className="w3a-row">
          <div>
            <h2 className="w3a-card-title">单维偏好小样与采纳晋升</h2>
            <p className="w3a-card-sub">先在局部对话试跑你的表达偏好，确认顺手后再一键晋升为长期习惯。</p>
          </div>
          <SegmentedControl
            size="sm"
            variant="floating"
            value={selectedDim}
            onValueChange={(v) => {
              if (v === "density" || v === "directness" || v === "tone" || v === "structure") setSelectedDim(v);
            }}
            aria-label="选择偏好校准维度"
          >
            <SegmentedControl.Item value="density">详略</SegmentedControl.Item>
            <SegmentedControl.Item value="directness">直接度</SegmentedControl.Item>
            <SegmentedControl.Item value="tone">语气</SegmentedControl.Item>
            <SegmentedControl.Item value="structure">结构</SegmentedControl.Item>
          </SegmentedControl>
        </div>

        <div className="w3a-inline-form">
          <div className="w3a-inline-form-grow">
            <Input
              size="sm"
              value={sampleTopic}
              onValueChange={setSampleTopic}
              placeholder="输入你想校准的场景，例如：周报总结、比价分析…"
              aria-label="偏好对比场景"
            />
          </div>
          <Button
            size="sm"
            variant="secondary"
            loading={generatingSamples}
            data-generate-pref-samples=""
            onClick={() => void handleGenerateSamples()}
          >
            生成对比小样
          </Button>
        </div>

        {sampleSet ? (
          <div className="w3a-grid-2">
            {sampleSet.samples.map((smp) => (
              <article key={smp.id} className="w3a-timeline-item" data-pref-sample-card={smp.id}>
                <div className="w3a-row">
                  <span className="wb-surface-title">{smp.label}</span>
                  <Badge variant="outline">{PREFERENCE_LEVEL_LABELS[smp.level] ?? smp.level}</Badge>
                </div>
                <p className="w3a-body-text">{smp.text}</p>
                <span className="w3a-muted">{smp.dimensionSummary}</span>
                <div className="w3a-page-actions">
                  <Button size="sm" variant="secondary" onClick={() => void handleChooseSample(smp.id)}>
                    选为试跑
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    loading={promotingKey === `smp_${smp.id}`}
                    data-promote-sample-btn={smp.id}
                    onClick={() => void handlePromotePreference(smp.dimension, smp.level, `smp_${smp.id}`)}
                  >
                    一键采纳晋升
                  </Button>
                </div>
              </article>
            ))}
          </div>
        ) : null}

        {trialMemories.length > 0 ? (
          <div className="w3a-stack-sm">
            <span className="wb-ctx-sec-head">待晋升的试跑偏好（{trialMemories.length}）</span>
            {trialMemories.map((mem) => {
              const info = extractTrialPreferenceFromMemory(mem);
              if (!info) return null;
              return (
                <div key={mem.id} className="w3a-version-row" data-trial-pref-row={mem.id}>
                  <div className="w3a-stack-sm" style={{ flex: 1 }}>
                    <span className="wb-surface-title">{mem.title}</span>
                    <span className="w3a-muted">{mem.content}</span>
                  </div>
                  <Button
                    size="sm"
                    variant="primary"
                    loading={promotingKey === mem.id}
                    data-promote-trial-btn={mem.id}
                    onClick={() => void handlePromotePreference(info.dimension, info.level, mem.id)}
                  >
                    采纳为长期偏好
                  </Button>
                </div>
              );
            })}
          </div>
        ) : null}
      </section>

      {/* 2. Cross-Domain Structural Analogies */}
      <section className="wb-section-card" aria-label="跨领域结构联想" data-tensions-panel="">
        <div>
          <h2 className="w3a-card-title">跨领域结构联想</h2>
          <p className="w3a-card-sub">剥离私人细节后提取结构性经验，在保证空间隐私隔离的前提下为你提供跨场景参考。</p>
        </div>

        {tensionsError ? (
          <div className="w3a-banner w3a-banner-danger" role="alert" data-tensions-error="">
            <div className="w3a-banner-left">
              <Icon name="alert-circle" size="xs" />
              <span>{tensionsError}</span>
            </div>
            <Button size="sm" variant="ghost" onClick={() => void loadGrowthData()}>
              重试
            </Button>
          </div>
        ) : null}

        <div className="w3a-inline-form">
          <div className="w3a-inline-form-grow">
            <Input
              size="sm"
              value={tensionQuery}
              onValueChange={setTensionQuery}
              placeholder="描述当前遇到的权衡难题，检索其他空间的抽象经验…"
              aria-label="跨领域结构联想查询"
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void handleRetrieveTensions();
                }
              }}
            />
          </div>
          <Button size="sm" variant="secondary" loading={searchingTensions} onClick={() => void handleRetrieveTensions()}>
            检索联想
          </Button>
        </div>

        {analogyHits !== null ? (
          analogyHits.length === 0 ? (
            <div className="w3a-empty-box">暂无高置信度的跨领域联想，Silan 保持静默不强行拼凑。</div>
          ) : (
            <div className="w3a-stack-sm">
              {analogyHits.map((hit, idx) => (
                <article key={`${hit.card.id}_${idx}`} className="w3a-timeline-item">
                  <div className="w3a-row">
                    <Badge variant="soft" tone="neutral">
                      {formatTensionPredicateLabel(hit.card.predicate)}
                    </Badge>
                    <span className="w3a-muted">
                      {hit.crossSpace && !hit.sourceDisclosed ? "跨空间来源已脱敏保护" : "本空间记录"}
                    </span>
                  </div>
                  <p className="w3a-body-text">{hit.card.deNounedSkeleton}</p>
                </article>
              ))}
            </div>
          )
        ) : spaceTensions.length === 0 ? (
          <div className="w3a-empty-box">当前空间尚未沉淀结构性权衡卡片。</div>
        ) : (
          <div className="w3a-stack-sm">
            {spaceTensions.map((card) => (
              <article key={card.id} className="w3a-timeline-item">
                <div className="w3a-row">
                  <span className="wb-surface-title">{card.anchor}</span>
                  <Badge variant="outline">{formatTensionPredicateLabel(card.predicate)}</Badge>
                </div>
                <p className="w3a-body-text">{card.deNounedSkeleton}</p>
                <span className="w3a-muted">依据：{card.evidenceQuote}</span>
              </article>
            ))}
          </div>
        )}
      </section>

      {/* 3. Periodic Reflection Digest */}
      <section className="wb-section-card" aria-label="周期复盘" data-reflection-panel="">
        <div className="w3a-row">
          <div>
            <h2 className="w3a-card-title">周期复盘</h2>
            <p className="w3a-card-sub">回看关键判断的前提验证情况与承诺履约节奏。</p>
          </div>
          <SegmentedControl
            size="sm"
            variant="floating"
            value={reflectionKind}
            onValueChange={(v) => {
              if (v === "weekly" || v === "project") setReflectionKind(v);
            }}
            aria-label="复盘周期"
          >
            <SegmentedControl.Item value="weekly">本周复盘</SegmentedControl.Item>
            <SegmentedControl.Item value="project">阶段复盘</SegmentedControl.Item>
          </SegmentedControl>
        </div>

        {loadingGrowth ? (
          <div className="w3a-empty-box">正在汇总周期复盘…</div>
        ) : !reflection ? (
          <div className="w3a-empty-box">当前周期暂无复盘数据。</div>
        ) : (
          <div className="w3a-stack">
            <div className="w3a-grid-3">
              <div className="w3a-metric-box">
                <span className="w3a-metric-label">关键判断与前提验证</span>
                <span className="w3a-metric-val">
                  {Math.round(reflection.deliberations.validationRatio * 100)}%
                </span>
                <span className="w3a-muted">
                  共 {reflection.deliberations.total} 项判断 · 修订 {reflection.deliberations.flipped} 项
                </span>
              </div>
              <div className="w3a-metric-box">
                <span className="w3a-metric-label">承诺跟进履约率</span>
                <span className="w3a-metric-val">
                  {Math.round(reflection.commitments.fulfillmentRate * 100)}%
                </span>
                <span className="w3a-muted">
                  已完成 {reflection.commitments.fulfilled} / {reflection.commitments.total} · 超期 {reflection.commitments.overdue}
                </span>
              </div>
              <div className="w3a-metric-box">
                <span className="w3a-metric-label">反复出现的权衡模式</span>
                <span className="w3a-metric-val">{reflection.recurringTensions.length}</span>
                <span className="w3a-muted">跨周期结构复盘</span>
              </div>
            </div>

            {reflection.summaryLines.length > 0 ? (
              <div className="w3a-stack-sm">
                {reflection.summaryLines.map((line, i) => (
                  <p key={i} className="w3a-body-text">
                    · {line}
                  </p>
                ))}
              </div>
            ) : null}
          </div>
        )}
      </section>
    </div>
  );
}
