import { useEffect, useRef } from "react";
import { AiSourceIcon } from "@silan/ui/ai";
import { Button, Icon, Separator, StatusDot } from "@silan/ui/components";
import type { ContextWindowSnapshot } from "./types.ts";

export interface ContextWindowPopoverProps {
  snapshot: ContextWindowSnapshot;
  onStartFreshThread: () => void;
  onInspectGrantScope: () => void;
  onRevokeGrant: (grantId: string) => void;
}

const AGENT_STATUS_LABEL: Readonly<Record<string, string>> = {
  thinking: "整理中",
  working: "处理中",
  waiting: "待确认",
  idle: "待命",
};

/**
 * Clean 4-block Context Window popover anchored to the Composer bottom-right ContextWindowRing.
 * Pure solid tokens, zero blur, real active WorkspaceGrant list with one-click soft-amber revoke.
 */
export function ContextWindowPopover({
  snapshot,
  onStartFreshThread,
  onInspectGrantScope,
  onRevokeGrant,
}: ContextWindowPopoverProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    panelRef.current?.focus({ preventScroll: true });
  }, []);

  const clampedPct = Math.max(0, Math.min(100, Math.round(snapshot.usagePercent)));
  const isWarn = clampedPct >= 75;
  const activeAgentCount = snapshot.agents.filter((a) => a.status !== "idle").length;
  const idleAgentCount = snapshot.agents.length - activeAgentCount;

  return (
    <div
      ref={panelRef}
      tabIndex={-1}
      data-context-window-popover=""
      className="flex w-full max-w-[340px] flex-col gap-3 p-1 text-foreground outline-none"
    >
      {/* Block 1: Humans collaborating */}
      <section className="flex flex-col gap-1.5" aria-label="当前协作的人">
        <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
          <span>当前协作的人</span>
          <span className="font-mono tabular-nums">{snapshot.humans.length} 人</span>
        </div>
        {snapshot.humans.map((human) => (
          <div key={human.id} className="flex items-center justify-between gap-2 text-[13px]">
            <span className="inline-flex min-w-0 items-center gap-2">
              <span
                aria-hidden="true"
                className="inline-flex size-5 shrink-0 items-center justify-center rounded-full border border-border bg-surface-subtle text-[11px] font-medium text-foreground"
              >
                {human.initial}
              </span>
              <span className="truncate text-foreground">{human.displayName}</span>
              {human.online ? (
                <span className="size-1.5 shrink-0 rounded-full bg-success" aria-label="在线" />
              ) : null}
            </span>
            <span className="shrink-0 text-xs text-muted-foreground">{human.roleLabel}</span>
          </div>
        ))}
        <p className="m-0 text-xs leading-relaxed text-muted-foreground">
          {snapshot.isolationBoundaryNote}
        </p>
      </section>

      <Separator />

      {/* Block 2: Collaborating agents */}
      <section className="flex flex-col gap-1.5" aria-label="正在协作的智能体">
        <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
          <span>正在协作的智能体</span>
          <span className="font-mono tabular-nums">
            {activeAgentCount} 活跃 · {idleAgentCount} 待命
          </span>
        </div>
        {snapshot.agents.map((agent) => (
          <div key={agent.id} className="flex items-center justify-between gap-2 text-[13px]">
            <span className="inline-flex min-w-0 items-center gap-2">
              <StatusDot status={agent.status === "idle" ? "done" : agent.status} showLabel={false} />
              <span className="truncate">
                <strong className="font-medium text-foreground">{agent.name}</strong>
                <span className="text-muted-foreground"> · {agent.roleSummary}</span>
              </span>
            </span>
            <span className="shrink-0 text-xs text-muted-foreground">
              {AGENT_STATUS_LABEL[agent.status] ?? "待命"}
            </span>
          </div>
        ))}
      </section>

      <Separator />

      {/* Block 3: Context window capacity */}
      <section className="flex flex-col gap-2" aria-label="当前对话上下文">
        <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
          <span>当前对话上下文</span>
          <span className={`font-mono tabular-nums ${isWarn ? "text-warning-foreground" : "text-foreground"}`}>
            {clampedPct}% 已用
          </span>
        </div>
        <div
          role="progressbar"
          aria-valuenow={clampedPct}
          aria-valuemin={0}
          aria-valuemax={100}
          className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
        >
          <div
            className={`h-full rounded-full transition-[width] duration-200 ${
              isWarn ? "bg-warning" : "bg-foreground/75"
            }`}
            style={{ width: `${clampedPct}%` }}
          />
        </div>
        <p className="m-0 text-xs leading-relaxed text-muted-foreground">{snapshot.memorySummary}</p>
        {isWarn ? (
          <div>
            <Button size="sm" variant="secondary" onClick={onStartFreshThread}>
              整理并开启新对话
            </Button>
          </div>
        ) : null}
      </section>

      <Separator />

      {/* Block 4: Active WorkspaceGrants & recent source touches */}
      <section className="flex flex-col gap-2" aria-label="当前生效权限范围与关联任务">
        <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
          <span>当前生效权限范围与关联任务</span>
          <span className="font-mono tabular-nums">
            {snapshot.activeGrants.length > 0 ? `持续托付 · ${snapshot.activeGrants.length} 项` : "仅按次确认"}
          </span>
        </div>

        {snapshot.activeGrants.length > 0 ? (
          snapshot.activeGrants.map((grant) => (
            <div
              key={grant.grantId}
              className="flex flex-col gap-1.5 rounded-lg border border-border/75 bg-surface-subtle px-2.5 py-2"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex min-w-0 items-center gap-1.5 text-[13px] font-medium text-foreground">
                  <Icon name="folder" size="xs" className="shrink-0 text-muted-foreground" />
                  <span className="truncate">{grant.scopeName}</span>
                </span>
                <span className="shrink-0 text-[11px] text-muted-foreground">{grant.termLabel}</span>
              </div>
              <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <span className="truncate">{grant.exclusionNote}</span>
                <span className="inline-flex shrink-0 items-center gap-2.5">
                  <button
                    type="button"
                    onClick={onInspectGrantScope}
                    className="cursor-pointer text-xs text-muted-foreground transition-colors hover:text-foreground"
                  >
                    查看
                  </button>
                  <button
                    type="button"
                    data-ctx-revoke-grant={grant.grantId}
                    onClick={() => onRevokeGrant(grant.grantId)}
                    className="cursor-pointer text-xs font-medium text-warning-foreground hover:underline"
                  >
                    收回权限
                  </button>
                </span>
              </div>
            </div>
          ))
        ) : (
          <p className="m-0 text-xs text-muted-foreground">当前仅按次确认，未开启目录持续权限。</p>
        )}

        {snapshot.recentSourceTouches.length > 0 ? (
          <div className="mt-1 flex flex-col gap-1">
            <span className="text-[11px] font-medium text-muted-foreground">近期触达记录</span>
            {snapshot.recentSourceTouches.map((touch) => (
              <div
                key={touch.id}
                className="flex items-center justify-between gap-2 text-xs text-muted-foreground"
              >
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <AiSourceIcon spec={touch.sourceIcon} size={14} />
                  <span className="truncate text-foreground/85">{touch.label}</span>
                </span>
                <span className="shrink-0 font-mono text-[11px] tabular-nums">{touch.timeLabel}</span>
              </div>
            ))}
          </div>
        ) : null}
      </section>
    </div>
  );
}
