import { lazy, Suspense } from "react";
import type { Space } from "@silan/contracts";
import { CommandPalette, type CommandPaletteItem } from "@silan/ui/components";
import { BetaFeedbackDialog } from "./BetaFeedbackDialog.tsx";
import type { SettingsTab, ThemeChoice } from "./SettingsDialogView.tsx";
import { SpaceGovernanceDrawers, type SpaceDrawerKind } from "./SpaceGovernanceDrawers.tsx";

const LazyQuickCaptureModal = lazy(() =>
  import("./QuickCaptureModal.tsx").then((m) => ({ default: m.QuickCaptureModal })),
);
const LazySettingsDialogView = lazy(() =>
  import("./SettingsDialogView.tsx").then((m) => ({ default: m.SettingsDialogView })),
);

export interface AppShellOverlaysProps {
  readonly activeSpace: Space | null;
  readonly activeSpaceId: string | null;
  readonly spaces: readonly Space[];
  readonly labMode: boolean;
  readonly renderMobileGovernanceDrawers?: boolean;
  readonly activeDrawer: SpaceDrawerKind | null;
  readonly onCloseDrawer: () => void;
  readonly onSelectDrawer?: (drawer: SpaceDrawerKind) => void;
  readonly activeConversationId: string | null;
  readonly onSelectConversation: (convId: string) => void;
  readonly onStartNewConversation: () => void;
  readonly onDeletedConversation: (convId: string) => void;
  readonly onResumeRecovery: (input: {
    readonly conversationId: string;
    readonly batchId: string;
    readonly suspendedFiberId: string;
  }) => void;
  readonly onOpenNoteId: (noteId: string) => void;
  readonly onApplyDelegationPrompt: (prompt: string) => void;
  readonly onSpaceUpdated: (updated: Space) => void;
  readonly onSpaceImported: (imported: Space) => void;
  readonly quickCaptureOpen: boolean;
  readonly onQuickCaptureOpenChange: (open: boolean) => void;
  readonly onSendCaptureToSilan: (text: string, spaceId?: string) => void;
  readonly onCaptureComplete: (spaceId: string) => void;
  readonly paletteOpen: boolean;
  readonly onPaletteOpenChange: (open: boolean) => void;
  readonly paletteItems: readonly CommandPaletteItem[];
  readonly onPaletteQueryChange: (query: string) => void;
  readonly settingsOpen: boolean;
  readonly onSettingsOpenChange: (open: boolean) => void;
  readonly settingsTab?: SettingsTab;
  readonly theme: ThemeChoice;
  readonly onThemeChange: (theme: ThemeChoice) => void;
  readonly onMountFolder: (spaceId: string, folderPath: string) => Promise<void>;
  readonly onForgetSpace: (spaceId: string) => Promise<void>;
  readonly onSettingsSaved: () => void;
  readonly onSpacesChanged: () => void;
  readonly onLogout?: () => Promise<void>;
  readonly connectedDeviceLabel?: string | null;
  readonly onSwitchDevice?: () => void;
  readonly onSignOutCloud?: () => Promise<void>;
  readonly feedbackOpen?: boolean;
  readonly onFeedbackOpenChange?: (open: boolean) => void;
  readonly currentRouteLabel?: string;
  readonly onToast: (msg: string) => void;
}

export function AppShellOverlays({
  activeSpace,
  activeSpaceId,
  spaces,
  labMode,
  renderMobileGovernanceDrawers = true,
  activeDrawer,
  onCloseDrawer,
  onSelectDrawer,
  activeConversationId,
  onSelectConversation,
  onStartNewConversation,
  onDeletedConversation,
  onResumeRecovery,
  onOpenNoteId,
  onApplyDelegationPrompt,
  onSpaceUpdated,
  onSpaceImported,
  quickCaptureOpen,
  onQuickCaptureOpenChange,
  onSendCaptureToSilan,
  onCaptureComplete,
  paletteOpen,
  onPaletteOpenChange,
  paletteItems,
  onPaletteQueryChange,
  settingsOpen,
  onSettingsOpenChange,
  settingsTab,
  theme,
  onThemeChange,
  onMountFolder,
  onForgetSpace,
  onSettingsSaved,
  onSpacesChanged,
  onLogout,
  connectedDeviceLabel,
  onSwitchDevice,
  onSignOutCloud,
  feedbackOpen = false,
  onFeedbackOpenChange,
  currentRouteLabel = "工作区",
  onToast,
}: AppShellOverlaysProps) {
  return (
    <>
      {renderMobileGovernanceDrawers ? (
        <SpaceGovernanceDrawers
          activeDrawer={activeDrawer}
          onClose={onCloseDrawer}
          onSelectDrawer={onSelectDrawer}
          space={activeSpace}
          labMode={labMode}
          activeConversationId={activeConversationId}
          onSelectConversation={onSelectConversation}
          onStartNewConversation={onStartNewConversation}
          onDeletedConversation={onDeletedConversation}
          onResumeRecovery={onResumeRecovery}
          onOpenNoteId={onOpenNoteId}
          onApplyDelegationPrompt={onApplyDelegationPrompt}
          onSpaceUpdated={onSpaceUpdated}
          onSpaceImported={onSpaceImported}
          onForgetSpace={onForgetSpace}
          onToast={onToast}
        />
      ) : null}

      {quickCaptureOpen ? (
        <Suspense fallback={null}>
          <LazyQuickCaptureModal
            open={quickCaptureOpen}
            onOpenChange={onQuickCaptureOpenChange}
            spaces={spaces}
            activeSpaceId={activeSpaceId}
            onOpenNote={(_spaceId, noteId) => {
              onQuickCaptureOpenChange(false);
              onOpenNoteId(noteId);
            }}
            onSendToSilan={onSendCaptureToSilan}
            onCaptureComplete={onCaptureComplete}
            onToast={onToast}
          />
        </Suspense>
      ) : null}

      <CommandPalette
        open={paletteOpen}
        onOpenChange={onPaletteOpenChange}
        items={paletteItems}
        onQueryChange={onPaletteQueryChange}
      />

      {settingsOpen ? (
        <Suspense fallback={null}>
          <LazySettingsDialogView
            open={settingsOpen}
            onOpenChange={onSettingsOpenChange}
            activeSpace={activeSpace}
            spaces={spaces}
            activeSpaceId={activeSpaceId}
            initialTab={settingsTab}
            theme={theme}
            onThemeChange={onThemeChange}
            onMountFolder={onMountFolder}
            onForgetSpace={onForgetSpace}
            onSettingsSaved={onSettingsSaved}
            onSpacesChanged={onSpacesChanged}
            onLogout={onLogout}
            connectedDeviceLabel={connectedDeviceLabel}
            onSwitchDevice={onSwitchDevice}
            onSignOutCloud={onSignOutCloud}
            onToast={onToast}
          />
        </Suspense>
      ) : null}

      {onFeedbackOpenChange ? (
        <BetaFeedbackDialog
          open={feedbackOpen}
          onOpenChange={onFeedbackOpenChange}
          currentRouteLabel={currentRouteLabel}
          onToast={onToast}
        />
      ) : null}
    </>
  );
}
