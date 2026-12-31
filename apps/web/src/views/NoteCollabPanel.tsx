import { useCallback, useEffect, useState } from "react";
import type {
  MountRecommendation, NoteDocument, NoteOwnershipMode,
  NoteSpaceMount, Space, SupportedAudioMimeType,
} from "@silan/contracts";
import {
  Badge, Button, EmptyState, ErrorBanner, Icon, Input,
  SelectField, Switch, Tabs, Textarea, type SelectFieldOption,
} from "@silan/ui/components";
import {
  createSpaceAudioMemo, exportNoteMarkdown, getNoteMounts, importNoteMarkdown,
  isAsrUnconfiguredError, parseMultimodalAttachments, recommendNoteMounts,
  replaceNoteMounts, type AllowedImageMimeType, type AudioMemoResponse,
  type ExportNoteMarkdownResponse, type ParseAttachmentsResponse,
  type RuntimeAttachmentInputPayload,
} from "../transport/space-governance-api.ts";

export type NoteCollabTab = "markdown" | "mounts" | "multimodal";

export interface NoteCollabPanelProps {
  readonly spaceId: string;
  readonly note: NoteDocument;
  readonly availableSpaces?: readonly Space[];
  readonly defaultTab?: NoteCollabTab;
  readonly onNoteUpdated?: (updatedNote: NoteDocument) => void;
  readonly onOpenNoteId?: (noteId: string) => void;
  readonly onInsertTextToNote?: (markdown: string) => void;
  readonly onToast?: (message: string) => void;
}

type AttachmentKind = "text" | "table" | "image" | "pdf";
interface PickerFileHandle { getFile(): Promise<File>; }
interface PickerCapableWindow {
  showOpenFilePicker?: (opts?: {
    multiple?: boolean;
    types?: Array<{ description?: string; accept: Record<string, string[]> }>;
  }) => Promise<PickerFileHandle[]>;
}

const OWNERSHIP_LABELS: Readonly<Record<NoteOwnershipMode, string>> = {
  space_exclusive: "空间专属",
  personal_mountable: "可多空间关联",
  shared_snapshot: "共享副本",
};
const ATTACHMENT_KIND_OPTIONS: readonly SelectFieldOption[] = [
  { value: "text", label: "纯文本 / Markdown" },
  { value: "table", label: "CSV / TSV 表格" },
  { value: "image", label: "图片文件" },
  { value: "pdf", label: "PDF 文档" },
];
const IMAGE_MIME_OPTIONS: readonly SelectFieldOption[] = [
  { value: "image/png", label: "PNG 图片" },
  { value: "image/jpeg", label: "JPEG 图片" },
  { value: "image/webp", label: "WebP 图片" },
  { value: "image/gif", label: "GIF 图片" },
];
const TABLE_FORMAT_OPTIONS: readonly SelectFieldOption[] = [
  { value: "csv", label: "CSV（逗号分隔）" },
  { value: "tsv", label: "TSV（制表符分隔）" },
];
const AUDIO_MIME_OPTIONS: readonly SelectFieldOption[] = [
  { value: "audio/webm", label: "WebM 音频" },
  { value: "audio/wav", label: "WAV 音频" },
  { value: "audio/mpeg", label: "MP3 音频" },
  { value: "audio/mp4", label: "M4A / MP4 音频" },
  { value: "audio/ogg", label: "OGG 音频" },
  { value: "audio/pcm", label: "PCM 音频" },
];

const errMsg = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);

function stripDataUrlPrefix(raw: string): { readonly base64: string; readonly mimeType?: string } {
  const trimmed = raw.trim();
  const match = /^data:([^;,]+);base64,([\s\S]+)$/i.exec(trimmed);
  return match
    ? { mimeType: match[1].trim().toLowerCase(), base64: match[2].replace(/\s+/g, "") }
    : { base64: trimmed.replace(/\s+/g, "") };
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function pickLocalFileImperatively(accept?: string): Promise<File | null> {
  return new Promise((resolve) => {
    if (typeof document === "undefined") {
      resolve(null);
      return;
    }
    const el = document.createElement("input");
    el.type = "file";
    if (accept) el.accept = accept;
    el.style.display = "none";
    const done = (file: File | null) => {
      el.remove();
      resolve(file);
    };
    el.addEventListener("change", () => done(el.files?.[0] ?? null), { once: true });
    el.addEventListener("cancel", () => done(null), { once: true });
    document.body.appendChild(el);
    el.click();
  });
}

export function NoteCollabPanel({
  spaceId, note, availableSpaces = [], defaultTab = "markdown",
  onNoteUpdated, onOpenNoteId, onInsertTextToNote, onToast,
}: NoteCollabPanelProps) {
  const [activeTab, setActiveTab] = useState<NoteCollabTab>(defaultTab);
  const [includeAnchors, setIncludeAnchors] = useState(true);
  const [exportedMd, setExportedMd] = useState<ExportNoteMarkdownResponse | null>(null);
  const [exportingMd, setExportingMd] = useState(false);
  const [importMarkdownText, setImportMarkdownText] = useState("");
  const [importTitle, setImportTitle] = useState("");
  const [importingMd, setImportingMd] = useState(false);
  const [mdError, setMdError] = useState<string | null>(null);

  const [ownershipMode, setOwnershipMode] = useState<NoteOwnershipMode | null>(null);
  const [mounts, setMounts] = useState<readonly NoteSpaceMount[]>([]);
  const [loadingMounts, setLoadingMounts] = useState(false);
  const [savingMounts, setSavingMounts] = useState(false);
  const [mountsError, setMountsError] = useState<string | null>(null);
  const [manualSpaceId, setManualSpaceId] = useState("");
  const [recommendations, setRecommendations] = useState<readonly MountRecommendation[]>([]);
  const [recommending, setRecommending] = useState(false);

  const [attKind, setAttKind] = useState<AttachmentKind>("table");
  const [attFilename, setAttFilename] = useState("");
  const [attImageMime, setAttImageMime] = useState<AllowedImageMimeType>("image/png");
  const [attTableFormat, setAttTableFormat] = useState<"csv" | "tsv">("csv");
  const [attPayload, setAttPayload] = useState("");
  const [attPickedLabel, setAttPickedLabel] = useState<string | null>(null);
  const [parsingAtt, setParsingAtt] = useState(false);
  const [parsedAttResult, setParsedAttResult] = useState<ParseAttachmentsResponse | null>(null);
  const [attError, setAttError] = useState<string | null>(null);

  const [audioMime, setAudioMime] = useState<SupportedAudioMimeType>("audio/webm");
  const [audioTitle, setAudioTitle] = useState("");
  const [audioEncodedInput, setAudioEncodedInput] = useState("");
  const [audioPickedLabel, setAudioPickedLabel] = useState<string | null>(null);
  const [audioPersistNote, setAudioPersistNote] = useState(true);
  const [audioCreateCommitments, setAudioCreateCommitments] = useState(true);
  const [submittingAudio, setSubmittingAudio] = useState(false);
  const [audioResult, setAudioResult] = useState<AudioMemoResponse | null>(null);
  const [audioAsrUnconfigured, setAudioAsrUnconfigured] = useState<string | null>(null);
  const [audioError, setAudioError] = useState<string | null>(null);

  const loadMounts = useCallback(async (noteId: string) => {
    setLoadingMounts(true);
    setMountsError(null);
    try {
      const res = await getNoteMounts(noteId);
      setOwnershipMode(res.ownershipMode);
      setMounts(res.mounts);
    } catch (err) {
      setMountsError(errMsg(err, "读取关联空间失败"));
    } finally {
      setLoadingMounts(false);
    }
  }, []);

  useEffect(() => {
    if (activeTab === "mounts") void loadMounts(note.id);
  }, [activeTab, note.id, loadMounts]);

  const spaceNameMap = new Map(availableSpaces.map((sp) => [sp.id, sp.name]));
  const mountableSpaceOptions: SelectFieldOption[] = availableSpaces
    .filter((sp) => sp.id !== note.spaceId && sp.spaceKind !== "shared" && sp.lifecycleState === "active" && !mounts.some((m) => m.spaceId === sp.id))
    .map((sp) => ({ value: sp.id, label: sp.name }));

  const handleExportMarkdown = async (mode: "preview" | "copy" | "download") => {
    setExportingMd(true);
    setMdError(null);
    try {
      const res = await exportNoteMarkdown(spaceId, note.id, { includeAnchors });
      setExportedMd(res);
      if (mode === "copy") {
        await navigator.clipboard?.writeText(res.markdown);
        onToast?.(`已复制 Markdown（第 ${res.revision} 版）`);
      } else if (mode === "download") {
        const url = URL.createObjectURL(new Blob([res.markdown], { type: "text/markdown;charset=utf-8" }));
        const link = document.createElement("a");
        link.href = url;
        link.download = `${(note.title || note.id).replace(/[\\/:*?"<>|]/g, "_")}.md`;
        link.click();
        URL.revokeObjectURL(url);
        onToast?.("已下载 .md 文件");
      }
    } catch (err) {
      setMdError(errMsg(err, "导出 Markdown 失败"));
    } finally {
      setExportingMd(false);
    }
  };

  const handlePickFile = async (
    opts: {
      readonly accept?: string;
      readonly types?: Array<{ description?: string; accept: Record<string, string[]> }>;
    },
    onFile: (file: File) => Promise<void>,
  ) => {
    const picker = typeof window !== "undefined" ? (window as PickerCapableWindow).showOpenFilePicker : undefined;
    try {
      let file: File | null = null;
      if (typeof picker === "function") {
        const handles = await picker({ multiple: false, ...(opts.types ? { types: opts.types } : {}) });
        file = (await handles[0]?.getFile()) ?? null;
      } else {
        file = await pickLocalFileImperatively(opts.accept);
      }
      if (file) await onFile(file);
    } catch {
      /* user cancelled */
    }
  };

  const handleImportMarkdown = async () => {
    if (!importMarkdownText.trim()) return;
    setImportingMd(true);
    setMdError(null);
    try {
      const res = await importNoteMarkdown(spaceId, note.id, {
        baseRevision: note.revision,
        markdown: importMarkdownText,
        ...(importTitle.trim() ? { title: importTitle.trim() } : {}),
      });
      onNoteUpdated?.(res.note);
      setImportMarkdownText("");
      setImportTitle("");
      onToast?.(`已导入 Markdown，更新至第 ${res.note.revision} 版`);
    } catch (err) {
      setMdError(errMsg(err, "导入 Markdown 失败"));
    } finally {
      setImportingMd(false);
    }
  };

  const handleSaveMountsList = async (nextSpaceIds: readonly string[]) => {
    setSavingMounts(true);
    setMountsError(null);
    try {
      const res = await replaceNoteMounts(note.id, {
        mounts: nextSpaceIds.map((sid) => ({ spaceId: sid, mountScope: "page" as const })),
      });
      if (res.mounts) setMounts(res.mounts);
      else await loadMounts(note.id);
      onToast?.("已更新关联空间");
    } catch (err) {
      setMountsError(errMsg(err, "更新关联空间失败"));
    } finally {
      setSavingMounts(false);
    }
  };

  const handleRecommendMounts = async () => {
    setRecommending(true);
    setMountsError(null);
    try {
      setRecommendations((await recommendNoteMounts(note.id, { limit: 5 })).recommendations);
    } catch (err) {
      setMountsError(errMsg(err, "获取关联空间建议失败"));
    } finally {
      setRecommending(false);
    }
  };

  const handleAddMountTarget = async (targetSpaceId: string) => {
    const clean = targetSpaceId.trim();
    if (!clean) return;
    const currentIds = mounts.map((m) => m.spaceId);
    if (currentIds.includes(clean)) return;
    await handleSaveMountsList([...currentIds, clean]);
    setManualSpaceId("");
  };

  const handleParseAttachment = async () => {
    if (!attPayload.trim()) return;
    setParsingAtt(true);
    setAttError(null);
    try {
      const filename = attFilename.trim() || undefined;
      let item: RuntimeAttachmentInputPayload;
      if (attKind === "table") {
        item = { kind: "table", format: attTableFormat, text: attPayload, filename };
      } else if (attKind === "text") {
        item = {
          kind: "text",
          format: filename?.toLowerCase().endsWith(".md") ? "markdown" : "text",
          text: attPayload,
          filename,
        };
      } else if (attKind === "image") {
        const stripped = stripDataUrlPrefix(attPayload);
        const mime =
          stripped.mimeType === "image/png" ||
          stripped.mimeType === "image/jpeg" ||
          stripped.mimeType === "image/webp" ||
          stripped.mimeType === "image/gif"
            ? stripped.mimeType
            : attImageMime;
        item = { kind: "image", mimeType: mime, dataBase64: stripped.base64, filename };
      } else {
        item = { kind: "pdf", dataBase64: stripDataUrlPrefix(attPayload).base64, filename };
      }
      const res = await parseMultimodalAttachments([item]);
      setParsedAttResult(res);
      onToast?.(`附件整理完成（共 ${res.attachments.length} 项）`);
    } catch (err) {
      setAttError(errMsg(err, "附件解析失败"));
    } finally {
      setParsingAtt(false);
    }
  };

  const handleSubmitAudioMemo = async () => {
    const stripped = stripDataUrlPrefix(audioEncodedInput);
    if (!stripped.base64) return;
    setSubmittingAudio(true);
    setAudioError(null);
    setAudioAsrUnconfigured(null);
    try {
      const res = await createSpaceAudioMemo(spaceId, {
        audioBase64: stripped.base64,
        mimeType: audioMime,
        locale: "zh",
        ...(audioTitle.trim() ? { title: audioTitle.trim() } : {}),
        persistNote: audioPersistNote,
        createCommitments: audioCreateCommitments,
      });
      setAudioResult(res);
      setAudioEncodedInput("");
      setAudioPickedLabel(null);
      onToast?.("语音纪要已转写并整理完成");
    } catch (err) {
      if (isAsrUnconfiguredError(err)) {
        setAudioAsrUnconfigured(
          "当前尚未配置语音转写服务，无法直接将音频转为文字。你可以先在设置中配置语音转写提供方，或继续使用上方附件和文字录入。",
        );
      } else {
        setAudioError(errMsg(err, "语音纪要转写失败"));
      }
    } finally {
      setSubmittingAudio(false);
    }
  };

  const attAccept =
    attKind === "image"
      ? "image/png,image/jpeg,image/webp,image/gif"
      : attKind === "pdf"
        ? "application/pdf,.pdf"
        : attKind === "table"
          ? ".csv,.tsv,text/csv"
          : ".md,.markdown,.txt,text/plain";

  return (
    <section aria-label="文档协作与关联" className="space-y-4">
      <div className="min-w-0 overflow-x-auto">
        <Tabs
          variant="underline" size="sm" ariaLabel="文档协作分组"
          value={activeTab} onValueChange={(v) => setActiveTab(v as NoteCollabTab)}
          items={[
            { value: "markdown", label: "Markdown" },
            { value: "mounts", label: "关联空间", count: mounts.length || undefined },
            { value: "multimodal", label: "附件与语音" },
          ]}
        />
      </div>

      {activeTab === "markdown" ? (
        <div className="space-y-4">
          {mdError ? <ErrorBanner title="Markdown 同步异常" message={mdError} onDismiss={() => setMdError(null)} /> : null}
          <div className="rounded-control bg-recessed p-3 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-caption font-semibold text-ink">导出 Markdown</span>
              <Badge tone="neutral" size="xs" className="tabular-nums">第 {note.revision} 版</Badge>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-micro text-ink-secondary">保留段落引用标记</span>
              <Switch ariaLabel="导出时保留段落引用标记" checked={includeAnchors} onCheckedChange={setIncludeAnchors} />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" size="xs" disabled={exportingMd} onClick={() => void handleExportMarkdown("copy")}>
                <Icon name="copy" size="sm" />复制 .md
              </Button>
              <Button variant="secondary" size="xs" disabled={exportingMd} onClick={() => void handleExportMarkdown("download")}>
                <Icon name="download" size="sm" />下载 .md
              </Button>
              <Button variant="ghost" size="xs" disabled={exportingMd} onClick={() => void handleExportMarkdown("preview")}>预览原文</Button>
            </div>
            {exportedMd ? <Textarea aria-label="导出的 Markdown 预览" rows={4} readOnly value={exportedMd.markdown} /> : null}
          </div>

          <div className="rounded-control bg-recessed p-3 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-caption font-semibold text-ink">导入 Markdown 更新</span>
              <Button
                variant="ghost" size="xs"
                onClick={() => void handlePickFile(
                  {
                    accept: ".md,.markdown,.txt",
                    types: [{ description: "Markdown", accept: { "text/markdown": [".md", ".markdown", ".txt"] } }],
                  },
                  async (file) => {
                    setImportMarkdownText(await file.text());
                    if (!importTitle.trim()) setImportTitle(file.name.replace(/\.(?:md|markdown|txt)$/i, ""));
                  },
                )}
              >
                <Icon name="folderOpen" size="sm" />选择文件
              </Button>
            </div>
            <Input aria-label="导入后新标题" size="sm" value={importTitle} onValueChange={setImportTitle} placeholder="可选：更新文档标题" />
            <Textarea aria-label="待导入 Markdown 内容" rows={4} value={importMarkdownText} onValueChange={setImportMarkdownText} placeholder="粘贴 Markdown 正文，安全合并更新当前文档…" />
            <Button variant="primary" size="sm" className="w-full" disabled={importingMd || !importMarkdownText.trim()} onClick={() => void handleImportMarkdown()}>
              {importingMd ? "导入中…" : "导入并更新当前文档"}
            </Button>
          </div>
        </div>
      ) : activeTab === "mounts" ? (
        <div className="space-y-4">
          {mountsError ? <ErrorBanner title="多空间关联异常" message={mountsError} onDismiss={() => setMountsError(null)} /> : null}
          <div className="rounded-control bg-recessed p-3 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-caption font-semibold text-ink">多空间同步关联</span>
              {ownershipMode ? <Badge tone="neutral" size="xs">{OWNERSHIP_LABELS[ownershipMode]}</Badge> : null}
            </div>
            {loadingMounts ? (
              <p className="text-micro text-ink-muted">正在读取关联状态…</p>
            ) : mounts.length === 0 ? (
              <EmptyState compact icon="link" title="尚未关联到其他空间" />
            ) : (
              <div className="divide-y divide-hairline">
                {mounts.map((mount) => (
                  <div key={`${mount.spaceId}-${mount.blockId}`} className="py-2 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-caption text-ink truncate">{spaceNameMap.get(mount.spaceId) ?? mount.spaceId}</div>
                      <span className="text-micro text-ink-muted">{mount.mountScope === "page" ? "整篇关联" : "段落关联"}</span>
                    </div>
                    <Button variant="ghost" size="xs" disabled={savingMounts} onClick={() => void handleSaveMountsList(mounts.filter((m) => m.spaceId !== mount.spaceId).map((m) => m.spaceId))}>
                      移除
                    </Button>
                  </div>
                ))}
              </div>
            )}
            <div className="space-y-2 pt-2 border-t border-hairline">
              {mountableSpaceOptions.length > 0 ? (
                <SelectField ariaLabel="选择要关联的目标空间" placeholder="选择目标个人空间…" value={manualSpaceId} onValueChange={setManualSpaceId} options={mountableSpaceOptions} />
              ) : (
                <Input aria-label="目标空间标识" size="sm" value={manualSpaceId} onValueChange={setManualSpaceId} placeholder="输入目标个人空间标识" />
              )}
              <Button variant="primary" size="xs" className="w-full" disabled={savingMounts || !manualSpaceId.trim()} onClick={() => void handleAddMountTarget(manualSpaceId)}>
                {savingMounts ? "更新中…" : "添加到关联空间"}
              </Button>
            </div>
          </div>

          <div className="rounded-control bg-recessed p-3 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-caption font-semibold text-ink">智能推荐关联空间</span>
              <Button variant="secondary" size="xs" disabled={recommending} onClick={() => void handleRecommendMounts()}>
                <Icon name="sparkles" size="sm" />{recommending ? "推荐中…" : "获取推荐"}
              </Button>
            </div>
            {recommendations.length > 0 ? (
              <div className="divide-y divide-hairline">
                {recommendations.map((rec) => (
                  <div key={rec.spaceId} className="py-2 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-caption font-medium text-ink truncate">{rec.spaceName}</span>
                      <Badge tone={rec.alreadyMounted ? "success" : "accent"} size="xs">
                        {rec.alreadyMounted ? "已关联" : `匹配 ${Math.round(rec.score * 100)}%`}
                      </Badge>
                    </div>
                    <p className="text-micro text-ink-muted break-words">{rec.reason}</p>
                    {!rec.alreadyMounted ? (
                      <Button variant="ghost" size="xs" disabled={savingMounts} onClick={() => void handleAddMountTarget(rec.spaceId)}>一键关联</Button>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="rounded-control bg-recessed p-3 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-caption font-semibold text-ink">导入附件整理</span>
              <Button
                variant="secondary" size="xs"
                onClick={() => void handlePickFile(
                  { accept: attAccept },
                  async (file) => {
                    setAttFilename(file.name);
                    setAttPickedLabel(file.name);
                    if (attKind === "image" || attKind === "pdf") {
                      setAttPayload(arrayBufferToBase64(await file.arrayBuffer()));
                      if (
                        attKind === "image" &&
                        (file.type === "image/png" ||
                          file.type === "image/jpeg" ||
                          file.type === "image/webp" ||
                          file.type === "image/gif")
                      ) {
                        setAttImageMime(file.type);
                      }
                    } else {
                      setAttPayload(await file.text());
                    }
                  },
                )}
              >
                <Icon name="filePlus" size="sm" />选择本地文件
              </Button>
            </div>
            {attError ? <ErrorBanner title="附件解析失败" message={attError} onDismiss={() => setAttError(null)} /> : null}
            <SelectField ariaLabel="选择附件类型" value={attKind} onValueChange={(v) => { setAttKind(v as AttachmentKind); setAttPickedLabel(null); }} options={ATTACHMENT_KIND_OPTIONS} />
            {attKind === "image" ? (
              <SelectField ariaLabel="图片格式" value={attImageMime} onValueChange={(v) => setAttImageMime(v as AllowedImageMimeType)} options={IMAGE_MIME_OPTIONS} />
            ) : attKind === "table" ? (
              <SelectField ariaLabel="表格分隔格式" value={attTableFormat} onValueChange={(v) => setAttTableFormat(v as "csv" | "tsv")} options={TABLE_FORMAT_OPTIONS} />
            ) : null}
            <Input aria-label="附件文件名" size="sm" value={attFilename} onValueChange={setAttFilename} placeholder="文件名（可选，例如 report.csv）" />
            {attPickedLabel ? (
              <div className="flex items-center justify-between gap-2 rounded-sm bg-surface px-3 py-2 text-micro text-ink-secondary">
                <span className="truncate">已选择文件：{attPickedLabel}</span>
                <Button variant="ghost" size="xs" onClick={() => { setAttPickedLabel(null); setAttPayload(""); }}>清除</Button>
              </div>
            ) : null}
            <Textarea
              aria-label="附件内容" rows={3} value={attPayload} onValueChange={setAttPayload}
              placeholder={attKind === "image" || attKind === "pdf" ? "点击上方「选择本地文件」导入，或粘贴文件内容" : "粘贴 CSV / TSV 表格、纯文本或 Markdown 内容"}
            />
            <Button variant="primary" size="sm" className="w-full" disabled={parsingAtt || !attPayload.trim()} onClick={() => void handleParseAttachment()}>
              {parsingAtt ? "解析中…" : "解析附件内容"}
            </Button>
            {parsedAttResult ? (
              <div className="pt-2 border-t border-hairline space-y-2">
                <div className="flex flex-wrap gap-2">
                  <Badge tone="success" size="xs" className="tabular-nums">已解析 {parsedAttResult.attachments.length} 项</Badge>
                  {parsedAttResult.imageCount > 0 ? <Badge tone="neutral" size="xs" className="tabular-nums">图片 {parsedAttResult.imageCount}</Badge> : null}
                </div>
                {parsedAttResult.dynamicContextBlock ? <Textarea aria-label="附件解析结果" rows={4} readOnly value={parsedAttResult.dynamicContextBlock} /> : null}
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" size="xs" onClick={() => { void navigator.clipboard?.writeText(parsedAttResult.dynamicContextBlock); onToast?.("已复制解析摘要"); }}>
                    复制结果
                  </Button>
                  {onInsertTextToNote && parsedAttResult.dynamicContextBlock ? (
                    <Button variant="ghost" size="xs" onClick={() => onInsertTextToNote(parsedAttResult.dynamicContextBlock)}>插入当前文档</Button>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>

          <div className="rounded-control bg-recessed p-3 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-caption font-semibold text-ink">语音纪要转写</span>
              <Button
                variant="secondary" size="xs"
                onClick={() => void handlePickFile(
                  {
                    accept: "audio/*,.webm,.wav,.mp3,.m4a,.ogg,.pcm",
                    types: [{ description: "Audio", accept: { "audio/*": [".webm", ".wav", ".mp3", ".m4a", ".ogg", ".pcm"] } }],
                  },
                  async (file) => {
                    setAudioEncodedInput(arrayBufferToBase64(await file.arrayBuffer()));
                    setAudioPickedLabel(file.name);
                    if (!audioTitle.trim()) setAudioTitle(file.name.replace(/\.[^.]+$/, ""));
                  },
                )}
              >
                <Icon name="filePlus" size="sm" />选择音频文件
              </Button>
            </div>
            {audioAsrUnconfigured ? <ErrorBanner tone="confirm" title="语音转写服务尚未配置" message={audioAsrUnconfigured} onDismiss={() => setAudioAsrUnconfigured(null)} /> : null}
            {audioError ? <ErrorBanner title="语音纪要转写失败" message={audioError} onDismiss={() => setAudioError(null)} /> : null}
            <SelectField ariaLabel="音频格式" value={audioMime} onValueChange={(v) => setAudioMime(v as SupportedAudioMimeType)} options={AUDIO_MIME_OPTIONS} />
            <Input aria-label="语音纪要标题" size="sm" value={audioTitle} onValueChange={setAudioTitle} placeholder="纪要标题（可选）" />
            {audioPickedLabel ? (
              <div className="flex items-center justify-between gap-2 rounded-sm bg-surface px-3 py-2 text-micro text-ink-secondary">
                <span className="truncate">已选择音频：{audioPickedLabel}</span>
                <Button variant="ghost" size="xs" onClick={() => { setAudioPickedLabel(null); setAudioEncodedInput(""); }}>清除</Button>
              </div>
            ) : null}
            <Textarea aria-label="音频文件内容" rows={2} value={audioEncodedInput} onValueChange={setAudioEncodedInput} placeholder="点击上方「选择音频文件」导入，或粘贴音频内容" />
            <div className="flex items-center justify-between gap-2">
              <span className="text-micro text-ink-secondary">自动整理为空间笔记</span>
              <Switch ariaLabel="转写后自动生成笔记" checked={audioPersistNote} onCheckedChange={setAudioPersistNote} />
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-micro text-ink-secondary">自动提取待跟进事项</span>
              <Switch ariaLabel="转写后自动提取事项" checked={audioCreateCommitments} onCheckedChange={setAudioCreateCommitments} />
            </div>
            <Button variant="primary" size="sm" className="w-full" disabled={submittingAudio || !audioEncodedInput.trim()} onClick={() => void handleSubmitAudioMemo()}>
              {submittingAudio ? "转写整理中…" : "提交语音纪要"}
            </Button>
            {audioResult ? (
              <div className="pt-2 border-t border-hairline space-y-2">
                <div className="flex flex-wrap gap-2">
                  <Badge tone="success" size="xs">转写完成</Badge>
                  <Badge tone="neutral" size="xs" className="tabular-nums">决议 {audioResult.decisions.length}</Badge>
                  <Badge tone="neutral" size="xs" className="tabular-nums">跟进 {audioResult.commitments.length}</Badge>
                </div>
                <p className="text-caption text-ink whitespace-pre-wrap break-words">{audioResult.cleanedText || audioResult.transcript}</p>
                {audioResult.noteId && onOpenNoteId ? (
                  <Button variant="secondary" size="xs" onClick={() => onOpenNoteId(audioResult.noteId!)}>打开生成的语音纪要</Button>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      )}
    </section>
  );
}
