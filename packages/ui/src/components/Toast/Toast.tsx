import { useCallback, type ReactNode } from "react";
import {
  BaseToaster,
  dismissBaseToast,
  dispatchBaseToast,
  type BaseToastAction,
  type BaseToastOptions,
  type BaseToastPosition,
  type BaseToastTone,
} from "../../primitives/BaseToast.tsx";

export type ToastTone = BaseToastTone;
export type ToastPosition = BaseToastPosition;
export type ToastAction = BaseToastAction;
export type ToastOptions = BaseToastOptions;

export interface ToastFn {
  (input: string | ToastOptions): string;
  readonly dismiss: (id?: string) => void;
  readonly success: (title: string, description?: string) => string;
  readonly confirm: (title: string, description?: string) => string;
  readonly danger: (title: string, description?: string) => string;
  readonly error: (title: string, description?: string) => string;
}

function createToastCallable(): ToastFn {
  const fn = ((input: string | ToastOptions) => dispatchBaseToast(input)) as ToastFn & {
    dismiss: (id?: string) => void;
    success: (title: string, description?: string) => string;
    confirm: (title: string, description?: string) => string;
    danger: (title: string, description?: string) => string;
    error: (title: string, description?: string) => string;
  };
  fn.dismiss = dismissBaseToast;
  fn.success = (title, description) =>
    dispatchBaseToast({ title, description, tone: "success" });
  fn.confirm = (title, description) =>
    dispatchBaseToast({ title, description, tone: "confirm" });
  fn.danger = (title, description) =>
    dispatchBaseToast({ title, description, tone: "danger" });
  fn.error = (title, description) =>
    dispatchBaseToast({ title, description, tone: "danger" });
  return fn;
}

export const toast: ToastFn = createToastCallable();

export interface UseToastResult {
  readonly toast: ToastFn;
  readonly dismiss: (id?: string) => void;
}

export function useToast(): UseToastResult {
  const dismiss = useCallback((id?: string) => {
    dismissBaseToast(id);
  }, []);
  return { toast, dismiss };
}

export interface ToasterProps {
  readonly position?: ToastPosition;
  readonly timeout?: number;
  readonly limit?: number;
  readonly children?: ReactNode;
}

export function Toaster({
  position = "bottom-center",
  timeout = 4200,
  limit = 4,
  children,
}: ToasterProps) {
  return (
    <BaseToaster position={position} timeout={timeout} limit={limit}>
      {children}
    </BaseToaster>
  );
}
