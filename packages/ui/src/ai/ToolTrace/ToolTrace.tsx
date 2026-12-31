import { useState } from "react";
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

function formatJsonPreview(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function ToolStepRow({
  step,
  isLast,
}: {
  readonly step: ToolCallStepItem;
  readonly isLast: boolean;
}) {
  const [open, setOpen] = useState(step.status === "error");
  const displayLabel = step.label ?? formatHumanToolLabel(step.toolName);
  const duration = formatDuration(step.durationMs);
  const hasDetails = Boolean(
    (step.arguments && Object.keys(step.arguments).length > 0) ||
      step.outputPreview ||
      step.errorText,
  );

  const statusGlyph =
    step.status === "running" ? (
      <Icon name="loader" size="sm" className="text-accent animate-spin shrink-0" />
    ) : step.status === "ok" ? (
      <Icon name="checkCircle" size="sm" className="text-success shrink-0" />
    ) : step.status === "suspended" ? (
      <span className="inline-block h-2 w-2 rounded-pill bg-confirm-dot shrink-0" />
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
          "w-full min-h-7 flex items-center justify-between gap-2 py-1 text-left text-caption transition-colors select-none",
          hasDetails ? "cursor-pointer text-ink-secondary hover:text-ink" : "cursor-default text-ink-secondary",
        )}
        trigger={
          <>
            <span className="flex items-center gap-2 min-w-0">
              <span className="relative inline-flex size-4 items-center justify-center shrink-0">
                <span className={cn("transition-opacity", hasDetails && "group-hover/step:opacity-0")}>
                  {statusGlyph}
                </span>
                {hasDetails ? (
                  <Icon
                    name="chevronDown"
                    size="sm"
                    className={cn(
                      "absolute opacity-0 transition-all group-hover/step:opacity-100",
                      open && "rotate-180",
                    )}
                  />
                ) : null}
              </span>
              <span className={cn("truncate", step.status === "running" && "silan-shimmer font-medium")}>
                {displayLabel}
              </span>
              {showRiskTag ? (
                <span className="text-micro px-2 py-1 rounded-pill bg-confirm-surface text-confirm shrink-0">
                  需确认
                </span>
              ) : null}
            </span>

            <span className="flex items-center gap-2 text-micro text-ink-muted tabular-nums shrink-0">
              {step.status === "suspended" ? (
                <span className="text-confirm">待确认</span>
              ) : step.status === "blocked" ? (
                <span className="text-danger">已拦截</span>
              ) : step.status === "error" ? (
                <span className="text-danger">未完成</span>
              ) : duration ? (
                <span>{duration}</span>
              ) : null}
            </span>
          </>
        }
        panelClassName="pt-1 pb-2"
      >
        {hasDetails ? (
          <div className="grid grid-cols-[16px_minmax(0,1fr)] gap-x-2">
            <div className="flex justify-center">
              <div className={cn("w-px h-full", isLast ? "bg-transparent" : "bg-hairline")} />
            </div>
            <div className="rounded-control bg-recessed p-3 space-y-2 text-micro">
              <div className="flex items-center justify-between text-micro text-ink-muted">
                <span style={{ fontFamily: "var(--font-mono)" }}>{step.toolName}</span>
                {duration ? <span className="tabular-nums">{duration}</span> : null}
              </div>

              {step.arguments && Object.keys(step.arguments).length > 0 ? (
                <pre
                  className="rounded-sm bg-code px-3 py-2 text-micro text-ink-secondary overflow-x-auto max-h-36 whitespace-pre-wrap break-words"
                  style={{ fontFamily: "var(--font-mono)" }}
                >
                  {formatJsonPreview(step.arguments)}
                </pre>
              ) : null}

              {step.outputPreview ? (
                <div className="rounded-sm bg-surface px-3 py-2 text-micro text-ink-secondary max-h-40 overflow-y-auto whitespace-pre-wrap break-words">
                  {step.outputPreview}
                </div>
              ) : null}

              {step.errorText ? (
                <div className="rounded-sm bg-danger-surface px-3 py-2 text-micro text-danger">
                  {step.errorText}
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
      </BaseCollapsible>

      {!isLast ? (
        <div className="grid grid-cols-[16px_minmax(0,1fr)] gap-x-2">
          <div className="flex justify-center">
            <div className="w-px h-2 bg-hairline" />
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function ToolTrace({ steps, className }: ToolTraceProps) {
  if (steps.length === 0) return null;

  return (
    <div className={cn("py-1", className)} aria-label="执行步骤">
      {steps.map((step, idx) => (
        <ToolStepRow key={step.callId} step={step} isLast={idx === steps.length - 1} />
      ))}
    </div>
  );
}
