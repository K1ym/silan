import type { HTMLAttributes, ReactNode, Ref } from "react";
import { cx } from "../../foundation/index.ts";
import styles from "./Button.module.css";

export interface KbdProps extends HTMLAttributes<HTMLElement> {
  ref?: Ref<HTMLElement>;
  children: ReactNode;
}

export function Kbd({ ref, children, className, ...rest }: KbdProps) {
  return (
    <kbd ref={ref} className={cx(styles.kbd, className)} {...rest}>
      {children}
    </kbd>
  );
}
