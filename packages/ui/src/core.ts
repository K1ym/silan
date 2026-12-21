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
