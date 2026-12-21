import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Popover } from "@base-ui/react/popover";
import { motion } from "motion/react";
import { AgentTotem } from "../brand/AgentTotem";
import { SilanUiIcon } from "../brand/SilanUiIcon";
import { Check } from "../icons";
import { cn } from "../lib/cn";
import { popoverVariants, SILAN_SPRING_GLIDE, SILAN_TRANSITION_INSTANT } from "../lib/motionPresets";
import { useSilanReducedMotion } from "../primitives/SilanMotionProvider";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

export interface PromptPersonaOption {
  id: string;
  name: string;
  roleLabel: string;
  botId?: string;
  handle?: string;
  monogram?: string;
  isRole?: boolean;
  blindReview?: boolean;
  isolationNote?: string;
}

export interface PromptSpaceOption {
  id: string;
  name: string;
  monogram?: string;
  mountedFolders?: readonly string[];
}

export interface PromptMentionItem {
  id: string;
  label: string;
  hint: string;
  group: string;
  kind?: "collaborator" | "note" | "file" | "space";
  insertText?: string;
  persona?: PromptPersonaOption;
  noteId?: string;
}

export interface PromptTemplateItem {
  id: string;
  cmd: string;
  hint: string;
  insert: string;
}

export const PROMPT_TEMPLATES: readonly PromptTemplateItem[] = [
  { id: "tpl-summary", cmd: "/梳理", hint: "提炼当前空间重点与下一步", insert: "梳理当前空间的关键结论、待决问题与下一步行动：" },
  { id: "tpl-review", cmd: "/核查", hint: "检查逻辑缺口与前提假设", insert: "逐项核查以下内容的核心前提、潜在漏洞与反证条件：" },
  { id: "tpl-ruling", cmd: "/裁决", hint: "起草可落盘的空间裁决草案", insert: "帮我整理一条结构化裁决（结论 / 备选方案 / 翻案前提）：" },
];

function useRovingMenu(count: number, onClose: () => void) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const raf = window.requestAnimationFrame(() => refs.current[0]?.focus());
    return () => window.cancelAnimationFrame(raf);
  }, []);

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    const items = refs.current.filter((el): el is HTMLButtonElement => el !== null);
    if (items.length === 0) return;
    const cur = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "ArrowDown") {
      e.preventDefault();
      items[(cur + 1 + items.length) % items.length]?.focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      items[(cur - 1 + items.length) % items.length]?.focus();
    } else if (e.key === "Home") {
      e.preventDefault();
      items[0]?.focus();
    } else if (e.key === "End") {
      e.preventDefault();
      items[items.length - 1]?.focus();
    } else if (e.key === "Tab") {
      onClose();
    }
  };

  return { refs, handleKeyDown, count };
}

export interface TokenPopoverProps {
  id?: string;
  placement: "below" | "above";
  kind: "at" | "slash";
  mentions: readonly PromptMentionItem[];
  commands: readonly PromptTemplateItem[];
  activeIdx: number;
  onHoverIdx: (idx: number) => void;
  onPickMention: (item: PromptMentionItem) => void;
  onPickSlash: (insert: string) => void;
  onClose?: () => void;
}

export function TokenPopover({
  id = "silan-token-listbox",
  placement,
  kind,
  mentions,
  commands,
  activeIdx,
  onHoverIdx,
  onPickMention,
  onPickSlash,
  onClose,
}: TokenPopoverProps) {
  const reducedMotion = useSilanReducedMotion();
  const anchorRef = useRef<HTMLSpanElement>(null);
  const rowRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [box, setBox] = useState<{ top: number; height: number } | null>(null);
  const count = kind === "at" ? mentions.length : commands.length;

  useIsomorphicLayoutEffect(() => {
    const el = rowRefs.current[activeIdx];
    setBox(el ? { top: el.offsetTop, height: el.offsetHeight } : null);
    el?.scrollIntoView({ block: "nearest" });
  }, [activeIdx, count, kind]);

  const listBody = (
    <motion.div
      id={id}
      role="listbox"
      aria-label={kind === "at" ? "召唤协作者或引用动态笔记" : "选择快捷流程"}
      variants={popoverVariants}
      initial={reducedMotion ? false : "hidden"}
      animate="visible"
      className={cn(
        "mat-glass-chrome max-h-60 w-[var(--anchor-width)] overflow-y-auto rounded-popover p-1",
        placement === "below" ? "origin-top" : "origin-bottom",
      )}
    >
      <div className="relative">
        <motion.span
          aria-hidden
          initial={false}
          animate={{ y: box?.top ?? 0, opacity: box && count > 0 ? 1 : 0 }}
          transition={reducedMotion ? SILAN_TRANSITION_INSTANT : SILAN_SPRING_GLIDE}
          className="pointer-events-none absolute inset-x-0 top-0 rounded-row bg-hover will-change-transform"
          style={{ height: box?.height ?? 0 }}
        />
        {kind === "at" &&
          mentions.map((item, idx) => (
            <button
              key={item.id}
              id={`${id}-opt-${idx}`}
              role="option"
              aria-selected={idx === activeIdx}
              ref={(el) => {
                rowRefs.current[idx] = el;
              }}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => onHoverIdx(idx)}
              onClick={() => onPickMention(item)}
              className="relative z-10 flex h-8 w-full items-center gap-2.5 rounded-row px-2.5 text-left max-sm:min-h-10"
            >
              <span className="flex size-4.5 shrink-0 items-center justify-center text-ink-3">
                {item.persona ? (
                  <AgentTotem seed={item.persona.botId ?? item.persona.id} size={17} />
                ) : (
                  <SilanUiIcon name={item.kind === "space" ? "space" : "dynamic-note"} size={14} />
                )}
              </span>
              <span className="shrink-0 text-ui font-medium text-ink">{item.label}</span>
              <span className="min-w-0 flex-1 truncate text-meta text-ink-3">{item.hint}</span>
              <span className="shrink-0 text-meta text-ink-3">{item.group}</span>
            </button>
          ))}

        {kind === "slash" &&
          commands.map((item, idx) => (
            <button
              key={item.id}
              id={`${id}-opt-${idx}`}
              role="option"
              aria-selected={idx === activeIdx}
              ref={(el) => {
                rowRefs.current[idx] = el;
              }}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => onHoverIdx(idx)}
              onClick={() => onPickSlash(item.insert)}
              className="relative z-10 flex h-8 w-full items-center gap-2.5 rounded-row px-2.5 text-left max-sm:min-h-10"
            >
              <span className="font-mono text-ui text-ink">{item.cmd}</span>
              <span className="min-w-0 flex-1 truncate text-ui text-ink-3">{item.hint}</span>
            </button>
          ))}

        {count === 0 && (
          <div className="flex h-8 items-center px-2.5 text-ui text-ink-3">没有匹配项</div>
        )}
      </div>
    </motion.div>
  );

  return (
    <>
      <span ref={anchorRef} aria-hidden className="pointer-events-none absolute inset-0" />
      <Popover.Root
        open
        modal={false}
        onOpenChange={(next) => {
          if (!next) onClose?.();
        }}
      >
        <Popover.Portal>
          <Popover.Positioner
            anchor={anchorRef}
            side={placement === "below" ? "bottom" : "top"}
            align="start"
            sideOffset={8}
            className="z-40"
          >
            <Popover.Popup initialFocus={false} finalFocus={false} className="outline-none">
              {listBody}
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    </>
  );
}

export interface PersonaMenuProps<T extends PromptPersonaOption = PromptPersonaOption> {
  placement: "below" | "above";
  personas: readonly T[];
  currentId: string;
  onSelect: (persona: T) => void;
  onClose: () => void;
}

export function PersonaMenu<T extends PromptPersonaOption = PromptPersonaOption>({
  placement,
  personas,
  currentId,
  onSelect,
  onClose,
}: PersonaMenuProps<T>) {
  const reducedMotion = useSilanReducedMotion();
  const anchorRef = useRef<HTMLSpanElement>(null);
  const { refs, handleKeyDown } = useRovingMenu(personas.length, onClose);

  return (
    <>
      <span ref={anchorRef} aria-hidden className="pointer-events-none absolute inset-0" />
      <Popover.Root
        open
        modal={false}
        onOpenChange={(next) => {
          if (!next) onClose();
        }}
      >
        <Popover.Portal>
          <Popover.Positioner
            anchor={anchorRef}
            side={placement === "below" ? "bottom" : "top"}
            align="start"
            sideOffset={8}
            className="z-40"
          >
            <Popover.Popup initialFocus={false} finalFocus={false} className="outline-none">
              <motion.div
                role="menu"
                aria-label="选择对话对象"
                onKeyDown={handleKeyDown}
                variants={popoverVariants}
                initial={reducedMotion ? false : "hidden"}
                animate="visible"
                className={cn(
                  "mat-glass-chrome w-64 rounded-popover p-1",
                  placement === "below" ? "origin-top-left" : "origin-bottom-left",
                )}
              >
                {personas.map((p, idx) => (
                  <button
                    key={p.id}
                    ref={(el) => {
                      refs.current[idx] = el;
                    }}
                    role="menuitemradio"
                    aria-checked={p.id === currentId}
                    type="button"
                    onClick={() => onSelect(p)}
                    className="flex w-full items-center gap-2 rounded-row px-2.5 py-1.5 text-left transition-colors hover:bg-hover focus-visible:bg-hover max-sm:min-h-10"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 text-ui font-medium text-ink">
                        <span className="truncate">{p.name}</span>
                        {p.handle && (
                          <span className="font-mono text-micro font-normal text-ink-3">{p.handle}</span>
                        )}
                      </div>
                      <div className="truncate text-meta text-ink-3">{p.roleLabel}</div>
                    </div>
                    {p.id === currentId && <Check size={14} weight="bold" className="shrink-0 text-accent-ink" />}
                  </button>
                ))}
              </motion.div>
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    </>
  );
}

export interface SpaceMenuProps {
  placement: "below" | "above";
  spaces: readonly PromptSpaceOption[];
  activeSpaceId: string | null;
  emptyOptionLabel?: string;
  onSelect: (id: string | null) => void;
  onClose: () => void;
}

export function SpaceMenu({
  placement,
  spaces,
  activeSpaceId,
  emptyOptionLabel = "无归属 · 单次提问",
  onSelect,
  onClose,
}: SpaceMenuProps) {
  const reducedMotion = useSilanReducedMotion();
  const anchorRef = useRef<HTMLSpanElement>(null);
  const { refs, handleKeyDown } = useRovingMenu(spaces.length + 1, onClose);

  return (
    <>
      <span ref={anchorRef} aria-hidden className="pointer-events-none absolute inset-0" />
      <Popover.Root
        open
        modal={false}
        onOpenChange={(next) => {
          if (!next) onClose();
        }}
      >
        <Popover.Portal>
          <Popover.Positioner
            anchor={anchorRef}
            side={placement === "below" ? "bottom" : "top"}
            align="start"
            sideOffset={8}
            className="z-40"
          >
            <Popover.Popup initialFocus={false} finalFocus={false} className="outline-none">
              <motion.div
                role="menu"
                aria-label="切换归属空间"
                onKeyDown={handleKeyDown}
                variants={popoverVariants}
                initial={reducedMotion ? false : "hidden"}
                animate="visible"
                className={cn(
                  "mat-glass-chrome w-56 rounded-popover p-1",
                  placement === "below" ? "origin-top-left" : "origin-bottom-left",
                )}
              >
                <button
                  ref={(el) => {
                    refs.current[0] = el;
                  }}
                  role="menuitemradio"
                  aria-checked={activeSpaceId === null}
                  type="button"
                  onClick={() => onSelect(null)}
                  className="flex h-8 w-full items-center justify-between rounded-row px-2.5 text-left text-ui text-ink transition-colors hover:bg-hover focus-visible:bg-hover max-sm:min-h-10"
                >
                  <span>{emptyOptionLabel}</span>
                  {activeSpaceId === null && <Check size={13.5} weight="bold" className="text-accent-ink" />}
                </button>
                {spaces.length > 0 && <div className="my-1 h-px bg-line" />}
                {spaces.map((s, idx) => (
                  <button
                    key={s.id}
                    ref={(el) => {
                      refs.current[idx + 1] = el;
                    }}
                    role="menuitemradio"
                    aria-checked={activeSpaceId === s.id}
                    type="button"
                    onClick={() => onSelect(s.id)}
                    className="flex h-8 w-full items-center justify-between rounded-row px-2.5 text-left text-ui text-ink transition-colors hover:bg-hover focus-visible:bg-hover max-sm:min-h-10"
                  >
                    <span className="truncate">{s.name}</span>
                    {activeSpaceId === s.id && <Check size={13.5} weight="bold" className="text-accent-ink" />}
                  </button>
                ))}
              </motion.div>
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    </>
  );
}
