import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertDialog, Button, Icon, Input, MemoryPlainRow } from "@silan/ui";
import { describeDaemonError } from "../../transport/live-actions.ts";
import type { SilanW3aClient } from "../../transport/w3a-client.ts";
import type { MemoryListEntryView } from "../../transport/w3a-types.ts";
import type { ConnectionMode, MemoryInsightItem } from "../../workbench/types.ts";
import { createDemoMemories } from "../wiki-memory/wiki-memory-helpers.ts";

export interface SettingsMemorySectionProps {
  readonly connectionMode: ConnectionMode;
  readonly client: SilanW3aClient;
  readonly activeSpaceId?: string;
  readonly demoFallbackMemories?: readonly MemoryInsightItem[];
  readonly onNotify: (message: string) => void;
}

interface CleanMemoryRow {
  readonly id: string;
  readonly content: string;
}

/**
 * 1:1 ChatGPT / Claude `Settings → Memory`:
 * - Pure calm single-line `MemoryPlainRow` list + irreversible `AlertDialog` confirmation ("彻底遗忘").
 * - Guarded against stale space-switch responses via monotonic request sequence & unmount cancellation.
 * - Real `/api/memory/*` API in live mode with honest error + retry (never silently falls back to fake data).
 */
export function SettingsMemorySection({
  connectionMode,
  client,
  activeSpaceId,
  demoFallbackMemories,
  onNotify,
}: SettingsMemorySectionProps) {
  const isLive = connectionMode === "live";
  const [liveItems, setLiveItems] = useState<readonly MemoryListEntryView[]>([]);
  const [demoItems, setDemoItems] = useState<readonly CleanMemoryRow[]>(() => {
    const seeded = createDemoMemories().map((m) => ({ id: m.id, content: m.content }));
    if (seeded.length > 0) return seeded;
    return (demoFallbackMemories ?? []).map((m) => ({ id: m.id, content: m.detail }));
  });
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(isLive);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [pendingForgetRow, setPendingForgetRow] = useState<CleanMemoryRow | null>(null);

  const loadSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadMemories = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    if (!isLive) {
      setLoading(false);
      setErrorMsg(null);
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await client.listMemories(activeSpaceId ? { spaceId: activeSpaceId } : {});
      if (!mountedRef.current || seq !== loadSeqRef.current) return;
      setLiveItems(res.entries);
    } catch (err) {
      if (!mountedRef.current || seq !== loadSeqRef.current) return;
      setErrorMsg(describeDaemonError(err, "读取记忆失败"));
    } finally {
      if (mountedRef.current && seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, [activeSpaceId, client, isLive]);

  useEffect(() => {
    void loadMemories();
  }, [loadMemories]);

  const rows: readonly CleanMemoryRow[] = useMemo(() => {
    const source: readonly CleanMemoryRow[] = isLive
      ? liveItems.map((m) => ({ id: m.id, content: m.content }))
      : demoItems;
    const q = query.trim().toLowerCase();
    if (!q) return source;
    return source.filter((item) => item.content.toLowerCase().includes(q));
  }, [demoItems, isLive, liveItems, query]);

  const handleConfirmForget = async () => {
    const row = pendingForgetRow;
    if (!row || deletingId) return;
    if (!isLive) {
      setDemoItems((prev) => prev.filter((item) => item.id !== row.id));
      setPendingForgetRow(null);
      onNotify("已彻底遗忘这条记忆。");
      return;
    }
    setDeletingId(row.id);
    setErrorMsg(null);
    try {
      await client.deleteMemoryPermanently(row.id);
      if (!mountedRef.current) return;
      setLiveItems((prev) => prev.filter((item) => item.id !== row.id));
      setPendingForgetRow(null);
      onNotify("已从本机彻底遗忘这条记忆。");
    } catch (err) {
      if (!mountedRef.current) return;
      const msg = describeDaemonError(err, "彻底遗忘记忆失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      if (mountedRef.current) {
        setDeletingId(null);
      }
    }
  };

  return (
    <section
      data-settings-memory-section=""
      aria-label="记忆与习惯"
      className="flex min-w-0 flex-col gap-4 rounded-card bg-card p-5 text-card-foreground shadow-card"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="m-0 text-[15px] font-semibold tracking-tight text-foreground">
            记忆与习惯
          </h2>
          <p className="m-0 text-[13px] text-muted-foreground">
            Silan 会记住你常用的偏好与背景，随时可以查看或彻底遗忘任何一条。
          </p>
        </div>
        <div className="w-full sm:w-52">
          <Input
            size="sm"
            value={query}
            onValueChange={setQuery}
            placeholder="搜索记忆…"
            leading={<Icon name="search" size="xs" />}
            clearable
            aria-label="搜索记忆"
            data-settings-memory-search=""
          />
        </div>
      </div>

      {errorMsg ? (
        <div
          role="alert"
          data-settings-memory-error=""
          className="flex flex-wrap items-center justify-between gap-2 rounded-control bg-danger-bg px-3.5 py-2.5 text-xs text-danger-text"
        >
          <span>{errorMsg}</span>
          <Button size="sm" variant="ghost" onClick={() => void loadMemories()}>
            重试
          </Button>
        </div>
      ) : null}

      <div className="border-t border-border/70">
        {loading && rows.length === 0 ? (
          <div className="py-6 text-center text-xs text-muted-foreground">正在读取…</div>
        ) : rows.length === 0 ? (
          <div
            data-settings-memory-empty=""
            className="py-8 text-center text-xs text-muted-foreground"
          >
            {query.trim() ? "没有找到匹配的记忆。" : "目前还没有保存的记忆。"}
          </div>
        ) : (
          <div className="flex flex-col">
            {rows.map((row) => (
              <MemoryPlainRow
                key={row.id}
                data-memory-row={row.id}
                content={row.content}
                deleteLabel="彻底遗忘这条记忆"
                deleteText="彻底遗忘"
                deleteButtonProps={{
                  "data-forget-memory-btn": row.id,
                  disabled: deletingId === row.id,
                }}
                onDelete={() => setPendingForgetRow(row)}
              />
            ))}
          </div>
        )}
      </div>

      <AlertDialog.Root
        open={pendingForgetRow !== null}
        onOpenChange={(open) => {
          if (!open && !deletingId) {
            setPendingForgetRow(null);
          }
        }}
      >
        <AlertDialog.Portal>
          <AlertDialog.Content data-memory-forget-dialog="">
            <AlertDialog.Eyebrow tone="danger">不可逆操作 · 彻底遗忘</AlertDialog.Eyebrow>
            <AlertDialog.Title>彻底遗忘这条记忆？</AlertDialog.Title>
            <AlertDialog.Description>
              <span>此操作不可逆，Silan 将从本机永久清除以下记忆，后续对话中不再引用：</span>
              {pendingForgetRow ? (
                <span className="mt-2 block rounded-control bg-surface-subtle px-3 py-2 text-xs text-foreground">
                  「{pendingForgetRow.content}」
                </span>
              ) : null}
            </AlertDialog.Description>
            <AlertDialog.Footer>
              <AlertDialog.Cancel
                render={
                  <Button
                    variant="secondary"
                    disabled={deletingId !== null}
                    data-cancel-forget-memory=""
                  >
                    取消
                  </Button>
                }
              />
              <Button
                variant="danger"
                loading={deletingId !== null}
                data-confirm-forget-memory=""
                onClick={() => void handleConfirmForget()}
              >
                确认彻底遗忘
              </Button>
            </AlertDialog.Footer>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </section>
  );
}
