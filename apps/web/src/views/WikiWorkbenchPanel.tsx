import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  NoteBacklinkSummary,
  NoteDocument,
  Space,
  WikiLintReport,
  WikiPageStatus,
} from "@silan/contracts";
import {
  Badge,
  Button,
  Drawer,
  EmptyState,
  ErrorBanner,
  Icon,
  Input,
  SelectField,
  Tabs,
} from "@silan/ui/components";
import { extractNoteSnippet, formatRelativeTime } from "../lib/note-ops.ts";
import {
  cognitionApi,
  type WikiCompileResponse,
  type WikiPageRecord,
} from "../transport/cognition-api.ts";

export interface WikiWorkbenchPanelProps {
  readonly allNotes: readonly NoteDocument[];
  readonly spaces: readonly Space[];
  readonly activeSpaceId?: string | null;
  readonly onOpenNote: (noteId: string) => void;
  readonly onCreateWikiNote: () => void;
  readonly onToast: (msg: string) => void;
  readonly onPagesCountChange?: (count: number) => void;
}

type WikiSubTab = "pages" | "lint";

const WIKI_STATUS_LABEL: Readonly<Record<string, string>> = {
  seed: "萌芽",
  growing: "生长中",
  evergreen: "常青",
  active: "活跃",
  archived: "已归档",
};

const LINT_KIND_LABEL: Readonly<Record<string, string>> = {
  unresolved_link: "未解析链接",
  orphan_page: "孤立词条",
  broken_source_ref: "失效来源引用",
};

const WIKI_STATUS_OPTIONS = [
  { value: "__all__", label: "全部状态" },
  { value: "seed", label: "萌芽" },
  { value: "growing", label: "生长中" },
  { value: "evergreen", label: "常青" },
  { value: "active", label: "活跃" },
  { value: "archived", label: "已归档" },
];

function isLocalWikiNote(note: NoteDocument): boolean {
  return Boolean(
    note.tags?.includes("wiki") || note.pageKind === "wiki" || note.spaceId === "personal",
  );
}

export function WikiWorkbenchPanel({
  allNotes,
  spaces,
  activeSpaceId,
  onOpenNote,
  onCreateWikiNote,
  onToast,
  onPagesCountChange,
}: WikiWorkbenchPanelProps) {
  const [subTab, setSubTab] = useState<WikiSubTab>("pages");
  const [spaceFilter, setSpaceFilter] = useState<string>("__all__");
  const [statusFilter, setStatusFilter] = useState<string>("__all__");
  const [searchQuery, setSearchQuery] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");

  const [pages, setPages] = useState<WikiPageRecord[]>([]);
  const [loadingPages, setLoadingPages] = useState(false);
  const [pagesError, setPagesError] = useState<string | null>(null);

  const [lintReport, setLintReport] = useState<WikiLintReport | null>(null);
  const [loadingLint, setLoadingLint] = useState(false);
  const [lintError, setLintError] = useState<string | null>(null);

  const [compiling, setCompiling] = useState(false);
  const [compileReceipt, setCompileReceipt] = useState<WikiCompileResponse | null>(null);
  const [undoingBatchId, setUndoingBatchId] = useState<string | null>(null);

  const [backlinkTarget, setBacklinkTarget] = useState<{ id: string; title: string } | null>(null);
  const [backlinks, setBacklinks] = useState<NoteBacklinkSummary | null>(null);
  const [loadingBacklinks, setLoadingBacklinks] = useState(false);
  const [backlinksError, setBacklinksError] = useState<string | null>(null);

  const spaceNameMap = useMemo(() => {
    const map = new Map<string, string>();
    map.set("personal", "个人知识库");
    for (const s of spaces) map.set(s.id, s.name);
    return map;
  }, [spaces]);

  const spaceOptions = useMemo(
    () => [
      { value: "__all__", label: "全部空间" },
      { value: "personal", label: "个人知识库" },
      ...spaces.map((s) => ({ value: s.id, label: s.name })),
    ],
    [spaces],
  );

  const effectiveSpaceId = spaceFilter === "__all__" ? undefined : spaceFilter;
  const effectiveStatus = statusFilter === "__all__" ? undefined : (statusFilter as WikiPageStatus);

  const loadPages = useCallback(async () => {
    setLoadingPages(true);
    setPagesError(null);
    try {
      const list = await cognitionApi.listWikiPages({
        spaceId: effectiveSpaceId,
        status: effectiveStatus,
        q: appliedQuery || undefined,
      });
      setPages(list);
    } catch (err) {
      setPagesError(err instanceof Error ? err.message : "读取 Wiki 词条列表失败");
    } finally {
      setLoadingPages(false);
    }
  }, [appliedQuery, effectiveSpaceId, effectiveStatus]);

  const loadLint = useCallback(async () => {
    setLoadingLint(true);
    setLintError(null);
    try {
      const report = await cognitionApi.getWikiLint(effectiveSpaceId);
      setLintReport(report);
    } catch (err) {
      setLintError(err instanceof Error ? err.message : "读取 Wiki 健康检查报告失败");
    } finally {
      setLoadingLint(false);
    }
  }, [effectiveSpaceId]);

  useEffect(() => {
    void loadPages();
    void loadLint();
  }, [loadLint, loadPages]);

  const mergedPages = useMemo(() => {
    const byId = new Map<string, WikiPageRecord>();
    for (const page of pages) {
      byId.set(page.id, page);
    }
    if (!appliedQuery && !effectiveStatus) {
      for (const note of allNotes) {
        if (!isLocalWikiNote(note)) continue;
        if (effectiveSpaceId && note.spaceId !== effectiveSpaceId) continue;
        if (!byId.has(note.id)) {
          byId.set(note.id, note);
        }
      }
    }
    return [...byId.values()].sort((a, b) => (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0));
  }, [allNotes, appliedQuery, effectiveSpaceId, effectiveStatus, pages]);

  useEffect(() => {
    onPagesCountChange?.(mergedPages.length);
  }, [mergedPages.length, onPagesCountChange]);

  const openBacklinksDrawer = useCallback(async (noteId: string, title: string) => {
    setBacklinkTarget({ id: noteId, title });
    setBacklinks(null);
    setBacklinksError(null);
    setLoadingBacklinks(true);
    try {
      const summary = await cognitionApi.getWikiBacklinks(noteId);
      setBacklinks(summary);
    } catch (err) {
      setBacklinksError(err instanceof Error ? err.message : "读取双向链接失败");
    } finally {
      setLoadingBacklinks(false);
    }
  }, []);

  const handleCompile = async () => {
    setCompiling(true);
    try {
      const targetSpace = effectiveSpaceId ?? (activeSpaceId && spaces.some((s) => s.id === activeSpaceId) ? undefined : undefined);
      const res = await cognitionApi.compileWiki({
        spaceId: targetSpace,
        autoTriggered: false,
      });
      setCompileReceipt(res);
      setLintReport(res.lint);
      await loadPages();
      const created = res.batch.createdNoteIds.length;
      const updated = res.batch.updatedNoteIds.length;
      if (res.batch.stoppedReason === "nothing_to_compile") {
        onToast("当前没有待整理的新知识词条");
      } else {
        onToast(`知识词条整理完成：新增 ${created} 篇，更新 ${updated} 篇`);
      }
    } catch (err) {
      onToast(`编译失败：${err instanceof Error ? err.message : "请稍后重试"}`);
    } finally {
      setCompiling(false);
    }
  };

  const handleUndoBatch = async (batchId: string) => {
    setUndoingBatchId(batchId);
    try {
      const res = await cognitionApi.undoWikiCompileBatch(batchId);
      if (res.status === "Restored") {
        onToast(
          `已撤回编译批次：恢复 ${res.restoredNoteIds.length} 篇，清理 ${res.deletedSeedNoteIds.length} 篇草稿`,
        );
        setCompileReceipt(null);
        await Promise.all([loadPages(), loadLint()]);
      } else if (res.status === "AlreadyUndone") {
        onToast("该编译批次已被撤回");
        setCompileReceipt(null);
      } else {
        onToast(`保留了你手工编辑过的 ${res.conflicts.length} 篇词条，未覆盖`);
      }
    } catch (err) {
      onToast(`撤回失败：${err instanceof Error ? err.message : "请稍后重试"}`);
    } finally {
      setUndoingBatchId(null);
    }
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setAppliedQuery(searchQuery.trim());
  };

  const noteTitleById = useMemo(() => {
    const map = new Map<string, string>();
    for (const n of allNotes) map.set(n.id, n.title || "未命名词条");
    for (const p of mergedPages) map.set(p.id, p.title || "未命名词条");
    return map;
  }, [allNotes, mergedPages]);

  const lintIssueCount = lintReport?.issues.length ?? 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <form onSubmit={handleSearchSubmit} className="flex flex-wrap items-center gap-2 flex-1 min-w-0">
          <div className="w-full sm:w-[240px]">
            <Input
              size="sm"
              prefixIcon="search"
              clearable
              aria-label="筛选 Wiki 词条"
              value={searchQuery}
              onValueChange={(val) => {
                setSearchQuery(val);
                if (!val.trim()) setAppliedQuery("");
              }}
              placeholder="按标题或关键词筛选词条…"
            />
          </div>
          <div className="w-[152px]">
            <SelectField
              ariaLabel="按空间筛选 Wiki"
              value={spaceFilter}
              onValueChange={setSpaceFilter}
              options={spaceOptions}
            />
          </div>
          <div className="w-[128px]">
            <SelectField
              ariaLabel="按成熟度筛选 Wiki"
              value={statusFilter}
              onValueChange={setStatusFilter}
              options={WIKI_STATUS_OPTIONS}
            />
          </div>
          <Button type="submit" variant="ghost" size="sm">
            筛选
          </Button>
        </form>

        <div className="flex items-center gap-2 shrink-0">
          <Button
            variant="primary"
            size="sm"
            disabled={compiling}
            onClick={() => void handleCompile()}
          >
            <Icon name={compiling ? "loader" : "sparkles"} size="sm" className={compiling ? "animate-spin" : undefined} />
            {compiling ? "正在整理词条…" : "整理知识词条"}
          </Button>
        </div>
      </div>

      {compileReceipt ? (
        <div className="rounded-card border border-hairline bg-surface p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="accent" size="xs">
                整理回执
              </Badge>
              <span className="text-caption font-medium text-ink">
                新增 {compileReceipt.batch.createdNoteIds.length} 篇 · 更新{" "}
                {compileReceipt.batch.updatedNoteIds.length} 篇 · 批注{" "}
                {compileReceipt.batch.createdMarginNoteIds.length} 条
              </span>
              {compileReceipt.batch.estimatedCostUsd > 0 ? (
                <span className="text-micro font-mono text-ink-muted">
                  ${compileReceipt.batch.estimatedCostUsd.toFixed(4)}
                </span>
              ) : null}
            </div>
            <p className="text-caption text-ink-secondary break-words">
              {compileReceipt.batch.receiptSummary || compileReceipt.reason || "已按本机记录完成整理，未改动任何人工段落。"}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <Button
              variant="secondary"
              size="xs"
              disabled={undoingBatchId === compileReceipt.batch.batchId}
              onClick={() => void handleUndoBatch(compileReceipt.batch.batchId)}
            >
              <Icon name="undo" size="sm" />
              {undoingBatchId === compileReceipt.batch.batchId ? "撤回中…" : "撤回本批次"}
            </Button>
            <Button variant="ghost" size="xs" onClick={() => setCompileReceipt(null)}>
              收起
            </Button>
          </div>
        </div>
      ) : null}

      <Tabs
        ariaLabel="知识词条工作台视图"
        variant="underline"
        size="sm"
        value={subTab}
        onValueChange={(v) => setSubTab(v as WikiSubTab)}
        items={[
          { value: "pages", label: "知识词条", icon: "bookOpen", count: mergedPages.length },
          { value: "lint", label: "健康检查", icon: "scan", count: lintIssueCount },
        ]}
      />

      {subTab === "pages" ? (
        <div className="space-y-4">
          {pagesError ? (
            <ErrorBanner title="加载知识词条失败" message={pagesError} onRetry={() => void loadPages()} />
          ) : null}

          {loadingPages && mergedPages.length === 0 ? (
            <div className="py-12 text-center text-caption text-ink-muted">正在加载知识词条…</div>
          ) : mergedPages.length === 0 ? (
            <div className="rounded-card border border-hairline bg-surface">
              <EmptyState
                icon="bookMarked"
                title="还没有匹配的知识词条"
                action={
                  <Button variant="secondary" size="sm" onClick={onCreateWikiNote}>
                    新建知识词条
                  </Button>
                }
              />
            </div>
          ) : (
            <div className="divide-y divide-hairline border-t border-hairline">
              {mergedPages.map((page) => {
                const snippet =
                  page.summary ||
                  (Array.isArray(page.blocks) ? extractNoteSnippet(page) : "") ||
                  "点击打开词条正文";
                const statusLabel = page.wikiStatus ? WIKI_STATUS_LABEL[page.wikiStatus] ?? page.wikiStatus : null;
                return (
                  <div
                    key={page.id}
                    className="py-4 flex flex-col sm:flex-row sm:items-start justify-between gap-3"
                  >
                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => onOpenNote(page.id)}
                          className="text-ui font-semibold text-ink hover:text-accent text-left transition-colors cursor-pointer"
                        >
                          {page.title || "未命名词条"}
                        </button>
                        {statusLabel ? (
                          <Badge tone={page.wikiStatus === "evergreen" ? "success" : "accent"} size="xs">
                            {statusLabel}
                          </Badge>
                        ) : null}
                        <Badge tone="neutral" size="xs">
                          {spaceNameMap.get(page.spaceId) ?? page.spaceId}
                        </Badge>
                      </div>
                      <p className="text-caption text-ink-secondary line-clamp-2 break-words">{snippet}</p>
                      <div className="flex flex-wrap items-center gap-2 text-micro text-ink-muted">
                        {page.canonicalSlug ? (
                          <span className="font-mono">[[{page.canonicalSlug}]]</span>
                        ) : null}
                        <span>更新于 {page.updatedAtMs ? formatRelativeTime(page.updatedAtMs) : "近期"}</span>
                        {(page.tags ?? []).slice(0, 4).map((tag) => (
                          <Badge key={tag} tone="neutral" size="xs">
                            #{tag}
                          </Badge>
                        ))}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={() => void openBacklinksDrawer(page.id, page.title || "未命名词条")}
                      >
                        <Icon name="link" size="sm" />
                        双向链接
                      </Button>
                      <Button variant="secondary" size="xs" onClick={() => onOpenNote(page.id)}>
                        打开词条
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {lintError ? (
            <ErrorBanner title="Wiki 健康检查失败" message={lintError} onRetry={() => void loadLint()} />
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-control bg-recessed px-4 py-3">
            <div className="flex flex-wrap items-center gap-4 text-caption text-ink-secondary">
              <span>扫描词条：{lintReport?.scannedPages ?? 0}</span>
              <span>链接总数：{lintReport?.totalLinks ?? 0}</span>
              <span>未解析：{lintReport?.unresolvedCount ?? 0}</span>
              <span>孤立页：{lintReport?.orphanCount ?? 0}</span>
              <span>断链来源：{lintReport?.brokenSourceRefCount ?? 0}</span>
            </div>
            <Button variant="ghost" size="xs" disabled={loadingLint} onClick={() => void loadLint()}>
              <Icon name="refresh" size="sm" />
              重新检查
            </Button>
          </div>

          {loadingLint && !lintReport ? (
            <div className="py-12 text-center text-caption text-ink-muted">正在检查词条链接与来源完整性…</div>
          ) : !lintReport || lintReport.issues.length === 0 ? (
            <div className="rounded-card border border-hairline bg-surface">
              <EmptyState
                icon="checkCircle"
                title="知识词条结构健康"
              />
            </div>
          ) : (
            <div className="divide-y divide-hairline border-t border-hairline">
              {lintReport.issues.map((issue, idx) => (
                <div
                  key={`${issue.kind}_${issue.noteId}_${idx}`}
                  className="py-4 flex flex-col sm:flex-row sm:items-start justify-between gap-3"
                >
                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge
                        tone={issue.kind === "broken_source_ref" ? "danger" : "confirm"}
                        size="xs"
                      >
                        {LINT_KIND_LABEL[issue.kind] ?? issue.kind}
                      </Badge>
                      <span className="text-ui font-medium text-ink">{issue.noteTitle}</span>
                      {issue.target ? (
                        <span className="text-micro font-mono text-ink-muted">→ {issue.target}</span>
                      ) : null}
                    </div>
                    <p className="text-caption text-ink-secondary break-words">{issue.detail}</p>
                  </div>
                  <Button
                    variant="secondary"
                    size="xs"
                    className="shrink-0"
                    onClick={() => onOpenNote(issue.noteId)}
                  >
                    打开处理
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <Drawer
        open={Boolean(backlinkTarget)}
        onOpenChange={(open) => {
          if (!open) setBacklinkTarget(null);
        }}
        side="right"
        title={backlinkTarget ? `双向链接 · ${backlinkTarget.title}` : "双向链接"}
      >
        <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-hairline shrink-0">
          <div className="min-w-0">
            <h2 className="text-heading font-semibold text-ink truncate">
              {backlinkTarget ? `双向链接 · ${backlinkTarget.title}` : "双向链接"}
            </h2>
          </div>
          <Button variant="ghost" size="icon" aria-label="关闭" onClick={() => setBacklinkTarget(null)}>
            <Icon name="x" size="md" />
          </Button>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-6">
          {backlinksError ? (
            <ErrorBanner
              title="无法读取双向链接"
              message={backlinksError}
              onRetry={() => {
                if (backlinkTarget) void openBacklinksDrawer(backlinkTarget.id, backlinkTarget.title);
              }}
            />
          ) : loadingBacklinks ? (
            <div className="py-8 text-center text-caption text-ink-muted">正在加载双向链接…</div>
          ) : backlinks ? (
            <>
              <section className="space-y-2">
                <h3 className="text-heading font-semibold text-ink">
                  反向引用（{backlinks.incoming.length}）
                </h3>
                {backlinks.incoming.length === 0 ? (
                  <p className="text-caption text-ink-muted">暂无其他词条链接到这里。</p>
                ) : (
                  <div className="divide-y divide-hairline border-t border-hairline">
                    {backlinks.incoming.map((link) => (
                      <div key={link.id} className="py-3 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-ui font-medium text-ink truncate">
                            {noteTitleById.get(link.srcNoteId) ?? link.srcNoteId}
                          </div>
                          <div className="text-micro text-ink-muted font-mono truncate">
                            [[{link.rawTarget}]]
                          </div>
                        </div>
                        <Button
                          variant="ghost"
                          size="xs"
                          onClick={() => {
                            setBacklinkTarget(null);
                            onOpenNote(link.srcNoteId);
                          }}
                        >
                          打开
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section className="space-y-2">
                <h3 className="text-heading font-semibold text-ink">
                  正向链接（{backlinks.outgoing.length}）
                </h3>
                {backlinks.outgoing.length === 0 ? (
                  <p className="text-caption text-ink-muted">本页尚未引用其他词条。</p>
                ) : (
                  <div className="divide-y divide-hairline border-t border-hairline">
                    {backlinks.outgoing.map((link) => (
                      <div key={link.id} className="py-3 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-ui font-medium text-ink truncate">
                            {link.displayAlias || link.rawTarget}
                          </div>
                          {link.displayAlias && link.displayAlias !== link.rawTarget ? (
                            <div className="text-micro text-ink-muted font-mono truncate">
                              [[{link.rawTarget}]]
                            </div>
                          ) : null}
                        </div>
                        {link.dstNoteId ? (
                          <Button
                            variant="ghost"
                            size="xs"
                            onClick={() => {
                              setBacklinkTarget(null);
                              onOpenNote(link.dstNoteId!);
                            }}
                          >
                            跳转
                          </Button>
                        ) : (
                          <Badge tone="confirm" size="xs">
                            待创建
                          </Badge>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {backlinks.unresolvedTargets.length > 0 ? (
                <section className="space-y-2">
                  <h3 className="text-heading font-semibold text-ink">
                    未解析目标（{backlinks.unresolvedTargets.length}）
                  </h3>
                  <div className="flex flex-wrap gap-2">
                    {backlinks.unresolvedTargets.map((target) => (
                      <Badge key={target} tone="confirm" size="sm">
                        [[{target}]]
                      </Badge>
                    ))}
                  </div>
                </section>
              ) : null}
            </>
          ) : null}
        </div>
      </Drawer>
    </div>
  );
}
