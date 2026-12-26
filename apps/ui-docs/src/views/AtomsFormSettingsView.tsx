import {
  Button,
  CopyField,
  DatePicker,
  DateRangePicker,
  FilterBar,
  Frame,
  FrameDescription,
  FrameHeader,
  FramePanel,
  FrameTitle,
  Icon,
  PropertyList,
  QuotaMeter,
  SecretField,
  SegmentedControl,
  SettingsRow,
  Stepper,
  Switch,
  toastManager,
  type ActiveFilter,
  type DateRangeValue,
  type FilterField,
} from "@silan/ui/components";
import { useState } from "react";
import { AtomicDocStage } from "../components/AtomicDocStage.tsx";
import { getAtomDoc } from "../docs/index.ts";
import { findNavItem, type FormSettingsAtomRouteId } from "../nav-catalog.ts";

interface Props {
  route: FormSettingsAtomRouteId;
  theme: "light" | "dark";
}

const FILTER_FIELDS: readonly FilterField[] = [
  {
    key: "space",
    label: "空间",
    icon: <Icon name="folder" size="xs" />,
    options: [
      { value: "travel", label: "京都秋季旅行" },
      { value: "reading", label: "阅读与摘录" },
      { value: "finance", label: "家庭年度预算" },
    ],
  },
  {
    key: "status",
    label: "状态",
    icon: <Icon name="clock" size="xs" />,
    options: [
      { value: "active", label: "进行中" },
      { value: "done", label: "已整理" },
      { value: "archived", label: "已归档" },
    ],
  },
];

export function AtomsFormSettingsView({ route, theme }: Props) {
  const meta = findNavItem(route);
  const doc = getAtomDoc(route);

  const [singleDate, setSingleDate] = useState<Date | undefined>(new Date(2026, 11, 26));
  const [dateRange, setDateRange] = useState<DateRangeValue | undefined>({
    from: new Date(2026, 11, 20),
    to: new Date(2026, 11, 26),
  });
  const [stepIdx, setStepIdx] = useState(1);
  const [stepOrient, setStepOrient] = useState<"horizontal" | "vertical">("horizontal");
  const [nightlyBackup, setNightlyBackup] = useState(true);
  const [offlineOnly, setOfflineOnly] = useState(true);
  const [filters, setFilters] = useState<ActiveFilter[]>([
    { key: "space", value: "travel" },
    { key: "status", value: "active" },
  ]);
  const [apiSecret, setApiSecret] = useState("sk-silan-local-9f2a8c4e71b0");

  if (route === "atom-datepicker") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <div className="flex w-full max-w-xl flex-col gap-5">
          <div className="flex flex-col gap-2">
            <span className="text-xs font-medium text-muted-foreground">单日选择（带快捷预设）</span>
            <DatePicker
              referenceDate={new Date(2026, 11, 26)}
              value={singleDate}
              onValueChange={setSingleDate}
            />
          </div>
          <div className="flex flex-col gap-2">
            <span className="text-xs font-medium text-muted-foreground">区间选择（今天 / 近 7 天 / 本月）</span>
            <DateRangePicker
              referenceDate={new Date(2026, 11, 26)}
              value={dateRange}
              onValueChange={setDateRange}
            />
          </div>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-stepper") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
        controls={
          <SegmentedControl
            size="sm"
            aria-label="步进方向"
            value={stepOrient}
            onValueChange={(v) => setStepOrient(v === "vertical" ? "vertical" : "horizontal")}
          >
            <SegmentedControl.Item value="horizontal">水平</SegmentedControl.Item>
            <SegmentedControl.Item value="vertical">垂直</SegmentedControl.Item>
          </SegmentedControl>
        }
      >
        <div className="flex w-full max-w-2xl flex-col gap-5">
          <Stepper
            activeIndex={stepIdx}
            onStepChange={setStepIdx}
            orientation={stepOrient}
            steps={[
              {
                id: "pick",
                title: "选择加密快照",
                description: "定位最近本机离线归档",
                content: (
                  <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
                    <span>已自动匹配 2026-12-26 02:30 增量快照（共 128 篇文档）。</span>
                    <Button size="sm" variant="primary" onClick={() => setStepIdx(1)}>
                      下一步
                    </Button>
                  </div>
                ),
              },
              {
                id: "verify",
                title: "校验本机口令",
                description: "离线验证主密钥指纹",
                content: (
                  <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
                    <span>主密钥指纹 SHA-256 前缀 9F2A-8C4E 校验通过，可在沙盒中演练还原。</span>
                    <div className="flex gap-1.5">
                      <Button size="sm" variant="secondary" onClick={() => setStepIdx(0)}>
                        上一步
                      </Button>
                      <Button size="sm" variant="primary" onClick={() => setStepIdx(2)}>
                        演练还原
                      </Button>
                    </div>
                  </div>
                ),
              },
              {
                id: "done",
                title: "完成恢复验证",
                description: "当前正文丝毫不受影响",
                content: (
                  <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
                    <span>沙盒演练完整还原 128 篇笔记与 4 份合集，校验和 100% 匹配。</span>
                    <Button size="sm" variant="secondary" onClick={() => setStepIdx(0)}>
                      重新演练
                    </Button>
                  </div>
                ),
              },
            ]}
          />
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-settings-row") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
        surface="tray"
      >
        <div className="w-full max-w-xl">
          <Frame>
            <FrameHeader>
              <FrameTitle>本机持久化与隐私策略</FrameTitle>
              <FrameDescription>所有配置实时写入本机加密配置库。</FrameDescription>
            </FrameHeader>
            <FramePanel className="divide-y divide-border/70">
              <SettingsRow
                icon={<Icon name="clock" size="xs" />}
                title="夜间自动增量快照"
                description="每日 23:30 自动打包文档与日程快照，保留最近 14 天。"
                control={
                  <Switch
                    checked={nightlyBackup}
                    onCheckedChange={setNightlyBackup}
                    aria-label="夜间自动增量快照"
                  />
                }
              />
              <SettingsRow
                icon={<Icon name="lock" size="xs" />}
                title="严格本地优先检索"
                description="默认仅在本机索引内回答，不发起任何未授权外网请求。"
                control={
                  <Switch
                    checked={offlineOnly}
                    onCheckedChange={setOfflineOnly}
                    aria-label="严格本地优先检索"
                  />
                }
              />
            </FramePanel>
            <FramePanel>
              <PropertyList
                items={[
                  { id: "cipher", label: "加密协议", value: "AES-256-GCM", mono: true },
                  { id: "dir", label: "本机数据目录", value: "~/.silan-data", mono: true },
                  { id: "ver", label: "快照版本", value: "v2.6 · 健康" },
                ]}
              />
            </FramePanel>
          </Frame>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-filter-bar") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <div className="flex w-full max-w-2xl flex-col gap-4">
          <FilterBar
            fields={FILTER_FIELDS}
            value={filters}
            onValueChange={setFilters}
            trailing={
              <span className="font-mono text-xs tabular-nums text-muted-foreground">
                已启用 {filters.length} 项条件
              </span>
            }
          />
          <div className="rounded-xl border border-border/75 bg-surface-subtle/50 p-4 text-xs text-muted-foreground">
            {filters.length === 0
              ? "当前展示全部文档与记录，点击「+ 筛选」按空间或状态叠加过滤条件。"
              : `当前筛选组合：${filters.map((f) => `${f.key}=${f.value}`).join(" · ")}`}
          </div>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-secret-field") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <div className="flex w-full max-w-lg flex-col gap-5">
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-foreground">Vault 只读密钥（默认脱敏）</span>
            <SecretField
              defaultValue="sk-silan-vault-9f2a8c4e71b0"
              readOnly
              onCopy={() => toastManager.add({ title: "已复制密钥至剪贴板", type: "success" })}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-foreground">可编辑外部令牌输入框</span>
            <SecretField
              value={apiSecret}
              onValueChange={setApiSecret}
              aria-label="外部连接器令牌"
              onCopy={() => toastManager.add({ title: "已复制连接器令牌", type: "info" })}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-foreground">跨设备一次性配对码</span>
            <CopyField
              value="PAIR-8492-K7M4-X9"
              onCopy={() => toastManager.add({ title: "已复制一次性配对码", type: "success" })}
            />
          </div>
        </div>
      </AtomicDocStage>
    );
  }

  return (
    <AtomicDocStage
      category={meta.groupLabel}
      title={meta.title}
      subtitle={meta.subtitle}
      summary={meta.summary}
      doc={doc}
      theme={theme}
      surface="tray"
    >
      <div className="flex w-full max-w-xl flex-col gap-5 rounded-[14px] border border-border/80 bg-card p-5 shadow-card">
        <QuotaMeter
          label="本机加密存储空间"
          usedLabel="6.4 GB"
          totalLabel="20 GB"
          percent={32}
          segments={[
            { id: "notes", label: "文档与笔记", percent: 14, valueLabel: "2.8 GB", tone: "primary" },
            { id: "media", label: "原件与附件", percent: 12, valueLabel: "2.4 GB", tone: "secondary" },
            { id: "snap", label: "加密快照", percent: 6, valueLabel: "1.2 GB", tone: "neutral" },
          ]}
        />
        <div className="h-px bg-border/70" />
        <QuotaMeter
          label="本月自主整理认知预算"
          usedLabel="82%"
          totalLabel="100%"
          percent={82}
          hint="达到 90% 时将暂停后台自动整理，转为手动确认触发。"
        />
      </div>
    </AtomicDocStage>
  );
}
