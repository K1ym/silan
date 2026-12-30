import type { ButtonHTMLAttributes, ReactNode } from "react";
import { Button as BaseUiButton } from "@base-ui/react/button";

export interface BaseButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly children?: ReactNode;
}

export function BaseButton({ children, ...rest }: BaseButtonProps) {
  return <BaseUiButton {...rest}>{children}</BaseUiButton>;
}
