import type { ReactNode } from "react";
import { Button } from "../../components/Button/Button.tsx";
import { Icon } from "../../components/Icon/Icon.tsx";
import {
  StructuredDataTable,
  parseMarkdownTable,
  parseSurfaceSummary,
} from "./PaperBlockContent.tsx";
import type { PaperConflictItem } from "./PaperBlockEditor.tsx";

export function PaperConflictBanner({
  conflict,
  onResolveConflict,
}: {
  readonly conflict: PaperConflictItem;
  readonly onResolveConflict: (mode: "keep_mine" | "accept_agent" | "merge_both") => void;
}) {
  return (
    <div className="mb-4 rounded-control bg-accent-soft p-4 space-y-3">
      <div className="flex items-center gap-2 text-caption font-semibold text-accent-text">
        <Icon name="alert" size="sm" />
        <span>检测到同步改写分歧 · 已保留你的手改</span>
      </div>
      <p className="text-caption text-ink-secondary">{conflict.reason}</p>
      <div className="grid sm:grid-cols-2 gap-3 text-caption">
        <div className="rounded-control bg-surface p-3 space-y-1" style={{ boxShadow: "var(--shadow-card)" }}>
          <div className="font-medium text-accent-text">你的版本</div>
          <div className="text-ink whitespace-pre-wrap">{conflict.humanContent}</div>
        </div>
        <div className="rounded-control bg-surface p-3 space-y-1" style={{ boxShadow: "var(--shadow-card)" }}>
          <div className="font-medium text-ink-secondary">Silan 建议</div>
          <div className="text-ink whitespace-pre-wrap">{conflict.agentContent}</div>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button variant="secondary" size="xs" onClick={() => onResolveConflict("keep_mine")}>保留我的</Button>
        <Button variant="secondary" size="xs" onClick={() => onResolveConflict("accept_agent")}>采用 Silan</Button>
        <Button variant="primary" size="xs" onClick={() => onResolveConflict("merge_both")}>合并两版</Button>
      </div>
    </div>
  );
}

export function PaperSurfaceBlockView({
  content,
  readOnly,
  isEditing,
  authorBadge,
  onToggleEdit,
  onChange,
}: {
  readonly content: string;
  readonly readOnly: boolean;
  readonly isEditing: boolean;
  readonly authorBadge: ReactNode;
  readonly onToggleEdit: () => void;
  readonly onChange: (next: string) => void;
}) {
  const parsed = parseSurfaceSummary(content);
  return (
    <div className="my-2 rounded-control bg-recessed p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Icon name="wrench" size="sm" className="text-accent shrink-0" />
          <span className="text-ui font-semibold text-ink truncate">
            {parsed?.title ?? "个人工具"}
          </span>
          {authorBadge}
        </div>
        {!readOnly ? (
          <Button variant="ghost" size="xs" onClick={onToggleEdit}>
            {isEditing ? "完成" : "编辑配置"}
          </Button>
        ) : null}
      </div>
      {!isEditing && parsed && parsed.rows.length > 0 ? (
        <div className="divide-y divide-hairline">
          {parsed.rows.map(([k, v]) => (
            <div key={k} className="py-2 flex items-baseline justify-between gap-4 text-caption">
              <span className="text-ink-muted shrink-0">{k}</span>
              <span className="text-ink font-medium text-right tabular-nums">{v}</span>
            </div>
          ))}
        </div>
      ) : (
        <textarea
          value={content}
          readOnly={readOnly}
          onChange={(e) => onChange(e.target.value)}
          rows={Math.min(10, Math.max(3, content.split("\n").length))}
          aria-label="交互工具块配置"
          className="w-full rounded-sm bg-code p-3 text-micro text-ink outline-none resize-y"
          style={{ fontFamily: "var(--font-mono)" }}
        />
      )}
    </div>
  );
}

export function PaperTableBlockView({
  content,
  readOnly,
  isEditingExplicit,
  isSilanBlock,
  authorBadge,
  onToggleEdit,
  onChange,
}: {
  readonly content: string;
  readonly readOnly: boolean;
  readonly isEditingExplicit: boolean;
  readonly isSilanBlock: boolean;
  readonly authorBadge: ReactNode;
  readonly onToggleEdit: () => void;
  readonly onChange: (next: string) => void;
}) {
  const rows = parseMarkdownTable(content);
  const isEditing = isEditingExplicit || !rows;

  return (
    <div className="my-2 rounded-control bg-surface border border-hairline overflow-hidden">
      {!readOnly || isSilanBlock ? (
        <div className="px-3 py-1 flex items-center justify-between gap-2 text-micro text-ink-muted border-b border-hairline">
          <div className="flex items-center gap-2">{authorBadge}</div>
          {!readOnly && rows ? (
            <button
              type="button"
              onClick={onToggleEdit}
              className="text-accent-text hover:underline cursor-pointer whitespace-nowrap px-2 py-1 shrink-0"
            >
              {isEditing ? "预览" : "编辑"}
            </button>
          ) : null}
        </div>
      ) : null}
      {isEditing ? (
        <textarea
          value={content}
          readOnly={readOnly}
          onChange={(e) => onChange(e.target.value)}
          rows={Math.min(10, Math.max(3, content.split("\n").length))}
          aria-label="表格内容"
          className="w-full p-3 text-micro text-ink bg-surface outline-none resize-y"
          style={{ fontFamily: "var(--font-mono)" }}
        />
      ) : (
        <StructuredDataTable rows={rows} />
      )}
    </div>
  );
}
