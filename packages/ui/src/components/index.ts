export { Badge } from "./Badge/Badge.tsx";
export type { BadgeProps, BadgeRadius, BadgeSize, BadgeVariant } from "./Badge/Badge.tsx";
export { StatusDot } from "./Badge/StatusDot.tsx";
export type { LiveExecutionStatus, StatusDotProps } from "./Badge/StatusDot.tsx";
export { Button } from "./Button/Button.tsx";
export type { ButtonProps, ButtonShape, ButtonVariant } from "./Button/Button.tsx";
export { Kbd } from "./Button/Kbd.tsx";
export type { KbdProps } from "./Button/Kbd.tsx";
export { Checkbox } from "./Checkbox/Checkbox.tsx";
export type { CheckboxGroupProps, CheckboxProps, CheckboxShape, CheckboxSize, CheckboxTone } from "./Checkbox/Checkbox.tsx";
export { AlertDialog } from "./Dialog/AlertDialog.tsx";
export type {
  AlertDialogContentProps,
  AlertDialogEyebrowProps,
  AlertDialogFooterProps,
  AlertDialogProps,
  AlertDialogTriggerProps,
} from "./Dialog/AlertDialog.tsx";
export { Dialog } from "./Dialog/Dialog.tsx";
export type { DialogContentProps, DialogFooterProps, DialogProps, DialogTriggerProps } from "./Dialog/Dialog.tsx";
export { Icon } from "./Icon/Icon.tsx";
export type { IconName, IconProps, IconWeight } from "./Icon/Icon.tsx";
export { IconButton } from "./IconButton/IconButton.tsx";
export type { IconButtonProps, IconButtonShape, IconButtonVariant } from "./IconButton/IconButton.tsx";
export { Field } from "./Input/Field.tsx";
export type {
  FieldContextValue,
  FieldCounterProps,
  FieldFooterProps,
  FieldLabelProps,
  FieldMessageProps,
  FieldProps,
} from "./Input/Field.tsx";
export { Input } from "./Input/Input.tsx";
export type { InputProps, InputRootProps, InputSlotProps, InputVariant } from "./Input/Input.tsx";
export { Textarea } from "./Input/Textarea.tsx";
export type { TextareaProps } from "./Input/Textarea.tsx";
export { ListRow } from "./ListRow/ListRow.tsx";
export type {
  ListRowDensity,
  ListRowProps,
  ListRowSlotProps,
  ListRowSpanSlotProps,
  ListRowSurface,
} from "./ListRow/ListRow.tsx";
export { ContextMenu } from "./Menu/ContextMenu.tsx";
export type {
  ContextMenuContentProps,
  ContextMenuItemProps,
  ContextMenuProps,
  ContextMenuTriggerProps,
} from "./Menu/ContextMenu.tsx";
export { Menu } from "./Menu/Menu.tsx";
export type {
  MenuCheckboxItemProps,
  MenuContentProps,
  MenuItemProps,
  MenuProps,
  MenuRadioGroupProps,
  MenuRadioItemProps,
  MenuSubTriggerProps,
  MenuTriggerProps,
} from "./Menu/Menu.tsx";
export { Popover } from "./Popover/Popover.tsx";
export type {
  PopoverBarProps,
  PopoverCloseProps,
  PopoverContentProps,
  PopoverProps,
  PopoverSize,
  PopoverTriggerProps,
} from "./Popover/Popover.tsx";
export { SegmentedControl } from "./SegmentedControl/SegmentedControl.tsx";
export type {
  SegmentedControlItemProps,
  SegmentedControlProps,
  SegmentedControlSize,
  SegmentedControlVariant,
} from "./SegmentedControl/SegmentedControl.tsx";
export { Select } from "./Select/Select.tsx";
export type {
  SelectContentProps,
  SelectGroupLabelProps,
  SelectGroupProps,
  SelectItemProps,
  SelectProps,
  SelectTriggerProps,
  SelectTriggerTone,
  SelectTriggerVariant,
  SelectValueProps,
} from "./Select/Select.tsx";
export { SplitPane, computeSplitPaneLayout } from "./SplitPane/SplitPane.tsx";
export type { SplitPaneProps, ThreePaneResult, ThreePaneState } from "./SplitPane/SplitPane.tsx";
export { Switch } from "./Switch/Switch.tsx";
export type { SwitchProps, SwitchSize } from "./Switch/Switch.tsx";
export { Tabs } from "./Tabs/Tabs.tsx";
export type { TabsContentProps, TabsListProps, TabsProps, TabsTabProps, TabsVariant } from "./Tabs/Tabs.tsx";
export { Tooltip } from "./Tooltip/Tooltip.tsx";
export type { TooltipProps, TooltipProviderProps } from "./Tooltip/Tooltip.tsx";

// ── Plan A: Upstream coss ui (MIT, pure @base-ui/react + Tailwind v4) ──
export { Accordion, AccordionItem, AccordionPanel, AccordionTrigger } from "./coss/accordion.tsx";
export { Alert, AlertAction, AlertDescription, AlertTitle } from "./coss/alert.tsx";
export {
  Autocomplete,
  AutocompleteClear,
  AutocompleteCollection,
  AutocompleteEmpty,
  AutocompleteGroup,
  AutocompleteGroupLabel,
  AutocompleteInput,
  AutocompleteItem,
  AutocompleteList,
  AutocompletePopup,
  AutocompleteSeparator,
  AutocompleteStatus,
  AutocompleteTrigger,
  AutocompleteValue,
} from "./coss/autocomplete.tsx";
export { Avatar, AvatarFallback, AvatarImage } from "./coss/avatar.tsx";
export {
  Breadcrumb,
  BreadcrumbEllipsis,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "./coss/breadcrumb.tsx";
export { Calendar, formatCalendarDate } from "./coss/calendar.tsx";
export {
  Card,
  CardAction,
  CardDescription,
  CardFooter,
  CardFrame,
  CardFrameDescription,
  CardFrameFooter,
  CardFrameHeader,
  CardFrameTitle,
  CardHeader,
  CardPanel,
  CardTitle,
  ContentCard,
} from "./coss/card.tsx";
export type {
  CardFooterProps,
  CardFooterSurface,
  CardProps,
  CardVariant,
  ContentCardCoverPreset,
  ContentCardProps,
  ContentCardTone,
} from "./coss/card.tsx";
export { CheckboxGroup } from "./coss/checkbox-group.tsx";
export { Collapsible, CollapsibleContent, CollapsiblePanel, CollapsibleTrigger } from "./coss/collapsible.tsx";
export {
  Combobox,
  ComboboxChip,
  ComboboxChips,
  ComboboxChipsInput,
  ComboboxClear,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxGroupLabel,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxTrigger,
  ComboboxValue,
} from "./coss/combobox.tsx";
export {
  Command,
  CommandCollection,
  CommandDialog,
  CommandDialogPopup,
  CommandDialogTrigger,
  CommandEmpty,
  CommandFooter,
  CommandGroup,
  CommandGroupLabel,
  CommandInput,
  CommandItem,
  CommandList,
  CommandPanel,
  CommandSeparator,
  CommandShortcut,
} from "./coss/command.tsx";
export {
  Drawer,
  DrawerBackdrop,
  DrawerBar,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerMenu,
  DrawerMenuCheckboxItem,
  DrawerMenuGroup,
  DrawerMenuGroupLabel,
  DrawerMenuItem,
  DrawerMenuRadioGroup,
  DrawerMenuRadioItem,
  DrawerMenuSeparator,
  DrawerPanel,
  DrawerPopup,
  DrawerPortal,
  DrawerSwipeArea,
  DrawerTitle,
  DrawerTrigger,
  DrawerViewport,
} from "./coss/drawer.tsx";
export { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "./coss/empty.tsx";
export { Fieldset, FieldsetLegend } from "./coss/fieldset.tsx";
export { Form } from "./coss/form.tsx";
export { Frame, FrameDescription, FrameFooter, FrameHeader, FramePanel, FrameTitle } from "./coss/frame.tsx";
export { Group, GroupSeparator, GroupText } from "./coss/group.tsx";
export {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
  PreviewCard,
  PreviewCardPopup,
  PreviewCardTrigger,
} from "./coss/preview-card.tsx";
export {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
  InputGroupTextarea,
} from "./coss/input-group.tsx";
export { InputOTP, InputOTPGroup, InputOTPSeparator, InputOTPSlot } from "./coss/input-otp.tsx";
export type { InputOTPProps } from "./coss/input-otp.tsx";
export { Label } from "./coss/label.tsx";
export { Meter, MeterIndicator, MeterLabel, MeterTrack, MeterValue } from "./coss/meter.tsx";
export {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
  NumberFieldScrubArea,
} from "./coss/number-field.tsx";
export {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
} from "./coss/pagination.tsx";
export { Progress, ProgressIndicator, ProgressLabel, ProgressTrack, ProgressValue } from "./coss/progress.tsx";
export { Radio, RadioGroup } from "./coss/radio-group.tsx";
export { ScrollArea } from "./coss/scroll-area.tsx";
export { Separator } from "./coss/separator.tsx";
export {
  Sheet,
  SheetClose,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetPanel,
  SheetPopup,
  SheetTitle,
  SheetTrigger,
} from "./coss/sheet.tsx";
export {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInput,
  SidebarInset,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSkeleton,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarProvider,
  SidebarRail,
  SidebarSeparator,
  SidebarTrigger,
  useSidebar,
} from "./coss/sidebar.tsx";
export { Skeleton } from "./coss/skeleton.tsx";
export { Slider, SliderValue } from "./coss/slider.tsx";
export { Spinner } from "./coss/spinner.tsx";
export {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "./coss/table.tsx";
export {
  AnchoredToastProvider,
  ToastProvider,
  anchoredToastManager,
  toastManager,
} from "./coss/toast.tsx";
export { Toggle } from "./coss/toggle.tsx";
export { ToggleGroup, ToggleGroupItem, ToggleGroupSeparator } from "./coss/toggle-group.tsx";
export {
  Toolbar,
  ToolbarButton,
  ToolbarGroup,
  ToolbarInput,
  ToolbarLink,
  ToolbarSeparator,
} from "./coss/toolbar.tsx";

// ── Plan A: Craft-Grade CollectionView (pure Base UI + Tailwind v4) ──
export { CollectionTag, CollectionView } from "./CollectionView/CollectionView.tsx";
export type {
  CollectionColumnLabels,
  CollectionFilterTab,
  CollectionGroupDef,
  CollectionItem,
  CollectionItemStatus,
  CollectionLayoutMode,
  CollectionTagProps,
  CollectionTagTone,
  CollectionViewProps,
} from "./CollectionView/CollectionView.tsx";

// ── Plan A & Route A C3: Craft-Grade RightInspector (pure Base UI + Tailwind v4) ──
export {
  DEFAULT_INSPECTOR_BACKDROPS,
  DEFAULT_INSPECTOR_TYPOGRAPHY,
  RightInspector,
  RightInspectorAction,
  RightInspectorBackdropPicker,
  RightInspectorBody,
  RightInspectorHeader,
  RightInspectorInsertCard,
  RightInspectorOutline,
  RightInspectorRow,
  RightInspectorSection,
  RightInspectorStylePreview,
  RightInspectorTabs,
  RightInspectorTypographyPicker,
} from "./RightInspector/RightInspector.tsx";
export type {
  InspectorBackdropOption,
  InspectorOutlineNode,
  InspectorTypographyId,
  InspectorTypographyOption,
  RightInspectorActionProps,
  RightInspectorBackdropPickerProps,
  RightInspectorHeaderProps,
  RightInspectorInsertCardProps,
  RightInspectorOutlineProps,
  RightInspectorProps,
  RightInspectorRowProps,
  RightInspectorSectionProps,
  RightInspectorStylePreviewProps,
  RightInspectorTabItem,
  RightInspectorTabsProps,
  RightInspectorTypographyPickerProps,
  RightInspectorVariant,
} from "./RightInspector/RightInspector.tsx";

// ── Plan A: Upstream Dice UI (MIT, native Base UI + Tiptap v3) ──
export {
  ColorPicker,
  ColorPickerAlphaSlider,
  ColorPickerArea,
  ColorPickerContent,
  ColorPickerEyeDropper,
  ColorPickerFormatSelect,
  ColorPickerHueSlider,
  ColorPickerInput,
  ColorPickerSwatch,
  ColorPickerTrigger,
  useColorPicker,
} from "./diceui/color-picker.tsx";
export type { ColorFormat, ColorPickerProps } from "./diceui/color-picker.tsx";
export {
  Editable,
  EditableArea,
  EditableCancel,
  EditableInput,
  EditableLabel,
  EditablePreview,
  EditableSubmit,
  EditableToolbar,
  EditableTrigger,
  useEditable,
} from "./diceui/editable.tsx";
export type {
  EditableAreaProps,
  EditableCancelProps,
  EditableInputProps,
  EditableLabelProps,
  EditablePreviewProps,
  EditableProps,
  EditableSubmitProps,
  EditableToolbarProps,
  EditableTriggerProps,
} from "./diceui/editable.tsx";
export {
  Editor,
  EditorBlock,
  EditorBlockSelect,
  EditorBubbleMenu,
  EditorCharacterCount,
  EditorContent,
  EditorLink,
  EditorMark,
  EditorRedo,
  EditorSlashMenu,
  EditorSlashMenuItem,
  EditorToolbar,
  EditorToolbarSeparator,
  EditorUndo,
  getDefaultSlashMenuItems,
  useEditorInstance,
} from "./diceui/editor.tsx";
export type {
  EditorBlockType,
  EditorFormat,
  EditorLabels,
  EditorMarkType,
  EditorProps,
  EditorSlashMenuItemData,
} from "./diceui/editor.tsx";
export {
  FileUpload,
  FileUploadClear,
  FileUploadDropzone,
  FileUploadItem,
  FileUploadItemDelete,
  FileUploadItemMetadata,
  FileUploadItemPreview,
  FileUploadItemProgress,
  FileUploadList,
  FileUploadTrigger,
  useFileUpload,
} from "./diceui/file-upload.tsx";
export {
  Kanban,
  KanbanBoard,
  KanbanColumn,
  KanbanColumnHandle,
  KanbanItem,
  KanbanItemHandle,
  KanbanOverlay,
} from "./diceui/kanban.tsx";
export type {
  KanbanBoardProps,
  KanbanColumnHandleProps,
  KanbanColumnProps,
  KanbanItemHandleProps,
  KanbanItemProps,
  KanbanMoveEvent,
  KanbanOverlayProps,
  KanbanProps,
} from "./diceui/kanban.tsx";
export { Mention, MentionContent, MentionInput, MentionItem, MentionLabel } from "./diceui/mention.tsx";
export { Scroller } from "./diceui/scroller.tsx";
export { Sortable, SortableContent, SortableItem, SortableItemHandle, SortableOverlay } from "./diceui/sortable.tsx";
export {
  TagsInput,
  TagsInputClear,
  TagsInputInput,
  TagsInputItem,
  TagsInputLabel,
  TagsInputList,
} from "./diceui/tags-input.tsx";
export {
  Timeline,
  TimelineConnector,
  TimelineContent,
  TimelineDescription,
  TimelineDot,
  TimelineHeader,
  TimelineItem,
  TimelineTime,
  TimelineTitle,
} from "./diceui/timeline.tsx";

// ── Plan A: Motion Primitives & SmoothUI (MIT) ──
export { MorphSurface } from "./motion/morph-surface.tsx";
export type { MorphSurfaceProps } from "./motion/morph-surface.tsx";
export { TextMorph } from "./motion/text-morph.tsx";
export type { TextMorphProps } from "./motion/text-morph.tsx";
export { TextShimmer } from "./motion/text-shimmer.tsx";
export type { TextShimmerProps } from "./motion/text-shimmer.tsx";
export { TransitionPanel } from "./motion/transition-panel.tsx";
export type { TransitionPanelProps } from "./motion/transition-panel.tsx";

// ── Plan A: Workspace Infrastructure (react-resizable-panels, TanStack Table/Virtual) ──
export { DataTable } from "./workspace/data-table.tsx";
export type { DataTableProps } from "./workspace/data-table.tsx";
export { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "./workspace/resizable-panels.tsx";
export type {
  ResizableHandleProps,
  ResizablePanelGroupProps,
  ResizablePanelProps,
} from "./workspace/resizable-panels.tsx";
export { VirtualList } from "./workspace/virtual-list.tsx";
export type { VirtualListProps } from "./workspace/virtual-list.tsx";

// ── Plan A v2.6: Desktop Form, Settings, Navigation & Document Primitives ──
export { DatePicker, DateRangePicker } from "./DatePicker/DatePicker.tsx";
export type { DatePickerProps, DateRangePickerProps, DateRangeValue } from "./DatePicker/DatePicker.tsx";
export { Stepper } from "./Stepper/Stepper.tsx";
export type { StepperProps, StepperStep } from "./Stepper/Stepper.tsx";
export { PropertyList, SettingsRow } from "./SettingsRow/SettingsRow.tsx";
export type { PropertyItem, PropertyListProps, SettingsRowProps } from "./SettingsRow/SettingsRow.tsx";
export { FilterBar } from "./FilterBar/FilterBar.tsx";
export type { ActiveFilter, FilterBarProps, FilterField, FilterOption } from "./FilterBar/FilterBar.tsx";
export { CopyField, SecretField } from "./SecretField/SecretField.tsx";
export type { CopyFieldProps, SecretFieldProps } from "./SecretField/SecretField.tsx";
export { QuotaMeter } from "./QuotaMeter/QuotaMeter.tsx";
export type { QuotaMeterProps, QuotaSegment, QuotaSegmentTone } from "./QuotaMeter/QuotaMeter.tsx";
export { PageHeader, TopBar } from "./TopBar/TopBar.tsx";
export type { PageHeaderProps, TopBarBreadcrumb, TopBarProps } from "./TopBar/TopBar.tsx";
export { DocumentOutline } from "./DocumentOutline/DocumentOutline.tsx";
export type { DocumentOutlineProps, OutlineHeading } from "./DocumentOutline/DocumentOutline.tsx";
export { FloatingDock } from "./FloatingDock/FloatingDock.tsx";
export type { FloatingDockAction, FloatingDockProps } from "./FloatingDock/FloatingDock.tsx";
export { TreeView } from "./TreeView/TreeView.tsx";
export type { TreeNode, TreeViewProps } from "./TreeView/TreeView.tsx";
export { AttachmentGallery } from "./AttachmentGallery/AttachmentGallery.tsx";
export type {
  AttachmentGalleryProps,
  AttachmentItem,
  AttachmentKind,
  AttachmentTone,
} from "./AttachmentGallery/AttachmentGallery.tsx";

// ── Route A: Floating Selection Toolbar, Calm Model/Memory Settings & Mobile Bottom Thumb Dock ──
export { FloatingFormatToolbar } from "./FloatingFormatToolbar/FloatingFormatToolbar.tsx";
export type {
  FloatingFormatAction,
  FloatingFormatToolbarProps,
  FormatActionId,
} from "./FloatingFormatToolbar/FloatingFormatToolbar.tsx";
export {
  DEFAULT_MODEL_PROVIDER_PRESETS,
  MemoryPlainRow,
  ModelKeySetupCard,
} from "./ModelKeySetupCard/ModelKeySetupCard.tsx";
export type {
  MemoryPlainRowProps,
  ModelKeySetupCardProps,
  ModelProviderId,
  ModelProviderPreset,
} from "./ModelKeySetupCard/ModelKeySetupCard.tsx";
export {
  DEFAULT_MOBILE_THUMB_ITEMS,
  MobileBottomThumbDock,
  MobileCleanHeader,
} from "./MobileBottomThumbDock/MobileBottomThumbDock.tsx";
export type {
  MobileBottomThumbDockProps,
  MobileCleanHeaderProps,
  MobileThumbNavItem,
  MobileThumbTabId,
} from "./MobileBottomThumbDock/MobileBottomThumbDock.tsx";
