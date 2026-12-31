import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button, Icon } from "@silan/ui/components";

export interface StudioErrorBoundaryProps {
  readonly label?: string;
  readonly resetKey?: string;
  readonly onBack?: () => void;
  readonly children: ReactNode;
}

interface StudioErrorBoundaryState {
  readonly hasError: boolean;
  readonly message: string;
}

export class StudioErrorBoundary extends Component<
  StudioErrorBoundaryProps,
  StudioErrorBoundaryState
> {
  override state: StudioErrorBoundaryState = { hasError: false, message: "" };

  static getDerivedStateFromError(error: Error): StudioErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || "界面渲染出现异常，你的本地内容仍然安全。",
    };
  }

  override componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Error details are surfaced cleanly inside the recovery card without blanking the shell.
  }

  override componentDidUpdate(prevProps: StudioErrorBoundaryProps): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, message: "" });
    }
  }

  private handleRetry = (): void => {
    this.setState({ hasError: false, message: "" });
  };

  override render(): ReactNode {
    if (!this.state.hasError) return this.props.children;
    const label = this.props.label ?? "编辑器";
    return (
      <div className="h-full w-full bg-surface md:bg-studio flex items-center justify-center p-6">
        <div
          role="alert"
          className="w-full max-w-[440px] rounded-card bg-surface p-6 space-y-4 md:shadow-[var(--shadow-paper)]"
        >
          <div className="flex items-start gap-3">
            <span className="size-9 rounded-control bg-recessed text-ink-secondary inline-flex items-center justify-center shrink-0">
              <Icon name="alertTriangle" size="md" />
            </span>
            <div className="min-w-0 space-y-1">
              <h2 className="text-heading font-semibold text-ink">{label}暂时无法显示</h2>
              <p className="text-caption text-ink-secondary break-words">{this.state.message}</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {this.props.onBack ? (
              <Button variant="ghost" size="sm" onClick={this.props.onBack}>
                返回空间
              </Button>
            ) : null}
            <Button variant="primary" size="sm" onClick={this.handleRetry}>
              <Icon name="refresh" size="sm" />
              重新加载
            </Button>
          </div>
        </div>
      </div>
    );
  }
}
