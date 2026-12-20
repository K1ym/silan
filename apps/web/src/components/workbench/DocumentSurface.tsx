import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowsClockwise, FileText, Folder, FolderPlus, Plus } from "@/ui/icons";
import { silanClient } from "@/api/silanClient";
import type { DaemonDirEntry, SpaceFileReadResponse, SpaceMountEntry } from "@/api/silanTypes";
import {
  FileDirectoryEntries, FilePreviewStage, parentDirectory, shortFolderLabel,
} from "@/components/workbench/FilePreviewStage";
import { NoteArtifactStage } from "@/components/workbench/NoteArtifactStage";
import { redactAllSecrets } from "@/lib/promptHelpers";
import { Input } from "@/ui/Input";
import type { ActionOutcome, NoteBlock, SpaceItem, SpaceNote, WorkbenchTarget } from "@/types/domain";
import { cn } from "@/lib/cn";

type DocSubMode = "notes" | "files";

/**
 * Unified A + B + C Document & Multi-Mount Local File Surface (`<= 380 LOC`):
 * - Index State: flat, borderless list of Dynamic Notes & Multi-Mount Local Folders.
 * - Artifact Stage: Dynamic Note editor (`NoteArtifactStage`) or `FilePreviewStage`.
 */
export function DocumentSurface({
  space, notes, target, onSelectTarget, onCreateNote, onUpdateNoteBlocks,
  onDeleteNote, onUpdateMountedFolders, renderCodeFile, onNotify,
}: {
  space: SpaceItem | null;
  notes: SpaceNote[];
  target: WorkbenchTarget;
  onSelectTarget: (target: WorkbenchTarget) => void;
  onCreateNote: (spaceId: string) => Promise<ActionOutcome<SpaceNote>>;
  onUpdateNoteBlocks: (spaceId: string, noteId: string, blocks: NoteBlock[], expectedBaseRevision?: number) => Promise<ActionOutcome<{ revision: number }>>;
  onDeleteNote?: (spaceId: string, noteId: string) => Promise<ActionOutcome>;
  onUpdateMountedFolders: (spaceId: string, folders: string[]) => Promise<ActionOutcome>;
  renderCodeFile?: (file: { content: string; fileName: string }) => ReactNode;
  onNotify: (msg: string) => void;
}) {
  const derivedSubMode: DocSubMode =
    target.kind === "file" || (target.kind === "document-index" && target.subMode === "files") ? "files" : "notes";
  const [subMode, setSubMode] = useState<DocSubMode>(derivedSubMode);

  const [dirPath, setDirPath] = useState<string | null>(null);
  const [entries, setEntries] = useState<DaemonDirEntry[]>([]);
  const [mounts, setMounts] = useState<SpaceMountEntry[]>([]);
  const [multiMountRoot, setMultiMountRoot] = useState(false);
  const [dirLoading, setDirLoading] = useState(false);
  const [dirError, setDirError] = useState<string | null>(null);
  const [previewFile, setPreviewFile] = useState<SpaceFileReadResponse | null>(null);
  const [fileLoading, setFileLoading] = useState(false);
  const [mountInput, setMountInput] = useState("");
  const [mountOpen, setMountOpen] = useState(false);

  const mountedKey = space?.mountedFolders.join("|") ?? "";
  const dirSpaceIdRef = useRef<string | null>(space?.id ?? null);
  const mountedKeyRef = useRef<string>(mountedKey);
  const canonicalRootsRef = useRef<string[]>([]);
  const dirReqSeqRef = useRef(0);
  const fileReqSeqRef = useRef(0);

  const isNoteStage = target.kind === "note";
  const isFileStage = target.kind === "file" && Boolean(target.path);
  const activeNote = isNoteStage ? notes.find((n) => n.id === target.noteId) ?? null : null;
  const resetDirView = () => { setDirPath(null); setEntries([]); setMounts([]); setMultiMountRoot(false); setDirError(null); };

  useEffect(() => () => { dirReqSeqRef.current += 1; fileReqSeqRef.current += 1; }, []);
  useEffect(() => { setSubMode(derivedSubMode); }, [derivedSubMode, space?.id]);

  const loadDirectory = async (spaceId: string, nextDir?: string | null) => {
    const seq = ++dirReqSeqRef.current;
    dirSpaceIdRef.current = spaceId;
    setDirLoading(true); setDirError(null);
    try {
      const res = await silanClient.listSpaceFiles(spaceId, nextDir ?? undefined);
      if (seq !== dirReqSeqRef.current) return;
      setDirPath(res.dirPath);
      if (res.multiMount && Array.isArray(res.mounts)) {
        canonicalRootsRef.current = res.mounts.map((m) => m.path);
        setMultiMountRoot(true); setMounts(res.mounts); setEntries([]);
      } else {
        setMultiMountRoot(false); setMounts([]); setEntries(res.entries);
      }
    } catch (err) {
      if (seq !== dirReqSeqRef.current) return;
      setEntries([]); setMounts([]); setMultiMountRoot(false);
      setDirError(err instanceof Error ? err.message : "读取目录失败");
    } finally {
      if (seq === dirReqSeqRef.current) setDirLoading(false);
    }
  };

  const loadFilePreview = async (spaceId: string, filePath: string) => {
    const seq = ++fileReqSeqRef.current;
    setPreviewFile((cur) => (cur?.path === filePath ? cur : null));
    setFileLoading(true); setDirError(null);
    try {
      const res = await silanClient.readSpaceFile(spaceId, filePath);
      if (seq !== fileReqSeqRef.current) return;
      setPreviewFile(res);
    } catch (err) {
      if (seq !== fileReqSeqRef.current) return;
      setPreviewFile(null);
      onNotify(`文件预览失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally {
      if (seq === fileReqSeqRef.current) setFileLoading(false);
    }
  };

  useEffect(() => {
    if (!space) {
      dirReqSeqRef.current += 1; fileReqSeqRef.current += 1;
      dirSpaceIdRef.current = null; mountedKeyRef.current = ""; canonicalRootsRef.current = [];
      setPreviewFile(null); resetDirView();
      return;
    }
    const spaceChanged = dirSpaceIdRef.current !== space.id;
    const mountsChanged = mountedKeyRef.current !== mountedKey;
    if (spaceChanged || mountsChanged) {
      dirSpaceIdRef.current = space.id; mountedKeyRef.current = mountedKey; canonicalRootsRef.current = [];
      dirReqSeqRef.current += 1;
      if (spaceChanged) { fileReqSeqRef.current += 1; setPreviewFile(null); }
      resetDirView();
    }
    if (isFileStage && target.kind === "file" && target.path) { void loadFilePreview(space.id, target.path); return; }
    fileReqSeqRef.current += 1; setPreviewFile(null);
    if (subMode !== "files") return;
    if (space.mountedFolders.length === 0) { resetDirView(); return; }
    void loadDirectory(space.id, spaceChanged || mountsChanged ? null : dirPath);
  }, [space?.id, mountedKey, subMode, isFileStage, target.kind === "file" ? target.path : ""]);

  if (!space) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
        <FileText size={22} className="text-ink-4" />
        <p className="mt-3 text-ui font-medium text-ink">先选择一个空间</p>
        <p className="mt-1 text-meta leading-relaxed text-ink-3">
          进入任意空间后，可在此检视动态笔记与本地目录，点开任意文件自动展开为沉浸阅读舞台。
        </p>
      </div>
    );
  }

  const handleMountFolder = async () => {
    const clean = mountInput.trim();
    if (!clean) return;
    if (redactAllSecrets(clean).redactedCount > 0) {
      setMountInput(""); onNotify("目录路径不得包含疑似密钥或凭据");
      return;
    }
    const next = [...new Set([...space.mountedFolders, clean])];
    const res = await onUpdateMountedFolders(space.id, next);
    onNotify(res.message);
    if (res.ok) { setMountInput(""); setMountOpen(false); setDirPath(null); }
  };

  if (isNoteStage && activeNote) {
    return (
      <NoteArtifactStage
        space={space}
        note={activeNote}
        onUpdateNoteBlocks={onUpdateNoteBlocks}
        onDeleteNote={
          onDeleteNote
            ? async (spId, nId) => {
                const res = await onDeleteNote(spId, nId);
                if (res.ok) onSelectTarget({ kind: "document-index", spaceId: spId, subMode: "notes" });
                return res;
              }
            : undefined
        }
        onNotify={onNotify}
      />
    );
  }

  if (isFileStage) {
    return <FilePreviewStage previewFile={previewFile} fileLoading={fileLoading} renderCodeFile={renderCodeFile} onNotify={onNotify} />;
  }

  const effectiveRoots =
    canonicalRootsRef.current.length > 0 ? [...space.mountedFolders, ...canonicalRootsRef.current] : space.mountedFolders;
  const canGoUp = Boolean(dirPath && (space.mountedFolders.length >= 2 || parentDirectory(dirPath, effectiveRoots) !== null));

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line-soft px-4 py-2.5">
        <div className="flex items-center gap-3 text-meta">
          <button
            type="button"
            onClick={() => { setSubMode("notes"); onSelectTarget({ kind: "document-index", spaceId: space.id, subMode: "notes" }); }}
            className={cn("pb-0.5 transition-colors", subMode === "notes" ? "border-b-2 border-ink font-medium text-ink" : "text-ink-3 hover:text-ink")}
          >
            动态笔记 · {notes.length}
          </button>
          <button
            type="button"
            onClick={() => { setSubMode("files"); onSelectTarget({ kind: "document-index", spaceId: space.id, subMode: "files" }); }}
            className={cn("pb-0.5 transition-colors", subMode === "files" ? "border-b-2 border-ink font-medium text-ink" : "text-ink-3 hover:text-ink")}
          >
            本地目录 · {space.mountedFolders.length}
          </button>
        </div>

        {subMode === "notes" ? (
          <button
            type="button"
            onClick={() => {
              void onCreateNote(space.id).then((res) => {
                if (!res.ok) onNotify(res.message);
                else if (res.data) onSelectTarget({ kind: "note", spaceId: space.id, noteId: res.data.id });
              });
            }}
            className="inline-flex h-7 items-center gap-1 rounded-control px-2 text-meta text-ink-2 transition-colors hover:bg-hover hover:text-ink"
          >
            <Plus size={12.5} /><span>新建</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setMountOpen((v) => !v)}
            className="inline-flex h-7 items-center gap-1 rounded-control px-2 text-meta text-ink-2 transition-colors hover:bg-hover hover:text-ink"
          >
            <FolderPlus size={12.5} /><span>挂载</span>
          </button>
        )}
      </div>

      {subMode === "notes" ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
          {notes.length === 0 ? (
            <div className="px-4 py-12 text-center">
              <p className="text-ui font-medium text-ink">「{space.name}」暂无动态笔记</p>
              <p className="mt-1 text-meta text-ink-3">点击右上角「新建」，点开后将展开为专注阅读编辑画布。</p>
            </div>
          ) : (
            <div className="flex flex-col gap-0.5">
              {notes.map((n) => (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => onSelectTarget({ kind: "note", spaceId: space.id, noteId: n.id })}
                  className="flex w-full items-start gap-2.5 rounded-row px-2.5 py-2.5 text-left transition-colors hover:bg-hover"
                >
                  <FileText size={15} className="mt-0.5 shrink-0 text-ink-3" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-ui font-medium text-ink">{n.title}</span>
                      <span className="shrink-0 font-mono text-micro text-ink-4 tabular-nums">v{n.revision}</span>
                    </div>
                    <p className="mt-0.5 line-clamp-1 text-meta text-ink-3">{n.blocks[0]?.body || n.summary || "空白动态笔记"}</p>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          {mountOpen && (
            <div className="flex items-center gap-1.5 border-b border-line-soft px-4 py-2.5">
              <Input uiSize="xs" tone="page" mono value={mountInput} onChange={(e) => setMountInput(e.target.value)} placeholder="~/Documents/notes" aria-label="要挂载的本地目录路径" className="min-w-0 flex-1" />
              <button type="button" onClick={() => void handleMountFolder()} className="h-7 shrink-0 rounded-control bg-ink px-2.5 text-meta font-medium text-surface">挂载</button>
            </div>
          )}

          {space.mountedFolders.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
              <Folder size={22} className="text-ink-4" />
              <p className="mt-2.5 text-ui font-medium text-ink">尚未挂载本地目录</p>
              <p className="mt-1 text-meta leading-relaxed text-ink-3">挂载本机文件夹后，可在此浏览目录并点击文件展开只读预览，默认不发给模型。</p>
            </div>
          ) : (
            <>
              <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line-soft px-4 py-2 font-mono text-micro text-ink-3" title={dirPath ?? space.mountedFolders.join(" | ")}>
                <div className="flex min-w-0 items-center gap-1.5 truncate">
                  {canGoUp && (
                    <button
                      type="button"
                      aria-label="返回上级目录"
                      onClick={() => void loadDirectory(space.id, dirPath ? parentDirectory(dirPath, effectiveRoots) : null)}
                      className="flex size-5.5 shrink-0 items-center justify-center rounded-control text-ink-3 hover:bg-hover hover:text-ink"
                    >
                      <ArrowLeft size={12} />
                    </button>
                  )}
                  <Folder size={13} className="shrink-0 text-accent-ink" />
                  <span className="truncate">
                    {multiMountRoot ? `全部挂载目录 (${mounts.length})` : shortFolderLabel(dirPath ?? space.mountedFolders[0] ?? "")}
                  </span>
                </div>
                <button type="button" aria-label="刷新目录" onClick={() => void loadDirectory(space.id, dirPath)} className="rounded-full p-1 hover:bg-hover hover:text-ink">
                  <ArrowsClockwise size={12.5} className={dirLoading ? "animate-spin" : ""} />
                </button>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
                <FileDirectoryEntries
                  dirError={dirError}
                  dirLoading={dirLoading}
                  multiMountRoot={multiMountRoot}
                  mounts={mounts}
                  entries={entries}
                  onOpenDir={(nextPath) => void loadDirectory(space.id, nextPath)}
                  onOpenFile={(filePath) => onSelectTarget({ kind: "file", spaceId: space.id, path: filePath })}
                />
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
