import { Switch as BaseUiSwitch } from "@base-ui/react/switch";

export interface BaseSwitchProps {
  readonly checked: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
  readonly disabled?: boolean;
  readonly ariaLabel: string;
  readonly className?: string;
  readonly thumbClassName?: string;
}

export function BaseSwitch({
  checked,
  onCheckedChange,
  disabled,
  ariaLabel,
  className,
  thumbClassName,
}: BaseSwitchProps) {
  return (
    <BaseUiSwitch.Root
      checked={checked}
      onCheckedChange={onCheckedChange}
      disabled={disabled}
      aria-label={ariaLabel}
      className={className}
    >
      <BaseUiSwitch.Thumb className={thumbClassName} />
    </BaseUiSwitch.Root>
  );
}
