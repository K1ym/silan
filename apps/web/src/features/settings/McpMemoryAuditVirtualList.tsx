import { useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowClockwise } from "@/ui/icons";
import type { PrivacyAuditResponse } from "@/api/silanTypes";
import type { McpMemoryClient } from "@/lib/v05Contracts";
import type { SpaceItem } from "@/types/domain";
import { Button } from "@/ui/Button";
import { cn } from "@/lib/cn";

export type AuditLogEntry = PrivacyAuditResponse["memoryAccessLog"][number];
export type AuditStatusFilter = "all" | "allowed" | "denied";

export function formatAuditDigestPrefix(digest?: string | null): string {
  const clean = (digest ?? "").trim();
  return clean ? `sha256:${clean.slice(0, 10)}…` : "sha256:none";
}

function formatAuditTime(ts?: number): string {
  if (typeof ts !== "number" || !Number.isFinite(ts)) return "--:--:--";
  try {
    return new Date(ts).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
  } catch {
    return "--:--:--";
  }
}

function formatBytes(bytes?: number | null): string {
  if (typeof bytes !== "number" || !Number.isFinite(bytes)) return "0 B";
  return bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${bytes} B`;
}

export function sortAuditEntriesNewestFirst(entries: readonly AuditLogEntry[]): AuditLogEntry[] {
  return [...entries].sort((a, b) => {
    const tsDiff = (b.tsMs ?? b.timestampMs ?? 0) - (a.tsMs ?? a.timestampMs ?? 0);
    if (tsDiff !== 0) return tsDiff;
    const idDiff = Number(b.id) - Number(a.id);
    return Number.isFinite(idDiff) && idDiff !== 0 ? idDiff : String(b.id).localeCompare(String(a.id));
  });
}

export function filterMemoryAccessLog(
  entries: readonly AuditLogEntry[],
  filter: { status: AuditStatusFilter; spaceId: string; clientId: string; search: string },
  spaceNameById: ReadonlyMap<string, string>,
  clientNameById: ReadonlyMap<string, string>,
): AuditLogEntry[] {
  const q = filter.search.trim().toLowerCase();
  return sortAuditEntriesNewestFirst(entries).filter((entry) => {
    if (filter.status === "allowed" && !entry.allowed) return false;
    if (filter.status === "denied" && entry.allowed) return false;
    if (filter.spaceId !== "all" && entry.targetSpaceId !== filter.spaceId) return false;
    if (filter.clientId !== "all" && (entry.clientId ?? entry.actorId) !== filter.clientId) return false;
    if (q) {
      const clientLabel = (entry.clientId ? clientNameById.get(entry.clientId) : null) ?? entry.clientId ?? entry.actorId;
      const spaceLabel = entry.targetSpaceId ? (spaceNameById.get(entry.targetSpaceId) ?? entry.targetSpaceId) : "";
      const hay = `${clientLabel} ${entry.toolName ?? entry.operation} ${spaceLabel} ${entry.queryDigestSha256 ?? ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

/**
 * Virtualized `memory_access_log` audit viewer (`@tanstack/react-virtual`, `<= 210 LOC`).
 * Zero raw query plaintext — displays only `sha256:` prefix of `queryDigestSha256`.
 */
export function McpMemoryAuditVirtualList({
  audit,
  spaces,
  clients = [],
  refreshing = false,
  onRefresh,
}: {
  audit: PrivacyAuditResponse | null;
  spaces: SpaceItem[];
  clients?: McpMemoryClient[];
  refreshing?: boolean;
  onRefresh?: () => void;
}) {
  const [status, setStatus] = useState<AuditStatusFilter>("all");
  const [spaceId, setSpaceId] = useState("all");
  const [clientId, setClientId] = useState("all");
  const [search, setSearch] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);

  const entries = audit?.memoryAccessLog ?? [];
  const mergedClients = clients.length > 0 ? clients : (audit?.mcpMemoryClients ?? []);
  const spaceNameById = useMemo(() => new Map(spaces.map((s) => [s.id, s.name])), [spaces]);
  const clientNameById = useMemo(() => new Map(mergedClients.map((c) => [c.id, c.name])), [mergedClients]);

  const filtered = useMemo(
    () => filterMemoryAccessLog(entries, { status, spaceId, clientId, search }, spaceNameById, clientNameById),
    [entries, status, spaceId, clientId, search, spaceNameById, clientNameById],
  );

  const virtualizer = useVirtualizer({
    count: filtered.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 64,
    overscan: 6,
    getItemKey: (idx) => String(filtered[idx]?.id ?? idx),
  });

  const virtualRows = virtualizer.getVirtualItems();

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-meta">
        <span className="text-ink-3">查询摘要（<span className="font-mono">SHA-256</span>，不存明文查询词）· 零明文令牌</span>
        <div className="flex items-center gap-2">
          <span className="font-mono text-micro text-ink-4 tabular-nums">{filtered.length} / {entries.length} 条记录</span>
          {onRefresh && (
            <Button variant="secondary" size="xs" disabled={refreshing} onClick={onRefresh}>
              <ArrowClockwise size={12} className={refreshing ? "animate-spin" : undefined} />
              <span>{refreshing ? "刷新中…" : "刷新"}</span>
            </Button>
          )}
        </div>
      </div>

      <div className="mb-2.5 flex flex-wrap items-center gap-1.5">
        {([["all", "全部"], ["allowed", "允许"], ["denied", "已拒绝"]] as const).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setStatus(key)}
            className={cn(
              "rounded-full px-2.5 py-1 text-meta transition-colors",
              status === key ? "bg-ink font-medium text-surface" : "bg-inset text-ink-2 hover:bg-hover-2",
            )}
          >
            {label}
          </button>
        ))}
        <select
          aria-label="按空间筛选审计日志"
          value={spaceId}
          onChange={(e) => setSpaceId(e.target.value)}
          className="h-7 max-w-[140px] rounded-control border border-line bg-surface px-2 text-meta text-ink outline-none focus:border-accent"
        >
          <option value="all">全部空间</option>
          {spaces.map((sp) => <option key={sp.id} value={sp.id}>{sp.name}</option>)}
        </select>
        <select
          aria-label="按客户端筛选审计日志"
          value={clientId}
          onChange={(e) => setClientId(e.target.value)}
          className="h-7 max-w-[140px] rounded-control border border-line bg-surface px-2 text-meta text-ink outline-none focus:border-accent"
        >
          <option value="all">全部客户端</option>
          {mergedClients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <input
          type="search"
          aria-label="筛选审计日志"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="筛选工具或摘要…"
          className="h-7 min-w-[140px] flex-1 rounded-control border border-line bg-surface px-2.5 text-meta text-ink outline-none focus:border-accent"
        />
      </div>

      <div ref={scrollRef} aria-label="实时访问审计列表" className="h-[280px] overflow-y-auto rounded-row border border-line bg-canvas">
        {filtered.length === 0 ? (
          <div className="flex h-full items-center justify-center px-4 text-meta text-ink-3">当前筛选条件下没有访问审计记录。</div>
        ) : (
          <div style={{ height: `${virtualizer.getTotalSize()}px`, position: "relative", width: "100%" }}>
            {virtualRows.map((vRow) => {
              const entry = filtered[vRow.index];
              if (!entry) return null;
              const ts = entry.tsMs ?? entry.timestampMs;
              const clientLabel = (entry.clientId ? clientNameById.get(entry.clientId) : null) ?? entry.clientId ?? entry.actorId;
              const spaceLabel = entry.targetSpaceId ? (spaceNameById.get(entry.targetSpaceId) ?? entry.targetSpaceId) : "全局";
              const toolLabel = entry.toolName || entry.operation;
              return (
                <div
                  key={vRow.key}
                  style={{ position: "absolute", top: 0, left: 0, width: "100%", height: `${vRow.size}px`, transform: `translateY(${vRow.start}px)` }}
                  className="flex flex-col justify-center gap-1 border-b border-line-soft px-3 text-meta"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="shrink-0 font-mono text-micro text-ink-4 tabular-nums">{formatAuditTime(ts)}</span>
                      <span className="truncate font-medium text-ink">{clientLabel}</span>
                      <span className="shrink-0 rounded-badge bg-inset px-1.5 py-0.5 font-mono text-micro text-ink-2">{toolLabel}</span>
                    </div>
                    <span className={cn("shrink-0 rounded-badge px-1.5 py-0.5 text-micro", entry.allowed ? "bg-green-tint text-green" : "bg-red-tint text-red")}>
                      {entry.allowed ? "允许" : "已拒绝"}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-micro text-ink-3">
                    <span className="truncate tabular-nums">
                      空间：{spaceLabel} · 返回 {entry.resultCount} 条 · {formatBytes(entry.responseBytes)}
                      {typeof entry.latencyMs === "number" ? ` · ${entry.latencyMs} ms` : ""}
                    </span>
                    <span className="shrink-0 font-mono text-ink-4" title="查询摘要（SHA-256，不存明文查询词）">
                      {formatAuditDigestPrefix(entry.queryDigestSha256)}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
