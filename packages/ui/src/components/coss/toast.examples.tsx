import { ToastProvider } from "./toast.tsx";
export function DefaultToastProvider() {
  return <ToastProvider><div>已启用轻量通知</div></ToastProvider>;
}
