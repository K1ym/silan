import { useCallback, useEffect, useMemo, useState } from "react";
import { Badge, Button, Icon, Input } from "@silan/ui";
import {
  Card,
  CardHeader,
  CardPanel,
  CardTitle,
  Frame,
  FrameDescription,
  FrameHeader,
  FramePanel,
  FrameTitle,
} from "@silan/ui/components";
import type { SilanW3aClient } from "../../transport/w3a-client.ts";
import type { SilanW5W6Client } from "../../transport/w5w6-client.ts";
import { describeDaemonError } from "../../transport/live-actions.ts";
import { DaemonApiError } from "../../transport/types.ts";
import type {
  MarginNote,
  NoteBacklinkSummary,
  NoteDocument,
  WikiLintReport,
} from "../../transport/w3a-types.ts";
import type { CrossSpaceAnalogyItemView } from "../../transport/w5w6-types.ts";
import {
  createDemoBacklinks,
  createDemoMarginNotes,
  createDemoWikiLint,
  createDemoWikiPages,
  formatTensionPredicateLabel,
  formatWikiStatusLabel,
  parseWikiLinkSegments,
} from "./wiki-memory-helpers.ts";

export interface WikiSectionProps {
  isLive: boolean;
  w3a: SilanW3aClient;
  w5w6?: SilanW5W6Client;
  activeSpaceId: string | null;
  onNotify: (message: string) => void;
}

const DEMO_ANALOGIES: readonly CrossSpaceAnalogyItemView[] = [
  {
    sourceKind: "tension_card",
    sourceSpaceId: "sp_study_notes",
    sourceSpaceName: "脱敏来源空间",
    sourceRef: "ana_demo_1",
    predicate: "hidden_assumption_vs_observable_fact",
    structuralPattern: "表面看起来更划算的通票方案，在低频次跨城场景下反而总花费更高且限制线路。",
    evidenceQuote: "5 天内跨城仅 2 次，单次刷卡更灵活。",
    relevanceReason: "对照实际频次再决定固定包年/通票，优先验证隐含使用频率假设。",
    score: 0.87,
  },
];

export function WikiSection({ isLive, w3a, w5w6, activeSpaceId, onNotify }: WikiSectionProps) {
  const [query, setQuery] = useState("");
  const [pages, setPages] = useState<readonly NoteDocument[]>(() => (isLive ? [] : createDemoWikiPages()));
  const [selectedPageId, setSelectedPageId] = useState<string | null>(() =>
    isLive ? null : createDemoWikiPages()[0]?.id ?? null,
  );
  const [backlinks, setBacklinks] = useState<NoteBacklinkSummary | null>(() =>
    isLive ? null : createDemoBacklinks("wiki_travel_pace"),
  );
  const [marginNotes, setMarginNotes] = useState<readonly MarginNote[]>(() =>
    isLive ? [] : createDemoMarginNotes("wiki_travel_pace"),
  );
  const [lint, setLint] = useState<WikiLintReport | null>(() => (isLive ? null : createDemoWikiLint()));
  const [lastBatchId, setLastBatchId] = useState<string | null>(() => (isLive ? null : "wbatch_demo_01"));
  const [loading, setLoading] = useState(false);
  const [compiling, setCompiling] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // BE-W6 F-02.04 Read-only Cross-Space Structural Analogies
  const [analogyQuery, setAnalogyQuery] = useState("");
  const [analogies, setAnalogies] = useState<readonly CrossSpaceAnalogyItemView[]>(() =>
    isLive ? [] : DEMO_ANALOGIES,
  );
  const [analogiesSilent, setAnalogiesSilent] = useState(false);
  const [analogiesLoading, setAnalogiesLoading] = useState(false);
  const [analogiesError, setAnalogiesError] = useState<string | null>(null);

  const loadPagesAndLint = useCallback(
    async (searchText?: string) => {
      if (!isLive) {
        const all = createDemoWikiPages();
        const q = (searchText ?? "").trim().toLowerCase();
        const filtered = q
          ? all.filter(
              (p) =>
                p.title.toLowerCase().includes(q) ||
                p.blocks.some((b) => b.content.toLowerCase().includes(q)),
            )
          : all;
        setPages(filtered);
        setLint(createDemoWikiLint());
        setSelectedPageId((prev) =>
          prev && filtered.some((p) => p.id === prev) ? prev : filtered[0]?.id ?? null,
        );
        return;
      }
      setLoading(true);
      setErrorMsg(null);
      try {
        const [pagesRes, lintRes] = await Promise.all([
          w3a.listWikiPages({ q: searchText?.trim() || undefined }),
          w3a.getWikiLint(),
        ]);
        setPages(pagesRes.pages);
        setLint(lintRes);
        setSelectedPageId((prev) => {
          if (prev && pagesRes.pages.some((p) => p.id === prev)) return prev;
          return pagesRes.pages[0]?.id ?? null;
        });
      } catch (err) {
        setErrorMsg(describeDaemonError(err, "读取个人知识页失败"));
      } finally {
        setLoading(false);
      }
    },
    [isLive, w3a],
  );

  const loadAnalogies = useCallback(
    async (q?: string) => {
      if (!isLive) {
        setAnalogies(DEMO_ANALOGIES);
        setAnalogiesSilent(false);
        setAnalogiesError(null);
        return;
      }
      if (!w5w6 || !activeSpaceId) {
        setAnalogies([]);
        setAnalogiesSilent(true);
        return;
      }
      setAnalogiesLoading(true);
      setAnalogiesError(null);
      try {
        const res = await w5w6.queryCrossSpaceAnalogies(activeSpaceId, {
          query: q?.trim() || undefined,
          limit: 4,
        });
        setAnalogies(res.analogies);
        setAnalogiesSilent(res.silent || res.analogies.length === 0);
      } catch (err) {
        setAnalogiesError(describeDaemonError(err, "跨空间结构联想暂不可用"));
      } finally {
        setAnalogiesLoading(false);
      }
    },
    [activeSpaceId, isLive, w5w6],
  );

  useEffect(() => {
    void loadPagesAndLint("");
  }, [loadPagesAndLint]);

  useEffect(() => {
    void loadAnalogies("");
  }, [loadAnalogies]);

  const selectedPage = useMemo(
    () => pages.find((p) => p.id === selectedPageId) ?? pages[0] ?? null,
    [pages, selectedPageId],
  );

  useEffect(() => {
    if (!selectedPage) {
      setBacklinks(null);
      setMarginNotes([]);
      return;
    }
    if (!isLive) {
      setBacklinks(createDemoBacklinks(selectedPage.id));
      setMarginNotes(createDemoMarginNotes(selectedPage.id));
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const [bl, mn] = await Promise.all([
          w3a.getWikiBacklinks(selectedPage.id),
          w3a.listMarginNotes({ noteId: selectedPage.id }),
        ]);
        if (cancelled) return;
        setBacklinks(bl);
        setMarginNotes(mn.marginNotes);
      } catch (err) {
        if (!cancelled) setErrorMsg(describeDaemonError(err, "加载双向关联与纸边边注失败"));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isLive, selectedPage, w3a]);

  const pageLookup = useMemo(() => {
    const map = new Map<string, NoteDocument>();
    for (const p of pages) {
      map.set(p.id, p);
      map.set(p.title.trim().toLowerCase(), p);
      if (p.canonicalSlug) map.set(p.canonicalSlug.trim().toLowerCase(), p);
      for (const alias of p.aliases ?? []) map.set(alias.trim().toLowerCase(), p);
    }
    return map;
  }, [pages]);

  const handleJumpWikiTarget = (target: string, knownNoteId?: string | null) => {
    if (knownNoteId && pages.some((p) => p.id === knownNoteId)) {
      setSelectedPageId(knownNoteId);
      return;
    }
    const found = pageLookup.get(target.trim().toLowerCase());
    if (found) {
      setSelectedPageId(found.id);
      return;
    }
    onNotify(`关联页「${target}」尚未生成，整理知识页或记笔记后会自动连通。`);
  };

  const handleCompileWiki = async () => {
    if (!isLive) {
      setLastBatchId(`wbatch_demo_${Date.now()}`);
      onNotify("已完成一轮个人知识页整理，随时支持一键撤销。");
      return;
    }
    setCompiling(true);
    setErrorMsg(null);
    try {
      const res = await w3a.compileWiki({
        ...(activeSpaceId ? { spaceId: activeSpaceId } : {}),
        autoTriggered: false,
      });
      setLint(res.lint);
      if (res.batch.createdNoteIds.length > 0 || res.batch.updatedNoteIds.length > 0) {
        setLastBatchId(res.batch.batchId);
      }
      await loadPagesAndLint(query);
      onNotify(res.reason || res.batch.receiptSummary || "已完成个人知识页整理。");
    } catch (err) {
      const msg = describeDaemonError(err, "整理个人知识页失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setCompiling(false);
    }
  };

  const handleUndoLastCompile = async () => {
    if (!lastBatchId || undoing) return;
    if (!isLive) {
      setLastBatchId(null);
      onNotify("已一键撤销本轮知识页整理，你手改过的段落完好保留。");
      return;
    }
    setUndoing(true);
    setErrorMsg(null);
    try {
      const res = await w3a.undoWikiBatch(lastBatchId);
      if (res.status === "Restored") {
        setLastBatchId(null);
        await loadPagesAndLint(query);
        onNotify(
          `已撤销本轮整理：恢复 ${res.restoredNoteIds.length} 页，移除 ${res.deletedSeedNoteIds.length} 页新建草稿。`,
        );
      } else if (res.status === "AlreadyUndone") {
        setLastBatchId(null);
        onNotify("该轮整理此前已经撤销过。");
      } else {
        onNotify("检测到你已手动修订部分页面，已保留你的手改内容未做覆盖。");
      }
    } catch (err) {
      if (
        err instanceof DaemonApiError &&
        err.status === 409 &&
        (err.body as { readonly status?: string } | null)?.status === "ConflictPreservedUserEdit"
      ) {
        setLastBatchId(null);
        onNotify("检测到你已手动修订部分页面，已保留你的手改内容未做覆盖。");
        return;
      }
      const msg = describeDaemonError(err, "撤销知识页整理失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setUndoing(false);
    }
  };

  const handleMarginAction = async (mn: MarginNote, action: "accept" | "dismiss" | "ignore") => {
    if (!isLive) {
      setMarginNotes((prev) => prev.filter((item) => item.id !== mn.id));
      onNotify(action === "accept" ? "已采纳该条纸边边注。" : action === "dismiss" ? "已收起该条边注。" : "已暂缓提醒。");
      return;
    }
    try {
      await w3a.actOnMarginNote(mn.id, action);
      setMarginNotes((prev) => prev.filter((item) => item.id !== mn.id));
      onNotify(action === "accept" ? "已采纳该条纸边边注。" : action === "dismiss" ? "已收起该条边注。" : "已稍后提醒。");
    } catch (err) {
      const msg = describeDaemonError(err, "处理纸边边注失败");
      setErrorMsg(msg);
      onNotify(msg);
    }
  };

  return (
    <div data-wiki-section="" className="flex flex-col gap-5">
      {/* Top Search & Compile Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border-hairline bg-card px-4 py-3 shadow-xs">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <div className="max-w-sm flex-1">
            <Input
              size="sm"
              value={query}
              onValueChange={setQuery}
              placeholder="搜索个人知识页标题或内容…"
              leading={<Icon name="search" size="xs" />}
              clearable
              aria-label="搜索个人知识页"
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void loadPagesAndLint(query);
                }
              }}
            />
          </div>
          <Button size="sm" variant="secondary" onClick={() => void loadPagesAndLint(query)}>
            查找
          </Button>
          {lint ? (
            <span className="hidden text-xs text-muted-foreground tabular-nums md:inline">
              {lint.scannedPages} 页 · {lint.totalLinks} 双向关联
              {lint.unresolvedCount > 0 ? ` · ${lint.unresolvedCount} 待建` : ""}
            </span>
          ) : null}
        </div>

        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            loading={compiling}
            leading={<Icon name="refresh-cw" size="xs" />}
            data-wiki-compile-btn=""
            onClick={() => void handleCompileWiki()}
          >
            整理知识页
          </Button>
          {lastBatchId ? (
            <Button
              size="sm"
              variant="ghost"
              loading={undoing}
              leading={<Icon name="rotate-ccw" size="xs" />}
              data-wiki-undo-btn=""
              onClick={() => void handleUndoLastCompile()}
            >
              一键撤销整理
            </Button>
          ) : null}
        </div>
      </div>

      {errorMsg ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-xl border border-danger-border bg-danger-bg px-4 py-2.5 text-xs text-danger-text"
        >
          <div className="flex items-center gap-2">
            <Icon name="alert-circle" size="xs" />
            <span>{errorMsg}</span>
          </div>
          <Button size="sm" variant="ghost" onClick={() => setErrorMsg(null)}>
            关闭
          </Button>
        </div>
      ) : null}

      {/* Main Wiki Reader + Backlinks + Quiet Margin Notes */}
      {loading ? (
        <div className="rounded-2xl border border-border-hairline bg-card px-6 py-10 text-center text-xs text-muted-foreground">
          正在加载个人知识页…
        </div>
      ) : pages.length === 0 ? (
        <div
          data-wiki-empty=""
          className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-border-hairline bg-card/70 px-6 py-10 text-center text-xs text-muted-foreground"
        >
          <Icon name="book-open" size="md" />
          <span>当前还没有沉淀出的个人知识页。在日常对话或今日随手记积累内容后，点击「整理知识页」即可自动归纳。</span>
        </div>
      ) : (
        <div className="grid items-start gap-5 lg:grid-cols-[224px_minmax(0,1fr)_240px]">
          {/* Left Page Directory */}
          <aside
            aria-label="个人知识页目录"
            className="flex flex-col gap-2 rounded-2xl border border-border-hairline bg-card p-3 shadow-xs"
          >
            <div className="px-2 py-1 text-[11px] font-medium text-muted-foreground">
              知识页目录（{pages.length}）
            </div>
            <div className="flex flex-col gap-1">
              {pages.map((p) => {
                const active = selectedPage?.id === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    data-wiki-page-item={p.id}
                    aria-current={active ? "page" : undefined}
                    onClick={() => setSelectedPageId(p.id)}
                    className={`flex flex-col gap-1 rounded-xl px-2.5 py-2 text-left transition-colors ${
                      active
                        ? "bg-fill-active text-foreground"
                        : "text-muted-foreground hover:bg-accent/55 hover:text-foreground"
                    }`}
                  >
                    <span className="line-clamp-2 text-[13px] font-medium leading-snug text-foreground">
                      {p.title}
                    </span>
                    <span className="text-[11px] text-muted-foreground">
                      {formatWikiStatusLabel(p.wikiStatus)} · v{p.revision}
                    </span>
                  </button>
                );
              })}
            </div>
          </aside>

          {/* Center Clean Paper Reader */}
          {selectedPage ? (
            <article
              data-wiki-reader={selectedPage.id}
              className="flex flex-col gap-5 rounded-2xl border border-border-hairline bg-card p-6 shadow-xs"
            >
              <div className="flex flex-wrap items-start justify-between gap-2 border-b border-border-hairline pb-4">
                <div>
                  <h2 className="m-0 text-xl font-semibold tracking-tight text-foreground">
                    {selectedPage.title}
                  </h2>
                  <p className="mt-1 text-xs text-muted-foreground tabular-nums">
                    第 {selectedPage.revision} 版 · 更新于{" "}
                    {new Date(selectedPage.updatedAtMs).toLocaleDateString("zh-CN")}
                  </p>
                </div>
                <Badge variant="soft" tone="neutral">
                  {formatWikiStatusLabel(selectedPage.wikiStatus)}
                </Badge>
              </div>

              <div className="flex flex-col gap-3.5 text-[14.5px] leading-relaxed text-foreground/90">
                {selectedPage.blocks.map((blk) => {
                  const segs = parseWikiLinkSegments(blk.content);
                  return (
                    <p key={blk.id} className="m-0">
                      {segs.map((seg, idx) => {
                        if (seg.kind === "text") return <span key={idx}>{seg.text}</span>;
                        const target = seg.target ?? seg.text;
                        const resolved = pageLookup.has(target.trim().toLowerCase());
                        return (
                          <button
                            key={idx}
                            type="button"
                            data-wikilink-target={target}
                            onClick={() => handleJumpWikiTarget(target)}
                            className={`mx-0.5 inline-flex cursor-pointer items-center rounded px-1.5 py-0.5 text-[13px] font-medium underline decoration-1 underline-offset-2 transition-colors ${
                              resolved
                                ? "bg-accent/70 text-foreground hover:bg-accent"
                                : "bg-muted/60 text-muted-foreground decoration-dashed hover:text-foreground"
                            }`}
                          >
                            {seg.text}
                          </button>
                        );
                      })}
                    </p>
                  );
                })}
              </div>

              <div
                data-wiki-backlinks=""
                className="flex flex-col gap-2 border-t border-border-hairline pt-4"
              >
                <span className="text-xs font-medium text-muted-foreground">
                  双向关联（入链 {backlinks?.incoming.length ?? 0} · 出链 {backlinks?.outgoing.length ?? 0}）
                </span>
                {!backlinks ||
                (backlinks.incoming.length === 0 &&
                  backlinks.outgoing.length === 0 &&
                  backlinks.unresolvedTargets.length === 0) ? (
                  <span className="text-xs text-muted-foreground">本页暂未与其他知识页建立双向链接。</span>
                ) : (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {backlinks.incoming.map((link) => {
                      const srcTitle = pages.find((p) => p.id === link.srcNoteId)?.title ?? link.rawTarget;
                      return (
                        <Button
                          key={link.id}
                          size="sm"
                          variant="ghost"
                          leading={<Icon name="link" size="xs" />}
                          onClick={() => handleJumpWikiTarget(srcTitle, link.srcNoteId)}
                        >
                          来自：{srcTitle}
                        </Button>
                      );
                    })}
                    {backlinks.outgoing.map((link) => (
                      <Button
                        key={link.id}
                        size="sm"
                        variant="ghost"
                        leading={<Icon name="arrow-right" size="xs" />}
                        onClick={() => handleJumpWikiTarget(link.rawTarget, link.dstNoteId)}
                      >
                        指向：{link.displayAlias || link.rawTarget}
                      </Button>
                    ))}
                    {backlinks.unresolvedTargets.map((target) => (
                      <Badge key={target} variant="outline">
                        待建：{target}
                      </Badge>
                    ))}
                  </div>
                )}
              </div>
            </article>
          ) : null}

          {/* Right Quiet Margin Notes Rail */}
          <aside
            aria-label="纸边静默边注"
            data-wiki-margin-notes=""
            className="flex flex-col gap-3 rounded-2xl border border-border-hairline bg-card p-4 shadow-xs"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">纸边静默边注</span>
              <Badge variant="outline" className="tabular-nums">
                {marginNotes.length}
              </Badge>
            </div>
            {marginNotes.length === 0 ? (
              <p className="text-xs leading-relaxed text-muted-foreground">
                当前页面暂无纸边边注，阅读过程保持清静无打扰。
              </p>
            ) : (
              marginNotes.map((mn) => (
                <Card
                  key={mn.id}
                  data-margin-note={mn.id}
                  className="gap-2 rounded-xl border-border-hairline bg-muted/35 py-3 shadow-none"
                >
                  <CardHeader className="px-3 pb-0">
                    <CardTitle className="text-xs font-semibold text-foreground">
                      {mn.title}
                    </CardTitle>
                  </CardHeader>
                  <CardPanel className="flex flex-col gap-1.5 px-3 py-0 text-xs text-muted-foreground">
                    <p className="m-0 leading-relaxed">{mn.body}</p>
                    <span className="text-[11px] opacity-80">依据：{mn.evidenceQuote}</span>
                    <div className="flex items-center gap-1.5 pt-1">
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => void handleMarginAction(mn, "accept")}
                      >
                        采纳
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void handleMarginAction(mn, "dismiss")}
                      >
                        暂不需要
                      </Button>
                    </div>
                  </CardPanel>
                </Card>
              ))
            )}
          </aside>
        </div>
      )}

      {/* BE-W6 F-02.04 Read-Only Cross-Space Structural Analogies Card */}
      <Frame data-cross-space-analogies-card="">
        <FrameHeader className="flex-row flex-wrap items-center justify-between gap-2">
          <div>
            <FrameTitle>跨空间结构联想</FrameTitle>
            <FrameDescription>
              只读参考 · 已脱敏剥离私人名词，在严守空间隔离前提下发现跨场景结构规律。
            </FrameDescription>
          </div>
          <div className="flex items-center gap-2">
            <div className="w-52">
              <Input
                size="sm"
                value={analogyQuery}
                onValueChange={setAnalogyQuery}
                placeholder="输入当前权衡关键词…"
                aria-label="检索跨空间结构联想"
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void loadAnalogies(analogyQuery);
                  }
                }}
              />
            </div>
            <Button
              size="sm"
              variant="secondary"
              loading={analogiesLoading}
              onClick={() => void loadAnalogies(analogyQuery)}
            >
              检索
            </Button>
          </div>
        </FrameHeader>
        <FramePanel className="p-4">
          {analogiesError ? (
            <p className="m-0 text-xs text-warning-text">{analogiesError}</p>
          ) : analogiesSilent || analogies.length === 0 ? (
            <p className="m-0 text-xs text-muted-foreground">
              当前暂无高置信度的跨空间结构联想，Silan 保持静默且不会跨空间泄漏私人明细。
            </p>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              {analogies.map((item, idx) => (
                <div
                  key={`${item.sourceRef}_${idx}`}
                  data-analogy-item={item.sourceRef}
                  className="flex flex-col gap-1.5 rounded-xl border border-border-hairline bg-muted/35 p-3.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <Badge variant="soft" tone="neutral">
                      {formatTensionPredicateLabel(item.predicate)}
                    </Badge>
                    <Badge variant="outline">只读脱敏</Badge>
                  </div>
                  <p className="m-0 text-xs leading-relaxed text-foreground">
                    {item.structuralPattern}
                  </p>
                  {item.relevanceReason ? (
                    <p className="m-0 text-[11px] text-muted-foreground">{item.relevanceReason}</p>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </FramePanel>
      </Frame>
    </div>
  );
}
