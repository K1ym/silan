import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  TrustCellListView,
  type TrustCellEventsState,
  type TrustCellItem,
} from "@silan/ui/workspace";
import {
  freezeTrustCell,
  listTrustCellEvents,
  resetTrustCell,
  revokeTrustCell,
  updateTrustCellEnvelope,
} from "@/api/governanceApi";
import { useTrustCellsQuery } from "@/hooks/useV04DomainQueries";
import { queryKeys } from "@/lib/queryKeys";
import type { SpaceItem } from "@/types/domain";

export function reconcileTrustCellSpaceId(
  selectedSpaceId: string | null,
  activeSpaces: readonly Pick<SpaceItem, "id">[],
  defaultSpaceId: string | null,
): string | null {
  return !selectedSpaceId || !activeSpaces.some((s) => s.id === selectedSpaceId) ? defaultSpaceId : selectedSpaceId;
}

/**
 * Connected Trust Amortization container (`生效授权（自动处理规则）`) wrapping `@silan/ui/workspace` `TrustCellListView`.
 */
export function TrustCellsPanel({
  daemonReady,
  spaces,
  activeSpaceId,
  onNotify,
}: {
  daemonReady: boolean;
  spaces: SpaceItem[];
  activeSpaceId?: string | null;
  onNotify: (msg: string) => void;
}) {
  const activeSpaces = spaces.filter((s) => s.lifecycleState !== "archived");
  const defaultSpaceId = activeSpaceId && activeSpaces.some((s) => s.id === activeSpaceId)
    ? activeSpaceId
    : (activeSpaces[0]?.id ?? null);
  const [selectedSpaceId, setSelectedSpaceId] = useState<string | null>(defaultSpaceId);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [savingEnvelopeId, setSavingEnvelopeId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [eventsByCell, setEventsByCell] = useState<Record<string, TrustCellEventsState>>({});

  const selectedIsActive = Boolean(selectedSpaceId && activeSpaces.some((s) => s.id === selectedSpaceId));
  const effectiveSpaceId = reconcileTrustCellSpaceId(selectedSpaceId, activeSpaces, defaultSpaceId);

  useEffect(() => {
    if ((!selectedSpaceId || !selectedIsActive) && selectedSpaceId !== defaultSpaceId) {
      setSelectedSpaceId(defaultSpaceId);
      setExpandedId(null);
    }
  }, [defaultSpaceId, selectedIsActive, selectedSpaceId]);

  const queryClient = useQueryClient();
  const cellsQuery = useTrustCellsQuery(effectiveSpaceId, { enabled: daemonReady && Boolean(effectiveSpaceId) });

  const invalidate = async (spaceId = effectiveSpaceId) => {
    if (spaceId) await queryClient.invalidateQueries({ queryKey: queryKeys.trustCells(spaceId) });
  };

  const runAction = async (cell: TrustCellItem, kind: "freeze" | "reset" | "revoke", unfreeze = false) => {
    if (!daemonReady || busyId) return;
    setBusyId(cell.id);
    try {
      if (kind === "freeze") {
        await freezeTrustCell(cell.id, { unfreeze });
        onNotify(unfreeze ? "已恢复该自动处理规则" : "已冻结该自动处理规则");
      } else if (kind === "reset") {
        await resetTrustCell(cell.id);
        onNotify("已重置学习进度，后续操作将重新请求你的确认");
      } else {
        await revokeTrustCell(cell.id, { reason: "用户主动撤销自动授权" });
        onNotify("已撤销该自动处理规则");
      }
      await invalidate(cell.spaceId ?? effectiveSpaceId);
    } catch (err) {
      onNotify(`规则更新失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveEnvelope = async (cell: TrustCellItem, nextMaxFiles: number) => {
    if (!daemonReady || savingEnvelopeId) return;
    setSavingEnvelopeId(cell.id);
    try {
      const res = await updateTrustCellEnvelope(cell.id, { maxFilesPerAction: nextMaxFiles });
      await invalidate(cell.spaceId ?? effectiveSpaceId);
      onNotify(
        res.widened
          ? `已将单次自动处理上限调整为 ${nextMaxFiles} 份文件（仍支持一键撤回并自动降权）`
          : `已收窄单次自动处理上限至 ${nextMaxFiles} 份文件`,
      );
    } catch (err) {
      onNotify(`保存文件上限失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally {
      setSavingEnvelopeId(null);
    }
  };

  const handleToggleEvents = async (cellId: string, nextOpen: boolean) => {
    if (!nextOpen) {
      setExpandedId(null);
      return;
    }
    setExpandedId(cellId);
    if (!daemonReady) return;
    setEventsByCell((cur) => ({ ...cur, [cellId]: { loading: true, events: cur[cellId]?.events ?? [] } }));
    try {
      const res = await listTrustCellEvents(cellId, { limit: 12 });
      setEventsByCell((cur) => ({ ...cur, [cellId]: { loading: false, events: res.events ?? [] } }));
    } catch (err) {
      setEventsByCell((cur) => ({
        ...cur,
        [cellId]: { loading: false, events: [], error: err instanceof Error ? err.message : "无法读取运行记录" },
      }));
    }
  };

  return (
    <TrustCellListView
      spaces={activeSpaces}
      selectedSpaceId={effectiveSpaceId}
      onSelectSpace={(id) => {
        setSelectedSpaceId(id);
        setExpandedId(null);
      }}
      cells={cellsQuery.data ?? []}
      loading={cellsQuery.isLoading}
      disabled={!daemonReady}
      busyCellId={busyId}
      savingEnvelopeCellId={savingEnvelopeId}
      expandedCellId={expandedId}
      eventsByCell={eventsByCell}
      onToggleEvents={(cellId, nextOpen) => void handleToggleEvents(cellId, nextOpen)}
      onFreezeToggle={(cell, unfreeze) => runAction(cell, "freeze", unfreeze)}
      onReset={(cell) => runAction(cell, "reset")}
      onRevoke={(cell) => runAction(cell, "revoke")}
      onSaveEnvelope={handleSaveEnvelope}
    />
  );
}
