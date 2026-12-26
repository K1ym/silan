import { CodeBlock, CodeBlockCode, CodeBlockGroup } from "@silan/ui/ai";
import { Button, Icon, toastManager } from "@silan/ui/components";
import { useEffect, useState, type ReactNode } from "react";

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
  /** Keep layout primitives (Sidebar, RightInspector, Resizable) single-framed with zero double border. */
  flush?: boolean;
  /** Receding tray backdrop so elevated white cards float with physical figure-ground separation. */
  surface?: "canvas" | "tray";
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
  surface = "canvas",
  children,
}: AtomicDocStageProps) {
  const [tab, setTab] = useState<"preview" | "code">("preview");

  useEffect(() => {
    setTab("preview");
  }, [title]);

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
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-6 py-9 sm:px-10">
      {/* Minimal Architectural Header (coss.com/ui & prompt-kit discipline) */}
      <header className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <span>原子组件</span>
          <span className="text-muted-foreground/45">/</span>
          <span>{category.replace(/^原子组件\s*·\s*/, "")}</span>
          <span className="text-muted-foreground/45">·</span>
          <span>{doc.sourceTag}</span>
        </div>

        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-baseline gap-2.5">
            <h1 className="m-0 text-2xl font-semibold tracking-tight text-foreground">{title}</h1>
            {subtitle ? (
              <span className="text-sm font-normal text-muted-foreground">{subtitle}</span>
            ) : null}
          </div>
          <p className="m-0 max-w-2xl text-sm leading-relaxed text-muted-foreground">{summary}</p>
        </div>

        {/* Compact Hairline Single-Line Import Bar */}
        <div className="flex items-center justify-between gap-3 rounded-lg border border-border/80 bg-surface-subtle/50 px-3 py-1.5">
          <code className="truncate font-mono text-xs text-muted-foreground">{doc.importPath}</code>
          <button
            type="button"
            onClick={copyImport}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs font-normal text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <Icon name="copy" size="xs" />
            <span>复制导入</span>
          </button>
        </div>
      </header>

      {/* Minimal Underlined Text Tabs + Optional Preview Controls */}
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border">
          <div role="tablist" aria-label="预览与调用代码切换" className="flex items-center gap-5">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "preview"}
              onClick={() => setTab("preview")}
              className={`relative cursor-pointer pb-2.5 text-[13px] transition-colors outline-none ${
                tab === "preview"
                  ? "font-medium text-foreground after:absolute after:inset-x-0 after:-bottom-px after:h-[1.5px] after:bg-foreground"
                  : "font-normal text-muted-foreground hover:text-foreground"
              }`}
            >
              预览
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "code"}
              onClick={() => setTab("code")}
              className={`relative cursor-pointer pb-2.5 text-[13px] transition-colors outline-none ${
                tab === "code"
                  ? "font-medium text-foreground after:absolute after:inset-x-0 after:-bottom-px after:h-[1.5px] after:bg-foreground"
                  : "font-normal text-muted-foreground hover:text-foreground"
              }`}
            >
              调用代码
            </button>
          </div>

          {tab === "preview" && controls ? (
            <div className="flex flex-wrap items-center gap-2 pb-2">{controls}</div>
          ) : null}
        </div>

        {/* Single-Layer Hairline Preview Stage OR Shiki Code */}
        {tab === "preview" ? (
          <section
            data-atomic-preview=""
            data-stage-surface={surface}
            className={
              flush
                ? "w-full"
                : surface === "tray"
                  ? "flex min-h-[340px] w-full flex-col items-center justify-center rounded-2xl border border-border/60 bg-card-tray p-6 sm:p-8"
                  : "flex min-h-[340px] w-full flex-col items-center justify-center rounded-xl border border-border bg-background p-8 sm:p-10"
            }
          >
            {children}
          </section>
        ) : (
          <section data-atomic-code="">
            <CodeBlock>
              <CodeBlockGroup className="border-b border-border bg-surface-subtle/60 px-4 py-2">
                <div className="flex items-center gap-2">
                  <Icon name="code" size="xs" className="text-muted-foreground" />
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
      </div>

      {/* Minimal Architectural Props Quick Reference */}
      {doc.props.length > 0 ? (
        <section className="flex flex-col gap-2.5 pt-2">
          <div className="flex items-center justify-between">
            <h2 className="m-0 text-sm font-medium text-foreground">核心 Props 速查</h2>
            <span className="text-xs text-muted-foreground">TypeScript 完整类型导出</span>
          </div>
          <div className="overflow-x-auto rounded-xl border border-border bg-background">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-border bg-surface-subtle/50 text-muted-foreground">
                  <th className="px-4 py-2.5 font-medium">属性</th>
                  <th className="px-4 py-2.5 font-medium">类型</th>
                  <th className="px-4 py-2.5 font-medium">默认值</th>
                  <th className="px-4 py-2.5 font-medium">说明</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/70">
                {doc.props.map((row) => (
                  <tr key={row.name} className="align-top">
                    <td className="px-4 py-2.5 font-mono font-medium text-foreground">
                      {row.name}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-muted-foreground">{row.type}</td>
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
