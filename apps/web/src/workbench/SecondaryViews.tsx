import {
  Badge,
  Button,
  Checkbox,
  FourControlsBoundaryBar,
  Icon,
  type FourControlActionDescriptor,
} from "@silan/ui";
import type {
  ContextGrantItem,
  FeedReceiptItem,
  MemoryInsightItem,
  PrimaryNavTabId,
  TaskCommitmentItem,
  WorkbenchSpaceItem,
} from "./types.ts";

export interface SecondaryViewsProps {
  tab: Exclude<PrimaryNavTabId, "chat">;
  activeSpace: WorkbenchSpaceItem | null;
  spaces: readonly WorkbenchSpaceItem[];
  feedReceipts: readonly FeedReceiptItem[];
  memories: readonly MemoryInsightItem[];
  commitments: readonly TaskCommitmentItem[];
  grants: readonly ContextGrantItem[];
  liveRunning: boolean;
  onOpenReceipt: (threadId: string, tabId?: string) => void;
  onToggleCommitment: (id: string) => void;
  onSelectSpace: (spaceId: string) => void;
  onRevokeGrant: (grantId: string) => void;
  onStopActiveRun: () => void;
  onRequestUndoDemo: () => void;
  onOpenForgetSpace: (spaceId: string) => void;
  onReturnToChat: () => void;
}

/**
 * Primary navigation secondary views (100% isomorphic across desktop 48px rail & mobile 5-icon pill bar):
 * - feed: 动态回执 (structured returns & honest receipts)
 * - memory: 灵感记忆 (long-term preferences, conventions, premise alerts)
 * - tasks: 待办托付 (我来跟进 / 对方跟进 + active workspace grants + FourControlsBoundaryBar)
 * - spaces: 空间与协作者 (personal/shared isolation boundaries + Archive / Forget triggers)
 */
export function SecondaryViews({
  tab,
  activeSpace,
  spaces,
  feedReceipts,
  memories,
  commitments,
  grants,
  liveRunning,
  onOpenReceipt,
  onToggleCommitment,
  onSelectSpace,
  onRevokeGrant,
  onStopActiveRun,
  onRequestUndoDemo,
  onOpenForgetSpace,
  onReturnToChat,
}: SecondaryViewsProps) {
  if (tab === "feed") {
    return (
      <div className="wb-page-scroll" data-secondary-view="feed">
        <div className="wb-page-inner">
          <div className="wb-page-head">
            <div>
              <h1 className="wb-page-title">动态与回执</h1>
              <p className="wb-page-sub">你离开期间的真实推进、已完成交接与需要你决定的事项。</p>
            </div>
            <Button size="sm" variant="secondary" onClick={onReturnToChat}>
              回到对话
            </Button>
          </div>

          {feedReceipts.map((item) => (
            <article key={item.id} className="wb-section-card" data-feed-item={item.id}>
              <div className="wb-ctx-grant-top">
                <span className="wb-surface-title">{item.title}</span>
                <Badge
                  variant={item.status === "waiting" ? "soft" : "outline"}
                  tone={item.status === "waiting" ? "warning" : item.status === "partial" ? "neutral" : "success"}
                >
                  {item.status === "waiting" ? "待你确认" : item.status === "partial" ? "部分完成" : "已完成"}
                </Badge>
              </div>
              <p className="wb-note-paragraph">{item.summary}</p>
              <div className="wb-ctx-grant-foot">
                <span>
                  {item.spaceName} · {item.timeLabel}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  trailing={<Icon name="arrow-right" size="xs" />}
                  onClick={() => onOpenReceipt(item.threadId, item.targetTabId)}
                >
                  打开对应对话
                </Button>
              </div>
            </article>
          ))}
        </div>
      </div>
    );
  }

  if (tab === "memory") {
    return (
      <div className="wb-page-scroll" data-secondary-view="memory">
        <div className="wb-page-inner">
          <div className="wb-page-head">
            <div>
              <h1 className="wb-page-title">灵感与记忆</h1>
              <p className="wb-page-sub">跨对话记住你的长期习惯与前提变化，你可随时查看或调整。</p>
            </div>
            <Button size="sm" variant="secondary" onClick={onReturnToChat}>
              回到对话
            </Button>
          </div>

          {memories.map((mem) => (
            <article key={mem.id} className="wb-section-card" data-memory-item={mem.id}>
              <div className="wb-ctx-grant-top">
                <span className="wb-surface-title">{mem.title}</span>
                <Badge
                  variant="soft"
                  tone={mem.kind === "premise_alert" ? "warning" : "neutral"}
                >
                  {mem.kind === "premise_alert" ? "前提变动提醒" : mem.kind === "convention" ? "固定规范" : "个人偏好"}
                </Badge>
              </div>
              <p className="wb-note-paragraph">{mem.detail}</p>
              <div className="wb-ctx-grant-foot">
                <span>依据：{mem.basisLabel}</span>
                <span>{mem.updatedLabel}</span>
              </div>
            </article>
          ))}
        </div>
      </div>
    );
  }

  if (tab === "tasks") {
    const mine = commitments.filter((c) => c.owner === "mine");
    const theirs = commitments.filter((c) => c.owner === "theirs");
    const activeGrants = grants.filter((g) => g.status === "active");
    const firstActiveGrant = activeGrants[0] ?? null;

    const fourControls: FourControlActionDescriptor[] = [
      {
        kind: "stop",
        label: "停止当前任务",
        timingBadge: "即时",
        effectSummary: "仅中止 Silan 正在执行的这一轮步骤，已保存笔记与文件完好保留。",
        boundaryNote: "不收回已托付的目录权限。",
        enabled: liveRunning,
        disabledReason: "当前没有进行中的后台任务",
        onTrigger: onStopActiveRun,
      },
      {
        kind: "revoke",
        label: "收回目录权限",
        timingBadge: "即时 · 可再托付",
        effectSummary: "立即终止对已挂载目录的后续写入，原有整理成果留在你的设备里。",
        boundaryNote: "与彻底遗忘独立，不清空既有记录。",
        enabled: firstActiveGrant !== null,
        disabledReason: "当前没有生效中的目录权限",
        onTrigger: () => {
          if (firstActiveGrant) onRevokeGrant(firstActiveGrant.grantId);
        },
      },
      {
        kind: "undo",
        label: "撤回本轮修改",
        timingBadge: "按份核验",
        effectSummary: "逐份比对文件校验后尝试恢复上一版，你手改过的部分不会被覆盖。",
        boundaryNote: "已外发给外部联系人的消息无法自动撤回。",
        enabled: true,
        onTrigger: onRequestUndoDemo,
      },
      {
        kind: "forget",
        label: "彻底遗忘空间",
        timingBadge: "不可逆 · 二次确认",
        effectSummary: "物理清理选定空间内的对话、笔记、记忆与恢复快照，重启亦无法找回。",
        boundaryNote: "先提供可逆「改为归档」，不会影响已导出的外部副本。",
        enabled: activeSpace !== null,
        onTrigger: () => {
          if (activeSpace) onOpenForgetSpace(activeSpace.id);
        },
      },
    ];

    return (
      <div className="wb-page-scroll" data-secondary-view="tasks">
        <div className="wb-page-inner">
          <div className="wb-page-head">
            <div>
              <h1 className="wb-page-title">待办与托付</h1>
              <p className="wb-page-sub">跟进事项、生效中的目录权限与四项独立控制边界。</p>
            </div>
            <Button size="sm" variant="secondary" onClick={onReturnToChat}>
              回到对话
            </Button>
          </div>

          <section className="wb-section-card" aria-label="跟进清单">
            <div className="wb-ctx-sec-head">
              <span>我来跟进</span>
              <span>{mine.filter((c) => !c.completed).length} 项待办</span>
            </div>
            {mine.map((item) => (
              <div key={item.id} className="wb-ctx-row">
                <Checkbox
                  checked={item.completed}
                  onCheckedChange={() => onToggleCommitment(item.id)}
                  label={item.title}
                />
                <span className="wb-ctx-role">{item.dueLabel}</span>
              </div>
            ))}

            <div className="wb-ctx-sec-head">
              <span>对方跟进</span>
              <span>{theirs.filter((c) => !c.completed).length} 项等待</span>
            </div>
            {theirs.map((item) => (
              <div key={item.id} className="wb-ctx-row">
                <Checkbox
                  checked={item.completed}
                  onCheckedChange={() => onToggleCommitment(item.id)}
                  label={item.title}
                />
                <span className="wb-ctx-role">{item.dueLabel}</span>
              </div>
            ))}
          </section>

          <section className="wb-section-card" aria-label="生效中的权限托付">
            <div className="wb-ctx-sec-head">
              <span>生效中的目录托付</span>
              <span>{activeGrants.length} 项</span>
            </div>
            {activeGrants.length === 0 ? (
              <p className="wb-ctx-note">当前没有生效中的持续目录权限，仅在对话内按次请求。</p>
            ) : (
              activeGrants.map((grant) => (
                <div key={grant.grantId} className="wb-ctx-grant-card">
                  <div className="wb-ctx-grant-top">
                    <span className="wb-ctx-grant-name">
                      <Icon name="folder" size="xs" />
                      <span>{grant.scopeName}</span>
                    </span>
                    <span className="wb-ctx-grant-term">{grant.termLabel}</span>
                  </div>
                  <div className="wb-ctx-grant-foot">
                    <span>{grant.exclusionNote}</span>
                    <button
                      type="button"
                      className="wb-link-amber"
                      onClick={() => onRevokeGrant(grant.grantId)}
                    >
                      收回权限
                    </button>
                  </div>
                </div>
              ))
            )}
          </section>

          <FourControlsBoundaryBar actions={fourControls} />
        </div>
      </div>
    );
  }

  // tab === "spaces"
  return (
    <div className="wb-page-scroll" data-secondary-view="spaces">
      <div className="wb-page-inner">
        <div className="wb-page-head">
          <div>
            <h1 className="wb-page-title">空间与协作者</h1>
            <p className="wb-page-sub">每个空间天然隔离个人隐私与工作资料，按需邀请同伴共写指定交付物。</p>
          </div>
          <Button size="sm" variant="secondary" onClick={onReturnToChat}>
            回到对话
          </Button>
        </div>

        {spaces.map((space) => (
          <article key={space.id} className="wb-section-card" data-space-card={space.id}>
            <div className="wb-ctx-grant-top">
              <div className="wb-ctx-row-left">
                <Icon name={space.kind === "shared" ? "layers" : "folder"} size="sm" />
                <span className="wb-surface-title">{space.name}</span>
                {space.archived ? <Badge variant="outline">已归档</Badge> : null}
              </div>
              <Badge variant="soft" tone="neutral">
                {space.kind === "shared" ? `共享空间 · ${space.members.length} 人` : "个人私人空间"}
              </Badge>
            </div>
            <p className="wb-note-paragraph">{space.description}</p>
            <p className="wb-ctx-note">{space.isolationBoundaryNote}</p>
            <div className="wb-ctx-grant-foot">
              <span>
                成员：{space.members.map((m) => m.displayName).join("、")}
              </span>
              <div className="wb-ctx-grant-actions">
                <Button size="sm" variant="secondary" onClick={() => onSelectSpace(space.id)}>
                  进入空间
                </Button>
                <Button
                  size="sm"
                  variant="danger-ghost"
                  data-space-forget-trigger={space.id}
                  onClick={() => onOpenForgetSpace(space.id)}
                >
                  彻底遗忘…
                </Button>
              </div>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}
