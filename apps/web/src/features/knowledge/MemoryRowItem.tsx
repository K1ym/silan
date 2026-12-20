import { memo, useState } from "react";
import { Archive, ArrowCounterClockwise, PencilSimple, Trash } from "@/ui/icons";
import type { UpdateMemoryPayload } from "@/api/silanTypes";
import { Button } from "@/ui/Button";
import { Input } from "@/ui/Input";
import type { ActionOutcome, WhiteBoxMemory } from "@/types/domain";
import { cn } from "@/lib/cn";

export const SCOPE_BADGE_LABEL: Record<WhiteBoxMemory["group"], string> = {
  global: "全局",
  space: "空间",
  conversation: "会话",
  bot: "协作者私有舱",
  botInSpace: "协作者空间舱",
};

export const MemoryRowItem = memo(function MemoryRowItem({
  memory: m,
  highlighted,
  onSetStatus,
  onUpdateMemory,
  onDeleteMemory,
  onNotify,
}: {
  memory: WhiteBoxMemory;
  highlighted: boolean;
  onSetStatus: (id: string, next: "active" | "archived") => Promise<ActionOutcome>;
  onUpdateMemory?: (id: string, patch: UpdateMemoryPayload) => Promise<ActionOutcome>;
  onDeleteMemory?: (id: string) => Promise<ActionOutcome>;
  onNotify: (msg: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState(m.title);
  const [editContent, setEditContent] = useState(m.statement);
  const [editLayer, setEditLayer] = useState<"L0" | "L1" | "L2">(m.layer);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const commitEdit = async () => {
    if (!onUpdateMemory || saving) return;
    const title = editTitle.trim();
    const content = editContent.trim();
    if (!title || !content) { onNotify("标题与正文不可为空"); return; }
    setSaving(true);
    const res = await onUpdateMemory(m.id, { title, content, layer: editLayer });
    setSaving(false);
    onNotify(res.message);
    if (res.ok) setEditing(false);
  };

  return (
    <div
      className={cn(
        "flex flex-col gap-2 border-b border-line-soft py-4 sm:flex-row sm:items-start sm:justify-between",
        highlighted && "-mx-2 rounded-row bg-accent-tint px-2",
      )}
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-badge bg-inset px-1.5 py-0.5 font-mono text-micro text-ink-2">{m.layer}</span>
          <span className="rounded-badge bg-inset px-1.5 py-0.5 text-micro font-medium text-ink-2">{SCOPE_BADGE_LABEL[m.group]}</span>
          <span className="text-meta text-ink-3">{m.scopeLabel}</span>
          {m.revision !== undefined && <span className="font-mono text-micro text-ink-4">v{m.revision}</span>}
          <span className="text-meta text-ink-4">· {m.updatedAt}</span>
        </div>

        {editing ? (
          <div className="mt-2.5 flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <Input uiSize="sm" tone="page" value={editTitle} onChange={(e) => setEditTitle(e.target.value)} aria-label="编辑记忆标题" className="min-w-0 flex-1" />
              <select
                aria-label="选择记忆层级"
                value={editLayer}
                onChange={(e) => setEditLayer(e.target.value as "L0" | "L1" | "L2")}
                className="h-8 rounded-control border border-line bg-page px-2 font-mono text-meta text-ink outline-none"
              >
                <option value="L0">L0</option>
                <option value="L1">L1</option>
                <option value="L2">L2</option>
              </select>
            </div>
            <textarea
              rows={3}
              value={editContent}
              onChange={(e) => setEditContent(e.target.value)}
              aria-label="编辑记忆内容"
              className="w-full resize-none rounded-popover border border-line bg-page px-3 py-2 text-ui leading-relaxed text-ink outline-none focus:border-line-strong"
            />
            <div className="flex items-center justify-end gap-1.5">
              <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>取消</Button>
              <Button variant="primary" size="sm" disabled={saving} onClick={() => void commitEdit()}>
                {saving ? "保存中…" : "保存新版本"}
              </Button>
            </div>
          </div>
        ) : (
          <>
            <div className={cn("mt-1.5 text-read font-medium", m.status === "archived" ? "text-ink-3" : "text-ink")}>{m.title}</div>
            <p className="mt-1 text-ui leading-relaxed text-ink-2">{m.statement}</p>
            {m.evidence && (
              <div className="mt-1.5 border-l-2 border-line-strong pl-2.5 text-meta text-ink-3">原句出处：{m.evidence}</div>
            )}
          </>
        )}
      </div>

      {!editing && (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {m.status === "active" && onUpdateMemory && (
            <Button variant="ghost" size="sm" onClick={() => { setEditTitle(m.title); setEditContent(m.statement); setEditLayer(m.layer); setConfirmDelete(false); setEditing(true); }}>
              <PencilSimple size={13} /><span>编辑</span>
            </Button>
          )}
          {m.status === "active" ? (
            <Button variant="ghost" size="sm" onClick={() => void onSetStatus(m.id, "archived").then((r) => onNotify(r.message))}>
              <Archive size={13} /><span>归档降权</span>
            </Button>
          ) : (
            <Button variant="secondary" size="sm" onClick={() => void onSetStatus(m.id, "active").then((r) => onNotify(r.message))}>
              <ArrowCounterClockwise size={13} /><span>唤醒</span>
            </Button>
          )}
          {onDeleteMemory && (confirmDelete ? (
            <div className="flex items-center gap-1">
              <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(false)}>取消</Button>
              <button
                type="button"
                onClick={() => { setConfirmDelete(false); void onDeleteMemory(m.id).then((r) => onNotify(r.message)); }}
                className="inline-flex h-7.5 items-center rounded-control bg-red-solid px-2.5 text-meta font-medium text-on-danger"
              >
                彻底遗忘
              </button>
            </div>
          ) : (
            <button
              type="button"
              aria-label={`彻底遗忘记忆 ${m.title}`}
              title="永久删除此记忆谱系"
              onClick={() => setConfirmDelete(true)}
              className="flex size-7.5 items-center justify-center rounded-control text-ink-3 transition-colors hover:bg-hover hover:text-red"
            >
              <Trash size={13.5} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
});
