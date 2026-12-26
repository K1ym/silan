import { useCallback, useEffect, useState } from "react";
import { Badge, Button, Icon, Switch } from "@silan/ui";
import {
  Frame,
  FrameDescription,
  FrameHeader,
  FramePanel,
  FrameTitle,
  SettingsRow,
} from "@silan/ui/components";
import { describeDaemonError } from "../../transport/live-actions.ts";
import { DaemonApiError } from "../../transport/types.ts";
import type { SilanW5W6Client } from "../../transport/w5w6-client.ts";
import type {
  ProactiveTriggerConfig,
  UpdateProactiveTriggerConfigBody,
} from "../../transport/w5w6-types.ts";
import type { ConnectionMode, WorkbenchSpaceItem } from "../../workbench/types.ts";

export interface ProactiveTriggersPanelProps {
  connectionMode: ConnectionMode;
  w5w6Client: SilanW5W6Client;
  activeSpace: WorkbenchSpaceItem | null;
  onNotify: (message: string) => void;
}

const DEFAULT_OFF_CONFIG: ProactiveTriggerConfig = {
  enabled: false,
  emailReplyEnabled: false,
  calendarChangeEnabled: false,
  routineIntervalMs: 30 * 60_000,
  allowDraftReplies: false,
  allowMarginNotes: true,
  maxActionsPerTick: 3,
};

export function ProactiveTriggersPanel({
  connectionMode,
  w5w6Client,
  activeSpace,
  onNotify,
}: ProactiveTriggersPanelProps) {
  const isLive = connectionMode === "live";
  const [config, setConfig] = useState<ProactiveTriggerConfig | null>(() =>
    isLive ? null : DEFAULT_OFF_CONFIG,
  );
  const [loading, setLoading] = useState(isLive);
  const [saving, setSaving] = useState(false);
  const [sharedDenied, setSharedDenied] = useState(activeSpace?.kind === "shared");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadSettings = useCallback(async () => {
    if (!activeSpace) {
      setConfig(null);
      setLoading(false);
      return;
    }
    if (activeSpace.kind === "shared") {
      setSharedDenied(true);
      setConfig(null);
      setErrorMsg(null);
      setLoading(false);
      return;
    }
    setSharedDenied(false);
    if (!isLive) {
      setConfig(DEFAULT_OFF_CONFIG);
      setErrorMsg(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await w5w6Client.getProactiveTriggers(activeSpace.id);
      setConfig(res.config);
    } catch (err) {
      if (err instanceof DaemonApiError && err.status === 403) {
        setSharedDenied(true);
        setConfig(null);
      } else {
        setErrorMsg(describeDaemonError(err, "读取主动触发策略失败"));
      }
    } finally {
      setLoading(false);
    }
  }, [activeSpace, isLive, w5w6Client]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const patchConfig = async (
    patch: UpdateProactiveTriggerConfigBody,
    successMsg: string,
  ) => {
    if (!activeSpace || !config || saving) return;
    if (!isLive) {
      setConfig({ ...config, ...patch });
      onNotify(successMsg);
      return;
    }
    setSaving(true);
    setErrorMsg(null);
    try {
      const updated = await w5w6Client.updateProactiveTriggers(activeSpace.id, patch);
      setConfig(updated.config);
      onNotify(successMsg);
    } catch (err) {
      setErrorMsg(describeDaemonError(err, "更新主动触发配置失败"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Frame data-proactive-triggers-panel="">
      <FrameHeader className="flex-row flex-wrap items-center justify-between gap-2">
        <div>
          <FrameTitle>主动触发策略（默认关闭）</FrameTitle>
          <FrameDescription>
            所有主动事件检查默认关闭，绝不在未经允许时发起后台外发或打扰。
          </FrameDescription>
        </div>
        <Badge variant="soft" tone={config?.enabled ? "accent" : "neutral"}>
          {sharedDenied ? "共享空间已禁用" : config?.enabled ? "已按需启用" : "默认关闭"}
        </Badge>
      </FrameHeader>

      <FramePanel className="divide-y divide-border-hairline p-0">
        {sharedDenied ? (
          <div className="flex items-center gap-2 px-4 py-4 text-xs text-muted-foreground">
            <Icon name="shield" size="xs" />
            <span>
              当前空间为 3–5 人共享空间；为守住隐私与协同边界，共享空间禁止启用主动触发器，请切换到个人空间配置。
            </span>
          </div>
        ) : errorMsg ? (
          <div className="flex items-center justify-between gap-2 px-4 py-3 text-xs text-danger-text">
            <span>{errorMsg}</span>
            <Button size="sm" variant="ghost" onClick={() => void loadSettings()}>
              重试
            </Button>
          </div>
        ) : loading || !config ? (
          <div className="px-4 py-4 text-xs text-muted-foreground">正在读取主动触发开关状态…</div>
        ) : (
          <>
            <div className="px-4">
              <SettingsRow
                title="允许当前个人空间运行主动轻触发"
                description="关闭时本空间保持 100% 被动响应，仅在你明确发起对话或点击操作时运行。"
                control={
                  <Switch
                    checked={config.enabled}
                    disabled={saving}
                    onCheckedChange={(v) =>
                      void patchConfig(
                        { enabled: v },
                        v ? "已开启本空间主动轻触发。" : "已关闭本空间全部主动触发。",
                      )
                    }
                    aria-label="允许当前个人空间运行主动轻触发"
                    data-proactive-global-switch=""
                  />
                }
              />
            </div>
            <div className="px-4">
              <SettingsRow
                title="邮件回复静默起草（仅存草稿、零自动外发）"
                description="收到邮件回复时仅在本地生成核对草稿，绝不自行点击发送。"
                control={
                  <Switch
                    checked={config.emailReplyEnabled}
                    disabled={saving || !config.enabled}
                    onCheckedChange={(v) =>
                      void patchConfig({ emailReplyEnabled: v }, "已更新邮件静默起草开关。")
                    }
                    aria-label="邮件回复静默起草"
                  />
                }
              />
            </div>
            <div className="px-4">
              <SettingsRow
                title="日程变动轻边注提醒"
                description="检测到已连接日历日程变化时，仅在纸边静默记录边注。"
                control={
                  <Switch
                    checked={config.calendarChangeEnabled}
                    disabled={saving || !config.enabled}
                    onCheckedChange={(v) =>
                      void patchConfig({ calendarChangeEnabled: v }, "已更新日程变动轻边注开关。")
                    }
                    aria-label="日程变动轻边注提醒"
                  />
                }
              />
            </div>
          </>
        )}
      </FramePanel>
    </Frame>
  );
}
