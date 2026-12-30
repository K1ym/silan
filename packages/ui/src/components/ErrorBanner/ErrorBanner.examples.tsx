import { ErrorBanner } from "./ErrorBanner.tsx";

export function ErrorBannerExample() {
  return (
    <div className="space-y-3 max-w-md">
      <ErrorBanner
        tone="danger"
        title="连接本地服务失败"
        message="无法读取最新工作区状态，请确认本地守护进程正在运行。"
        onRetry={() => {}}
      />
      <ErrorBanner
        tone="confirm"
        message="当前凭证即将过期，建议稍后更新。"
        onDismiss={() => {}}
      />
    </div>
  );
}
