import { memo } from "react";
import { Toaster } from "sonner";
import type {
  DaemonConnectionStatus,
  PrivacyAuditResponse,
  ProviderProbeOverview,
  RuntimeModelSettings,
  RuntimeModelSettingsResponse,
  SpendSummaryResponse,
} from "@/api/silanTypes";
import { AllSpacesModal } from "@/components/AllSpacesModal";
import { CommandPalette } from "@/components/CommandPalette";
import { SettingsModal } from "@/features/settings/SettingsModal";
import type { DaemonSectionErrors } from "@/hooks/daemonHydrate";
import type { CommandJumpTarget } from "@/hooks/useSilanSession";
import type { ThemeMode } from "@/hooks/useViewportAndShortcuts";
import type {
  ActionOutcome,
  AuthSessionInfo,
  BotRecord,
  DaemonSyncState,
  PairedDeviceRecord,
  Persona,
  SpaceCommitment,
  SpaceDeliberation,
  SpaceItem,
  SpaceNote,
  VaultKeyRecord,
  WhiteBoxMemory,
} from "@/types/domain";

export const AppOverlays = memo(function AppOverlays({
  commandOpen,
  allSpacesOpen,
  settingsModalOpen,
  activeSpaceId,
  spaces,
  bots,
  pinnedSpaceIds,
  memories,
  notesBySpace,
  delibsBySpace,
  commitments,
  dark,
  themeMode,
  daemonState,
  daemonStatus,
  daemonVersion,
  authSession,
  privacyAudit,
  spendSummary,
  providerOverview,
  modelSettings,
  sectionErrors,
  vaultKeys,
  pairedDevices,
  onCloseCommand,
  onCloseAllSpaces,
  onOpenSettings,
  onCloseSettings,
  onChangeThemeMode,
  onSelectSpace,
  onCreateSpace,
  onTogglePinSpace,
  onArchiveOrWakeSpace,
  onSelectPersona,
  onJumpEntity,
  onSaveModelSettings,
  onShredCompartment,
  onRefreshDaemon,
  onLogout,
  onNewChat,
  onToggleDark,
  onNotify,
}: {
  commandOpen: boolean;
  allSpacesOpen: boolean;
  settingsModalOpen: boolean;
  activeSpaceId: string | null;
  spaces: SpaceItem[];
  bots: BotRecord[];
  pinnedSpaceIds: Record<string, boolean>;
  memories: WhiteBoxMemory[];
  notesBySpace: Record<string, SpaceNote[]>;
  delibsBySpace: Record<string, SpaceDeliberation[]>;
  commitments: SpaceCommitment[];
  dark: boolean;
  themeMode: ThemeMode;
  daemonState: DaemonSyncState;
  daemonStatus: DaemonConnectionStatus;
  daemonVersion: string | null;
  authSession: AuthSessionInfo | null;
  privacyAudit: PrivacyAuditResponse | null;
  spendSummary: SpendSummaryResponse | null;
  providerOverview: ProviderProbeOverview | null;
  modelSettings: RuntimeModelSettingsResponse | null;
  sectionErrors: DaemonSectionErrors;
  vaultKeys: VaultKeyRecord[];
  pairedDevices: PairedDeviceRecord[];
  onCloseCommand: () => void;
  onCloseAllSpaces: () => void;
  onOpenSettings: () => void;
  onCloseSettings: () => void;
  onChangeThemeMode: (mode: ThemeMode) => void;
  onSelectSpace: (id: string | null) => void;
  onCreateSpace: (input: { name: string; description?: string; mountedFolder?: string }) => Promise<ActionOutcome<SpaceItem>>;
  onTogglePinSpace: (id: string) => void;
  onArchiveOrWakeSpace: (id: string, next: "active" | "archived") => Promise<ActionOutcome>;
  onSelectPersona: (p: Persona) => void;
  onJumpEntity: (t: CommandJumpTarget) => void;
  onSaveModelSettings: (settings: RuntimeModelSettings) => Promise<ActionOutcome>;
  onShredCompartment: (compartmentId: string) => Promise<ActionOutcome>;
  onRefreshDaemon: () => Promise<boolean>;
  onLogout?: () => Promise<ActionOutcome>;
  onNewChat: () => void;
  onToggleDark: () => void;
  onNotify: (msg: string) => void;
}) {
  return (
    <>
      <Toaster
        position="bottom-center"
        toastOptions={{
          unstyled: true,
          classNames: { toast: "silan-toast-item" },
        }}
      />

      <CommandPalette
        open={commandOpen}
        spaces={spaces}
        bots={bots}
        memories={memories}
        notesBySpace={notesBySpace}
        delibsBySpace={delibsBySpace}
        commitments={commitments}
        dark={dark}
        onSelectSpace={onSelectSpace}
        onSelectPersona={onSelectPersona}
        onJumpEntity={onJumpEntity}
        onOpenSettings={onOpenSettings}
        onNewChat={onNewChat}
        onToggleDark={onToggleDark}
        onClose={onCloseCommand}
      />

      <AllSpacesModal
        open={allSpacesOpen}
        activeSpaceId={activeSpaceId}
        spaces={spaces}
        pinnedSpaceIds={pinnedSpaceIds}
        onSelectSpace={(id) => onSelectSpace(id)}
        onCreateSpace={onCreateSpace}
        onTogglePin={onTogglePinSpace}
        onArchiveOrWakeSpace={onArchiveOrWakeSpace}
        onNotify={onNotify}
        onClose={onCloseAllSpaces}
      />

      <SettingsModal
        open={settingsModalOpen}
        themeMode={themeMode}
        onChangeThemeMode={onChangeThemeMode}
        daemonState={daemonState}
        daemonStatus={daemonStatus}
        daemonVersion={daemonVersion}
        authSession={authSession}
        spaces={spaces}
        notesBySpace={notesBySpace}
        memoriesCount={memories.length}
        privacyAudit={privacyAudit}
        spendSummary={spendSummary}
        providerOverview={providerOverview}
        modelSettings={modelSettings}
        sectionErrors={sectionErrors}
        vaultKeys={vaultKeys}
        pairedDevices={pairedDevices}
        onSaveModelSettings={onSaveModelSettings}
        onShredCompartment={onShredCompartment}
        onRefreshDaemon={onRefreshDaemon}
        onLogout={onLogout}
        onClose={onCloseSettings}
        onNotify={onNotify}
      />
    </>
  );
});
