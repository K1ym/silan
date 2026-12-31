import { useEffect, useMemo, useRef, useState } from "react";
import { Icon, type IconName } from "../../components/Icon/Icon.tsx";
import { cn } from "../../lib/cn.ts";
import { BaseCollapsible } from "../../primitives/BaseCollapsible.tsx";

export type ToolStepStatus = "running" | "ok" | "error" | "blocked" | "suspended";

export interface ToolCallStepItem {
  readonly callId: string;
  readonly toolName: string;
  readonly label?: string;
  readonly status: ToolStepStatus;
  readonly effectClass?: "pure_read" | "reversible" | "irreversible";
  readonly durationMs?: number;
  readonly arguments?: Record<string, unknown>;
  readonly outputPreview?: string;
  readonly errorText?: string;
}

export interface ToolTraceProps {
  readonly steps: readonly ToolCallStepItem[];
  readonly className?: string;
}

const TOOL_LABEL_MAP: Readonly<Record<string, { label: string; icon: IconName }>> = {
  // Tool Discovery & Activation
  activate_tools: { label: "准备所需工具", icon: "wrench" },
  tool_search: { label: "查找可用工具", icon: "search" },

  // Notes & Co-authoring (keep read_note label compatible with packages/ui test suite)
  read_note: { label: "读取动态笔记", icon: "fileText" },
  list_notes: { label: "查看空间笔记", icon: "fileText" },
  note_create: { label: "新建笔记", icon: "filePlus" },
  create_note: { label: "新建笔记", icon: "filePlus" },
  note_patch_blocks: { label: "起草笔记修改", icon: "fileText" },
  note_append: { label: "追加笔记内容", icon: "fileText" },
  note_update: { label: "更新笔记", icon: "fileText" },
  note_delete: { label: "删除笔记", icon: "trash" },
  batch_coedit: { label: "准备协作修改", icon: "fileText" },

  // Canvases
  canvas_create: { label: "新建画布", icon: "layoutGrid" },
  create_canvas: { label: "新建画布", icon: "layoutGrid" },
  canvas_patch: { label: "调整画布", icon: "layers" },
  patch_canvas: { label: "调整画布", icon: "layers" },
  canvas_read: { label: "读取画布", icon: "layers" },
  list_canvases: { label: "查看空间画布", icon: "layers" },

  // Collaborators / Bots & Sub-Agents
  bot_create: { label: "创建协作者", icon: "bot" },
  create_bot: { label: "创建协作者", icon: "bot" },
  bot_update: { label: "更新协作者配置", icon: "bot" },
  bot_list: { label: "查看协作者列表", icon: "bot" },
  list_bots: { label: "查看协作者列表", icon: "bot" },
  bot_delegate: { label: "委派协作者处理", icon: "users" },
  subtask_start: { label: "启动协作者", icon: "users" },
  subtask_status: { label: "跟进协作者进展", icon: "users" },
  subtask_wait: { label: "汇总协作者结果", icon: "users" },
  subtask_collect: { label: "整理协作者结论", icon: "users" },
  subtask_cancel: { label: "停止协作者任务", icon: "stop" },
  subagent_spawn: { label: "启动协作者", icon: "users" },
  collaboration_start: { label: "发起多方协作", icon: "users" },

  // Document Intelligence & Local Sandbox
  doc_catalog: { label: "梳理文档目录结构", icon: "bookOpen" },
  doc_search: { label: "检索文档关键段落", icon: "search" },
  doc_read_window: { label: "精读文档上下文", icon: "bookOpen" },
  sandbox_compute: { label: "运行本地计算核验", icon: "cpu" },
  spreadsheet_write: { label: "更新结构化表格", icon: "table" },

  // Mounted Local Files
  files_patch_batch: { label: "批量修改挂载文件", icon: "fileText" },
  read_file: { label: "查看挂载原件", icon: "file" },
  read_mounted_file: { label: "查看挂载原件", icon: "file" },
  write_mounted_file: { label: "写入挂载文件", icon: "fileText" },
  undo_file_effect: { label: "撤回文件改动", icon: "undo" },
  list_files: { label: "浏览挂载目录", icon: "folderOpen" },

  // Memory, Situation & Knowledge
  search_memory: { label: "检索记忆与判断", icon: "brain" },
  memory_search: { label: "检索记忆与判断", icon: "brain" },
  open_memory: { label: "查看记忆详情", icon: "brain" },
  memory_upsert: { label: "记录长期偏好", icon: "brain" },
  get_situation: { label: "同步当前工作进展", icon: "scan" },
  revise_living_synthesis: { label: "更新空间摘要", icon: "bookMarked" },
  retrieve_structural_tensions: { label: "检索过往权衡经验", icon: "gitCompare" },

  // External Web & Commitments
  web_search: { label: "检索外部资料", icon: "globe" },
  web_clip: { label: "剪藏网页资料", icon: "link" },
  clip_url: { label: "剪藏网页资料", icon: "link" },
  commitment_create: { label: "记录待办与跟进", icon: "calendar" },
  create_commitment: { label: "记录待办与跟进", icon: "calendar" },
};

function formatHumanToolLabel(toolName: string): string {
  const mapped = TOOL_LABEL_MAP[toolName];
  if (mapped) return mapped.label;
  if (toolName.startsWith("mcp__") || toolName.startsWith("mcp_")) {
    const parts = toolName.replace(/^mcp_+/, "").split(/__+/);
    const action = parts[parts.length - 1]?.replace(/_/g, " ") ?? toolName;
    return `调用连接工具 · ${action}`;
  }
  return toolName.replace(/_/g, " ");
}

function formatDuration(ms?: number): string | null {
  if (ms === undefined || ms < 0) return null;
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function summarizeArgumentEntries(args: Record<string, unknown>): ReadonlyArray<readonly [string, string]> {
  return Object.entries(args)
    .filter(([, val]) => val !== undefined && val !== null && val !== "")
    .slice(0, 6)
    .map(([key, val]) => {
      if (typeof val === "string") {
        const compact = val.replace(/\s+/g, " ").trim();
        return [key, compact.length > 96 ? `${compact.slice(0, 96)}…` : compact] as const;
      }
      if (typeof val === "number" || typeof val === "boolean") {
        return [key, String(val)] as const;
      }
      try {
        const serialized = JSON.stringify(val);
        return [key, serialized.length > 96 ? `${serialized.slice(0, 96)}…` : serialized] as const;
      } catch {
        return [key, String(val)] as const;
      }
    });
}

function ToolStepRow({ step }: { readonly step: ToolCallStepItem }) {
  const [open, setOpen] = useState(step.status === "error");
  const displayLabel = step.label ?? formatHumanToolLabel(step.toolName);
  const semanticIcon: IconName = TOOL_LABEL_MAP[step.toolName]?.icon ?? "wrench";
  const duration = formatDuration(step.durationMs);
  const argEntries = useMemo(
    () => (step.arguments ? summarizeArgumentEntries(step.arguments) : []),
    [step.arguments],
  );
  const hasDetails = Boolean(argEntries.length > 0 || step.outputPreview || step.errorText);

  const statusGlyph =
    step.status === "running" ? (
      <Icon name="loader" size="sm" className="text-accent animate-spin shrink-0" />
    ) : step.status === "ok" ? (
      <Icon name={semanticIcon} size="sm" className="text-ink-muted shrink-0" />
    ) : step.status === "suspended" ? (
      <span className="inline-block size-2 rounded-pill bg-confirm-dot shrink-0" />
    ) : (
      <Icon name="alert" size="sm" className="text-danger shrink-0" />
    );

  const showRiskTag = step.effectClass === "irreversible";

  return (
    <div className="group/step">
      <BaseCollapsible
        open={open}
        onOpenChange={(next) => {
          if (hasDetails) setOpen(next);
        }}
        triggerClassName={cn(
          "min-h-6 inline-flex items-center gap-1.5 py-0.5 text-left text-caption transition-colors select-none max-w-full",
          hasDetails
            ? "cursor-pointer text-ink-secondary hover:text-ink"
            : "cursor-default text-ink-secondary",
        )}
        trigger={
          <>
            {statusGlyph}
            <span className={cn("truncate", step.status === "running" && "silan-shimmer font-medium")}>
              {displayLabel}
            </span>
            {showRiskTag ? (
              <span className="text-micro px-1.5 py-0.5 rounded-pill bg-confirm-surface text-confirm shrink-0">
                需确认
              </span>
            ) : null}
            {step.status === "suspended" ? (
              <span className="text-micro text-confirm shrink-0">· 待确认</span>
            ) : step.status === "blocked" ? (
              <span className="text-micro text-danger shrink-0">· 已拦截</span>
            ) : step.status === "error" ? (
              <span className="text-micro text-danger shrink-0">· 未完成</span>
            ) : duration ? (
              <span className="inline-flex items-center gap-1 text-micro text-ink-muted tabular-nums shrink-0">
                <span aria-hidden="true">·</span>
                <span>{duration}</span>
              </span>
            ) : null}
            {hasDetails ? (
              <Icon
                name="chevronDown"
                size={12}
                className={cn(
                  "text-ink-muted opacity-70 transition-transform duration-150 shrink-0",
                  open && "rotate-180",
                )}
              />
            ) : null}
          </>
        }
        panelClassName="pt-0.5 pb-1"
      >
        {hasDetails ? (
          <div className="rounded-none border-l border-subtle pl-3 ml-2 my-1 space-y-1.5 text-micro">
            {argEntries.length > 0 ? (
              <div className="space-y-0.5 text-ink-muted">
                {argEntries.map(([k, v]) => (
                  <div key={k} className="flex items-baseline gap-1.5 min-w-0">
                    <span className="shrink-0 text-ink-muted" style={{ fontFamily: "var(--font-mono)" }}>
                      {k}:
                    </span>
                    <span className="text-ink-secondary break-all">{v}</span>
                  </div>
                ))}
              </div>
            ) : null}

            {step.outputPreview ? (
              <div className="text-ink-secondary max-h-36 overflow-y-auto whitespace-pre-wrap break-words">
                {step.outputPreview}
              </div>
            ) : null}

            {step.errorText ? (
              <div className="text-danger whitespace-pre-wrap break-words">{step.errorText}</div>
            ) : null}
          </div>
        ) : null}
      </BaseCollapsible>
    </div>
  );
}

export function ToolTrace({ steps, className }: ToolTraceProps) {
  const isCompletedMultiBatch =
    steps.length >= 2 && steps.every((step) => step.status === "ok");
  const [batchExpanded, setBatchExpanded] = useState(!isCompletedMultiBatch);
  const userToggledRef = useRef(false);

  useEffect(() => {
    if (userToggledRef.current) return;
    setBatchExpanded(!isCompletedMultiBatch);
  }, [isCompletedMultiBatch]);

  const totalDurationLabel = useMemo(() => {
    let hasAny = false;
    let sum = 0;
    for (const step of steps) {
      if (typeof step.durationMs === "number" && step.durationMs >= 0) {
        hasAny = true;
        sum += step.durationMs;
      }
    }
    return hasAny ? formatDuration(sum) : null;
  }, [steps]);

  if (steps.length === 0) return null;

  return (
    <div className={cn("space-y-0.5", className)} aria-label="执行步骤">
      {isCompletedMultiBatch ? (
        <button
          type="button"
          aria-expanded={batchExpanded}
          onClick={() => {
            userToggledRef.current = true;
            setBatchExpanded((prev) => !prev);
          }}
          className="h-[26px] inline-flex items-center gap-1.5 text-micro text-ink-muted hover:text-ink-secondary transition-colors cursor-pointer select-none"
        >
          <Icon name="wrench" size="sm" className="text-ink-muted shrink-0" />
          <span>
            已完成 {steps.length} 项工作区操作
            {totalDurationLabel ? ` · ${totalDurationLabel}` : ""}
          </span>
          <Icon
            name="chevronRight"
            size={12}
            className={cn(
              "text-ink-muted transition-transform duration-150 shrink-0",
              batchExpanded && "rotate-90",
            )}
          />
        </button>
      ) : null}

      {!isCompletedMultiBatch || batchExpanded ? (
        <div
          className={cn(
            "space-y-0.5",
            isCompletedMultiBatch && "rounded-none border-l border-hairline pl-2.5 ml-1.5",
          )}
        >
          {steps.map((step) => (
            <ToolStepRow key={step.callId} step={step} />
          ))}
        </div>
      ) : null}
    </div>
  );
}
