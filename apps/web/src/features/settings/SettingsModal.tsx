import { useEffect, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { HardDrive, Keyboard, SlidersHorizontal, X } from "@/ui/icons";
import { useSilanReducedMotion } from "@/ui/SilanMotionProvider";
import type {
  DaemonConnectionStatus,
  PrivacyAuditResponse,
  ProviderProbeOverview,
  RuntimeModelSettings,
  RuntimeModelSettingsResponse,
  SpendSummaryResponse,
} from "@/api/silanTypes";
import type { DaemonSectionErrors } from "@/hooks/daemonHydrate";
import type { ThemeMode } from "@/hooks/useViewportAndShortcuts";
import { AppearanceFluencySection } from "@/features/settings/AppearanceFluencySection";
import { BackupDownloadSection } from "@/features/settings/BackupDownloadSection";
import { ConnectionsDevicesSection } from "@/features/settings/ConnectionsDevicesSection";
import { ModelRoutingSection } from "@/features/settings/ModelRoutingSection";
import { PrivacyConsoleSection } from "@/features/settings/PrivacyConsoleSection";
import { ShortcutsSection } from "@/features/settings/ShortcutsSection";
import type {
  ActionOutcome,
  AuthSessionInfo,
  BotRecord,
  DaemonSyncState,
  PairedDeviceRecord,
  SpaceItem,
  SpaceNote,
  VaultKeyRecord,
} from "@/types/domain";
import { OverlayModal } from "@/ui/OverlayModal";
import { SilanUiIcon } from "@/ui/SilanUiIcon";
import { cn } from "@/lib/cn";

export type SettingsTabId = "general" | "models" | "connections" | "privacy" | "backup" | "shortcuts";

export const SETTINGS_NAV_TABS: { id: SettingsTabId; label: string; icon: (active: boolean) => ReactNode }[] = [
  { id: "general", label: "常规", icon: (a) => <SlidersHorizontal size={15} weight={a ? "duotone" : "regular"} /> },
  { id: "models", label: "模型", icon: (a) => <SilanUiIcon name="model-routing" size={15} active={a} /> },
  { id: "connections", label: "连接与设备", icon: (a) => <SilanUiIcon name="devices" size={15} active={a} /> },
  { id: "privacy", label: "隐私与权限", icon: (a) => <SilanUiIcon name="privacy" size={15} active={a} /> },
  { id: "backup", label: "数据与备份", icon: (a) => <HardDrive size={15} weight={a ? "duotone" : "regular"} /> },
  { id: "shortcuts", label: "快捷键", icon: (a) => <Keyboard size={15} weight={a ? "duotone" : "regular"} /> },
];

export type SettingsModalProps = {
  open: boolean;
  initialTab?: SettingsTabId;
  activeSpaceId?: string | null;
  bots?: BotRecord[];
  themeMode: ThemeMode;
  onChangeThemeMode: (mode: ThemeMode) => void;
  daemonState: DaemonSyncState;
  daemonStatus: DaemonConnectionStatus;
  daemonVersion: string | null;
  authSession: AuthSessionInfo | null;
  spaces: SpaceItem[];
  notesBySpace: Record<string, SpaceNote[]>;
  memoriesCount: number;
  privacyAudit: PrivacyAuditResponse | null;
  spendSummary: SpendSummaryResponse | null;
  providerOverview: ProviderProbeOverview | null;
  modelSettings: RuntimeModelSettingsResponse | null;
  sectionErrors: DaemonSectionErrors;
  vaultKeys: VaultKeyRecord[];
  pairedDevices: PairedDeviceRecord[];
  onSaveModelSettings: (settings: RuntimeModelSettings) => Promise<ActionOutcome>;
  onShredCompartment: (compartmentId: string) => Promise<ActionOutcome>;
  onRefreshDaemon: () => Promise<boolean>;
  onLogout?: () => Promise<ActionOutcome>;
  onClose: () => void;
  onNotify: (msg: string) => void;
};

/**
 * Floating 6-Tab Settings Modal (`silan-v04-settings-models-devices.html`):
 * `常规 / 模型 / 连接与设备 / 隐私与权限 / 数据与备份 / 快捷键` inside `<OverlayModal>`.
 */
export function SettingsModal(p: SettingsModalProps) {
  const [tab, setTab] = useState<SettingsTabId>(p.initialTab ?? "general");
  const daemonReady = p.daemonState === "ready";
  const activeMeta = SETTINGS_NAV_TABS.find((t) => t.id === tab) ?? SETTINGS_NAV_TABS[0];
  const reduced = useSilanReducedMotion();

  useEffect(() => {
    if (p.open && p.initialTab) setTab(p.initialTab);
  }, [p.initialTab, p.open]);

  if (!p.open) return null;

  return (
    <OverlayModal
      open={p.open}
      label="设置"
      maxWidthClass="max-w-[800px]"
      panelClassName="settings-dialog-shell flex flex-col md:flex-row"
      onClose={p.onClose}
    >
      {/* Mobile Header + Compact Pill Tabs */}
      <div className="flex shrink-0 items-center justify-between px-4 pt-3 pb-2 md:hidden">
        <span className="text-read font-medium text-ink">设置</span>
        <button type="button" aria-label="关闭设置" onClick={p.onClose} className="flex size-7 items-center justify-center rounded-control text-ink-3 hover:bg-hover hover:text-ink">
          <X size={15} />
        </button>
      </div>
      <div role="tablist" aria-label="设置分类" className="flex shrink-0 gap-1.5 overflow-x-auto border-b border-line-soft px-4 pb-2.5 [scrollbar-width:none] md:hidden">
        {SETTINGS_NAV_TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            type="button"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={cn(
              "h-7 shrink-0 rounded-full px-3 text-meta transition-colors",
              tab === t.id ? "bg-ink font-medium text-surface" : "bg-inset text-ink-2",
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Desktop Left Rail (188px, ultra-clean) */}
      <nav aria-label="设置导航" className="hidden w-[188px] shrink-0 flex-col gap-0.5 border-r border-line-soft bg-canvas px-2.5 py-3.5 md:flex">
        <div className="mb-2 px-2.5 text-ui font-medium text-ink">设置</div>
        {SETTINGS_NAV_TABS.map((t) => {
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              aria-current={active ? "page" : undefined}
              onClick={() => setTab(t.id)}
              className={cn(
                "flex h-8.5 w-full items-center gap-2.5 rounded-row px-2.5 text-left text-ui transition-colors duration-micro",
                active ? "bg-hover-2 font-medium text-ink" : "text-ink-2 hover:bg-hover hover:text-ink",
              )}
            >
              <span className={active ? "text-accent" : "text-ink-3"}>{t.icon(active)}</span>
              <span>{t.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Right Single-Column Hairline Pane */}
      <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface">
        <header className="hidden h-[52px] shrink-0 items-center justify-between border-b border-line-soft px-6 md:flex">
          <h2 className="text-read font-medium text-ink">{activeMeta.label}</h2>
          <button type="button" aria-label="关闭设置 (Esc)" title="关闭 (Esc)" onClick={p.onClose} className="flex size-7 items-center justify-center rounded-control text-ink-3 transition-colors hover:bg-hover hover:text-ink">
            <X size={15} />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-1 pb-7 md:px-6">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={tab}
              initial={reduced ? false : { opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduced ? undefined : { opacity: 0, y: -2 }}
              transition={{ duration: reduced ? 0 : 0.14, ease: "easeOut" }}
            >
              {tab === "general" && (
                <AppearanceFluencySection
                  themeMode={p.themeMode}
                  onChangeThemeMode={p.onChangeThemeMode}
                  daemonState={p.daemonState}
                  daemonStatus={p.daemonStatus}
                  daemonVersion={p.daemonVersion}
                  authSession={p.authSession}
                  onRefreshDaemon={p.onRefreshDaemon}
                  onNotify={p.onNotify}
                />
              )}

              {tab === "models" && (
                <ModelRoutingSection
                  daemonReady={daemonReady}
                  modelSettings={p.modelSettings}
                  providerOverview={p.providerOverview}
                  vaultKeys={p.vaultKeys}
                  sectionError={p.sectionErrors.modelSettings}
                  bots={p.bots}
                  onSaveModelSettings={p.onSaveModelSettings}
                  onRefreshDaemon={p.onRefreshDaemon}
                  onNotify={p.onNotify}
                />
              )}

              {tab === "connections" && (
                <ConnectionsDevicesSection
                  daemonReady={daemonReady}
                  spaces={p.spaces}
                  activeSpaceId={p.activeSpaceId}
                  pairedDevices={p.pairedDevices}
                  onRefreshDaemon={p.onRefreshDaemon}
                  onNotify={p.onNotify}
                />
              )}

              {tab === "privacy" && (
                <PrivacyConsoleSection
                  daemonReady={daemonReady}
                  spaces={p.spaces}
                  activeSpaceId={p.activeSpaceId}
                  pairedDevices={p.pairedDevices}
                  vaultKeys={p.vaultKeys}
                  audit={p.privacyAudit}
                  spendSummary={p.spendSummary}
                  auditError={p.sectionErrors.privacy}
                  onShredCompartment={p.onShredCompartment}
                  onRefreshDaemon={p.onRefreshDaemon}
                  onLogout={p.onLogout}
                  onNotify={p.onNotify}
                />
              )}

              {tab === "backup" && (
                <BackupDownloadSection
                  daemonReady={daemonReady}
                  spaces={p.spaces}
                  notesBySpace={p.notesBySpace}
                  memoriesCount={p.memoriesCount}
                  audit={p.privacyAudit}
                  onShredCompartment={p.onShredCompartment}
                  onNotify={p.onNotify}
                />
              )}

              {tab === "shortcuts" && <ShortcutsSection />}
            </motion.div>
          </AnimatePresence>
        </div>
      </section>
    </OverlayModal>
  );
}
