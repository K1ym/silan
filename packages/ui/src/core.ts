export * from "./lib/types.ts";
export { cn } from "./lib/cn.ts";
export {
  SILAN_EASE,
  SILAN_SPRING_SNAPPY,
  SILAN_SPRING_GLIDE,
  SILAN_TRANSITION_FAST,
  SILAN_TRANSITION_BASE,
  SILAN_TRANSITION_INSTANT,
  fadeUpVariants,
  disclosureVariants,
  popoverVariants,
  chipRevealVariants,
} from "./lib/motionPresets.ts";
export { copyText } from "./lib/copyText.ts";
export { advancePacedCursor, usePacedText } from "./lib/streamPacing.ts";
export { CITATION_SCHEME, transformCitationTokens } from "./lib/citationTokens.ts";
export { formatStepDuration, parseUnifiedDiffLines, computeLineDiff } from "./lib/diffLines.ts";

export {
  SilanMotionProvider,
  useSilanReducedMotion,
  prefersReducedMotion,
  type SilanMotionProviderProps,
} from "./primitives/SilanMotionProvider.tsx";
export { Button, buttonVariants, type ButtonProps } from "./primitives/Button.tsx";
export { IconButton, type IconButtonProps } from "./primitives/IconButton.tsx";
export { Badge, type BadgeProps } from "./primitives/Badge.tsx";
export { Input, type InputProps } from "./primitives/Input.tsx";
export { Switch, type SwitchProps } from "./primitives/Switch.tsx";
export { SegmentedControl, type SegmentedControlProps } from "./primitives/SegmentedControl.tsx";
export { SelectField, type SelectFieldOption, type SelectFieldProps } from "./primitives/SelectField.tsx";
export { Tooltip, TooltipProvider, type SilanTooltipProps } from "./primitives/Tooltip.tsx";
export { GlideMenu, type GlideMenuProps } from "./primitives/GlideMenu.tsx";
export { OverlayModal, type OverlayModalProps } from "./primitives/OverlayModal.tsx";
export { OverlaySheet, type OverlaySheetProps } from "./primitives/OverlaySheet.tsx";
export { QrCodeSvg, buildQrSvgPath, type QrSvgMatrixPath, type QrCodeSvgProps } from "./primitives/QrCodeSvg.tsx";

export { ActionIcon, ActionIconGroup, type ActionIconProps, type ActionIconGroupProps } from "./primitives/ActionIcon.tsx";
export { ScrollShadow, type ScrollShadowProps } from "./primitives/ScrollShadow.tsx";
export { Hotkey, Kbd, type HotkeyProps, type KbdProps } from "./primitives/Hotkey.tsx";
export { CopyButton, type CopyButtonProps } from "./primitives/CopyButton.tsx";
export { ElapsedTime, formatElapsedDuration, type ElapsedTimeProps } from "./primitives/ElapsedTime.tsx";
export { AnimatedNumber, type AnimatedNumberProps } from "./primitives/AnimatedNumber.tsx";
export { CodeDiff, type CodeDiffProps } from "./primitives/CodeDiff.tsx";
export { Descriptions, type DescriptionsProps } from "./primitives/Descriptions.tsx";
export { TokenTag, type TokenTagProps } from "./primitives/TokenTag.tsx";
export { EditableText, type EditableTextProps } from "./primitives/EditableText.tsx";
export { Snippet, type SnippetProps } from "./primitives/Snippet.tsx";

export { TextShimmer, type TextShimmerProps, type TextShimmerElement } from "./primitives/TextShimmer.tsx";
export { ProgressiveBlur, type ProgressiveBlurProps, type ProgressiveBlurEdge, type ProgressiveBlurSurface } from "./primitives/ProgressiveBlur.tsx";
export { BackBottom, type BackBottomProps } from "./primitives/BackBottom.tsx";
export { DotGrid, type DotGridProps } from "./primitives/DotGrid.tsx";
export { GlideHighlight, type GlideHighlightProps, type GlideHighlightVariant } from "./primitives/GlideHighlight.tsx";
export { OpticalSurface, FrostedPanel, type OpticalSurfaceProps, type OpticalSurfaceVariant, type OpticalSurfacePadding } from "./primitives/OpticalSurface.tsx";
export {
  AmbientBackdrop,
  type AmbientBackdropProps,
  type AmbientBackdropTone,
  type AmbientBackdropIntensity,
} from "./primitives/AmbientBackdrop.tsx";
export {
  SpotlightCard,
  type SpotlightCardProps,
  type SpotlightCardVariant,
  type SpotlightCardPadding,
} from "./primitives/SpotlightCard.tsx";
export { ShowcaseHero, type ShowcaseHeroProps } from "./primitives/ShowcaseHero.tsx";

export { Divider, type DividerProps, type DividerOrientation, type DividerLabelAlign } from "./primitives/Divider.tsx";
export {
  ResizablePanelGroup,
  ResizablePanel,
  ResizableHandle,
  useGroupRef,
  usePanelRef,
  type ResizablePanelGroupProps,
  type ResizablePanelProps,
  type ResizableHandleProps,
  type GroupImperativeHandle,
  type PanelImperativeHandle,
  type Layout,
  type PanelSize,
} from "./primitives/ResizablePanels.tsx";
export {
  Tabs,
  TabsRoot,
  TabsList,
  TabsTrigger,
  TabsContent,
  SimpleTabs,
  type TabsProps,
  type TabsRootProps,
  type TabsListProps,
  type TabsTriggerProps,
  type TabsContentProps,
  type TabsVariant,
  type TabsSize,
  type TabItem,
  type SimpleTabsProps,
} from "./primitives/Tabs.tsx";
export {
  Accordion,
  AccordionItem,
  AccordionTrigger,
  AccordionContent,
  type AccordionProps,
  type AccordionItemProps,
  type AccordionTriggerProps,
  type AccordionContentProps,
  type AccordionVariant,
} from "./primitives/Accordion.tsx";
export {
  Breadcrumb,
  BreadcrumbList,
  BreadcrumbSeparator,
  type BreadcrumbItem,
  type BreadcrumbProps,
  type BreadcrumbListProps,
  type BreadcrumbSeparatorProps,
} from "./primitives/Breadcrumb.tsx";
export {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuGroup,
  ContextMenuGroupLabel,
  type ContextMenuEntry,
  type ContextMenuProps,
  type ContextMenuTriggerProps,
  type ContextMenuContentProps,
  type ContextMenuItemProps,
  type ContextMenuSeparatorProps,
  type ContextMenuGroupProps,
  type ContextMenuGroupLabelProps,
} from "./primitives/ContextMenu.tsx";
export { Toc, type TocHeadingItem, type TocProps } from "./primitives/Toc.tsx";

export { TextArea, type TextAreaProps } from "./primitives/TextArea.tsx";
export { Checkbox, CheckboxGroup, type CheckboxProps, type CheckboxGroupProps } from "./primitives/Checkbox.tsx";
export {
  RadioGroup,
  RadioItem,
  type RadioGroupProps,
  type RadioItemProps,
  type RadioOption,
  type RadioGroupVariant,
} from "./primitives/RadioGroup.tsx";
export { Slider, type SliderProps, type SliderValueType } from "./primitives/Slider.tsx";
export { SearchBar, type SearchBarProps } from "./primitives/SearchBar.tsx";
export {
  Combobox,
  type ComboboxOption,
  type ComboboxProps,
  type ComboboxSingleProps,
  type ComboboxMultipleProps,
} from "./primitives/Combobox.tsx";
export { HotkeyInput, type HotkeyInputProps } from "./primitives/HotkeyInput.tsx";

export {
  Popover,
  PopoverTrigger,
  PopoverContent,
  PopoverTitle,
  PopoverDescription,
  PopoverClose,
  type PopoverProps,
  type PopoverTriggerProps,
  type PopoverContentProps,
  type PopoverTitleProps,
  type PopoverDescriptionProps,
  type PopoverCloseProps,
} from "./primitives/Popover.tsx";
export { Alert, type AlertProps, type AlertTone } from "./primitives/Alert.tsx";
export { Skeleton, type SkeletonProps, type SkeletonVariant } from "./primitives/Skeleton.tsx";
export { Progress, type ProgressProps, type ProgressSize } from "./primitives/Progress.tsx";
export {
  Avatar,
  AvatarGroup,
  type AvatarProps,
  type AvatarGroupProps,
  type AvatarSize,
  type AvatarTone,
} from "./primitives/Avatar.tsx";
export { FileTypeIcon, resolveFileKind, type FileKind, type FileTypeIconProps } from "./primitives/FileTypeIcon.tsx";
export { DiffStat, type DiffStatProps } from "./primitives/DiffStat.tsx";
export { StatCard, MetricStrip, type StatCardProps, type MetricStripProps } from "./primitives/StatCard.tsx";
