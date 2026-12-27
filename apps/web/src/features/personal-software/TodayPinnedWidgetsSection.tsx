import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import { Badge, Button, Card, CardFooter, CardHeader, CardPanel, CardTitle, Dialog, Icon, IconButton, Input } from "@silan/ui";
import { describeDaemonError } from "../../transport/live-actions.ts";
import type { SilanW3bClient } from "../../transport/w3b-client.ts";
import type { TodayPinnedWidget } from "../../transport/w3b-types.ts";
import type { ConnectionMode, WorkbenchSpaceItem } from "../../workbench/types.ts";
import {
  buildDefaultPricingSurfaceSpec,
  createDemoPersistedTodayWidgets,
  summarizeSurfaceSpecForWidget,
  TODAY_WIDGET_SOFT_CAP,
} from "./personal-software-helpers.ts";

const PersonalSoftwareEvolutionPanel = lazy(() =>
  import("./PersonalSoftwareEvolutionPanel.tsx").then((m) => ({
    default: m.PersonalSoftwareEvolutionPanel,
  })),
);

export interface TodayPinnedWidgetsSectionProps {
  readonly connectionMode: ConnectionMode;
  readonly w3bClient: SilanW3bClient;
  readonly activeSpace: WorkbenchSpaceItem | null;
  readonly spaces: readonly WorkbenchSpaceItem[];
  readonly hideWhenEmpty?: boolean;
  readonly externalPinOpen?: boolean;
  readonly onExternalPinOpenChange?: (open: boolean) => void;
  readonly onOpenRightTab: (tabId: string) => void;
  readonly onNotify: (message: string) => void;
}

/**
 * Today Persistent Pinned Widgets Section (BE-W3 `/api/today/widgets` 1:1):
 * - Loads, pins, reorders, and unpins real persisted widgets via GET/POST/PATCH/DELETE `/api/today/widgets`.
 * - Enforces <= 4 recommended soft cap with clean `@silan/ui` Card presentation.
 * - Opens C1 Personal Software Three-Layer Rule Evolution Panel directly from evolvable widgets.
 */
export function TodayPinnedWidgetsSection({
  connectionMode,
  w3bClient,
  activeSpace,
  spaces,
  hideWhenEmpty = false,
  externalPinOpen,
  onExternalPinOpenChange,
  onOpenRightTab,
  onNotify,
}: TodayPinnedWidgetsSectionProps) {
  const isLive = connectionMode === "live";
  const [widgets, setWidgets] = useState<readonly TodayPinnedWidget[]>(() =>
    isLive ? [] : createDemoPersistedTodayWidgets(activeSpace?.id ?? "sp_travel_kyoto"),
  );
  const [softCapHint, setSoftCapHint] = useState<string | null>(null);
  const [loading, setLoading] = useState(isLive);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [internalPinOpen, setInternalPinOpen] = useState(false);
  const pinDialogOpen = externalPinOpen ?? internalPinOpen;
  const setPinDialogOpen = (next: boolean) => {
    setInternalPinOpen(next);
    onExternalPinOpenChange?.(next);
  };
  const [newTitle, setNewTitle] = useState(() => (isLive ? "" : "通用成本测算器"));
  const [newSummary, setNewSummary] = useState(() =>
    isLive ? "" : "单价 × 数量 × (1 + 浮动比例)，随时在今日页查看",
  );
  const [pinning, setPinning] = useState(false);
  const liveLoadSeqRef = useRef(0);

  const [evolutionTarget, setEvolutionTarget] = useState<{
    readonly spaceId: string;
    readonly spaceName: string;
    readonly canvasId: string | null;
    readonly nodeId: string | null;
    readonly widgetId?: string;
  } | null>(null);

  const spaceNameOf = useCallback(
    (spaceId: string): string => {
      const found = spaces.find((s) => s.id === spaceId);
      if (found) return found.name;
      return spaceId === "personal" ? "个人知识库" : spaceId;
    },
    [spaces],
  );

  const loadLiveWidgets = useCallback(async () => {
    const seq = ++liveLoadSeqRef.current;
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await w3bClient.listTodayWidgets();
      if (seq !== liveLoadSeqRef.current) return;
      setWidgets(Array.isArray(res.widgets) ? res.widgets : []);
      setSoftCapHint(res.softCapHint ?? null);
    } catch (err) {
      if (seq !== liveLoadSeqRef.current) return;
      setErrorMsg(describeDaemonError(err, "读取今日钉选小组件失败"));
    } finally {
      if (seq === liveLoadSeqRef.current) {
        setLoading(false);
      }
    }
  }, [w3bClient]);

  useEffect(() => {
    if (!isLive) return;
    void loadLiveWidgets();
  }, [isLive, loadLiveWidgets]);

  useEffect(() => {
    if (isLive) return;
    setWidgets(createDemoPersistedTodayWidgets(activeSpace?.id ?? "sp_travel_kyoto"));
    setSoftCapHint(null);
    setErrorMsg(null);
    setLoading(false);
  }, [activeSpace?.id, isLive]);

  const handlePinWidget = async () => {
    const title = newTitle.trim();
    if (!title || pinning) return;

    if (widgets.length >= TODAY_WIDGET_SOFT_CAP) {
      const msg = `为保持今日界面清静，建议最多保留 ${TODAY_WIDGET_SOFT_CAP} 张钉选小组件，请先取消一张再添加。`;
      onNotify(msg);
      return;
    }

    const targetPersonalSpace =
      activeSpace && activeSpace.kind === "personal"
        ? activeSpace
        : spaces.find((s) => s.kind === "personal" && !s.archived) ?? null;

    if (activeSpace?.kind === "shared") {
      const msg = "共享空间内容默认与个人今日视图隔离，不可钉选到个人今日；请先切换到个人空间。";
      setErrorMsg(msg);
      onNotify(msg);
      return;
    }

    if (isLive && !targetPersonalSpace?.id) {
      const msg = "请先创建或选择一个个人空间后再钉选小组件。";
      setErrorMsg(msg);
      onNotify(msg);
      return;
    }

    const targetSpaceId = targetPersonalSpace?.id ?? "sp_travel_kyoto";
    const spec = {
      ...buildDefaultPricingSurfaceSpec(`surf_pin_${Date.now().toString(36)}`),
      title,
      summary: newSummary.trim() || undefined,
    };

    setPinning(true);
    setErrorMsg(null);
    try {
      if (!isLive) {
        const now = Date.now();
        const created: TodayPinnedWidget = {
          id: `twdg_demo_${now}`,
          title,
          position: widgets.length,
          spaceId: targetSpaceId,
          compartmentId: "cmp_daily",
          sourceCompartmentId: targetPersonalSpace?.compartmentId ?? "cmp_personal",
          canvasId: "cnv_demo_kyoto",
          noteId: null,
          nodeId: "node_surface_calc",
          surfaceSpec: spec,
          binding: null,
          pinnedByActorId: "human:local",
          createdAtMs: now,
          updatedAtMs: now,
        };
        setWidgets((prev) => [...prev, created]);
        setPinDialogOpen(false);
        onNotify(`已将「${title}」钉选到今日页。`);
        return;
      }

      const res = await w3bClient.pinTodayWidget({
        title,
        spaceId: targetSpaceId,
        surfaceSpec: spec,
      });
      setWidgets((prev) => [...prev, res.widget].sort((a, b) => a.position - b.position));
      setSoftCapHint(res.softCapHint);
      setPinDialogOpen(false);
      onNotify(`已将「${res.widget.title}」持久化钉选到今日页。`);
    } catch (err) {
      const msg = describeDaemonError(err, "钉选小组件失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setPinning(false);
    }
  };

  const handleMoveWidget = async (widget: TodayPinnedWidget, direction: -1 | 1) => {
    const idx = widgets.findIndex((w) => w.id === widget.id);
    const nextIdx = idx + direction;
    if (idx < 0 || nextIdx < 0 || nextIdx >= widgets.length || busyId) return;

    setBusyId(widget.id);
    setErrorMsg(null);
    try {
      if (!isLive) {
        const copy = [...widgets];
        const [moved] = copy.splice(idx, 1);
        copy.splice(nextIdx, 0, moved!);
        setWidgets(copy.map((item, pos) => ({ ...item, position: pos })));
        onNotify(`已调整「${widget.title}」的展示顺序。`);
        return;
      }

      await w3bClient.updateTodayWidget(
        widget.id,
        { position: nextIdx },
        undefined,
        { spaceId: widget.spaceId },
      );
      const refreshed = await w3bClient.listTodayWidgets();
      setWidgets(refreshed.widgets);
      setSoftCapHint(refreshed.softCapHint);
      onNotify(`已保存「${widget.title}」的新排序。`);
    } catch (err) {
      const msg = describeDaemonError(err, "调整小组件顺序失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setBusyId(null);
    }
  };

  const handleUnpinWidget = async (widget: TodayPinnedWidget) => {
    if (busyId) return;
    setBusyId(widget.id);
    setErrorMsg(null);
    try {
      if (!isLive) {
        setWidgets((prev) => prev.filter((item) => item.id !== widget.id));
        onNotify(`已从今日页取消钉选「${widget.title}」。`);
        return;
      }
      await w3bClient.unpinTodayWidget(widget.id, undefined, { spaceId: widget.spaceId });
      setWidgets((prev) => prev.filter((item) => item.id !== widget.id));
      onNotify(`已从今日页移除「${widget.title}」。`);
    } catch (err) {
      const msg = describeDaemonError(err, "取消钉选小组件失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setBusyId(null);
    }
  };

  if (hideWhenEmpty && !loading && widgets.length === 0 && !errorMsg && !pinDialogOpen && !evolutionTarget) {
    return null;
  }

  return (
    <>
      <section aria-label="受控钉选小组件" data-today-pinned-widgets="" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
          <div className="flex items-center gap-2">
            <h2 className="m-0 text-sm font-semibold text-foreground">小组件</h2>
            <span className="text-xs text-muted-foreground tabular-nums" data-today-widget-count="">
              {widgets.length}/{TODAY_WIDGET_SOFT_CAP}
            </span>
          </div>
          <Button
            size="sm"
            variant="ghost"
            leading={<Icon name="plus" size="xs" />}
            disabled={widgets.length >= TODAY_WIDGET_SOFT_CAP}
            data-today-add-widget-btn=""
            onClick={() => {
              if (isLive) {
                setNewTitle("");
                setNewSummary("");
              }
              setPinDialogOpen(true);
            }}
          >
            添加
          </Button>
        </div>

        {errorMsg ? (
          <div
            role="alert"
            data-today-widgets-error=""
            className="flex items-center justify-between gap-3 rounded-xl border border-danger-border bg-danger-bg px-3.5 py-2.5 text-xs text-danger-text"
          >
            <div className="flex items-center gap-2">
              <Icon name="alert-circle" size="xs" />
              <span>{errorMsg}</span>
            </div>
            <Button size="sm" variant="ghost" onClick={() => setErrorMsg(null)}>
              知道了
            </Button>
          </div>
        ) : null}

        {softCapHint ? (
          <div
            role="status"
            data-today-soft-cap-hint=""
            className="flex items-center gap-2 rounded-xl border border-warning-border bg-warning-bg px-3.5 py-2 text-xs text-warning-text"
          >
            <Icon name="info" size="xs" />
            <span>{softCapHint}</span>
          </div>
        ) : null}

        {loading && widgets.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border-hairline bg-card/60 px-4 py-5 text-center text-xs text-muted-foreground">
            正在读取已钉选的小组件…
          </div>
        ) : widgets.length === 0 ? (
          <div
            data-today-widgets-empty=""
            className="rounded-xl border border-dashed border-border-hairline bg-card/60 px-4 py-5 text-center text-xs text-muted-foreground"
          >
            尚未钉选小组件；点击「钉选小工具」可将当前空间的声明式测算卡固定在今日页（最多 {TODAY_WIDGET_SOFT_CAP} 张）。
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {widgets.map((widget, idx) => {
              const summary = summarizeSurfaceSpecForWidget(widget.surfaceSpec);
              const ownerSpaceName = spaceNameOf(widget.spaceId);
              const isCrossSpace = Boolean(activeSpace && widget.spaceId !== activeSpace.id);
              return (
                <Card
                  key={widget.id}
                  data-pinned-widget={widget.id}
                  className="gap-3 rounded-2xl border-border-hairline bg-card py-4 shadow-xs"
                >
                  <CardHeader className="flex flex-row items-center justify-between gap-2 px-4 pb-0">
                    <CardTitle className="truncate text-sm font-medium text-foreground">
                      {widget.title}
                    </CardTitle>
                    <div className="flex shrink-0 items-center gap-0.5">
                      <IconButton
                        size="sm"
                        aria-label={`上移 ${widget.title}`}
                        disabled={idx === 0 || busyId !== null}
                        data-move-widget-up={widget.id}
                        onClick={() => void handleMoveWidget(widget, -1)}
                      >
                        <Icon name="arrow-up" size="xs" />
                      </IconButton>
                      <IconButton
                        size="sm"
                        aria-label={`下移 ${widget.title}`}
                        disabled={idx === widgets.length - 1 || busyId !== null}
                        data-move-widget-down={widget.id}
                        onClick={() => void handleMoveWidget(widget, 1)}
                      >
                        <Icon name="arrow-down" size="xs" />
                      </IconButton>
                      <IconButton
                        size="sm"
                        aria-label={`取消钉选 ${widget.title}`}
                        disabled={busyId !== null}
                        data-unpin-widget={widget.id}
                        onClick={() => void handleUnpinWidget(widget)}
                      >
                        <Icon name="pin" size="xs" weight="solid" />
                      </IconButton>
                    </div>
                  </CardHeader>

                  <CardPanel className="flex flex-col gap-1 px-4 py-0">
                    <div className="text-lg font-semibold tracking-tight text-foreground tabular-nums">
                      {summary.valueLabel}
                    </div>
                    <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                      {summary.summary}
                    </p>
                  </CardPanel>

                  <CardFooter className="items-center justify-between gap-2 border-t border-border-hairline px-4 pt-2.5 pb-0">
                    <span
                      data-widget-space-origin={widget.spaceId}
                      className="inline-flex min-w-0 items-center gap-1 text-[11px] text-muted-foreground"
                    >
                      <Icon name="folder" size="xs" />
                      <span className="truncate">
                        {ownerSpaceName}
                        {isCrossSpace ? " · 只读" : ""}
                      </span>
                    </span>
                    <div className="flex shrink-0 items-center gap-1">
                      {summary.isEvolvable && widget.canvasId && widget.nodeId ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          data-open-c1-evolution={widget.id}
                          onClick={() =>
                            setEvolutionTarget({
                              spaceId: widget.spaceId,
                              spaceName: ownerSpaceName,
                              canvasId: widget.canvasId,
                              nodeId: widget.nodeId,
                              widgetId: widget.id,
                            })
                          }
                        >
                          规则演进
                        </Button>
                      ) : summary.isEvolvable ? (
                        <Badge variant="outline" data-standalone-widget-badge={widget.id}>
                          独立测算卡
                        </Badge>
                      ) : null}
                      {widget.noteId ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => onOpenRightTab(`tab_note_${widget.noteId}`)}
                        >
                          查看原件
                        </Button>
                      ) : null}
                    </div>
                  </CardFooter>
                </Card>
              );
            })}
          </div>
        )}
      </section>

      <Dialog.Root open={pinDialogOpen} onOpenChange={setPinDialogOpen}>
        <Dialog.Portal>
          <Dialog.Content aria-label="钉选个人小工具到今日页" data-pin-widget-dialog="">
            <Dialog.Header>
              <div>
                <Dialog.Title>钉选个人小工具到今日页</Dialog.Title>
                <Dialog.Description>
                  仅支持钉选个人空间中的声明式小工具（共享空间默认隔离不混入个人今日视图）。
                </Dialog.Description>
              </div>
            </Dialog.Header>
            <Dialog.Body>
              <div className="flex flex-col gap-3.5">
                <div className="flex flex-col gap-1.5">
                  <label className="text-xs font-medium text-foreground" htmlFor="w3b-pin-title">
                    小组件标题
                  </label>
                  <Input
                    id="w3b-pin-title"
                    size="sm"
                    value={newTitle}
                    onValueChange={setNewTitle}
                    placeholder="例如：通用成本测算器"
                    data-pin-widget-title-input=""
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <label className="text-xs font-medium text-foreground" htmlFor="w3b-pin-summary">
                    一句话说明
                  </label>
                  <Input
                    id="w3b-pin-summary"
                    size="sm"
                    value={newSummary}
                    onValueChange={setNewSummary}
                    placeholder="说明这个小工具关注什么指标"
                  />
                </div>
              </div>
            </Dialog.Body>
            <Dialog.Footer split>
              <Button variant="secondary" onClick={() => setPinDialogOpen(false)}>
                取消
              </Button>
              <Button
                variant="primary"
                loading={pinning}
                disabled={newTitle.trim().length === 0}
                data-confirm-pin-widget-btn=""
                onClick={() => void handlePinWidget()}
              >
                确认钉选
              </Button>
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {evolutionTarget ? (
        <Suspense fallback={null}>
          <PersonalSoftwareEvolutionPanel
            open={true}
            connectionMode={connectionMode}
            w3bClient={w3bClient}
            spaceId={evolutionTarget.spaceId}
            spaceName={evolutionTarget.spaceName}
            initialCanvasId={evolutionTarget.canvasId}
            initialNodeId={evolutionTarget.nodeId}
            onClose={() => setEvolutionTarget(null)}
            onNotify={onNotify}
            onEvolved={(updatedSpec) => {
              if (!evolutionTarget.widgetId) return;
              const targetWidgetId = evolutionTarget.widgetId;
              setWidgets((prev) =>
                prev.map((w) => (w.id === targetWidgetId ? { ...w, surfaceSpec: updatedSpec } : w)),
              );
              if (isLive) {
                void w3bClient
                  .updateTodayWidget(
                    targetWidgetId,
                    { surfaceSpec: updatedSpec },
                    undefined,
                    { spaceId: evolutionTarget.spaceId },
                  )
                  .catch((err) => {
                    onNotify(describeDaemonError(err, "同步今日小组件最新公式失败"));
                  });
              }
            }}
          />
        </Suspense>
      ) : null}
    </>
  );
}
