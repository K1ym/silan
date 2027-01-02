import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import {
  SurfaceSpecV1Schema, type CanvasDocument, type CanvasNode, type CanvasPatchOp,
  type ImportJsonCanvasHttpBody, type JsonCanvas10File, type NoteBlock, type NoteBlockKind,
  type NoteDocument, type PatchNoteBlockResponse,
} from "@silan/contracts";
import {
  Badge, Button, EmptyState, ErrorBanner, FloatingSidePanel, Icon, Input,
  MobileGlassButton, SegmentedControl, SelectField, Switch, Textarea, Tooltip,
  type SelectFieldOption,
} from "@silan/ui/components";
import {
  InfiniteCanvas, type InfiniteCanvasConnection, type InfiniteCanvasNode,
  type InfiniteCanvasNodeMove, type InfiniteCanvasNodeResize, type InfiniteCanvasReconnect,
  type InfiniteCanvasSelectionDelete,
} from "@silan/ui/patterns";
import {
  DEGRADED_TRANSCLUSION_LABELS, TRANSCLUSION_SYNC_EVENT, applyPatchedBlockToTransclusions,
  applyServerBlockSnapshotToTransclusion, buildCiteNoteUpsertOp, buildConnectEdgeOp,
  buildDeleteSelectionOps, buildEdgeLabelOp, buildGroupLabelOp, buildGroupNodeUpsertOp,
  buildMoveNodesOps, buildReconnectEdgeOp, buildRefNotesRevisionSignature, buildResizeNodeOp,
  buildTextNodeUpsertOp, getSafeExternalHref, shouldReloadCanvasForTransclusionSync,
  toInfiniteEdges, toInfiniteNode, type CanvasNodeCardData, type TransclusionSyncEventDetail,
} from "../lib/canvas-adapter.ts";
import { silanApi, type CanvasRefNoteSummary } from "../transport/api.ts";
import {
  extractTransclusionConflict, type CanvasBlockTransclusion, type CanvasTransclusionConflictPayload,
} from "../transport/canvas-api.ts";
import { isHumanBlockProtectedError } from "../transport/note-revisions-api.ts";
import {
  RightRailPortal, useIsRightRailPortaled, useRegisterRightRailTabs, useRightRailShellChrome,
} from "./RightRailPortal.tsx";
import { SurfaceSpecRunner } from "./SurfaceSpecRunner.tsx";

export const CANVAS_VIEWPORT_CONFIG = {
  defaultViewport: { x: 48, y: 48, zoom: 0.96 },
  fitViewOptions: { padding: 0.12, minZoom: 0.35, maxZoom: 1.0 },
} as const;

const WHOLE_NOTE_OPTION = "__whole_note__";
const BLOCK_KIND_LABELS: Readonly<Record<NoteBlockKind, string>> = {
  paragraph: "段落", heading: "标题", list: "清单", quote: "引述",
  code: "代码", divider: "分隔线", table: "表格", surface: "工具",
};

type SimplifiedInspectorTab = "content" | "settings";

export function clientPointToCanvasPoint(
  container: HTMLElement | null, clientX: number, clientY: number,
): { readonly x: number; readonly y: number } {
  if (!container) return { x: Math.round(clientX), y: Math.round(clientY) };
  const flowEl = container.querySelector<HTMLElement>(".react-flow") ?? container;
  const rect = flowEl.getBoundingClientRect();
  const transform = container.querySelector<HTMLElement>(".react-flow__viewport")?.style.transform ?? "";
  const tm = /translate(?:3d)?\(\s*(-?\d+(?:\.\d+)?)px,\s*(-?\d+(?:\.\d+)?)px/.exec(transform);
  const sm = /scale\(\s*(\d+(?:\.\d+)?)\)/.exec(transform);
  const tx = tm ? Number(tm[1]) : 0;
  const ty = tm ? Number(tm[2]) : 0;
  const rawZoom = sm && Number(sm[1]) > 0 ? Number(sm[1]) : 1;
  const zoom = Math.min(CANVAS_VIEWPORT_CONFIG.fitViewOptions.maxZoom, Math.max(CANVAS_VIEWPORT_CONFIG.fitViewOptions.minZoom, rawZoom));
  if (rect.width === 0 && rect.height === 0) return { x: Math.round((clientX - tx) / zoom), y: Math.round((clientY - ty) / zoom) };
  return { x: Math.round((clientX - rect.left - tx) / zoom - 130), y: Math.round((clientY - rect.top - ty) / zoom - 70) };
}

function readCurrentViewportZoom(container: HTMLElement | null): number | null {
  const sm = /scale\(\s*(\d+(?:\.\d+)?)\)/.exec(container?.querySelector<HTMLElement>(".react-flow__viewport")?.style.transform ?? "");
  const parsed = sm ? Number(sm[1]) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function pickCanvasFileImperatively(): Promise<File | null> {
  return new Promise((resolve) => {
    if (typeof document === "undefined") return resolve(null);
    const el = document.createElement("input");
    el.type = "file";
    el.accept = ".canvas,application/json";
    el.style.display = "none";
    const done = (file: File | null) => { el.remove(); resolve(file); };
    el.addEventListener("change", () => done(el.files?.[0] ?? null), { once: true });
    el.addEventListener("cancel", () => done(null), { once: true });
    document.body.appendChild(el);
    el.click();
  });
}

interface TransclusionNodeCardProps {
  readonly spaceId: string;
  readonly canvasId: string;
  readonly nodeId: string;
  readonly data: CanvasNodeCardData;
  readonly onOpenNote: (noteId: string) => void;
  readonly onReloadCanvas: () => Promise<void>;
  readonly onPatched: (res: PatchNoteBlockResponse) => void;
  readonly onAdoptServerBlock: (nodeId: string, block: NoteBlock, noteRevision?: number) => void;
  readonly onToast: (msg: string) => void;
}

function TransclusionNodeCard({
  spaceId, canvasId, nodeId, data, onOpenNote, onReloadCanvas, onPatched, onAdoptServerBlock, onToast,
}: TransclusionNodeCardProps) {
  const tr = data.transclusion;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(data.body);
  const [savingEdit, setSavingEdit] = useState(false);
  const [conflict, setConflict] = useState<CanvasTransclusionConflictPayload | null>(null);
  const [editError, setEditError] = useState<string | null>(null);

  useEffect(() => {
    if (!editing && !conflict) setDraft(data.body);
  }, [data.body, editing, conflict]);

  if (tr && tr.status !== "resolved") {
    const info = DEGRADED_TRANSCLUSION_LABELS[tr.status];
    return (
      <div className="h-full min-h-0 flex flex-col">
        <div className="shrink-0 flex items-center justify-between gap-2 pb-2">
          <span className="inline-flex items-center gap-1 text-micro font-medium text-ink-muted">
            <Icon name={tr.status === "access_denied" ? "lock" : "alertTriangle"} size="sm" />
            <span>实时段落引用</span>
          </span>
          <Badge tone={tr.status === "access_denied" ? "danger" : "confirm"} size="xs">{info.badge}</Badge>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto space-y-2">
          {data.title ? <div className="text-ui font-semibold text-ink line-clamp-2">{data.title}</div> : null}
          <p className="text-caption text-ink-secondary leading-relaxed">{info.detail}</p>
        </div>
        <div className="nodrag nowheel nopan shrink-0 border-t border-hairline pt-2 mt-2 flex items-center gap-2">
          {tr.status === "missing_block" && data.refNoteId ? (
            <Button variant="secondary" size="xs" onClick={() => onOpenNote(data.refNoteId!)}>打开原稿</Button>
          ) : null}
          <Button variant="ghost" size="xs" onClick={() => void onReloadCanvas()}>重新检查</Button>
        </div>
      </div>
    );
  }

  const submitWriteThrough = async (baseBlockRevision: number, baseNoteRevision?: number) => {
    setSavingEdit(true);
    setEditError(null);
    try {
      const res = await silanApi.patchCanvasNodeTransclusion(spaceId, canvasId, nodeId, {
        baseBlockRevision,
        ...(baseNoteRevision !== undefined ? { baseNoteRevision } : {}),
        content: draft,
      });
      setConflict(null);
      setEditing(false);
      onPatched(res);
      onToast("已写回原笔记段落并同步关联画布");
    } catch (err) {
      const conflictPayload = extractTransclusionConflict(err);
      if (conflictPayload) setConflict(conflictPayload);
      else if (isHumanBlockProtectedError(err)) setEditError("该段落受人类作者保护，当前身份无法直接改写。");
      else setEditError(err instanceof Error ? err.message : "写回原段落失败，请重试");
    } finally {
      setSavingEdit(false);
    }
  };

  return (
    <div className="h-full min-h-0 flex flex-col">
      <div className="shrink-0 space-y-2 pb-2">
        <div className="flex items-center gap-2 min-w-0">
          <Icon name="link" size="sm" className="text-accent shrink-0" />
          <span className="text-micro font-medium text-ink-secondary truncate">
            {tr ? tr.noteTitle : (data.title ?? "实时段落引用")}
          </span>
        </div>
        {tr ? (
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={tr.author === "silan" ? "accent" : "neutral"} size="xs">
              {tr.author === "silan" ? "Silan" : "你"}
            </Badge>
            <Badge tone="neutral" size="xs" className="tabular-nums">段落 v{tr.blockRevision}</Badge>
          </div>
        ) : null}
      </div>

      {editing ? (
        <div className="nodrag nowheel nopan flex-1 min-h-0 flex flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto space-y-2 pr-1">
            <Textarea aria-label="编辑引用段落原文" variant="surface" rows={4} value={draft} onValueChange={setDraft} />
            {editError ? <ErrorBanner title="写回失败" message={editError} onDismiss={() => setEditError(null)} /> : null}
            {conflict ? (
              <div className="rounded-control bg-confirm-surface p-3 space-y-2">
                <div className="text-micro font-semibold text-confirm">
                  原段落已被更新（最新段落 v{conflict.actualBlockRevision ?? "?"}）
                </div>
                {conflict.currentBlock ? (
                  <div className="rounded-sm bg-surface p-2 text-micro text-ink whitespace-pre-wrap break-words">
                    {conflict.currentBlock.content}
                  </div>
                ) : null}
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="secondary" size="xs" disabled={savingEdit}
                    onClick={() => {
                      if (conflict.currentBlock) {
                        onAdoptServerBlock(nodeId, conflict.currentBlock, conflict.actualRevision);
                        setDraft(conflict.currentBlock.content);
                      } else void onReloadCanvas();
                      setConflict(null); setEditing(false);
                    }}
                  >采用最新原文</Button>
                  <Button
                    variant="primary" size="xs" disabled={savingEdit || !conflict.actualBlockRevision}
                    onClick={() => void submitWriteThrough(conflict.actualBlockRevision ?? tr?.blockRevision ?? 1, conflict.actualRevision)}
                  >{savingEdit ? "写回中…" : "重试覆盖"}</Button>
                </div>
              </div>
            ) : null}
          </div>
          <div className="shrink-0 border-t border-hairline pt-2 mt-2 flex items-center gap-2">
            <Button variant="primary" size="xs" disabled={savingEdit || !tr} onClick={() => tr && void submitWriteThrough(tr.blockRevision, tr.noteRevision)}>
              {savingEdit ? "写回中…" : "写回原段落"}
            </Button>
            <Button variant="ghost" size="xs" disabled={savingEdit} onClick={() => { setEditing(false); setConflict(null); setEditError(null); setDraft(data.body); }}>取消</Button>
          </div>
        </div>
      ) : (
        <>
          <div className="nodrag nowheel nopan min-h-0 flex-1 overflow-y-auto pr-1">
            <p className="text-caption text-ink whitespace-pre-wrap break-words leading-relaxed">{data.body}</p>
          </div>
          <div className="nodrag nowheel nopan shrink-0 border-t border-hairline pt-2 mt-2 flex items-center justify-between gap-2">
            {data.refNoteId ? (
              <Button variant="ghost" size="xs" onClick={(e) => { e.stopPropagation(); onOpenNote(data.refNoteId!); }}>
                <Icon name="externalLink" size="sm" />打开原稿
              </Button>
            ) : <span />}
            {tr ? (
              <Button variant="secondary" size="xs" onClick={() => { setDraft(tr.content); setConflict(null); setEditError(null); setEditing(true); }}>
                <Icon name="pencil" size="sm" />编辑原文
              </Button>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}

interface EditableTextNodeCardProps {
  readonly data: CanvasNodeCardData;
  readonly saving: boolean;
  readonly initialEditing?: boolean;
  readonly onConsumeInitialEdit?: () => void;
  readonly onSaveText: (rawNode: CanvasNode, nextText: string) => Promise<void>;
}

function EditableTextNodeCard({
  data, saving, initialEditing = false, onConsumeInitialEdit, onSaveText,
}: EditableTextNodeCardProps) {
  const [editing, setEditing] = useState(initialEditing);
  const [draft, setDraft] = useState(data.body);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => { if (initialEditing) { setEditing(true); onConsumeInitialEdit?.(); } }, [initialEditing, onConsumeInitialEdit]);
  useEffect(() => { if (!editing) setDraft(data.body); }, [data.body, editing]);

  const startEdit = () => { setDraft(data.body); setEditing(true); };
  const handleSave = async () => {
    setSubmitting(true);
    try { await onSaveText(data.rawNode, draft); setEditing(false); }
    finally { setSubmitting(false); }
  };

  return (
    <div className="h-full min-h-0 flex flex-col">
      {!editing ? <div className="shrink-0 flex justify-end pb-1"><Button variant="ghost" size="xs" onClick={startEdit}><Icon name="pencil" size="sm" />编辑</Button></div> : null}
      {editing ? (
        <div className="nodrag nowheel nopan flex-1 min-h-0 flex flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto pr-1">
            <Textarea aria-label="编辑画布卡片文字" variant="surface" rows={4} value={draft} onValueChange={setDraft} />
          </div>
          <div className="shrink-0 border-t border-hairline pt-2 mt-2 flex items-center justify-end gap-2">
            <Button variant="ghost" size="xs" disabled={submitting || saving} onClick={() => { setEditing(false); setDraft(data.body); }}>取消</Button>
            <Button variant="primary" size="xs" disabled={submitting || saving} onClick={() => void handleSave()}>{submitting ? "保存中…" : "保存"}</Button>
          </div>
        </div>
      ) : (
        <div onDoubleClick={startEdit} title="双击编辑卡片内容" className="min-h-0 flex-1 overflow-y-auto text-ui text-ink whitespace-pre-wrap break-words cursor-text">
          {data.body || "空白卡片（双击编辑）"}
        </div>
      )}
    </div>
  );
}

export interface CanvasWorkspaceViewProps {
  readonly spaceId: string;
  readonly spaceName?: string;
  readonly canvas: CanvasDocument;
  readonly notes: readonly NoteDocument[];
  readonly pinned?: boolean;
  readonly hideRightRail?: boolean;
  readonly onTogglePin?: () => void;
  readonly onCanvasUpdated: (next: CanvasDocument) => void;
  readonly onCanvasImported?: (imported: CanvasDocument) => void;
  readonly onCanvasDeleted?: (canvasId: string) => void;
  readonly onOpenNote: (noteId: string) => void;
  readonly onBack: () => void;
  readonly onToast: (msg: string) => void;
}

export function CanvasWorkspaceView({
  spaceId, spaceName, canvas, notes, pinned = false, hideRightRail = false,
  onTogglePin, onCanvasUpdated, onCanvasImported, onCanvasDeleted, onOpenNote, onBack, onToast,
}: CanvasWorkspaceViewProps) {
  const notesById = useMemo(() => new Map(notes.map((n) => [n.id, n])), [notes]);
  const [title, setTitle] = useState(canvas.title);
  const [refNotes, setRefNotes] = useState<Record<string, CanvasRefNoteSummary>>({});
  const [transclusions, setTransclusions] = useState<Record<string, CanvasBlockTransclusion>>({});
  const [saving, setSaving] = useState(false);
  const [canvasError, setCanvasError] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [autoEditNodeId, setAutoEditNodeId] = useState<string | null>(null);
  const [rightOpen, setRightOpen] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth >= 768 : true,
  );
  const [showGrid, setShowGrid] = useState(true);
  const [inspectorTab, setInspectorTab] = useState<SimplifiedInspectorTab>("content");
  const [groupLabelDraft, setGroupLabelDraft] = useState("");
  const [citeNoteId, setCiteNoteId] = useState<string>(() => notes[0]?.id ?? "");
  const [citeBlockId, setCiteBlockId] = useState<string>(WHOLE_NOTE_OPTION);
  const [fetchedBlocksByNote, setFetchedBlocksByNote] = useState<Record<string, NoteBlock[]>>({});
  const [loadingCiteBlocks, setLoadingCiteBlocks] = useState(false);
  const [confirmDeleteCanvas, setConfirmDeleteCanvas] = useState(false);
  const [busyAction, setBusyAction] = useState<"export" | "import" | "delete" | null>(null);

  const canvasStageRef = useRef<HTMLDivElement | null>(null);
  const fetchedNoteIdsRef = useRef(new Set<string>());
  const calibratedCanvasIdRef = useRef<string | null>(null);
  const canvasRef = useRef(canvas);
  canvasRef.current = canvas;
  const instanceIdRef = useRef(`cv_inst_${Math.random().toString(36).slice(2, 10)}`);

  useEffect(() => {
    setCiteNoteId((prev) => (notes.some((n) => n.id === prev) ? prev : (notes[0]?.id ?? "")));
  }, [notes]);

  const activeCiteNote = useMemo(() => notes.find((n) => n.id === citeNoteId) ?? null, [notes, citeNoteId]);

  useEffect(() => { setCiteBlockId(WHOLE_NOTE_OPTION); }, [activeCiteNote?.id]);

  useEffect(() => {
    if (!activeCiteNote || activeCiteNote.blocks.length > 0 || fetchedNoteIdsRef.current.has(activeCiteNote.id)) return;
    let cancelled = false;
    fetchedNoteIdsRef.current.add(activeCiteNote.id);
    setLoadingCiteBlocks(true);
    void silanApi.getNote(spaceId, activeCiteNote.id)
      .then((res) => {
        if (!cancelled && res?.note) setFetchedBlocksByNote((p) => ({ ...p, [activeCiteNote.id]: [...res.note.blocks] }));
      })
      .catch(() => { fetchedNoteIdsRef.current.delete(activeCiteNote.id); })
      .finally(() => { if (!cancelled) setLoadingCiteBlocks(false); });
    return () => { cancelled = true; };
  }, [activeCiteNote, spaceId]);

  const activeCiteBlocks = useMemo(() => {
    if (!activeCiteNote) return [];
    const list = activeCiteNote.blocks.length > 0 ? activeCiteNote.blocks : (fetchedBlocksByNote[activeCiteNote.id] ?? []);
    return [...list].sort((a, b) => a.position - b.position);
  }, [activeCiteNote, fetchedBlocksByNote]);

  const citeBlockOptions = useMemo<SelectFieldOption[]>(
    () => [
      { value: WHOLE_NOTE_OPTION, label: "整篇笔记摘要卡片" },
      ...activeCiteBlocks.map((b, idx) => {
        const clean = b.content.replace(/\s+/g, " ").trim();
        const preview = clean.length > 26 ? `${clean.slice(0, 26)}…` : clean || "空白段落";
        return { value: b.id, label: `#${idx + 1} [${BLOCK_KIND_LABELS[b.kind]}] ${preview}` };
      }),
    ],
    [activeCiteBlocks],
  );

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(min-width: 768px)");
    const onChange = () => { if (!mq.matches) setRightOpen(false); };
    if (!mq.matches && window.innerWidth < 768) setRightOpen(false);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const reloadCanvas = useCallback(async () => {
    setCanvasError(null);
    try {
      const res = await silanApi.getCanvas(spaceId, canvas.id);
      if (res?.canvas && Array.isArray(res.canvas.nodes)) onCanvasUpdated(res.canvas);
      if (res?.refNotes) setRefNotes(res.refNotes);
      if (res?.transclusions) setTransclusions(res.transclusions);
    } catch (err) {
      setCanvasError(err instanceof Error ? err.message : "读取画布最新内容失败");
    }
  }, [spaceId, canvas.id, onCanvasUpdated]);

  useEffect(() => {
    let active = true;
    setCanvasError(null);
    setConfirmDeleteCanvas(false);
    void silanApi.getCanvas(spaceId, canvas.id)
      .then((res) => {
        if (!active) return;
        if (res?.canvas && Array.isArray(res.canvas.nodes)) onCanvasUpdated(res.canvas);
        if (res?.refNotes) setRefNotes(res.refNotes);
        setTransclusions(res?.transclusions ?? {});
      })
      .catch((err) => {
        if (!active) return;
        setCanvasError(err instanceof Error ? err.message : "读取画布最新内容失败");
      });
    return () => { active = false; };
  }, [spaceId, canvas.id]);

  // Calibrate initial viewport zoom to ~0.95–1.0 (avoiding tiny 66% auto-fit on sparse canvases)
  useEffect(() => {
    if (calibratedCanvasIdRef.current === canvas.id) return;
    calibratedCanvasIdRef.current = canvas.id;
    const timer = window.setTimeout(() => {
      const stage = canvasStageRef.current;
      const curZoom = readCurrentViewportZoom(stage);
      if (curZoom !== null && curZoom < 0.85 && (canvasRef.current.nodes ?? []).length <= 4) {
        const zoomInBtn = stage?.querySelector<HTMLButtonElement>('button[aria-label="放大画布"]');
        if (zoomInBtn) {
          zoomInBtn.click();
          if (curZoom < 0.72) zoomInBtn.click();
        }
      }
    }, 60);
    return () => window.clearTimeout(timer);
  }, [canvas.id]);

  const refNotesSignature = useMemo(
    () => buildRefNotesRevisionSignature(canvas.nodes ?? [], notesById),
    [canvas.nodes, notesById],
  );
  const prevRefSigRef = useRef(refNotesSignature);
  useEffect(() => {
    if (prevRefSigRef.current === refNotesSignature) return;
    prevRefSigRef.current = refNotesSignature;
    if ((canvasRef.current.nodes ?? []).some((n) => Boolean(n.silan?.refBlockId))) void reloadCanvas();
  }, [refNotesSignature, reloadCanvas]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onExternalSync = (ev: Event) => {
      const detail = (ev as CustomEvent<TransclusionSyncEventDetail>).detail;
      if (
        detail &&
        shouldReloadCanvasForTransclusionSync(
          canvasRef.current.id,
          canvasRef.current.nodes ?? [],
          detail,
          instanceIdRef.current,
        )
      ) {
        void reloadCanvas();
      }
    };
    window.addEventListener(TRANSCLUSION_SYNC_EVENT, onExternalSync);
    return () => window.removeEventListener(TRANSCLUSION_SYNC_EVENT, onExternalSync);
  }, [reloadCanvas]);

  useEffect(() => { setTitle(canvas.title); }, [canvas.title]);

  const infiniteNodes = useMemo(
    () =>
      (canvas.nodes ?? []).map((n) => ({
        ...toInfiniteNode(n, notesById, refNotes, transclusions),
        selected: n.id === selectedNodeId,
      })),
    [canvas.nodes, notesById, refNotes, selectedNodeId, transclusions],
  );
  const infiniteEdges = useMemo(() => toInfiniteEdges(canvas.edges ?? []), [canvas.edges]);

  const applyCanvasPatch = useCallback(
    async (operations: readonly CanvasPatchOp[], successMsg?: string, refreshTransclusions = false) => {
      if (operations.length === 0) return;
      const latest = canvasRef.current;
      setSaving(true);
      setCanvasError(null);
      try {
        const res = await silanApi.patchCanvas(spaceId, latest.id, { baseRevision: latest.revision, operations });
        onCanvasUpdated(res.canvas);
        if (refreshTransclusions) await reloadCanvas();
        if (successMsg) onToast(successMsg);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "保存画布失败，请重试";
        setCanvasError(msg);
        onToast(`保存画布失败：${msg}`);
      } finally {
        setSaving(false);
      }
    },
    [spaceId, onCanvasUpdated, onToast, reloadCanvas],
  );

  const handleCreateCardAtPoint = useCallback(async (x: number, y: number) => {
    const id = `node_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
    setSelectedNodeId(id); setAutoEditNodeId(id);
    await applyCanvasPatch([{ op: "upsert_node", node: { id, type: "text", x, y, width: 260, height: 140, text: "" } }], "已在画布就地新建卡片");
  }, [applyCanvasPatch]);

  const handleStageDoubleClick = useCallback((e: MouseEvent<HTMLDivElement>) => {
    if (saving) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest(".react-flow__node, .react-flow__edge, .react-flow__panel, .react-flow__controls, button, input, textarea, select, a")) return;
    e.stopPropagation();
    const pt = clientPointToCanvasPoint(canvasStageRef.current, e.clientX, e.clientY);
    void handleCreateCardAtPoint(pt.x, pt.y);
  }, [handleCreateCardAtPoint, saving]);

  const handleSaveTextNode = useCallback(async (rawNode: CanvasNode, nextText: string) => {
    if (rawNode.type !== "text") return;
    await applyCanvasPatch([{ op: "upsert_node", node: { id: rawNode.id, type: "text", x: rawNode.x, y: rawNode.y, width: rawNode.width, height: rawNode.height, ...(rawNode.color ? { color: rawNode.color } : {}), text: nextText } }], "已保存卡片内容");
  }, [applyCanvasPatch]);

  const handleQuickAddCard = useCallback(async () => {
    const op = buildTextNodeUpsertOp((canvasRef.current.nodes ?? []).length, "");
    if (op.op === "upsert_node") {
      setSelectedNodeId(op.node.id);
      setAutoEditNodeId(op.node.id);
    }
    await applyCanvasPatch([op], "已添加画布卡片");
  }, [applyCanvasPatch]);

  const handleAddGroup = useCallback(async () => {
    const { op, label } = buildGroupNodeUpsertOp((canvasRef.current.nodes ?? []).length, groupLabelDraft);
    setGroupLabelDraft("");
    await applyCanvasPatch([op], `已添加分组框「${label}」`);
  }, [applyCanvasPatch, groupLabelDraft]);

  const handleCiteSelectedNote = useCallback(async () => {
    if (!activeCiteNote) return;
    const chosenBlock = citeBlockId !== WHOLE_NOTE_OPTION
      ? (activeCiteBlocks.find((b) => b.id === citeBlockId) ?? null)
      : null;
    const op = buildCiteNoteUpsertOp((canvasRef.current.nodes ?? []).length, activeCiteNote, chosenBlock);
    await applyCanvasPatch(
      [op],
      chosenBlock ? `已嵌入《${activeCiteNote.title}》的实时段落` : `已引用《${activeCiteNote.title}》到画布`,
      Boolean(chosenBlock),
    );
  }, [activeCiteBlocks, activeCiteNote, applyCanvasPatch, citeBlockId]);

  const handleTransclusionPatched = useCallback((res: PatchNoteBlockResponse) => {
    setTransclusions((prev) => applyPatchedBlockToTransclusions(prev, res));
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent<TransclusionSyncEventDetail>(TRANSCLUSION_SYNC_EVENT, {
        detail: {
          spaceId, noteId: res.note.id, blockId: res.block.id,
          affectedCanvasIds: res.affectedCanvasIds, sourceInstanceId: instanceIdRef.current,
        },
      }));
    }
  }, [spaceId]);

  const handleAdoptServerBlock = useCallback((nodeId: string, block: NoteBlock, noteRevision?: number) => {
    setTransclusions((prev) => applyServerBlockSnapshotToTransclusion(prev, nodeId, block, noteRevision));
  }, []);

  const handleMoveNodes = useCallback((moves: readonly InfiniteCanvasNodeMove[]) => void applyCanvasPatch(buildMoveNodesOps(moves)), [applyCanvasPatch]);
  const handleResizeNode = useCallback((resize: InfiniteCanvasNodeResize) => void applyCanvasPatch([buildResizeNodeOp(resize)]), [applyCanvasPatch]);
  const handleConnect = useCallback((conn: InfiniteCanvasConnection) => void applyCanvasPatch([buildConnectEdgeOp(conn)]), [applyCanvasPatch]);
  const handleReconnectEdge = useCallback((rec: InfiniteCanvasReconnect) => void applyCanvasPatch([buildReconnectEdgeOp(canvasRef.current.edges ?? [], rec)]), [applyCanvasPatch]);
  const handleEdgeLabelChange = useCallback((edgeId: string, label: string) => {
    const op = buildEdgeLabelOp(canvasRef.current.edges ?? [], edgeId, label);
    if (op) void applyCanvasPatch([op]);
  }, [applyCanvasPatch]);
  const handleGroupLabelChange = useCallback((nodeId: string, label: string) => {
    const op = buildGroupLabelOp(canvasRef.current.nodes ?? [], nodeId, label);
    if (op) void applyCanvasPatch([op]);
  }, [applyCanvasPatch]);
  const handleDeleteSelection = useCallback((selection: InfiniteCanvasSelectionDelete) => {
    const ops = buildDeleteSelectionOps(canvasRef.current.edges ?? [], selection);
    if (ops.length === 0) return;
    if (selectedNodeId && selection.nodeIds.includes(selectedNodeId)) setSelectedNodeId(null);
    void applyCanvasPatch(ops, "已删除选中内容");
  }, [applyCanvasPatch, selectedNodeId]);

  const handleTitleCommit = () => {
    const trimmed = title.trim();
    if (!trimmed) return setTitle(canvas.title);
    if (trimmed !== canvas.title) void applyCanvasPatch([{ op: "update_meta", title: trimmed }]);
  };

  const handleExportCanvas = useCallback(async () => {
    setBusyAction("export"); setCanvasError(null);
    try {
      const exported = await silanApi.exportCanvas(spaceId, canvas.id);
      const url = URL.createObjectURL(new Blob([JSON.stringify(exported, null, 2)], { type: "application/json" }));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `${(canvas.title || "canvas").replace(/[\\/:*?"<>|]+/g, "_")}.canvas`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      onToast("已导出通用画布 (.canvas) 文件");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "导出失败";
      setCanvasError(msg); onToast(`导出失败：${msg}`);
    } finally { setBusyAction(null); }
  }, [spaceId, canvas.id, canvas.title, onToast]);

  const handleImportCanvas = useCallback(async () => {
    const file = await pickCanvasFileImperatively();
    if (!file) return;
    setBusyAction("import"); setCanvasError(null);
    try {
      const parsed = JSON.parse(await file.text()) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("文件内容不是有效的通用画布格式");
      }
      const rec = parsed as Record<string, unknown>;
      const fallbackTitle = file.name.replace(/\.canvas$/i, "").trim() || "导入画布";
      const payload: ImportJsonCanvasHttpBody =
        rec.canvas && typeof rec.canvas === "object" && !Array.isArray(rec.canvas)
          ? { title: typeof rec.title === "string" ? rec.title : fallbackTitle, canvas: rec.canvas as JsonCanvas10File }
          : { title: fallbackTitle, canvas: parsed as JsonCanvas10File };
      const res = await silanApi.importCanvas(spaceId, payload);
      if (onCanvasImported) onCanvasImported(res.canvas);
      else onCanvasUpdated(res.canvas);
      onToast(`已导入通用画布「${res.canvas.title}」`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "导入通用画布失败";
      setCanvasError(msg); onToast(`导入失败：${msg}`);
    } finally { setBusyAction(null); }
  }, [onCanvasImported, onCanvasUpdated, onToast, spaceId]);

  const handleDeleteCanvas = useCallback(async () => {
    setBusyAction("delete"); setCanvasError(null);
    try {
      await silanApi.deleteCanvas(spaceId, canvas.id);
      onToast("画布已删除");
      if (onCanvasDeleted) onCanvasDeleted(canvas.id);
      else onBack();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "删除失败";
      setCanvasError(msg); onToast(`删除画布失败：${msg}`);
    } finally { setBusyAction(null); }
  }, [spaceId, canvas.id, onBack, onCanvasDeleted, onToast]);

  const renderCanvasNode = useCallback(
    (node: InfiniteCanvasNode) => {
      const data = node.data as CanvasNodeCardData | undefined;
      if (!data) return null;
      if (node.kind === "note") {
        if (data.refBlockId || data.transclusion) {
          return (
            <TransclusionNodeCard
              spaceId={spaceId} canvasId={canvas.id} nodeId={node.id} data={data}
              onOpenNote={onOpenNote} onReloadCanvas={reloadCanvas}
              onPatched={handleTransclusionPatched} onAdoptServerBlock={handleAdoptServerBlock} onToast={onToast}
            />
          );
        }
        return (
          <div className="h-full min-h-0 flex flex-col">
            <div className="shrink-0 flex items-center justify-between gap-2 pb-2">
              <div className="inline-flex items-center gap-2 min-w-0">
                <Icon name="fileText" size="sm" className="text-ink-muted shrink-0" />
                {data.title ? <span className="text-ui font-semibold text-ink truncate">{data.title}</span> : null}
              </div>
              {data.refNoteId ? (
                <button type="button" onClick={(e) => { e.stopPropagation(); onOpenNote(data.refNoteId!); }} className="text-micro font-medium text-accent-text hover:underline cursor-pointer shrink-0">打开原稿 →</button>
              ) : null}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto"><p className="text-caption text-ink-secondary whitespace-pre-wrap break-words">{data.body}</p></div>
          </div>
        );
      }
      if (node.kind === "file") {
        return (
          <div className="space-y-2">
            <div className="flex items-center gap-2 min-w-0"><Icon name="file" size="sm" className="text-ink-muted shrink-0" /><div className="text-ui font-semibold text-ink truncate">{data.title ?? data.filePath}</div></div>
            <p className="text-micro font-mono text-ink-muted break-all">{data.body}</p>
          </div>
        );
      }
      if (node.kind === "link") {
        const safeHref = getSafeExternalHref(data.url);
        return (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0"><Icon name="link" size="sm" className="text-ink-muted shrink-0" /><div className="text-ui font-semibold text-ink truncate">{data.title}</div></div>
              {safeHref ? <a href={safeHref} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} className="text-micro font-medium text-accent-text hover:underline inline-flex items-center gap-1 shrink-0"><span>访问</span><Icon name="externalLink" size={12} /></a> : null}
            </div>
            <p className="text-micro text-ink-muted break-all line-clamp-2">{data.body}</p>
          </div>
        );
      }
      if (node.kind === "surface") {
        const parsedSpec = data.surfaceSpec ? SurfaceSpecV1Schema.safeParse(data.surfaceSpec) : null;
        if (parsedSpec?.success) {
          return (
            <div className="nodrag nowheel nopan">
              <SurfaceSpecRunner spaceId={spaceId} canvasId={canvas.id} nodeId={node.id} canvasRevision={canvas.revision} spec={parsedSpec.data} compact onSpecUpdated={() => void reloadCanvas()} onToast={onToast} />
            </div>
          );
        }
        return (
          <div className="space-y-2">
            <div className="flex items-center gap-2 min-w-0"><Icon name="wrench" size="sm" className="text-accent-text shrink-0" />{data.title ? <div className="text-ui font-semibold text-ink truncate">{data.title}</div> : null}</div>
            {data.surfaceSummary ? <p className="text-caption text-ink-secondary">{data.surfaceSummary}</p> : null}
            <p className="text-micro text-ink-muted whitespace-pre-wrap break-words line-clamp-4">{data.body}</p>
          </div>
        );
      }
      return (
        <EditableTextNodeCard
          data={data} saving={saving} initialEditing={autoEditNodeId === node.id}
          onConsumeInitialEdit={() => setAutoEditNodeId((cur) => (cur === node.id ? null : cur))}
          onSaveText={handleSaveTextNode}
        />
      );
    },
    [autoEditNodeId, canvas.id, canvas.revision, handleAdoptServerBlock, handleSaveTextNode, handleTransclusionPatched, onOpenNote, onToast, reloadCanvas, saving, spaceId],
  );

  const shellChrome = useRightRailShellChrome();
  const isPortaled = useIsRightRailPortaled();
  const showRight = (isPortaled || rightOpen) && !hideRightRail;
  const portalTabReg = useMemo(
    () =>
      isPortaled && showRight
        ? {
            items: [
              { id: "content", label: "内容", count: infiniteNodes.length },
              { id: "settings", label: "画布" },
            ] as const,
            activeId: inspectorTab,
            onSelect: (id: string) => setInspectorTab(id as SimplifiedInspectorTab),
          }
        : null,
    [infiniteNodes.length, inspectorTab, isPortaled, showRight],
  );
  useRegisterRightRailTabs(portalTabReg);

  return (
    <div className="h-full w-full flex bg-surface text-ink overflow-hidden">
      <div className="flex-1 min-w-0 h-full flex flex-col relative overflow-hidden">
        <div
          data-tauri-drag-region=""
          className={`hidden md:flex h-10 px-3 border-b border-hairline items-center justify-between gap-2 shrink-0 select-none ${
            shellChrome.reserveCenterWindowControlsInset ? "md:pr-[140px]" : ""
          }`}
        >
          <div className="flex items-center gap-1.5 min-w-0">
            {shellChrome.splitFromChatActive && shellChrome.returnToFullChat ? (
              <button type="button" onClick={shellChrome.returnToFullChat} className="h-7 px-2 rounded-sm text-accent-text hover:bg-nav-hover inline-flex items-center gap-1 text-caption font-medium transition-colors cursor-pointer shrink-0">
                <Icon name="arrowLeft" size="sm" className="shrink-0" /><span>返回全屏对话</span>
              </button>
            ) : (
              <button type="button" onClick={onBack} className="h-7 px-2 rounded-sm text-ink-secondary hover:text-ink hover:bg-nav-hover inline-flex items-center gap-1.5 text-caption font-medium transition-colors cursor-pointer shrink-0">
                <Icon name="arrowLeft" size="sm" className="shrink-0" /><span className="truncate max-w-[128px]">{spaceName ?? "空间"}</span>
              </button>
            )}
            <span className="text-ink-muted">/</span>
            <div className="w-[184px] min-w-0">
              <Input variant="ghost" size="sm" aria-label="画布标题" value={title} onValueChange={setTitle} onBlur={handleTitleCommit} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} inputClassName="font-medium text-ink" />
            </div>
            <Badge tone="neutral" size="xs" className="tabular-nums shrink-0">{saving ? "保存中…" : `v${canvas.revision} · ${canvas.nodes.length}`}</Badge>
            {onTogglePin ? (
              <Button variant="ghost" size="iconSm" aria-label={pinned ? "取消置顶" : "置顶画布"} title={pinned ? "取消置顶" : "置顶画布"} onClick={onTogglePin} className={pinned ? "text-accent-text" : undefined}>
                <Icon name="pin" size="sm" />
              </Button>
            ) : null}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <Button variant="secondary" size="xs" disabled={saving} onClick={() => void handleQuickAddCard()}>
              <Icon name="plus" size="sm" /><span>新建卡片</span>
            </Button>
            {!hideRightRail ? (
              <Tooltip content={isPortaled ? (shellChrome.rightRailEffectiveOpen ? "收起右侧栏" : "展开右侧栏") : "画布内容与设置"} side="bottom">
                <Button
                  variant="ghost" size="iconSm"
                  aria-label={isPortaled ? (shellChrome.rightRailEffectiveOpen ? "收起右侧协作栏" : "展开右侧协作栏") : "画布内容与设置"}
                  onClick={() => { if (isPortaled) { setRightOpen(true); shellChrome.toggleRightRail(); } else setRightOpen((v) => !v); }}
                >
                  <Icon name="panelRight" size="sm" />
                </Button>
              </Tooltip>
            ) : null}
          </div>
        </div>

        <div className="md:hidden pointer-events-none absolute inset-x-0 top-3 z-20 px-4 flex items-center justify-between">
          <div className="pointer-events-auto">
            <MobileGlassButton ariaLabel="返回空间" onClick={onBack}><Icon name="arrowLeft" size="md" /></MobileGlassButton>
          </div>
          {!hideRightRail ? (
            <div className="pointer-events-auto">
              <MobileGlassButton ariaLabel="画布内容与设置" onClick={() => setRightOpen((v) => !v)}>
                <Icon name="plus" size="md" />
              </MobileGlassButton>
            </div>
          ) : null}
        </div>

        {canvasError ? (
          <div className="px-4 pt-3 pb-1 shrink-0">
            <ErrorBanner title="画布同步提示" message={canvasError} onRetry={() => void reloadCanvas()} onDismiss={() => setCanvasError(null)} />
          </div>
        ) : null}

        <div
          ref={canvasStageRef}
          data-testid="canvas-stage"
          data-min-zoom={String(CANVAS_VIEWPORT_CONFIG.fitViewOptions.minZoom)}
          data-max-zoom={String(CANVAS_VIEWPORT_CONFIG.fitViewOptions.maxZoom)}
          data-default-zoom={String(CANVAS_VIEWPORT_CONFIG.defaultViewport.zoom)}
          onDoubleClickCapture={handleStageDoubleClick}
          className="flex-1 min-h-0 flex overflow-hidden relative"
        >
          {infiniteNodes.length === 0 ? (
            <div className="pointer-events-none absolute inset-x-0 top-4 z-10 flex justify-center px-4">
              <span className="px-3 py-1 rounded-pill border border-hairline bg-surface text-micro text-ink-secondary">
                双击画布空白处即可就地新建卡片
              </span>
            </div>
          ) : null}
          <InfiniteCanvas
            nodes={infiniteNodes} edges={infiniteEdges} renderNode={renderCanvasNode}
            onMoveNodes={handleMoveNodes} onResizeNode={handleResizeNode}
            onConnect={handleConnect} onReconnectEdge={handleReconnectEdge}
            onEdgeLabelChange={handleEdgeLabelChange} onGroupLabelChange={handleGroupLabelChange}
            onDeleteSelection={handleDeleteSelection} onSelectNode={setSelectedNodeId} showGrid={showGrid}
          />
        </div>
      </div>

      {/* Simplified 2-Tab Right-Rail Inspector (内容 / 画布) */}
      <RightRailPortal>
        <FloatingSidePanel open={showRight} onOpenChange={setRightOpen} title="画布内容与设置" width="sm">
          <div className="h-full flex flex-col px-4 pt-3 pb-6 select-none overflow-y-auto space-y-4">
            {!isPortaled ? (
              <SegmentedControl
                ariaLabel="画布检查器" value={inspectorTab}
                onValueChange={(v) => setInspectorTab(v as SimplifiedInspectorTab)}
                options={[{ value: "content", label: "内容", count: infiniteNodes.length }, { value: "settings", label: "画布" }]}
              />
            ) : null}

            {inspectorTab === "content" ? (
              <div className="space-y-5">
                <p className="text-micro text-ink-muted">提示：双击画布空白背景可直接在鼠标位置新建文字卡片。</p>
                <div className="space-y-2">
                  <div className="text-caption font-medium text-ink">引用笔记或实时段落</div>
                  {notes.length === 0 ? (
                    <p className="text-micro text-ink-muted">本空间暂无可引用的笔记。</p>
                  ) : (
                    <div className="space-y-2">
                      <SelectField ariaLabel="选择要引用的笔记" value={citeNoteId} onValueChange={setCiteNoteId} options={notes.map((n) => ({ value: n.id, label: n.title }))} />
                      <SelectField ariaLabel="选择引用范围或段落" value={citeBlockId} onValueChange={setCiteBlockId} options={citeBlockOptions} disabled={loadingCiteBlocks} />
                      <Button variant="secondary" size="sm" className="w-full justify-center" disabled={saving || !activeCiteNote} onClick={() => void handleCiteSelectedNote()}>
                        <Icon name={citeBlockId === WHOLE_NOTE_OPTION ? "fileText" : "link"} size="sm" />
                        {citeBlockId === WHOLE_NOTE_OPTION ? "引用笔记到画布" : "嵌入实时段落卡片"}
                      </Button>
                    </div>
                  )}
                </div>
                <div className="space-y-2 pt-3 border-t border-hairline">
                  <div className="flex items-center gap-2">
                    <div className="flex-1 min-w-0">
                      <Input aria-label="新分组框名称" size="sm" value={groupLabelDraft} onValueChange={setGroupLabelDraft} placeholder="分组框标题（如：待验证）" />
                    </div>
                    <Button variant="secondary" size="sm" disabled={saving} onClick={() => void handleAddGroup()}>添加分组</Button>
                  </div>
                </div>
                <div className="space-y-2 pt-3 border-t border-hairline">
                  <div className="text-caption font-medium text-ink">画布节点（{infiniteNodes.length}）</div>
                  {infiniteNodes.length === 0 ? (
                    <EmptyState compact icon="layers" title="双击画布空白处新建第一张卡片" />
                  ) : (
                    <div className="space-y-1.5">
                      {infiniteNodes.map((node, idx) => {
                        const data = node.data as CanvasNodeCardData | undefined;
                        const isSelected = selectedNodeId === node.id;
                        const outlineLabel = data?.title ?? `卡片 ${idx + 1} · ${data?.body || node.label || "空白卡片"}`;
                        return (
                          <div key={node.id} className={`w-full px-3 py-2 rounded-control flex items-center justify-between gap-2 text-caption transition-colors ${isSelected ? "bg-accent-soft text-accent-text font-medium" : "bg-recessed text-ink hover:bg-surface-hover"}`}>
                            <button type="button" onClick={() => setSelectedNodeId(node.id)} className="flex-1 min-w-0 flex items-center gap-2 text-left cursor-pointer">
                              <span className="truncate">{outlineLabel}</span>
                            </button>
                            <div className="flex items-center gap-1 shrink-0">
                              {data?.refNoteId ? (
                                <button type="button" aria-label="打开原稿" onClick={() => onOpenNote(data.refNoteId!)} className="size-6 rounded-sm inline-flex items-center justify-center text-ink-muted hover:text-accent hover:bg-accent-soft transition-colors cursor-pointer">
                                  <Icon name="externalLink" size="sm" />
                                </button>
                              ) : null}
                              <button type="button" aria-label="删除该节点" onClick={() => handleDeleteSelection({ nodeIds: [node.id], edgeIds: [] })} className="size-6 rounded-sm inline-flex items-center justify-center text-ink-muted hover:text-danger hover:bg-danger-surface transition-colors cursor-pointer">
                                <Icon name="trash" size="sm" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="space-y-5">
                <div className="flex items-center justify-between py-1">
                  <span className="text-caption font-medium text-ink-secondary">显示细点网格</span>
                  <Switch checked={showGrid} onCheckedChange={setShowGrid} ariaLabel="显示细点网格" />
                </div>

                <div className="rounded-control border border-hairline bg-surface p-3.5 space-y-2 text-caption">
                  <div className="flex justify-between"><span className="text-ink-muted">当前版本</span><span className="text-ink font-medium tabular-nums">第 {canvas.revision} 版</span></div>
                  <div className="flex justify-between"><span className="text-ink-muted">节点 / 连线</span><span className="text-ink font-medium tabular-nums">{canvas.nodes.length} 个 · {canvas.edges.length} 条</span></div>
                </div>

                <div className="space-y-2">
                  <Button variant="secondary" size="sm" className="w-full justify-center" disabled={busyAction !== null} onClick={() => void handleExportCanvas()}>
                    <Icon name="download" size="sm" />
                    {busyAction === "export" ? "导出中…" : "导出通用画布（.canvas）"}
                  </Button>
                  <Button variant="secondary" size="sm" className="w-full justify-center" disabled={busyAction !== null} onClick={() => void handleImportCanvas()}>
                    <Icon name="folderOpen" size="sm" />
                    {busyAction === "import" ? "导入中…" : "导入通用画布（.canvas）"}
                  </Button>
                  {!confirmDeleteCanvas ? (
                    <Button variant="danger" size="sm" className="w-full justify-center" onClick={() => setConfirmDeleteCanvas(true)}>
                      <Icon name="trash" size="sm" />删除此画布
                    </Button>
                  ) : (
                    <div className="rounded-control bg-danger-surface p-3 space-y-2">
                      <p className="text-micro text-danger font-medium">删除后无法恢复排布与连线（引用的笔记不受影响）。</p>
                      <div className="flex items-center gap-2">
                        <Button variant="danger" size="xs" className="flex-1 justify-center" disabled={busyAction === "delete"} onClick={() => void handleDeleteCanvas()}>
                          {busyAction === "delete" ? "删除中…" : "确认删除"}
                        </Button>
                        <Button variant="ghost" size="xs" onClick={() => setConfirmDeleteCanvas(false)}>取消</Button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </FloatingSidePanel>
      </RightRailPortal>
    </div>
  );
}
