import { Check, ChevronDown, Cpu, Layers } from "lucide-react";
import { useMemo, useState } from "react";
import { Menu } from "../../components/index.ts";
import { cn } from "../../lib/utils.ts";

export interface ModelExecutorOption {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly tag?: string;
}

export interface ModelExecutorGroup {
  readonly id: string;
  readonly label: string;
  readonly options: readonly ModelExecutorOption[];
}

export interface ModelSelectorProps {
  groups?: readonly ModelExecutorGroup[];
  value?: string;
  defaultValue?: string;
  onValueChange?: (id: string) => void;
  align?: "start" | "center" | "end";
  side?: "top" | "bottom";
  disabled?: boolean;
  "aria-label"?: string;
  className?: string;
}

export const DEFAULT_MODEL_EXECUTOR_GROUPS: readonly ModelExecutorGroup[] = [
  {
    id: "recommended-models",
    label: "常用模型",
    options: [
      { id: "claude-sonnet-4-5", label: "Claude Sonnet 4.5", description: "均衡写作、规划与文档精修", tag: "默认" },
      { id: "gpt-5-2", label: "GPT-5.2", description: "严谨推理与结构化分析", tag: "推理" },
      { id: "gemini-3-pro", label: "Gemini 3 Pro", description: "长篇资料整合与跨文档梳理", tag: "长文" },
    ],
  },
  {
    id: "local-and-delegated",
    label: "本机与协同引擎",
    options: [
      { id: "s2-local", label: "本机离线引擎", description: "默认离线优先与受控工具调用", tag: "本机" },
      { id: "pi-lite", label: "轻量速记引擎", description: "低延迟快速整理与摘要", tag: "快速" },
      { id: "claude-code", label: "Claude Code", description: "深度写作、研究与长文档重构", tag: "深度" },
      { id: "codex", label: "Codex", description: "结构化任务拆解与精准校验", tag: "精准" },
      { id: "acp-peer", label: "跨设备协同引擎", description: "跨设备安全协同与工具编排", tag: "协同" },
    ],
  },
];

export function ModelSelector({
  groups = DEFAULT_MODEL_EXECUTOR_GROUPS,
  value: controlled,
  defaultValue = "claude-sonnet-4-5",
  onValueChange,
  align = "start",
  side = "top",
  disabled = false,
  "aria-label": ariaLabel = "选择执行器",
  className,
}: ModelSelectorProps) {
  const [uncontrolled, setUncontrolled] = useState(defaultValue);
  const currentId = controlled !== undefined ? controlled : uncontrolled;

  const flatOptions = useMemo(
    () => groups.flatMap((g) => g.options),
    [groups],
  );
  const selected = flatOptions.find((o) => o.id === currentId) ?? flatOptions[0];

  const handleSelect = (id: string) => {
    if (controlled === undefined) setUncontrolled(id);
    onValueChange?.(id);
  };

  const isLocal = selected?.tag === "本机";

  return (
    <Menu.Root>
      <Menu.Trigger
        render={
          <button
            type="button"
            disabled={disabled}
            aria-label={ariaLabel}
            data-slot="model-selector-trigger"
            className={cn(
              "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-45",
              className,
            )}
          >
            {isLocal ? (
              <Cpu className="size-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <Layers className="size-3.5 shrink-0 opacity-75" aria-hidden="true" />
            )}
            <span className="truncate">{selected?.label ?? "选择执行器"}</span>
            <ChevronDown className="size-3 shrink-0 opacity-70" aria-hidden="true" />
          </button>
        }
      />
      <Menu.Portal>
        <Menu.Content align={align} side={side} className="w-64 p-1">
          {groups.map((group, idx) => (
            <div key={group.id}>
              {idx > 0 ? <Menu.Separator /> : null}
              <Menu.Group>
                <Menu.GroupLabel>{group.label}</Menu.GroupLabel>
                {group.options.map((opt) => {
                  const isActive = opt.id === selected?.id;
                  return (
                    <Menu.Item
                      key={opt.id}
                      onSelect={() => handleSelect(opt.id)}
                      className="items-start py-1.5 [&>span:first-child]:w-full [&>span:first-child>span]:w-full"
                    >
                      <div className="flex w-full min-w-0 items-start justify-between gap-2">
                        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-[13px] font-medium text-foreground">
                              {opt.label}
                            </span>
                            {opt.tag ? (
                              <span className="shrink-0 rounded-[4px] border border-border/70 bg-surface-subtle px-1.5 py-px text-[11px] font-medium text-muted-foreground">
                                {opt.tag}
                              </span>
                            ) : null}
                          </div>
                          {opt.description ? (
                            <span className="truncate text-[11px] text-muted-foreground">
                              {opt.description}
                            </span>
                          ) : null}
                        </div>
                        {isActive ? (
                          <Check className="mt-0.5 size-3.5 shrink-0 text-foreground" aria-hidden="true" />
                        ) : null}
                      </div>
                    </Menu.Item>
                  );
                })}
              </Menu.Group>
            </div>
          ))}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
