import { CodeBlock, CodeBlockCode, CodeBlockGroup } from "@silan/ui/ai";
import {
  Badge,
  Button,
  Icon,
  SegmentedControl,
  toastManager,
} from "@silan/ui/components";
import { useState, type ReactNode } from "react";

export interface AtomPropSpec {
  readonly name: string;
  readonly type: string;
  readonly defaultValue?: string;
  readonly description: string;
}

export interface AtomDocMeta {
  readonly importPath: string;
  readonly sourceTag: string;
  readonly code: string;
  readonly props: readonly AtomPropSpec[];
}

export interface AtomicDocStageProps {
  category: string;
  title: string;
  subtitle?: string;
  summary: string;
  doc: AtomDocMeta;
  theme: "light" | "dark";
  controls?: ReactNode;
  /** Keep preview tray wide/full-height for layout primitives like Sidebar or RightInspector. */
  flush?: boolean;
  children: ReactNode;
}

export function AtomicDocStage({
  category,
  title,
  subtitle,
  summary,
  doc,
  theme,
  controls,
  flush = false,
  children,
}: AtomicDocStageProps) {
  const [tab, setTab] = useState<"preview" | "code">("preview");

  const copyCode = () => {
    void navigator.clipboard?.writeText(doc.code);
    toastManager.add({
      title: "已复制调用代码",
      description: `${title} 示例已写入剪贴板`,
      type: "success",
    });
  };

  const copyImport = () => {
    void navigator.clipboard?.writeText(doc.importPath);
    toastManager.add({
      title: "已复制导入语句",
      type: "info",
    });
  };

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-7 px-6 py-9 sm:px-8">
      {/* Header */}
      <header className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-brand-text">{category}</span>
          <Badge variant="soft" tone="neutral" size="sm">
            {doc.sourceTag}
          </Badge>
        </div>

        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-col gap-1">
            <div className="flex flex-wrap items-baseline gap-2.5">
              <h1 className="m-0 text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
                {title}
              </h1>
              {subtitle ? (
                <span className="text-sm font-medium text-muted-foreground">{subtitle}</span>
              ) : null}
            </div>
            <p className="m-0 max-w-2xl text-sm leading-relaxed text-muted-foreground">{summary}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {tab === "preview" && controls ? (
              <div className="flex flex-wrap items-center gap-2">{controls}</div>
            ) : null}
            <SegmentedControl
              aria-label="预览与调用代码切换"
              size="sm"
              value={tab}
              onValueChange={(v) => setTab(v as "preview" | "code")}
            >
              <SegmentedControl.Item value="preview">预览</SegmentedControl.Item>
              <SegmentedControl.Item value="code">调用代码</SegmentedControl.Item>
            </SegmentedControl>
          </div>
        </div>

        {/* One-line copyable import bar */}
        <div className="flex items-center justify-between gap-3 rounded-xl bg-surface-app/80 px-3.5 py-2">
          <code className="truncate font-mono text-xs text-muted-foreground">{doc.importPath}</code>
          <button
            type="button"
            onClick={copyImport}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
          >
            <Icon name="copy" size="xs" />
            <span>复制导入</span>
          </button>
        </div>
      </header>

      {/* Main Stage: Preview (borderless cool mineral tray, nesting <= 1) OR Shiki Code */}
      {tab === "preview" ? (
        <section
          data-atomic-preview=""
          className={
            flush
              ? "w-full overflow-hidden rounded-2xl bg-surface-app/80 p-4 sm:p-5"
              : "flex min-h-[340px] w-full flex-col items-center justify-center rounded-2xl bg-surface-app/80 p-7 sm:p-10"
          }
        >
          {children}
        </section>
      ) : (
        <section data-atomic-code="">
          <CodeBlock>
            <CodeBlockGroup className="border-b border-border bg-muted/40 px-4 py-2.5">
              <div className="flex items-center gap-2">
                <Icon name="code" size="xs" className="text-brand-text" />
                <span className="font-mono text-xs font-medium text-foreground">
                  usage-example.tsx
                </span>
              </div>
              <Button
                size="sm"
                variant="secondary"
                leading={<Icon name="copy" size="xs" />}
                onClick={copyCode}
              >
                复制代码
              </Button>
            </CodeBlockGroup>
            <CodeBlockCode
              code={doc.code}
              language="tsx"
              theme={theme === "dark" ? "github-dark-default" : "github-light"}
              className="[&>pre]:!bg-transparent"
            />
          </CodeBlock>
        </section>
      )}

      {/* Compact Core Props Quick Reference */}
      {doc.props.length > 0 ? (
        <section className="flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <h2 className="m-0 text-sm font-semibold text-foreground">核心 Props 速查</h2>
            <span className="text-xs text-muted-foreground">TypeScript 完整类型导出</span>
          </div>
          <div className="overflow-x-auto rounded-xl border border-border bg-card">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-border bg-muted/35 text-muted-foreground">
                  <th className="px-4 py-2.5 font-medium">属性</th>
                  <th className="px-4 py-2.5 font-medium">类型</th>
                  <th className="px-4 py-2.5 font-medium">默认值</th>
                  <th className="px-4 py-2.5 font-medium">说明</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/70">
                {doc.props.map((row) => (
                  <tr key={row.name} className="align-top">
                    <td className="px-4 py-2.5 font-mono font-medium text-brand-text">
                      {row.name}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-foreground">{row.type}</td>
                    <td className="px-4 py-2.5 font-mono text-muted-foreground">
                      {row.defaultValue ?? "—"}
                    </td>
                    <td className="px-4 py-2.5 leading-relaxed text-muted-foreground">
                      {row.description}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </div>
  );
}
