import {
  ApprovalCard,
  HonestReceipt,
  LiveActivityBar,
  MessageTurn,
  PromptBar,
  type AiSourceIconSpec,
  type ApprovalDecisionState,
  type ApprovalTermOverridePreset,
  type ApprovalTimeHorizon,
  type LiveActivityStepItem,
} from "@silan/ui/ai";
import {
  Badge,
  Button,
  Icon,
  IconButton,
  ListRow,
  Menu,
  SegmentedControl,
  StatusDot,
  Textarea,
} from "@silan/ui/components";
import { cx } from "@silan/ui/foundation";
import {
  AuthorizedDeviceListPanel,
  AwayReturnPyramidBridge,
  C3RevokeConfirmationCard,
  DelegationControlPattern,
  DockableLiveActivityShell,
  FourControlsBoundaryBar,
  IrreversibleForgetDialog,
  MultiEntryDecisionSyncGroup,
  NoteCoAuthorHeader,
  ObserverDetachedBanner,
  ReceiptToArtifactBridge,
  RelayTakeoverNoticeCard,
  RemoteExecutionAttributionBar,
  StandbyOfflineQueueCard,
  ThreeWayConflictPanel,
  type AuthorizedDeviceItem,
  type DelegationLifecycleStage,
  type DockableLiveActivityMode,
  type NoteCoAuthorSyncState,
  type NoteCoAuthorTab,
  type ObserverConnectionState,
  type RevokedDeviceReceipt,
  type SharedFiberDecisionView,
  type StandbyQueuedItem,
  type ThreeWayConflictBlockItem,
  type ThreeWayConflictResolutionState,
} from "@silan/ui/patterns";
import { useRef, useState } from "react";
import styles from "./PatternsLab.module.css";

export type SourceIconPreviewMode = "cached" | "silent";

const STAGE_CONFIG: Readonly<
  Record<
    DelegationLifecycleStage,
    {
      horizon: ApprovalTimeHorizon;
      proposedPreset: ApprovalTermOverridePreset;
      question: string;
      details: string;
      tierMeta: string;
    }
  >
> = {
  once_this_turn: {
    horizon: { kind: "once_this_turn", scopeLabel: "花店进货单", targetCount: 2 },
    proposedPreset: "once_this_turn",
    question: "允许本次修改「花店进货单」中的 2 份报价？",
    details: "范围：仅本次修改「花店进货单」内 2 份报价单 · 完成后权限自动失效，绝不静默升级长期权限。",
    tierMeta: "仅限本次",
  },
  finite: {
    horizon: { kind: "finite" },
    proposedPreset: "7d",
    question: "允许 Silan 直接整理「花店进货单」目录？",
    details: "范围：本地目录「花店进货单」读写与核价更新 · 不含对外发送或付款 · 到期自动恢复逐次确认。",
    tierMeta: "有限期 · 7 天",
  },
  until_revoked: {
    horizon: { kind: "until_revoked" },
    proposedPreset: "until_revoked",
    question: "允许 Silan 持续整理「花店进货单」目录？",
    details: "范围：本地目录「花店进货单」持续整理与核价更新 · 不含对外发送或付款 · 可随时撤销。",
    tierMeta: "持续有效",
  },
};

const INITIAL_DEVICES: readonly AuthorizedDeviceItem[] = [
  {
    deviceId: "lab-mac",
    name: "MacBook Air",
    kind: "laptop",
    isCurrentDevice: true,
    presence: "online",
    statusDetail: "在线 · 当前主工作设备",
  },
  {
    deviceId: "lab-imac",
    name: "家用电脑（客厅台式机）",
    kind: "desktop",
    isCurrentDevice: false,
    presence: "busy",
    statusDetail: "在线 · 正在处理相册整理 · 刚刚活跃",
  },
  {
    deviceId: "lab-iphone",
    name: "iPhone 17 Pro",
    kind: "phone",
    isCurrentDevice: false,
    presence: "offline",
    statusDetail: "上次连接 18 分钟前 · 可远程查看与确认",
  },
];

const INITIAL_CONFLICT: ThreeWayConflictBlockItem = {
  blockId: "blk-lab-delivery",
  conflictKind: "human_protected",
  humanVersion: {
    text: "本周玫瑰与洋桔梗改为周一早间送达，到货后先按实际枝数复核损耗再结算。",
    savedAtLabel: "14:21 保存",
    highlightRange: [8, 16],
  },
  agentProposal: {
    text: "本周玫瑰与洋桔梗改为周五午后送达，按装箱清单统一入库结算。",
    baseRevision: 4,
    highlightRange: [8, 16],
  },
  resolutionState: "unresolved",
};

export function PatternsLab({
  sourceIconMode,
  canDockRight = true,
  onSourceIconModeChange,
}: {
  sourceIconMode: SourceIconPreviewMode;
  /** Upper layout shell passes false below 1024px (CSS also hides strip + right pane below 1024px). */
  canDockRight?: boolean;
  onSourceIconModeChange: (mode: SourceIconPreviewMode) => void;
}) {
  const noteIcon: AiSourceIconSpec | null =
    sourceIconMode === "cached"
      ? { kind: "file_type", label: "动态笔记", iconNode: <Icon name="file-text" size="xs" /> }
      : null;

  // Pattern 1 state
  const [p1Opened, setP1Opened] = useState(false);
  const [p1Tab, setP1Tab] = useState<NoteCoAuthorTab>("body");
  const [p1Rev, setP1Rev] = useState(5);
  const [p1Sync, setP1Sync] = useState<NoteCoAuthorSyncState>({
    kind: "manual_edit_unread",
    savedRevision: 5,
    savedAtLabel: "14:21",
  });
  const [p1Resolution, setP1Resolution] = useState<ThreeWayConflictResolutionState>("unresolved");
  const [p1MergeOpen, setP1MergeOpen] = useState(false);
  const [p1MergeText, setP1MergeText] = useState(
    "本周玫瑰与洋桔梗改为周一早间送达，到货后先按实际枝数复核损耗，再按装箱清单统一入库结算。",
  );

  // Pattern 2 state
  const [p2Stage, setP2Stage] = useState<DelegationLifecycleStage>("finite");
  const [p2Preset, setP2Preset] = useState<ApprovalTermOverridePreset>("7d");
  const [p2AppState, setP2AppState] = useState<ApprovalDecisionState>("pending");
  const [p2C3State, setP2C3State] = useState<ApprovalDecisionState>("pending");
  const [p2Feedback, setP2Feedback] = useState(
    "四分控制就绪：点击任一控制卡片，或打开不可逆「彻底遗忘」安全确认框（初始焦点强锁取消）。",
  );
  const [p2ForgetOpen, setP2ForgetOpen] = useState(false);
  const headerForgetTriggerRef = useRef<HTMLButtonElement | null>(null);
  const cardForgetTriggerRef = useRef<HTMLButtonElement | null>(null);
  const activeForgetTriggerRef = useRef<HTMLButtonElement | null>(null);

  // Pattern 3 state
  const [p3Conn, setP3Conn] = useState<ObserverConnectionState>("reconnecting");
  const [p3Decision, setP3Decision] = useState<SharedFiberDecisionView>({
    suspendedFiberId: "fiber-lab-sync-1",
    decisionState: "pending",
  });
  const [p3DockMode, setP3DockMode] = useState<DockableLiveActivityMode>("inline_expanded");
  const [p3Paused, setP3Paused] = useState(false);
  const [p3Prompt, setP3Prompt] = useState("");
  const [p3Urgent, setP3Urgent] = useState(false);

  // Pattern 4 state
  const [p4Stopped, setP4Stopped] = useState(false);
  const [p4Queue, setP4Queue] = useState<readonly StandbyQueuedItem[]>([
    {
      id: "lab-q1",
      summary: "整理「2026 家庭相册」并挑出旅行合影",
      queuedAtLabel: "14:22 暂存",
      canCancel: true,
    },
  ]);
  const [p4QueueSeq, setP4QueueSeq] = useState(2);
  const [p4TakeoverMode, setP4TakeoverMode] = useState<"replaced" | "readonly" | "reclaimed">("replaced");
  const [p4Devices, setP4Devices] = useState<readonly AuthorizedDeviceItem[]>(INITIAL_DEVICES);
  const [p4RevokedReceipt, setP4RevokedReceipt] = useState<RevokedDeviceReceipt | null>({
    deviceName: "旧工作电脑",
    stoppedRunningWork: true,
    localCopyDisclaimer: "（此前已存至该机的本地副本需在原机清理。）",
  });

  const stageMeta = STAGE_CONFIG[p2Stage];
  const liveSteps: readonly LiveActivityStepItem[] = [
    {
      id: "ls-1",
      state: "done",
      label: "读取「客厅预算表」当前版本并核对工期约定",
      sourceIcon: noteIcon,
    },
    { id: "ls-2", state: "active", label: "按你刚改的 28 ㎡ 重算地板与橱柜总价" },
    { id: "ls-3", state: "queued", label: "生成拆旧费用预留说明并回写动态笔记" },
  ];

  return (
    <div className={styles.labRoot} data-patterns-lab="" data-src-mode={sourceIconMode}>
      <div className={styles.labToolbar}>
        <div className={styles.labToolbarLeft}>
          <span className={styles.labToolbarTitle}>阶段 4 跨组件交互模式实验室</span>
          <Badge variant="outline">已锁定四项主方案</Badge>
          <Badge variant="plain" tone="neutral">
            零模型运行费用 · 零运维黑话
          </Badge>
        </div>
        <div className={styles.labToolbarCtrl}>
          <span className={styles.labToolbarLabel}>源图标</span>
          <SegmentedControl
            variant="recessed"
            size="sm"
            aria-label="切换源图标缓存态与静默空态"
            value={sourceIconMode}
            onValueChange={(next) => onSourceIconModeChange(next as SourceIconPreviewMode)}
          >
            <SegmentedControl.Item value="cached">缓存图标</SegmentedControl.Item>
            <SegmentedControl.Item value="silent">静默隐去</SegmentedControl.Item>
          </SegmentedControl>
        </div>
      </div>

      {/* ── Pattern 1: Co-Author Handover & 409 Three-Way Conflict ── */}
      <section className={styles.labSection} id="lab-pattern-1" aria-label="模式 1：共写交接与三方并发冲突">
        <div className={styles.labSectionHead}>
          <div>
            <h2 className={styles.labSectionTitle}>模式 1 · 回执直达原件与共写并发冲突</h2>
            <p className={styles.labSectionSub}>
              冷润文档纸面（零正文蓝竖线与归属色块）、手改未重读保护条、相邻可运行模块零降级与原位双栏并发冲突对照。
            </p>
          </div>
          <div className={styles.labRow}>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                const nextRev = p1Rev + 1;
                setP1Rev(nextRev);
                setP1Sync({ kind: "manual_edit_unread", savedRevision: nextRev, savedAtLabel: "刚刚" });
              }}
            >
              模拟手改保存
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setP1Rev(5);
                setP1Opened(false);
                setP1Tab("body");
                setP1Resolution("unresolved");
                setP1MergeOpen(false);
                setP1Sync({ kind: "manual_edit_unread", savedRevision: 5, savedAtLabel: "14:21" });
              }}
            >
              复位
            </Button>
          </div>
        </div>

        <div className={styles.labStack}>
          <ReceiptToArtifactBridge
            receiptSlot={
              <HonestReceipt
                receiptKind="rejected"
                statusTag="未发送"
                committedLine="已更新「花材进货核价单」并保留上期报价记录。"
                committedSourceIcon={noteIcon}
                remainingLine="供货商确认邮件留在草稿箱，等待你核对后再发。"
                replayForbidden={false}
                artifactAction={{ label: "打开原件", onOpen: () => setP1Opened(true) }}
              />
            }
            targetArtifact={{
              kind: "note",
              id: "lab-note-pricing",
              title: "花材进货核价单",
              revision: p1Rev,
              metaLabel: `动态笔记 · 第 ${p1Rev} 版 · 刚刚更新`,
              sourceIcon: noteIcon,
            }}
            isTargetCurrentlyOpen={p1Opened}
            onOpenTarget={() => setP1Opened(true)}
          />

          <NoteCoAuthorHeader
            title="花材进货核价单"
            revision={p1Rev}
            sourceIcon={noteIcon}
            activeTab={p1Tab}
            onTabChange={setP1Tab}
            syncState={p1Sync}
            onKeepWritingAlone={() => setP1Sync({ kind: "synced", updatedLabel: "你自行编辑中" })}
            onContinueWithLatest={() => setP1Sync({ kind: "synced", updatedLabel: `已真实读回第 ${p1Rev} 版` })}
            onJumpToConflict={() => setP1Tab("body")}
            overflowMenuSlot={
              <Menu.Root>
                <Menu.Trigger
                  render={
                    <IconButton size="sm" aria-label="更多笔记操作">
                      <Icon name="more-horizontal" size="xs" />
                    </IconButton>
                  }
                />
                <Menu.Portal>
                  <Menu.Content align="end">
                    <Menu.Item onSelect={() => setP1Resolution("unresolved")}>重新显示并发冲突</Menu.Item>
                    <Menu.Item onSelect={() => setP1Tab("history")}>查看修订历史</Menu.Item>
                  </Menu.Content>
                </Menu.Portal>
              </Menu.Root>
            }
          >
            {p1Tab === "body" ? (
              <div className={styles.labStackSm}>
                <p className={styles.pureProse}>
                  本周玫瑰与洋桔梗改为周一早间送达，到货后先按实际枝数复核损耗再结算；其余花材继续按周三常规排期备货。
                </p>

                <ThreeWayConflictPanel
                  baseRevision={4}
                  currentRevision={p1Rev}
                  preservedCleanBlockCount={3}
                  adjacentSurfaceIntact
                  adjacentSurfaceLabel="相邻核价计算器模块"
                  conflicts={[{ ...INITIAL_CONFLICT, resolutionState: p1Resolution }]}
                  onKeepHuman={() => {
                    setP1Resolution("kept_human");
                    setP1MergeOpen(false);
                  }}
                  onAcceptAgent={() => {
                    setP1Resolution("accepted_agent");
                    setP1MergeOpen(false);
                  }}
                  onOpenManualMerge={() => setP1MergeOpen((prev) => !prev)}
                  manualMergeSlot={
                    p1MergeOpen && p1Resolution === "unresolved" ? (
                      <div className={styles.labStackSm}>
                        <Textarea
                          aria-label="手动合并两版文字"
                          value={p1MergeText}
                          onValueChange={setP1MergeText}
                          rows={3}
                        />
                        <div className={styles.labRow}>
                          <Button size="sm" variant="ghost" onClick={() => setP1MergeOpen(false)}>
                            取消
                          </Button>
                          <Button
                            size="sm"
                            variant="primary"
                            onClick={() => {
                              setP1Resolution("merged_manually");
                              setP1MergeOpen(false);
                            }}
                          >
                            保存合并结果
                          </Button>
                        </div>
                      </div>
                    ) : undefined
                  }
                />

                <section className={styles.surfaceCard} aria-label="内嵌核价计算器模块">
                  <div className={styles.surfaceHead}>
                    <span className={styles.surfaceName}>
                      <Icon name="table-2" size="xs" />
                      <span>核价计算器</span>
                      <Badge variant="outline">离线可用</Badge>
                    </span>
                    <Badge variant="plain" tone="success" leading={<Icon name="shield-check" size="xs" />}>
                      相邻模块完整保留
                    </Badge>
                  </div>
                  <div className={styles.surfaceRows}>
                    <div className={styles.surfaceRow}>
                      <span>上期留存（5 月 18 日）· 12 扎 × ¥20</span>
                      <span className={styles.surfaceVal}>¥240.00</span>
                    </div>
                    <div className={styles.surfaceRow}>
                      <span>本期草稿（含运费 ¥15）· 12 扎 × ¥30 + ¥15</span>
                      <span className={styles.surfaceVal}>¥375.00</span>
                    </div>
                  </div>
                </section>
              </div>
            ) : p1Tab === "history" ? (
              <p className={styles.labSectionSub}>
                第 {p1Rev} 版（由你手动保存）· 第 4 版（Silan 整理并保留上期留存记录）
              </p>
            ) : (
              <p className={styles.labSectionSub}>
                所属空间：花店进货单 · 正文修改与并发裁决均保持相邻可运行模块 100% 零降级。
              </p>
            )}
          </NoteCoAuthorHeader>
        </div>
      </section>

      {/* ── Pattern 2: Delegation Lifecycle & Four Controls ── */}
      <section
        className={cx(styles.labSection, styles.labSectionSubtle)}
        id="lab-pattern-2"
        aria-label="模式 2：托付生命周期与四分控制联动"
      >
        <div className={styles.labSectionHead}>
          <div>
            <h2 className={styles.labSectionTitle}>模式 2 · 托付生命周期与四分控制联动</h2>
            <p className={styles.labSectionSub}>
              单焦点霁青蓝审批演进、对话内中性高对比撤权卡（琥珀眉标）、四分控制语义边界与安全焦点不可逆清理框。
            </p>
          </div>
          <Button
            ref={headerForgetTriggerRef}
            size="sm"
            variant="danger-ghost"
            leading={<Icon name="trash-2" size="xs" />}
            onClick={() => {
              activeForgetTriggerRef.current = headerForgetTriggerRef.current;
              setP2ForgetOpen(true);
            }}
          >
            唤起「彻底遗忘」确认框
          </Button>
        </div>

        <div className={styles.labGrid2}>
          <div className={styles.labStack}>
            <DelegationControlPattern
              activeStage={p2Stage}
              onStageChange={(next) => {
                setP2Stage(next);
                setP2Preset(STAGE_CONFIG[next].proposedPreset);
                setP2AppState("pending");
              }}
              approvalCardSlot={
                <ApprovalCard
                  fiberId={`lab-delegation-${p2Stage}`}
                  decisionState={p2AppState}
                  horizon={stageMeta.horizon}
                  allowInPlaceTermOverride
                  proposedPreset={stageMeta.proposedPreset}
                  selectedPreset={p2Preset}
                  referenceDateIso="2026-12-25"
                  tierMetaLabel={stageMeta.tierMeta}
                  question={stageMeta.question}
                  detailsSlot={stageMeta.details}
                  onTermOverrideChange={setP2Preset}
                  onApprove={() => setP2AppState("settled")}
                  onApproveOnceFallback={() => setP2AppState("settled")}
                  onReject={() => setP2AppState("rejected")}
                />
              }
            />

            <div className={styles.labDivider} />

            <div className={styles.labStackSm}>
              <MessageTurn role="user" turnId="lab-revoke-u1">
                <MessageTurn.UserBubble>
                  先别再自动改「花店进货单」目录了，把目录权限收回来。
                </MessageTurn.UserBubble>
              </MessageTurn>
              <C3RevokeConfirmationCard
                fiberId="lab-c3-revoke"
                decisionState={p2C3State}
                folderDisplayName="花店进货单"
                currentTermSummary="原持续至 1 月 1 日"
                activeRunCount={1}
                savedFilesPreservedHint="此前已保存的 4 份报价单会原样保留，不会被删除。"
                scopeDetailsSlot="目录范围：「花店进货单」本地挂载目录 · 收回后立即中止在跑整理，已落盘文件完整保留。"
                onConfirmRevoke={() => {
                  setP2C3State("settled");
                  setP2Feedback("已收回「花店进货单」目录权限，在跑任务已中止，已保存的 4 份报价单完好保留。");
                }}
                onKeepCurrent={() => {
                  setP2C3State("rejected");
                  setP2Feedback("已保持现状，「花店进货单」目录权限继续按原期限有效。");
                }}
              />
            </div>
          </div>

          <div className={styles.labStack}>
            <FourControlsBoundaryBar
              actions={[
                {
                  kind: "stop",
                  label: "停止任务",
                  timingBadge: "即时生效",
                  effectSummary: "中止后续步骤，已保存的 2 处改动完好保留。",
                  boundaryNote: "边界：切页、刷新或断网不会触发停止。",
                  triggerLabel: "试停任务",
                  enabled: true,
                  onTrigger: () =>
                    setP2Feedback("已即时停止当前整理，已保存的 2 处修改完好保留在原笔记中。"),
                },
                {
                  kind: "revoke",
                  label: "收回权限",
                  timingBadge: "撤权即停",
                  effectSummary: "停掉在跑任务并阻断未来目录修改。",
                  boundaryNote: "边界：只管未来权限，不自动回滚已存文件。",
                  triggerLabel: "重置撤权卡",
                  enabled: true,
                  onTrigger: () => {
                    setP2C3State("pending");
                    setP2Feedback("已复位左侧自然语言撤权确认卡，收回权限不会删改既有文件。");
                  },
                },
                {
                  kind: "undo",
                  label: "撤回本次修改",
                  timingBadge: "保护手改",
                  effectSummary: "恢复第 1 份；第 2 份含人工手改原样保留。",
                  boundaryNote: "边界：不对不可逆外发假装撤回。",
                  triggerLabel: "试演撤回",
                  enabled: true,
                  onTrigger: () =>
                    setP2Feedback("第 1 份已恢复；第 2 份包含你刚保存的手改内容，已原样保留。"),
                },
                {
                  kind: "forget",
                  label: "彻底遗忘",
                  timingBadge: "不可逆",
                  effectSummary: "物理清理受控范围原件、索引与本地快照。",
                  boundaryNote: "边界：区分「归档」，不含已外发副本。",
                  triggerLabel: "打开确认框",
                  enabled: true,
                  triggerRef: cardForgetTriggerRef,
                  onTrigger: () => {
                    activeForgetTriggerRef.current = cardForgetTriggerRef.current;
                    setP2ForgetOpen(true);
                  },
                },
              ]}
              feedbackSlot={<div className={styles.feedbackBox}>{p2Feedback}</div>}
            />
          </div>
        </div>

        <IrreversibleForgetDialog
          open={p2ForgetOpen}
          targetName="个人体检记录"
          externalCopyBoundaryNote="此前已发送给他人或导出到其他位置的副本不受影响。"
          returnFocusRef={activeForgetTriggerRef}
          onArchiveInstead={() => {
            setP2ForgetOpen(false);
            setP2Feedback("已改为「归档」收纳「个人体检记录」，随时可重新唤醒。");
          }}
          onCancel={() => {
            setP2ForgetOpen(false);
            setP2Feedback("已安全取消彻底遗忘，焦点已归还至触发源。");
          }}
          onConfirmForget={() => {
            setP2ForgetOpen(false);
            setP2Feedback("已完成不可逆物理清理；此前已外发或导出的副本不受影响。");
          }}
        />
      </section>

      {/* ── Pattern 3: Detached Continuation, Multi-Entry Sync & Right-Dock Hook ── */}
      <section className={styles.labSection} id="lab-pattern-3" aria-label="模式 3：离页续跑、多入口单一决定与右侧停靠预留">
        <div className={styles.labSectionHead}>
          <div>
            <h2 className={styles.labSectionTitle}>模式 3 · 离页续跑、多入口单一决定与右侧停靠预留</h2>
            <p className={styles.labSectionSub}>
              观察断开绝不误报已停、多入口即时同步锁与并发冷静收敛、等宽一体实时面板显式点击「停靠右侧」及离页金字塔汇报。
            </p>
          </div>
          <div className={styles.labRow}>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setP3Conn((c) => (c === "reconnecting" ? "restored" : "reconnecting"))}
            >
              {p3Conn === "reconnecting" ? "模拟恢复连接" : "模拟暂时断连"}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                setP3Decision({
                  suspendedFiberId: "fiber-lab-sync-1",
                  decisionState: "settled",
                  settledByOtherEntry: true,
                })
              }
            >
              模拟另一窗口已决
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() =>
                setP3Decision({ suspendedFiberId: "fiber-lab-sync-1", decisionState: "pending" })
              }
            >
              复位多入口
            </Button>
          </div>
        </div>

        <div className={styles.labStack}>
          <ObserverDetachedBanner
            connectionState={p3Conn}
            backgroundStillRunning
            onRetryConnect={() => setP3Conn("restored")}
          />

          <MultiEntryDecisionSyncGroup
            decision={p3Decision}
            onViewLatestProgress={() => {}}
            chatCardSlot={
              <ApprovalCard
                fiberId={p3Decision.suspendedFiberId}
                decisionState={p3Decision.decisionState}
                horizon={{ kind: "once_this_turn", scopeLabel: "客厅装修", targetCount: 3 }}
                question="允许 Silan 更新「客厅预算表」与 2 份附表？"
                settledSummary={
                  p3Decision.settledByOtherEntry ? "这项确认已在刚才完成，无需重复操作。" : undefined
                }
                onApprove={() =>
                  setP3Decision({ suspendedFiberId: "fiber-lab-sync-1", decisionState: "settled" })
                }
                onReject={() =>
                  setP3Decision({ suspendedFiberId: "fiber-lab-sync-1", decisionState: "rejected" })
                }
              />
            }
            sidebarRowSlot={
              <div className={styles.labStackSm}>
                <ListRow
                  density="compact"
                  selected
                  interactive={false}
                  leading={
                    <StatusDot
                      status={
                        p3Decision.decisionState === "pending"
                          ? "waiting"
                          : p3Decision.decisionState === "settled" || p3Decision.decisionState === "in_flight"
                            ? "working"
                            : "done"
                      }
                      showLabel={false}
                    />
                  }
                  meta={
                    <Badge variant="outline">
                      {p3Decision.decisionState === "pending"
                        ? "等待确认"
                        : p3Decision.decisionState === "in_flight"
                          ? "提交中"
                          : p3Decision.decisionState === "settled"
                            ? "处理中"
                            : "已收敛"}
                    </Badge>
                  }
                >
                  <ListRow.Content>
                    <ListRow.Title>客厅装修报价核对</ListRow.Title>
                  </ListRow.Content>
                </ListRow>
                {p3Decision.decisionState === "pending" ? (
                  <div className={styles.labRow}>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() =>
                        setP3Decision({ suspendedFiberId: "fiber-lab-sync-1", decisionState: "settled" })
                      }
                    >
                      从侧栏快捷同意
                    </Button>
                  </div>
                ) : null}
              </div>
            }
          />

          <DockableLiveActivityShell
            dockMode={p3DockMode}
            canDockRight={canDockRight}
            onDockModeChange={setP3DockMode}
            liveBarSlot={
              <LiveActivityBar
                status="working"
                docked
                paused={p3Paused}
                expanded={p3DockMode === "inline_expanded"}
                onExpandedChange={(open) =>
                  // Expanding the collapsed bar while docked_right restores inline_expanded cleanly
                  setP3DockMode(open ? "inline_expanded" : "collapsed")
                }
                stepLabel={
                  canDockRight && p3DockMode === "docked_right"
                    ? "已在右侧槽位持续展示「客厅装修」进展"
                    : "正在整理「客厅装修」3 份报价单"
                }
                expandedTitle="正在整理「客厅装修」3 份报价单"
                elapsedLabel="02:14"
                scopeLabel="仅限「客厅装修」空间 · 切页不中断"
              >
                <LiveActivityBar.Panel
                  steps={liveSteps}
                  onStop={() => setP3Paused((prev) => !prev)}
                  onTakeover={() => setP3Paused(true)}
                  onOpenArtifact={() => {}}
                />
              </LiveActivityBar>
            }
            promptBarSlot={
              <PromptBar
                dockedTop
                value={p3Prompt}
                onValueChange={setP3Prompt}
                onSubmit={() => setP3Prompt("")}
              >
                <PromptBar.Input placeholder="继续告诉 Silan 下一步安排……" />
                <PromptBar.Toolbar trailingSlot={<PromptBar.SubmitOrStopButton />} />
              </PromptBar>
            }
            dockedSlot={
              <div className={styles.labStackSm}>
                <div className={styles.dockPreviewMeta}>
                  厨房报价对比 · 松木工坊 ¥18,400（已核对 2 / 3 步，阶段 5 右侧边栏将直接承接此槽位）
                </div>
                <div className={styles.dockPreviewFoot}>
                  <span className={styles.tabularMeta}>用时 02:14</span>
                  <Button size="sm" variant="primary" onClick={() => {}}>
                    直达原件
                  </Button>
                </div>
              </div>
            }
          />

          <div className={styles.labRow}>
            <Button size="sm" variant="secondary" onClick={() => setP3Urgent((prev) => !prev)}>
              {p3Urgent ? "切回常规离页汇报" : "演示：待确认直通呈现"}
            </Button>
          </div>

          <AwayReturnPyramidBridge
            eyebrowMeta={{ label: "离页完成汇报", elapsedLabel: "耗时 2 分 14 秒" }}
            immediateApprovalBypass={p3Urgent}
            immediateApprovalPrompt="给两家候选门店的补充询问邮件需你确认后才会发出。"
            onJumpImmediateApproval={() => {}}
            headline={
              <>
                已核对完 4 家橱柜报价，总价区间 <strong>¥18,400–¥22,900</strong>，比预算低{" "}
                <strong>¥1,600</strong>；完整对比与未计入的拆旧费提醒已写入原笔记。
              </>
            }
            artifacts={[
              {
                kind: "note",
                id: "lab-note-kitchen",
                title: "厨房报价对比",
                metaLabel: "动态笔记 · 第 4 版 · 2 分钟前更新",
                sourceIcon: noteIcon,
              },
            ]}
            onOpenArtifact={() => {}}
            evidenceBullets={[
              { id: "l-b1", lead: "板材防潮层", text: "只有「松木工坊」默认含防潮层，其余三家需另加 ¥800–¥1,200。" },
              { id: "l-b2", lead: "工期提醒", text: "按 6 月 15 日完工期限，「明远家居」35 天排期存在超期风险。" },
            ]}
            pendingDecision={{
              label: "唯一待决定项",
              prompt: "给两家候选门店的补充询问邮件已放进草稿箱，尚未发送。",
              urgency: p3Urgent ? "immediate_approval" : "when_convenient",
              actionSlot: (
                <Button size="sm" variant="secondary">
                  查看草稿箱
                </Button>
              ),
            }}
          />
        </div>
      </section>

      {/* ── Pattern 4: Cross-Device Handoff, Standby Queue & Single-Device Revoke ── */}
      <section
        className={cx(styles.labSection, styles.labSectionSubtle)}
        id="lab-pattern-4"
        aria-label="模式 4：跨设备接续、合盖暂存与单设备撤权"
      >
        <div className={styles.labSectionHead}>
          <div>
            <h2 className={styles.labSectionTitle}>模式 4 · 跨设备接续、合盖暂存与单设备撤权</h2>
            <p className={styles.labSectionSub}>
              自然中文执行归属、电脑合盖离线暂存诚实态、双机接管非阻塞提示与单设备轻确认撤权。
            </p>
          </div>
          {p4Devices.length < INITIAL_DEVICES.length ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setP4Devices(INITIAL_DEVICES);
                setP4RevokedReceipt({
                  deviceName: "旧工作电脑",
                  stoppedRunningWork: true,
                  localCopyDisclaimer: "（此前已存至该机的本地副本需在原机清理。）",
                });
              }}
            >
              恢复演示设备
            </Button>
          ) : null}
        </div>

        <div className={styles.labGrid2}>
          <div className={styles.labStack}>
            <RemoteExecutionAttributionBar
              executorDeviceName="家用电脑"
              executorDeviceKind="desktop"
              runStatus="working"
              stopped={p4Stopped}
              elapsedLabel="01:08"
              taskSummary={
                p4Stopped
                  ? "已向家用电脑发出即时停止指令，后续筛选已中止；此前挑选出的 12 张清晰合影已完好保留。"
                  : "正在按月份整理「2026 家庭相册」中的 48 张原图，完成后结果会直接回到本机。"
              }
              dataLocalityNote="仅你的设备可解密 · 原图保留在家用电脑本地"
              onStopRemote={() => setP4Stopped(true)}
              onInspectProgress={() => setP4Stopped(false)}
            />

            <StandbyOfflineQueueCard
              targetDeviceName="家用电脑"
              queuedItems={p4Queue}
              onCancelQueuedItem={(id) => setP4Queue((prev) => prev.filter((item) => item.id !== id))}
              footerActionsSlot={
                <Button
                  size="sm"
                  variant="ghost"
                  leading={<Icon name="plus" size="xs" />}
                  onClick={() => {
                    const idx = p4QueueSeq;
                    setP4QueueSeq((n) => n + 1);
                    setP4Queue((prev) => [
                      ...prev,
                      {
                        id: `lab-q${idx}`,
                        summary: `汇总「本周家庭开销」收据照片（第 ${idx} 项）`,
                        queuedAtLabel: "刚刚暂存",
                        canCancel: true,
                      },
                    ]);
                  }}
                >
                  新增暂存请求
                </Button>
              }
            />

            {p4TakeoverMode === "reclaimed" ? (
              <div className={styles.feedbackBox}>
                <span>本机已重新接管主工作连接，「书房台式机」已暂停同步。</span>
                <div className={styles.labRow}>
                  <Button size="sm" variant="secondary" onClick={() => setP4TakeoverMode("replaced")}>
                    再次演示被接管
                  </Button>
                </div>
              </div>
            ) : (
              <RelayTakeoverNoticeCard
                replacedByDeviceName="书房台式机"
                replacedAtLabel="14:28"
                autoReconnectStopped
                readOnlyActive={p4TakeoverMode === "readonly"}
                onKeepReadOnly={() => setP4TakeoverMode("readonly")}
                onReclaimThisDevice={() => setP4TakeoverMode("reclaimed")}
              />
            )}
          </div>

          <div className={styles.labStack}>
            <AuthorizedDeviceListPanel
              devices={p4Devices}
              recentlyRevokedReceipt={p4RevokedReceipt}
              onRequestRevokeDevice={(deviceId) => {
                const target = p4Devices.find((d) => d.deviceId === deviceId);
                if (!target) return;
                setP4Devices((prev) => prev.filter((d) => d.deviceId !== deviceId));
                setP4RevokedReceipt({
                  deviceName: target.name,
                  stoppedRunningWork: target.presence === "busy",
                  localCopyDisclaimer: "（此前已存至该机的本地副本需在原机清理。）",
                });
              }}
            />
          </div>
        </div>
      </section>
    </div>
  );
}
