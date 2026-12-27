import { useCallback, useEffect, useMemo, useState } from "react";
import { Button, Icon, IconButton, Input } from "@silan/ui";
import {
  Frame,
  FrameDescription,
  FrameHeader,
  FramePanel,
  FrameTitle,
} from "@silan/ui/components";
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
 * - Pure calm single-line text list + right-side delete icon button.
 * - Optional quiet search input; zero engineering jargon, zero badge walls, zero filter bars.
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

  const loadMemories = useCallback(async () => {
    if (!isLive) {
      setLoading(false);
      setErrorMsg(null);
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await client.listMemories(activeSpaceId ? { spaceId: activeSpaceId } : {});
      setLiveItems(res.entries);
    } catch (err) {
      setErrorMsg(describeDaemonError(err, "读取记忆失败"));
    } finally {
      setLoading(false);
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

  const handleForget = async (row: CleanMemoryRow) => {
    if (deletingId) return;
    if (!isLive) {
      setDemoItems((prev) => prev.filter((item) => item.id !== row.id));
      onNotify("已忘记这条记忆。");
      return;
    }
    setDeletingId(row.id);
    setErrorMsg(null);
    try {
      await client.deleteMemoryPermanently(row.id);
      setLiveItems((prev) => prev.filter((item) => item.id !== row.id));
      onNotify("已在本机忘记这条记忆。");
    } catch (err) {
      const msg = describeDaemonError(err, "删除记忆失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div data-settings-memory-section="" className="flex min-w-0 flex-col gap-4">
      <Frame>
        <FrameHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <FrameTitle>记忆与习惯</FrameTitle>
            <FrameDescription>
              Silan 会记住你常用的偏好与背景，随时可以查看或删除任何一条。
            </FrameDescription>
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
        </FrameHeader>

        {errorMsg ? (
          <FramePanel className="bg-danger-bg px-4 py-2.5">
            <div
              role="alert"
              data-settings-memory-error=""
              className="flex flex-wrap items-center justify-between gap-2 text-xs text-danger-text"
            >
              <span>{errorMsg}</span>
              <Button size="sm" variant="ghost" onClick={() => void loadMemories()}>
                重试
              </Button>
            </div>
          </FramePanel>
        ) : null}

        <FramePanel className="p-0">
          {loading && rows.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-muted-foreground">正在读取…</div>
          ) : rows.length === 0 ? (
            <div
              data-settings-memory-empty=""
              className="px-4 py-8 text-center text-xs text-muted-foreground"
            >
              {query.trim() ? "没有找到匹配的记忆。" : "目前还没有保存的记忆。"}
            </div>
          ) : (
            <ul className="m-0 list-none divide-y divide-border-hairline p-0">
              {rows.map((row) => (
                <li
                  key={row.id}
                  data-memory-row={row.id}
                  className="group flex items-start justify-between gap-3 px-4 py-3 text-sm leading-relaxed text-foreground transition-colors hover:bg-muted/35"
                >
                  <span className="min-w-0 flex-1 break-words">{row.content}</span>
                  <IconButton
                    size="sm"
                    variant="ghost"
                    aria-label="删除这条记忆"
                    disabled={deletingId === row.id}
                    data-forget-memory-btn={row.id}
                    onClick={() => void handleForget(row)}
                    className="shrink-0 text-muted-foreground opacity-80 transition-opacity hover:text-danger-text sm:opacity-45 sm:group-hover:opacity-100 focus-visible:opacity-100"
                  >
                    <Icon name="trash-2" size="xs" />
                  </IconButton>
                </li>
              ))}
            </ul>
          )}
        </FramePanel>
      </Frame>
    </div>
  );
}
