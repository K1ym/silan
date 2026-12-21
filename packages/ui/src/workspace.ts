export * from "./workspace.tsx";

export {
  hasSharedSpaces,
  SidebarSpacesListView,
  type SidebarSpaceItem,
  type SidebarThreadItem,
  type SidebarSpacesListViewProps,
} from "./workspace/SidebarSpacesListView.tsx";
export {
  nextDeleteConfirmId,
  NavigationRailView,
  ExpandedNavigationView,
  type SidebarNavKey,
  type DeleteConfirmAction,
  type SidebarSharedViewProps,
  type NavigationRailViewProps,
  type ExpandedNavigationViewProps,
} from "./workspace/SidebarView.tsx";
export {
  AppTopbarView,
  type AppTopbarDaemonState,
  type AppTopbarPersona,
  type AppTopbarViewProps,
} from "./workspace/AppTopbarView.tsx";
export {
  CommandPaletteView,
  type CommandPaletteItem,
  type CommandPaletteGroup,
  type CommandPaletteViewProps,
} from "./workspace/CommandPaletteView.tsx";
export {
  HeroStageView,
  type HeroStageSuggestion,
  type HeroStageAction,
  type HeroStageViewProps,
} from "./workspace/HeroStageView.tsx";
export {
  resolveTuckedTrayMode,
  TuckedTrayView,
  type TuckedTrayApprovalItem,
  type TuckedTrayExecutionItem,
  type TuckedTrayPersonaItem,
  type TuckedTrayPlanItem,
  type TuckedTrayFollowupItem,
  type TuckedTrayMode,
  type ResolveTuckedTrayInput,
  type TuckedTrayViewProps,
} from "./workspace/TuckedTrayView.tsx";

export {
  sanitizeNoteLinkHref,
  NoteBubbleMenuView,
  type NoteBubbleHeadingLevel,
  type NoteBubbleActiveMarks,
  type NoteBubbleMenuViewProps,
} from "./workspace/NoteBubbleMenuView.tsx";
export {
  NOTE_SLASH_MENU_ITEMS,
  filterNoteSlashItems,
  NoteSlashMenuView,
  type NoteSlashMenuItem,
  type NoteSlashMenuViewProps,
} from "./workspace/NoteSlashMenuView.tsx";
export {
  NOTE_BLOCK_CONVERTIBLE_TYPES,
  canDeleteNoteBlock,
  NoteBlockMenuView,
  type NoteBlockConvertTarget,
  type NoteBlockMenuViewProps,
} from "./workspace/NoteBlockMenuView.tsx";
export {
  NoteEdgeMarginsView,
  type NoteMarginStatus,
  type NoteMarginItem,
  type NoteEdgeMarginsViewProps,
} from "./workspace/NoteEdgeMarginsView.tsx";
export {
  formatCalendarDateKey,
  shiftCalendarDate,
  TodayCalendarView,
  type TodayCalendarMode,
  type TodayCalendarEvent,
  type TodayCalendarViewProps,
} from "./workspace/TodayCalendarView.tsx";
export {
  dailyTagForDateKey,
  TodayDayCard,
  type TodayDaySpaceOption,
  type TodayDayEntry,
  type TodayDayReceipt,
  type TodayDayCardProps,
} from "./workspace/TodayDayCard.tsx";
export {
  TRUST_CELL_MIN_FILES,
  TRUST_CELL_MAX_FILES,
  clampMaxFilesPerAction,
  isEnvelopeWidening,
  describeTrustCellActionClass,
  describeTrustCellEventKind,
  TrustCellCard,
  TrustCellListView,
  type TrustCellState,
  type TrustCellEffectClass,
  type TrustCellEventKind,
  type TrustCellEnvelope,
  type TrustCellEnvelopeOption,
  type TrustCellEventItem,
  type TrustCellEventsState,
  type TrustCellItem,
  type TrustCellSpaceOption,
  type TrustCellCardProps,
  type TrustCellListViewProps,
} from "./workspace/TrustCellCard.tsx";
export {
  buildDefaultMergedMarkdown,
  SharedConflictCard,
  type SharedConflictDraft,
  type SharedConflictActionLabels,
  type SharedConflictCardProps,
} from "./workspace/SharedConflictCard.tsx";
export {
  PlanStepsView,
  type PlanRunStatus,
  type PlanStepStatus,
  type PlanAssumptionStatus,
  type PlanRunSummary,
  type PlanStepItem,
  type PlanEdgeItem,
  type PlanAssumptionItem,
  type PlanBundleData,
  type PlanStepsViewProps,
} from "./workspace/PlanStepsView.tsx";
export {
  SettingsSection,
  SettingsRow,
  type SettingsSectionProps,
  type SettingsRowProps,
} from "./workspace/SettingsSection.tsx";
export {
  ConnectorCard,
  type ConnectorCardProps,
} from "./workspace/ConnectorCard.tsx";
