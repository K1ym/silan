import type { ChangeEventHandler, InputHTMLAttributes, Ref } from "react";
import { Input as BaseUiInput } from "@base-ui/react/input";

export interface BaseInputProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, "onChange"> {
  readonly ref?: Ref<HTMLInputElement>;
  readonly onChange?: ChangeEventHandler<HTMLInputElement>;
  readonly onValueChange?: (value: string) => void;
}

export function BaseInput({
  onChange,
  onValueChange,
  ...rest
}: BaseInputProps) {
  return (
    <BaseUiInput
      onChange={onChange}
      onValueChange={onValueChange ? (value) => onValueChange(value) : undefined}
      {...rest}
    />
  );
}
