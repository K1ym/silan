import type { Ref, SVGProps } from "react";
import { type IconSizeToken, cx } from "../../foundation/index.ts";
import { type IconName, IconPrimitive, type IconWeight } from "../../primitives/index.ts";
import styles from "./Icon.module.css";

export type { IconName, IconWeight };

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, "width" | "height" | "strokeWidth"> {
  ref?: Ref<SVGSVGElement>;
  name: IconName;
  /** Locked 5-tier optical ladder: xs(14→1.35) / sm(16→1.50) / md(18→1.55) / lg(20→1.65) / xl(24→1.75). */
  size?: IconSizeToken;
  /** Outline by default; solid reserved for active navigation, pinned/starred, or primary controls. */
  weight?: IconWeight;
  /** Provide only for standalone meaningful icons; omit for decorative icons beside text. */
  label?: string;
}

export function Icon({ ref, name, size = "sm", weight = "outline", label, className, ...rest }: IconProps) {
  return (
    <IconPrimitive
      ref={ref}
      name={name}
      size={size}
      weight={weight}
      label={label}
      className={cx(styles.icon, className)}
      {...rest}
    />
  );
}
