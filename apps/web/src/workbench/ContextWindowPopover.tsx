import { useEffect, useRef } from "react";
import { AiSourceIcon, Button, Icon, StatusDot } from "@silan/ui";
import { cx } from "@silan/ui/foundation";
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
 * Level 3 solid 4-block Context Window popover (Codex / T3 Code + Muse source touches).
 * - Zero backdrop-filter blur, zero triangle arrow.
 * - Zero model runtime cost numbers, zero ops/executor jargon.
 * - 95/4/1 single-focus discipline: "收回权限" uses soft amber text, NEVER Cerulean blue.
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
  const isWarn = clampedPct >= 80;
  const activeAgentCount = snapshot.agents.filter((a) => a.status !== "idle").length;
  const idleAgentCount = snapshot.agents.length - activeAgentCount;

  return (
    <div ref={panelRef} tabIndex={-1} className="wb-ctx-panel" data-context-window-popover="">
      {/* Block 1: Humans collaborating */}
      <section className="wb-ctx-sec" aria-label="当前协作的人">
        <div className="wb-ctx-sec-head">
          <span>当前协作的人</span>
          <span className="wb-ctx-tabular">{snapshot.humans.length} 人</span>
        </div>
        {snapshot.humans.map((human) => (
          <div key={human.id} className="wb-ctx-row">
            <span className="wb-ctx-row-left">
              <span className="wb-avatar-mono" aria-hidden="true">
                {human.initial}
              </span>
              <span>{human.displayName}</span>
              {human.online ? <span className="wb-online-dot" aria-label="在线" /> : null}
            </span>
            <span className="wb-ctx-role">{human.roleLabel}</span>
          </div>
        ))}
        <p className="wb-ctx-note">{snapshot.isolationBoundaryNote}</p>
      </section>

      {/* Block 2: Collaborating agents */}
      <section className="wb-ctx-sec" aria-label="正在协作的智能体">
        <div className="wb-ctx-sec-head">
          <span>正在协作的智能体</span>
          <span className="wb-ctx-tabular">
            {activeAgentCount} 活跃 · {idleAgentCount} 待命
          </span>
        </div>
        {snapshot.agents.map((agent) => (
          <div key={agent.id} className="wb-ctx-row">
            <span className="wb-ctx-row-left">
              <StatusDot
                status={agent.status === "idle" ? "done" : agent.status}
                showLabel={false}
              />
              <span>
                <strong>{agent.name}</strong> · {agent.roleSummary}
              </span>
            </span>
            <span className="wb-ctx-role">{AGENT_STATUS_LABEL[agent.status] ?? "待命"}</span>
          </div>
        ))}
      </section>

      {/* Block 3: Context window usage (single-color bar, shifts amber >=80%) */}
      <section className="wb-ctx-sec" aria-label="当前对话上下文">
        <div className="wb-ctx-sec-head">
          <span>当前对话上下文</span>
          <span className={cx("wb-ctx-tabular", isWarn && "wb-ctx-warn-text")}>
            {clampedPct}% 已用
          </span>
        </div>
        <div className="wb-ctx-track" role="progressbar" aria-valuenow={clampedPct} aria-valuemin={0} aria-valuemax={100}>
          <div className={cx("wb-ctx-fill", isWarn && "is-warn")} style={{ width: `${clampedPct}%` }} />
        </div>
        <p className="wb-ctx-note">{snapshot.memorySummary}</p>
        {isWarn ? (
          <div>
            <Button size="sm" variant="secondary" onClick={onStartFreshThread}>
              整理并开启新对话
            </Button>
          </div>
        ) : null}
      </section>

      {/* Block 4: Active WorkspaceGrants + recent source touches (silent-hide official icons) */}
      <section className="wb-ctx-sec" aria-label="当前生效权限范围与关联任务">
        <div className="wb-ctx-sec-head">
          <span>当前生效权限范围与关联任务</span>
          <span className="wb-ctx-tabular">
            {snapshot.activeGrants.length > 0 ? `持续托付 · ${snapshot.activeGrants.length} 项` : "仅按次确认"}
          </span>
        </div>

        {snapshot.activeGrants.length > 0 ? (
          snapshot.activeGrants.map((grant) => (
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
                <span className="wb-ctx-grant-actions">
                  <button type="button" className="wb-link-neutral" onClick={onInspectGrantScope}>
                    查看
                  </button>
                  <button
                    type="button"
                    className="wb-link-amber"
                    data-ctx-revoke-grant={grant.grantId}
                    onClick={() => onRevokeGrant(grant.grantId)}
                  >
                    收回权限
                  </button>
                </span>
              </div>
            </div>
          ))
        ) : (
          <p className="wb-ctx-note">当前仅按次确认，未开启目录持续权限。</p>
        )}

        {snapshot.recentSourceTouches.length > 0 ? (
          <>
            <div className="wb-ctx-sec-head">
              <span>近期触达记录</span>
            </div>
            {snapshot.recentSourceTouches.map((touch) => (
              <div key={touch.id} className="wb-source-touch-row">
                <span className="wb-source-touch-left">
                  <AiSourceIcon spec={touch.sourceIcon} size={16} />
                  <span className="wb-source-touch-label">{touch.label}</span>
                </span>
                <span className="wb-ctx-role wb-ctx-tabular">{touch.timeLabel}</span>
              </div>
            ))}
          </>
        ) : null}
      </section>
    </div>
  );
}
