import { useCallback, useEffect, useState } from "react";
import { Badge, Button, Icon, Input, SegmentedControl } from "@silan/ui";
import {
  Frame,
  FrameDescription,
  FrameHeader,
  FramePanel,
  FrameTitle,
  SettingsRow,
} from "@silan/ui/components";
import type { SilanW3aClient } from "../../transport/w3a-client.ts";
import type { SilanW5W6Client } from "../../transport/w5w6-client.ts";
import { describeDaemonError } from "../../transport/live-actions.ts";
import type {
  MemoryListEntryView,
  PreferenceDimension,
  PreferenceSampleSet,
  ReflectionDigest,
  ReflectionWindowKind,
} from "../../transport/w3a-types.ts";
import type { PreferenceCalibrationResponseView } from "../../transport/w5w6-types.ts";
import {
  createDemoMemories,
  createDemoPreferenceSampleSet,
  createDemoReflection,
  extractTrialPreferenceFromMemory,
  PREFERENCE_DIMENSION_LABELS,
  PREFERENCE_LEVEL_LABELS,
} from "./wiki-memory-helpers.ts";

export interface CognitionGrowthSectionProps {
  isLive: boolean;
  w3a: SilanW3aClient;
  w5w6?: SilanW5W6Client;
  activeSpaceId: string | null;
  onNotify: (message: string) => void;
}

export function CognitionGrowthSection({
  isLive,
  w3a,
  w5w6,
  activeSpaceId,
  onNotify,
}: CognitionGrowthSectionProps) {
  const [selectedDim, setSelectedDim] = useState<PreferenceDimension>("density");
  const [sampleTopic, setSampleTopic] = useState("日常协作总结与汇报");
  const [sampleSet, setSampleSet] = useState<PreferenceSampleSet | null>(() =>
    isLive ? null : createDemoPreferenceSampleSet(activeSpaceId ?? "sp_travel_kyoto"),
  );
  const [calibrationPair, setCalibrationPair] = useState<PreferenceCalibrationResponseView | null>(
    null,
  );
  const [trialMemories, setTrialMemories] = useState<readonly MemoryListEntryView[]>(() =>
    isLive ? [] : createDemoMemories().filter((m) => extractTrialPreferenceFromMemory(m) !== null),
  );
  const [generatingSamples, setGeneratingSamples] = useState(false);
  const [promotingKey, setPromotingKey] = useState<string | null>(null);
  const [reflectionKind, setReflectionKind] = useState<ReflectionWindowKind>("weekly");
  const [reflection, setReflection] = useState<ReflectionDigest | null>(() =>
    isLive ? null : createDemoReflection(activeSpaceId),
  );
  const [loadingGrowth, setLoadingGrowth] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadGrowthData = useCallback(async () => {
    if (!isLive) {
      setTrialMemories(
        createDemoMemories().filter((m) => extractTrialPreferenceFromMemory(m) !== null),
      );
      setReflection(createDemoReflection(activeSpaceId));
      setErrorMsg(null);
      return;
    }
    setLoadingGrowth(true);
    setErrorMsg(null);
    try {
      const [memRes, refRes] = await Promise.all([
        w3a.listMemories({
          spaceId: activeSpaceId ?? undefined,
          allowCrossSpace: !activeSpaceId,
          limit: 50,
        }),
        w3a.getReflectionDigest({
          spaceId: activeSpaceId ?? undefined,
          windowKind: reflectionKind,
        }),
      ]);
      setTrialMemories(memRes.entries.filter((m) => extractTrialPreferenceFromMemory(m) !== null));
      setReflection(refRes.digest);
    } catch (err) {
      setErrorMsg(describeDaemonError(err, "加载偏好与复盘数据失败"));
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
      setCalibrationPair(null);
      onNotify("已生成 2 选 1 偏好对比小样，选定后可试跑或一键晋升。");
      return;
    }
    if (!activeSpaceId) {
      onNotify("请先选择一个空间后再生成偏好对比小样。");
      return;
    }
    setGeneratingSamples(true);
    setErrorMsg(null);
    try {
      if (w5w6) {
        const cal = await w5w6.generatePreferenceCalibration(activeSpaceId, {
          dimension: selectedDim,
          topic: sampleTopic.trim() || "日常协作汇报与整理",
          locale: "zh",
        });
        setCalibrationPair(cal);
        setSampleSet(null);
        onNotify("已生成 2 选 1 偏好小样，点选更合手的一版即可校准。");
        return;
      }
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

  const handleChooseCalibration = async (chosenId: string) => {
    if (!calibrationPair || !activeSpaceId || !w5w6) return;
    setErrorMsg(null);
    try {
      await w5w6.choosePreferenceCalibration(activeSpaceId, {
        sampleSetId: calibrationPair.sampleSet.id,
        chosenSampleId: chosenId,
      });
      setCalibrationPair(null);
      await loadGrowthData();
      onNotify("已记录你的 2 选 1 偏好校准选择。");
    } catch (err) {
      const msg = describeDaemonError(err, "提交 2 选 1 偏好校准失败");
      setErrorMsg(msg);
      onNotify(msg);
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
            tags: [
              "preference:trial",
              `dimension:${sample.dimension}`,
              `level:${sample.level}`,
              "trial:count:1",
            ],
          },
          ...prev,
        ]);
      }
      onNotify("已记录为试跑小样，可随时一键采纳晋升或驳回。");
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
      onNotify(
        `已将「${PREFERENCE_DIMENSION_LABELS[dimension]} · ${PREFERENCE_LEVEL_LABELS[level] ?? level}」晋升为长期偏好。`,
      );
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

  const handleRejectTrial = async (mem: MemoryListEntryView) => {
    if (!isLive) {
      setTrialMemories((prev) => prev.filter((item) => item.id !== mem.id));
      onNotify(`已驳回试跑偏好「${mem.title}」。`);
      return;
    }
    try {
      await w3a.deleteMemoryPermanently(mem.id);
      setTrialMemories((prev) => prev.filter((item) => item.id !== mem.id));
      onNotify(`已驳回并移除试跑偏好「${mem.title}」。`);
    } catch (err) {
      const msg = describeDaemonError(err, "驳回试跑偏好失败");
      setErrorMsg(msg);
      onNotify(msg);
    }
  };

  return (
    <div data-cognition-growth-section="" className="flex flex-col gap-5">
      {errorMsg ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-xl border border-danger-border bg-danger-bg px-4 py-2.5 text-xs text-danger-text"
        >
          <div className="flex items-center gap-2">
            <Icon name="alert-circle" size="xs" />
            <span>{errorMsg}</span>
          </div>
          <Button size="sm" variant="ghost" onClick={() => setErrorMsg(null)}>
            关闭
          </Button>
        </div>
      ) : null}

      {/* BE-W6 F-01.09 2-Option Preference Calibration & Trial Promotion */}
      <Frame data-preference-samples-panel="">
        <FrameHeader className="flex-row flex-wrap items-center justify-between gap-2">
          <div>
            <FrameTitle>偏好校准（2 选 1 小样）与试跑晋升</FrameTitle>
            <FrameDescription>
              每次只对比一个表达维度，选顺手后先试跑再由你决定晋升或驳回。
            </FrameDescription>
          </div>
          <SegmentedControl
            size="sm"
            value={selectedDim}
            onValueChange={(v) => {
              if (v === "density" || v === "directness" || v === "tone" || v === "structure") {
                setSelectedDim(v);
              }
            }}
            aria-label="选择偏好校准维度"
          >
            <SegmentedControl.Item value="density">详略</SegmentedControl.Item>
            <SegmentedControl.Item value="directness">直接度</SegmentedControl.Item>
            <SegmentedControl.Item value="tone">语气</SegmentedControl.Item>
            <SegmentedControl.Item value="structure">结构</SegmentedControl.Item>
          </SegmentedControl>
        </FrameHeader>

        <FramePanel className="flex flex-col gap-4 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-[220px] flex-1">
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
              生成 2 选 1 小样
            </Button>
          </div>

          {calibrationPair ? (
            <div className="grid gap-3 sm:grid-cols-2" data-pref-calibration-pair="">
              {calibrationPair.sampleSet.samples.map((opt) => (
                <article
                  key={opt.id}
                  data-pref-calibration-option={opt.id}
                  className="flex flex-col justify-between gap-2.5 rounded-xl border border-border-hairline bg-muted/35 p-4"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium text-foreground">{opt.label}</span>
                    <Badge variant="outline">
                      {PREFERENCE_LEVEL_LABELS[opt.level] ?? opt.level}
                    </Badge>
                  </div>
                  <p className="m-0 text-xs leading-relaxed text-foreground/90">{opt.text}</p>
                  <Button
                    size="sm"
                    variant="primary"
                    className="self-start"
                    onClick={() => void handleChooseCalibration(opt.id)}
                  >
                    更喜欢这一版
                  </Button>
                </article>
              ))}
            </div>
          ) : sampleSet ? (
            <div className="grid gap-3 sm:grid-cols-2">
              {sampleSet.samples.map((smp) => (
                <article
                  key={smp.id}
                  data-pref-sample-card={smp.id}
                  className="flex flex-col justify-between gap-2.5 rounded-xl border border-border-hairline bg-muted/35 p-4"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium text-foreground">{smp.label}</span>
                    <Badge variant="outline">
                      {PREFERENCE_LEVEL_LABELS[smp.level] ?? smp.level}
                    </Badge>
                  </div>
                  <p className="m-0 text-xs leading-relaxed text-foreground/90">{smp.text}</p>
                  <span className="text-[11px] text-muted-foreground">{smp.dimensionSummary}</span>
                  <div className="flex items-center gap-2 pt-1">
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => void handleChooseSample(smp.id)}
                    >
                      选为试跑
                    </Button>
                    <Button
                      size="sm"
                      variant="primary"
                      loading={promotingKey === `smp_${smp.id}`}
                      data-promote-sample-btn={smp.id}
                      onClick={() =>
                        void handlePromotePreference(smp.dimension, smp.level, `smp_${smp.id}`)
                      }
                    >
                      一键采纳晋升
                    </Button>
                  </div>
                </article>
              ))}
            </div>
          ) : null}

          {trialMemories.length > 0 ? (
            <div className="flex flex-col divide-y divide-border-hairline rounded-xl border border-border-hairline bg-card">
              <div className="px-4 py-2 text-[11px] font-medium text-muted-foreground">
                待决策的试跑偏好（{trialMemories.length}）
              </div>
              {trialMemories.map((mem) => {
                const info = extractTrialPreferenceFromMemory(mem);
                if (!info) return null;
                return (
                  <div key={mem.id} data-trial-pref-row={mem.id} className="px-4">
                    <SettingsRow
                      title={mem.title}
                      description={mem.content}
                      control={
                        <div className="flex shrink-0 items-center gap-1.5">
                          <Button
                            size="sm"
                            variant="ghost"
                            data-reject-trial-btn={mem.id}
                            onClick={() => void handleRejectTrial(mem)}
                          >
                            驳回
                          </Button>
                          <Button
                            size="sm"
                            variant="primary"
                            loading={promotingKey === mem.id}
                            data-promote-trial-btn={mem.id}
                            onClick={() =>
                              void handlePromotePreference(info.dimension, info.level, mem.id)
                            }
                          >
                            采纳为长期偏好
                          </Button>
                        </div>
                      }
                    />
                  </div>
                );
              })}
            </div>
          ) : null}
        </FramePanel>
      </Frame>

      {/* Compact Periodic Reflection Digest */}
      <Frame data-reflection-panel="">
        <FrameHeader className="flex-row flex-wrap items-center justify-between gap-2">
          <div>
            <FrameTitle>认知复盘节奏</FrameTitle>
            <FrameDescription>回看关键判断的前提验证情况与承诺履约率。</FrameDescription>
          </div>
          <SegmentedControl
            size="sm"
            value={reflectionKind}
            onValueChange={(v) => {
              if (v === "weekly" || v === "project") setReflectionKind(v);
            }}
            aria-label="复盘周期"
          >
            <SegmentedControl.Item value="weekly">本周</SegmentedControl.Item>
            <SegmentedControl.Item value="project">阶段</SegmentedControl.Item>
          </SegmentedControl>
        </FrameHeader>
        <FramePanel className="p-4">
          {loadingGrowth ? (
            <p className="m-0 text-xs text-muted-foreground">正在汇总周期复盘…</p>
          ) : !reflection ? (
            <p className="m-0 text-xs text-muted-foreground">当前周期暂无复盘数据。</p>
          ) : (
            <div className="flex flex-col gap-3">
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="rounded-xl border border-border-hairline bg-muted/35 p-3">
                  <div className="text-[11px] text-muted-foreground">前提验证通过率</div>
                  <div className="mt-1 text-xl font-semibold text-foreground tabular-nums">
                    {Math.round(reflection.deliberations.validationRatio * 100)}%
                  </div>
                  <div className="mt-0.5 text-[11px] text-muted-foreground">
                    共 {reflection.deliberations.total} 项 · 修订 {reflection.deliberations.flipped} 项
                  </div>
                </div>
                <div className="rounded-xl border border-border-hairline bg-muted/35 p-3">
                  <div className="text-[11px] text-muted-foreground">承诺履约率</div>
                  <div className="mt-1 text-xl font-semibold text-foreground tabular-nums">
                    {Math.round(reflection.commitments.fulfillmentRate * 100)}%
                  </div>
                  <div className="mt-0.5 text-[11px] text-muted-foreground">
                    完成 {reflection.commitments.fulfilled} / {reflection.commitments.total} · 超期{" "}
                    {reflection.commitments.overdue}
                  </div>
                </div>
                <div className="rounded-xl border border-border-hairline bg-muted/35 p-3">
                  <div className="text-[11px] text-muted-foreground">反复出现的权衡模式</div>
                  <div className="mt-1 text-xl font-semibold text-foreground tabular-nums">
                    {reflection.recurringTensions.length}
                  </div>
                  <div className="mt-0.5 text-[11px] text-muted-foreground">跨周期结构记录</div>
                </div>
              </div>
              {reflection.summaryLines.length > 0 ? (
                <div className="flex flex-col gap-1 text-xs leading-relaxed text-muted-foreground">
                  {reflection.summaryLines.map((line, i) => (
                    <p key={i} className="m-0">
                      · {line}
                    </p>
                  ))}
                </div>
              ) : null}
            </div>
          )}
        </FramePanel>
      </Frame>
    </div>
  );
}
