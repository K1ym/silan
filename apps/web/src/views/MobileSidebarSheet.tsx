import type { CanvasDocument, NoteDocument, Space } from "@silan/contracts";
import { SilanLogo } from "@silan/ui/brand";
import { Badge, Drawer, Icon } from "@silan/ui/components";
import type { PrimaryDestination } from "./AppSidebar.tsx";
import { SidebarSpacesSection } from "./SidebarSpacesSection.tsx";

export interface MobileSidebarSheetProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly spaces: readonly Space[];
  readonly archivedSpaces: readonly Space[];
  readonly activeSpace: Space | null;
  readonly destination: PrimaryDestination;
  readonly inStudio: boolean;
  readonly allNotes: readonly NoteDocument[];
  readonly allCanvases: readonly CanvasDocument[];
  readonly activeNoteId: string | null;
  readonly activeCanvasId: string | null;
  readonly todayDayNum: number;
  readonly totalArtifacts: number;
  readonly wikiCount: number;
  readonly botCount: number;
  readonly pendingCount: number;
  readonly isDark: boolean;
  readonly connectedDeviceLabel?: string | null;
  readonly onSwitchDevice?: () => void;
  readonly onSelectDestination: (dest: PrimaryDestination) => void;
  readonly onSelectSpace: (spaceId: string) => void;
  readonly onCreateSpace: (name: string) => Promise<void>;
  readonly onWakeSpace?: (spaceId: string) => Promise<void>;
  readonly onOpenQuickCapture?: () => void;
  readonly onOpenNote: (noteId: string) => void;
  readonly onOpenCanvas: (canvasId: string) => void;
  readonly onViewAllSpaceArtifacts?: (spaceId: string) => void;
  readonly onOpenSearch: () => void;
  readonly onOpenSettings: () => void;
  readonly onOpenFeedback: () => void;
  readonly onToggleTheme?: () => void;
}

export function MobileSidebarSheet({
  open,
  onOpenChange,
  spaces,
  archivedSpaces,
  activeSpace,
  destination,
  inStudio,
  allNotes,
  allCanvases,
  activeNoteId,
  activeCanvasId,
  todayDayNum,
  totalArtifacts,
  wikiCount,
  botCount,
  pendingCount,
  isDark,
  connectedDeviceLabel,
  onSwitchDevice,
  onSelectDestination,
  onSelectSpace,
  onCreateSpace,
  onWakeSpace,
  onOpenQuickCapture,
  onOpenNote,
  onOpenCanvas,
  onViewAllSpaceArtifacts,
  onOpenSearch,
  onOpenSettings,
  onOpenFeedback,
  onToggleTheme,
}: MobileSidebarSheetProps) {
  const isChatActive = destination === "chat" && !inStudio;
  const isBotsActive = destination === "bots" && !inStudio;
  const isTodayActive = destination === "today" && !inStudio;
  const isArtifactsActive = destination === "artifacts" && !inStudio;
  const isKnowledgeActive = destination === "knowledge" && !inStudio;
  const isSharedActive = destination === "shared-spaces" && !inStudio;

  const selectFromSheet = (dest: PrimaryDestination) => {
    onSelectDestination(dest);
    onOpenChange(false);
  };

  const cellClass = (active: boolean) =>
    `min-h-11 px-3 rounded-control flex items-center justify-between gap-2 text-left text-caption transition-colors cursor-pointer ${
      active
        ? "bg-accent-soft text-accent-text font-semibold"
        : "bg-recessed/70 text-ink hover:bg-surface-hover"
    }`;

  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      side="bottom"
      title="切换空间与导航"
      popupClassName="w-full max-w-[560px] max-h-[82%] rounded-t-card bg-surface outline-none flex flex-col overflow-hidden"
    >
      <div className="w-full flex flex-col bg-surface select-none pb-[max(16px,env(safe-area-inset-bottom))]">
        <div className="px-4 pt-2 pb-3 flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              onOpenSearch();
              onOpenChange(false);
            }}
            className="flex-1 min-w-0 h-10 px-4 rounded-pill bg-recessed text-ink-muted hover:text-ink flex items-center gap-2 text-caption transition-colors cursor-pointer"
          >
            <Icon name="search" size="md" className="shrink-0" />
            <span className="truncate">搜索…</span>
          </button>
          {onOpenQuickCapture ? (
            <button
              type="button"
              aria-label="快速录入"
              onClick={() => {
                onOpenChange(false);
                onOpenQuickCapture();
              }}
              className="size-10 rounded-pill bg-recessed text-ink-secondary hover:text-ink inline-flex items-center justify-center shrink-0 cursor-pointer"
            >
              <Icon name="sparkles" size="md" />
            </button>
          ) : null}
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-4 pb-3 space-y-4">
          <nav aria-label="快捷导航" className="grid grid-cols-2 gap-2">
            <button type="button" onClick={() => selectFromSheet("chat")} className={cellClass(isChatActive)}>
              <span className="inline-flex items-center gap-2 min-w-0">
                <SilanLogo variant="cobalt" size={16} decorative className="shrink-0" />
                <span className="truncate">思岚对话</span>
              </span>
              {pendingCount > 0 ? (
                <Badge tone="confirm" size="xs" dot className="tabular-nums">
                  {pendingCount}
                </Badge>
              ) : null}
            </button>

            <button type="button" onClick={() => selectFromSheet("bots")} className={cellClass(isBotsActive)}>
              <span className="inline-flex items-center gap-2 min-w-0">
                <Icon name="bot" size="sm" className="text-accent shrink-0" />
                <span className="truncate">协作</span>
              </span>
              {botCount > 0 ? (
                <Badge tone="neutral" size="xs" className="tabular-nums">
                  {botCount}
                </Badge>
              ) : null}
            </button>

            <button type="button" onClick={() => selectFromSheet("today")} className={cellClass(isTodayActive)}>
              <span className="inline-flex items-center gap-2 min-w-0">
                <span
                  aria-hidden="true"
                  className={`size-5 rounded-sm inline-flex items-center justify-center text-micro font-semibold tabular-nums shrink-0 ${
                    isTodayActive ? "bg-accent text-accent-fg" : "bg-accent-soft text-accent-text"
                  }`}
                >
                  {todayDayNum}
                </span>
                <span className="truncate">今天</span>
              </span>
            </button>

            <button type="button" onClick={() => selectFromSheet("artifacts")} className={cellClass(isArtifactsActive)}>
              <span className="inline-flex items-center gap-2 min-w-0">
                <Icon name="layoutGrid" size="sm" className="text-accent shrink-0" />
                <span className="truncate">成果</span>
              </span>
              {totalArtifacts > 0 ? (
                <Badge tone="neutral" size="xs" className="tabular-nums">
                  {totalArtifacts}
                </Badge>
              ) : null}
            </button>

            <button type="button" onClick={() => selectFromSheet("knowledge")} className={cellClass(isKnowledgeActive)}>
              <span className="inline-flex items-center gap-2 min-w-0">
                <Icon name="bookMarked" size="sm" className="text-accent shrink-0" />
                <span className="truncate">知识库</span>
              </span>
              {wikiCount > 0 ? (
                <Badge tone="neutral" size="xs" className="tabular-nums">
                  {wikiCount}
                </Badge>
              ) : null}
            </button>

            <button type="button" onClick={() => selectFromSheet("shared-spaces")} className={cellClass(isSharedActive)}>
              <span className="inline-flex items-center gap-2 min-w-0">
                <Icon name="users" size="sm" className="text-accent shrink-0" />
                <span className="truncate">共享空间</span>
              </span>
            </button>
          </nav>

          <SidebarSpacesSection
            variant="sheet"
            spaces={spaces}
            archivedSpaces={archivedSpaces}
            activeSpace={activeSpace}
            destination={destination}
            allNotes={allNotes}
            allCanvases={allCanvases}
            activeNoteId={activeNoteId}
            activeCanvasId={activeCanvasId}
            onSelectSpace={onSelectSpace}
            onCreateSpace={onCreateSpace}
            onWakeSpace={onWakeSpace}
            onOpenNote={onOpenNote}
            onOpenCanvas={onOpenCanvas}
            onViewAllSpaceArtifacts={onViewAllSpaceArtifacts}
            onCloseSheet={() => onOpenChange(false)}
          />
        </div>

        <div className="px-4 pt-3 border-t border-hairline flex items-center justify-between gap-2 shrink-0">
          {connectedDeviceLabel && onSwitchDevice ? (
            <button
              type="button"
              onClick={() => {
                onOpenChange(false);
                onSwitchDevice();
              }}
              className="h-9 px-2 rounded-sm hover:bg-surface-hover flex items-center gap-2 min-w-0 text-micro text-ink-secondary hover:text-ink transition-colors cursor-pointer"
            >
              <span className="size-2 rounded-pill bg-success-dot shrink-0" aria-hidden="true" />
              <span className="truncate">{connectedDeviceLabel}</span>
              <span className="text-accent-text shrink-0">切换</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                onOpenChange(false);
                onOpenFeedback();
              }}
              className="h-9 px-2 rounded-sm hover:bg-surface-hover flex items-center gap-1.5 text-micro text-ink-secondary hover:text-ink transition-colors cursor-pointer"
            >
              <Icon name="message" size="sm" />
              <span>内测反馈</span>
            </button>
          )}
          <div className="flex items-center gap-1 shrink-0">
            {onToggleTheme ? (
              <button
                type="button"
                aria-label={isDark ? "切换到浅色主题" : "切换到深色主题"}
                onClick={onToggleTheme}
                className="size-9 rounded-sm text-ink-muted hover:text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
              >
                <Icon name={isDark ? "sun" : "moon"} size="sm" />
              </button>
            ) : null}
            <button
              type="button"
              aria-label="打开设置"
              onClick={() => {
                onOpenSettings();
                onOpenChange(false);
              }}
              className="h-9 px-3 rounded-sm text-caption text-ink-secondary hover:text-ink hover:bg-surface-hover inline-flex items-center gap-1 transition-colors cursor-pointer"
            >
              <Icon name="settings" size="sm" />
              <span>设置</span>
            </button>
          </div>
        </div>
      </div>
    </Drawer>
  );
}
