import type { ReactNode } from "react";
import { BaseSelect, type BaseSelectOption } from "../../primitives/BaseSelect.tsx";

export type SelectFieldOption = BaseSelectOption;

export interface SelectFieldProps {
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  readonly options: readonly SelectFieldOption[];
  readonly placeholder?: string;
  readonly ariaLabel?: string;
  readonly disabled?: boolean;
  readonly triggerClassName?: string;
  readonly size?: "xs" | "sm" | "md";
  readonly leading?: ReactNode;
}

export function SelectField(props: SelectFieldProps) {
  return <BaseSelect {...props} />;
}
