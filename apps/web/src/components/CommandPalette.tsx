import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Command } from "cmdk";
import { GearSix, MagnifyingGlass, Moon, NotePencil, Sun, X } from "@/ui/icons";
import { silanClient } from "@/api/silanClient";
import type { DaemonSearchHit } from "@/api/silanTypes";
import type { CommandJumpTarget } from "@/hooks/useSilanSession";
import { matchesPaletteQuery } from "@/hooks/daemonSlices";
import { botRecordToPersona } from "@/hooks/storeDefaults";
import { EmptyStateIllustration } from "@/ui/EmptyStateIllustration";
import { OverlayModal } from "@/ui/OverlayModal";
import { SilanUiIcon } from "@/ui/SilanUiIcon";
import { Tooltip } from "@/ui/Tooltip";
import { AgentTotem } from "@/ui/AgentTotem";
import { SilanLogo } from "@/ui/SilanLogo";
import type {
  BotRecord, Persona, SpaceCommitment, SpaceDeliberation, SpaceItem, SpaceNote, WhiteBoxMemory,
} from "@/types/domain";

type GroupName = "操作" | "空间" | "动态笔记" | "记忆" | "裁决与承诺" | "协作者";
type PaletteRow = {
  id: string;
  group: GroupName;
  label: string;
  hint: string;
  keywords?: string[];
  icon: ReactNode;
  run: () => void;
};

type CommandPaletteProps = {
  open: boolean;
  spaces: SpaceItem[];
  bots: BotRecord[];
  memories: WhiteBoxMemory[];
  notesBySpace: Record<string, SpaceNote[]>;
  delibsBySpace: Record<string, SpaceDeliberation[]>;
  commitments: SpaceCommitment[];
  dark: boolean;
  onSelectSpace: (spaceId: string | null) => void;
  onSelectPersona: (persona: Persona) => void;
  onJumpEntity: (target: CommandJumpTarget) => void;
  onOpenSettings?: () => void;
  onNewChat: () => void;
  onToggleDark: () => void;
  onClose: () => void;
};

/** Early-return wrapper: zero PaletteRow JSX allocation or memo work while closed. */
export function CommandPalette(props: CommandPaletteProps) {
  if (!props.open) return null;
  return <CommandPaletteDialog {...props} />;
}

function CommandPaletteDialog(p: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [serverResult, setServerResult] = useState<{ matchedQuery: string; hits: DaemonSearchHit[] }>({
    matchedQuery: "",
    hits: [],
  });

  useEffect(() => {
    if (p.open) {
      setQuery("");
      setSelectedId("");
      setServerResult({ matchedQuery: "", hits: [] });
    }
  }, [p.open]);

  useEffect(() => {
    const trimmed = query.trim();
    if (!p.open || trimmed.length < 2) {
      setServerResult({ matchedQuery: "", hits: [] });
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void silanClient
        .globalSearch(trimmed, { allowCrossSpace: true, discloseCrossSpace: true })
        .then((res) => {
          if (!cancelled) setServerResult({ matchedQuery: trimmed, hits: res.hits.filter((h) => !h.redacted) });
        })
        .catch(() => {
          if (!cancelled) setServerResult({ matchedQuery: trimmed, hits: [] });
        });
    }, 180);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [p.open, query]);

  const grouped = useMemo(() => {
    const spaceMap = Object.fromEntries(p.spaces.map((s) => [s.id, s.name]));
    const rows: PaletteRow[] = [
      { id: "act-new", group: "操作", label: "开启新对话", hint: "保留当前空间开始干净会话", icon: <NotePencil size={14.5} className="shrink-0 text-ink-3" />, run: p.onNewChat },
      { id: "act-theme", group: "操作", label: p.dark ? "切换浅色瓷白模式" : "切换深色黑曜模式", hint: "即时切换明暗主题", icon: p.dark ? <Sun size={14.5} className="shrink-0 text-ink-3" /> : <Moon size={14.5} className="shrink-0 text-ink-3" />, run: p.onToggleDark },
    ];
    if (p.onOpenSettings) {
      rows.push({ id: "act-settings", group: "操作", label: "打开设置浮层", hint: "模型路由、外观、隐私与备份", icon: <GearSix size={14.5} className="shrink-0 text-ink-3" />, run: p.onOpenSettings });
    }
    for (const sp of p.spaces) {
      if (sp.lifecycleState === "archived") continue;
      rows.push({ id: `sp-${sp.id}`, group: "空间", label: sp.name, hint: sp.mountedFolders[0] ?? sp.description ?? "进入空间工作区", icon: <SilanUiIcon name="space" size={14.5} className="text-ink-3" />, run: () => p.onSelectSpace(sp.id) });
    }
    for (const b of p.bots) {
      if (b.lifecycleState === "archived") continue;
      rows.push({ id: `bot-${b.id}`, group: "协作者", label: `${b.name} (${b.handle})`, hint: b.disclosureLabel, icon: b.isMainBrain ? <SilanLogo size={15} variant="cobalt" /> : <AgentTotem seed={b.id} size={16} />, run: () => p.onSelectPersona(botRecordToPersona(b)) });
    }
    const rowById = new Map<string, PaletteRow>();
    const addUnique = (row: PaletteRow) => {
      if (!rowById.has(row.id)) {
        rowById.set(row.id, row);
        rows.push(row);
      }
    };
    const upsertServerHit = (row: PaletteRow) => {
      const existing = rowById.get(row.id);
      if (existing) {
        const merged = new Set([...(existing.keywords ?? []), ...(row.keywords ?? [])]);
        existing.keywords = [...merged];
        existing.hint = row.hint;
        return;
      }
      rowById.set(row.id, row);
      rows.push(row);
    };
    for (const [spId, notes] of Object.entries(p.notesBySpace)) {
      for (const n of notes) addUnique({ id: `doc-${n.id}`, group: "动态笔记", label: n.title, hint: `${spaceMap[spId] ?? spId} · v${n.revision}`, icon: <SilanUiIcon name="dynamic-note" size={14.5} className="text-ink-3" />, run: () => p.onJumpEntity({ kind: "doc", docId: n.id, spaceId: spId, nonce: Date.now() }) });
    }
    for (const m of p.memories) {
      addUnique({ id: `mem-${m.id}`, group: "记忆", label: m.title, hint: `${m.scopeLabel}${m.status === "archived" ? " · 已归档" : ""}`, icon: <SilanUiIcon name="memory" size={14.5} className="text-ink-3" />, run: () => p.onJumpEntity({ kind: "memory", memoryId: m.id, nonce: Date.now() }) });
    }
    for (const [spId, list] of Object.entries(p.delibsBySpace)) {
      for (const d of list) addUnique({ id: `dl-${d.id}`, group: "裁决与承诺", label: d.chosen, hint: `空间裁决 · ${spaceMap[spId] ?? spId}`, icon: <SilanUiIcon name="deliberate" size={14.5} className="text-ink-3" />, run: () => p.onJumpEntity({ kind: "ruling", spaceId: spId, rulingId: d.id, nonce: Date.now() }) });
    }
    for (const c of p.commitments) {
      if (c.done) continue;
      addUnique({ id: `cm-${c.id}`, group: "裁决与承诺", label: c.title, hint: `${spaceMap[c.spaceId] ?? c.spaceId} · ${c.direction === "owed_by_me" ? "我来跟进" : "对方跟进"}`, icon: <SilanUiIcon name="commitment" size={14.5} className="text-ink-3" />, run: () => p.onJumpEntity({ kind: "commitment", commitmentId: c.id, nonce: Date.now() }) });
    }
    const q = query.trim();
    const liveSpaceIds = new Set(p.spaces.map((s) => s.id));
    const serverMatchedIds = new Set<string>();
    if (q.length >= 2 && serverResult.matchedQuery === q) {
      for (const hit of serverResult.hits) {
        if (hit.spaceId && !liveSpaceIds.has(hit.spaceId)) continue;
        const snippet = hit.snippet.replace(/\[\[|\]\]/g, "").slice(0, 36);
        const spLabel = hit.spaceId ? (spaceMap[hit.spaceId] ?? hit.spaceId) : "全局";
        const kw = [serverResult.matchedQuery, hit.title, snippet, spLabel].filter(Boolean);
        if (hit.entityKind === "note" && hit.spaceId) {
          const id = `doc-${hit.entityId}`;
          serverMatchedIds.add(id);
          upsertServerHit({ id, group: "动态笔记", label: hit.title, hint: snippet ? `${spLabel} · ${snippet}` : spLabel, keywords: kw, icon: <SilanUiIcon name="dynamic-note" size={14.5} className="text-ink-3" />, run: () => p.onJumpEntity({ kind: "doc", docId: hit.entityId, spaceId: hit.spaceId!, nonce: Date.now() }) });
        } else if (hit.entityKind === "memory") {
          const id = `mem-${hit.entityId}`;
          serverMatchedIds.add(id);
          upsertServerHit({ id, group: "记忆", label: hit.title, hint: snippet ? `${spLabel} · ${snippet}` : spLabel, keywords: kw, icon: <SilanUiIcon name="memory" size={14.5} className="text-ink-3" />, run: () => p.onJumpEntity({ kind: "memory", memoryId: hit.entityId, nonce: Date.now() }) });
        } else if (hit.entityKind === "deliberation" && hit.spaceId) {
          const id = `dl-${hit.entityId}`;
          serverMatchedIds.add(id);
          upsertServerHit({ id, group: "裁决与承诺", label: hit.title, hint: snippet ? `空间裁决 · ${spLabel} · ${snippet}` : `空间裁决 · ${spLabel}`, keywords: kw, icon: <SilanUiIcon name="deliberate" size={14.5} className="text-ink-3" />, run: () => p.onJumpEntity({ kind: "ruling", spaceId: hit.spaceId!, rulingId: hit.entityId, nonce: Date.now() }) });
        } else if (hit.entityKind === "commitment") {
          const id = `cm-${hit.entityId}`;
          serverMatchedIds.add(id);
          upsertServerHit({ id, group: "裁决与承诺", label: hit.title, hint: snippet ? `${spLabel} · ${snippet}` : `${spLabel} · 承诺`, keywords: kw, icon: <SilanUiIcon name="commitment" size={14.5} className="text-ink-3" />, run: () => p.onJumpEntity({ kind: "commitment", commitmentId: hit.entityId, nonce: Date.now() }) });
        }
      }
    }
    const visibleRows = q.length > 0
      ? rows.filter((r) => serverMatchedIds.has(r.id) || matchesPaletteQuery(q, [r.label, r.hint, r.group, ...(r.keywords ?? [])]))
      : rows;
    const byGroup = new Map<GroupName, PaletteRow[]>();
    for (const r of visibleRows) {
      const list = byGroup.get(r.group) ?? [];
      list.push(r);
      byGroup.set(r.group, list);
    }
    return [...byGroup.entries()].map(
      ([groupName, items]): [GroupName, PaletteRow[]] => [groupName, q ? items : items.slice(0, 6)],
    );
  }, [p.spaces, p.bots, p.notesBySpace, p.memories, p.delibsBySpace, p.commitments, serverResult, query, p.dark, p.onNewChat, p.onToggleDark, p.onOpenSettings, p.onSelectSpace, p.onSelectPersona, p.onJumpEntity]);

  const renderedIds = useMemo(() => grouped.flatMap(([, items]) => items.map((item) => item.id)), [grouped]);
  const activeValue = renderedIds.includes(selectedId) ? selectedId : (renderedIds[0] ?? "");

  return (
    <OverlayModal open={p.open} label="全局命令与搜索" align="top" maxWidthClass="max-w-[560px]" onClose={p.onClose}>
      <Command
        label="全局命令与搜索"
        shouldFilter={false}
        value={activeValue}
        onValueChange={setSelectedId}
        className="silan-cmdk flex flex-col bg-surface"
      >
        <div className="flex h-12 items-center gap-2.5 border-b border-line-soft px-4">
          <MagnifyingGlass size={15.5} className="shrink-0 text-ink-3" />
          <Command.Input
            autoFocus
            value={query}
            onValueChange={setQuery}
            placeholder="搜索空间、动态笔记正文、记忆、裁决、承诺或协作者…"
            aria-label="搜索命令或实体"
            className="palette-input min-w-0 flex-1 bg-transparent text-base text-ink placeholder:text-ink-3"
          />
          {query && (
            <Tooltip content="清空搜索">
              <button type="button" aria-label="清空搜索" onClick={() => setQuery("")} className="flex size-7 items-center justify-center rounded-control text-ink-3 hover:bg-hover hover:text-ink max-sm:size-10">
                <X size={13.5} />
              </button>
            </Tooltip>
          )}
          <kbd className="rounded-badge bg-page px-1.5 py-0.5 font-mono text-micro text-ink-3 shadow-keycap">ESC</kbd>
        </div>
        <Command.List className="max-h-[340px] overflow-y-auto bg-surface p-1.5">
          <Command.Empty>
            <div className="flex flex-col items-center gap-1 py-4 text-center">
              <EmptyStateIllustration kind="no-results" compact label="未找到匹配内容" />
              <span className="text-ui text-ink-3">未找到匹配内容</span>
            </div>
          </Command.Empty>
          {grouped.map(([groupName, items]) => (
            <Command.Group key={groupName} heading={groupName}>
              {items.map((item) => (
                <Command.Item
                  key={item.id}
                  value={item.id}
                  onSelect={() => { item.run(); p.onClose(); }}
                >
                  {item.icon}
                  <span className="min-w-0 flex-1 truncate text-ui font-medium text-ink">{item.label}</span>
                  <span className="max-w-[180px] truncate text-meta text-ink-3">{item.hint}</span>
                </Command.Item>
              ))}
            </Command.Group>
          ))}
        </Command.List>
      </Command>
    </OverlayModal>
  );
}
